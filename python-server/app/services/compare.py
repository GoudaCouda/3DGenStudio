"""Read-only comparison of two static mesh surfaces in scene world coordinates."""
from __future__ import annotations

import json

import numpy as np
import trimesh
from PIL import Image, ImageDraw
from scipy.spatial import cKDTree

from ..schemas import CompareOptions
from .inspect import _material_info
from .repair import topology_counts


class _Surface:
    def __init__(self, scene: trimesh.Scene):
        vertices, faces, uv_faces = [], [], []
        offset = 0
        for node in sorted(scene.graph.nodes_geometry):
            transform, name = scene.graph[node]
            geom = scene.geometry[name]
            if not isinstance(geom, trimesh.Trimesh):
                raise ValueError("Comparison requires triangle-mesh geometry.")
            if not np.isfinite(transform).all():
                raise ValueError("Mesh has a nonfinite scene transform.")
            v = np.asarray(geom.vertices, dtype=float)
            f = np.asarray(geom.faces, dtype=np.int64)
            if not np.isfinite(v).all() or (len(f) and (f.min() < 0 or f.max() >= len(v))):
                raise ValueError("Mesh has nonfinite vertices or invalid face indices.")
            v = trimesh.transform_points(v, transform)
            # Match trimesh.apply_transform's winding correction for reflected nodes.
            if np.linalg.det(transform[:3, :3]) < 0:
                f = f[:, ::-1]
            uv = getattr(geom.visual, "uv", None)
            if uv is not None and np.shape(uv) == (len(v), 2):
                uv_faces.append(np.asarray(uv, dtype=float)[f])
            else:
                uv_faces.append(np.full((len(f), 3, 2), np.nan))
            vertices.append(v)
            faces.append(f + offset)
            offset += len(v)
        if not vertices or not any(len(f) for f in faces):
            raise ValueError("Mesh contains no triangles.")
        vertices = np.concatenate(vertices)
        faces = np.concatenate(faces)
        if not np.isfinite(vertices).all():
            raise ValueError("Mesh has nonfinite world-space vertices.")
        bounds = np.array([vertices.min(axis=0), vertices.max(axis=0)])
        extents = bounds[1] - bounds[0]
        diagonal = float(np.linalg.norm(extents))
        if not np.isfinite(diagonal) or diagonal <= 0:
            raise ValueError("Mesh bounds must have a finite nonzero diagonal.")
        self.origin = bounds[0] + extents * 0.5
        self.diagonal = diagonal
        # Analyse in local, unit-diagonal coordinates for stable area and proximity
        # calculations. Model units and world placement are restored in the report.
        local_vertices = (vertices - self.origin) / diagonal
        triangles = local_vertices[faces]
        cross = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
        areas = np.linalg.norm(cross, axis=1) * 0.5
        valid = areas > 0
        if not valid.any():
            raise ValueError("Mesh contains no nondegenerate surface triangles.")
        self.triangles = triangles[valid]
        self.areas = areas[valid]
        self.normals = cross[valid] / (2 * self.areas[:, None])
        self.uv = np.concatenate(uv_faces)[valid]
        uv_valid = np.isfinite(self.uv).all(axis=(1, 2))
        uv_coverage = float(self.areas[uv_valid].sum() / self.areas.sum())
        uv_status = "complete" if uv_valid.all() else "partial" if uv_valid.any() else "missing"
        self.uv_complete = bool(uv_valid.all())
        self.report = {
            "vertices": int(len(vertices)), "faces": int(len(faces)),
            "bounds": bounds.tolist(), "extents": extents.tolist(),
            "topology": {
                **topology_counts(vertices - self.origin, faces),
                "degenerate_faces": int((~valid).sum()),
                "duplicate_faces": int(len(faces) - len(np.unique(np.sort(faces, axis=1), axis=0))),
            },
            "uv": {"availability": uv_status, "surfaceAreaCoverage": uv_coverage},
            "materials": _material_info(scene),
        }

    def sample(self, count, rng):
        ids = rng.choice(len(self.triangles), size=count, p=self.areas / self.areas.sum())
        b = rng.random((count, 2))
        b = np.where(b.sum(axis=1, keepdims=True) > 1, 1 - b, b)
        weights = np.column_stack((1 - b.sum(axis=1), b))
        points = np.einsum("ni,nij->nj", weights, self.triangles[ids])
        return points, ids, weights


def _closest(triangles, points):
    """Closest point and barycentric weights on corresponding nonzero-area triangles."""
    a = triangles[:, 0]
    ab = triangles[:, 1] - a
    ac = triangles[:, 2] - a
    ap = points - a
    cross = np.cross(ab, ac)
    denom = np.einsum("ij,ij->i", cross, cross)
    v = np.einsum("ij,ij->i", np.cross(ap, ac), cross) / denom
    w = np.einsum("ij,ij->i", np.cross(ab, ap), cross) / denom
    u = 1 - v - w
    weights = np.column_stack((u, v, w))
    closest = np.einsum("ni,nij->nj", weights, triangles)
    outside = np.any(weights < 0, axis=1)
    if outside.any():
        t = triangles[outside]
        p = points[outside]
        best = np.full(len(t), np.inf)
        edge_weights = np.zeros((len(t), 3))
        edge_points = np.zeros_like(p)
        for i, j in ((0, 1), (1, 2), (2, 0)):
            edge = t[:, j] - t[:, i]
            factor = np.clip(np.sum((p - t[:, i]) * edge, axis=1) / np.sum(edge * edge, axis=1), 0, 1)
            q = t[:, i] + edge * factor[:, None]
            d2 = np.sum((p - q) ** 2, axis=1)
            improve = d2 < best
            best[improve] = d2[improve]
            edge_weights[improve] = 0
            edge_weights[improve, i] = 1 - factor[improve]
            edge_weights[improve, j] = factor[improve]
            edge_points[improve] = q[improve]
        closest[outside] = edge_points
        weights[outside] = edge_weights
    return closest, weights


class _TriangleTree:
    """AABB hierarchy over triangle centroids, with exact triangle leaf queries.

    Bounding boxes enclose whole triangles, so the centroid KD partition never
    discards a possible closer surface. The centroid neighbour simply supplies
    an initial upper bound. Traversal batches leaf queries to cap working memory.
    """
    def __init__(self, triangles):
        self.triangles = triangles
        self.tree = cKDTree(triangles.mean(axis=1), leafsize=16)
        lo, hi = triangles.min(axis=1), triangles.max(axis=1)

        def build(node):
            if node.split_dim == -1:
                ids = node.indices
                return lo[ids].min(axis=0), hi[ids].max(axis=0), ids, None
            left, right = build(node.lesser), build(node.greater)
            return np.minimum(left[0], right[0]), np.maximum(left[1], right[1]), left, right

        self.root = build(self.tree.tree)

    def query(self, points):
        _, face_ids = self.tree.query(points)
        face_ids = np.asarray(face_ids).copy()
        closest, bary = _closest(self.triangles[face_ids], points)
        best = np.sum((points - closest) ** 2, axis=1)

        def visit(node, ids):
            lo, hi, left, right = node
            p = points[ids]
            delta = np.maximum(np.maximum(lo - p, p - hi), 0)
            lower = np.sum(delta * delta, axis=1)
            # Keep numerical ties eligible to avoid pruning at a shared edge.
            ids = ids[lower <= best[ids] + 1e-14 * np.maximum(1, best[ids])]
            if not len(ids):
                return
            if right is not None:
                visit(left, ids)
                visit(right, ids)
                return
            # Normally one leaf holds at most 16 faces. Identical centroids can
            # prevent splitting, so chunk the triangle ids as well as the points.
            for start in range(0, len(left), 64):
                tris = left[start:start + 64]
                for part in range(0, len(ids), 128):
                    batch = ids[part:part + 128]
                    width = len(tris)
                    p = np.repeat(points[batch], width, axis=0)
                    q, weights = _closest(np.tile(self.triangles[tris], (len(batch), 1, 1)), p)
                    squared = np.sum((p - q) ** 2, axis=1).reshape((-1, width))
                    arg = np.argmin(squared, axis=1)
                    distance = squared[np.arange(len(batch)), arg]
                    improve = distance < best[batch]
                    rows = batch[improve]
                    col = arg[improve]
                    best[rows] = distance[improve]
                    face_ids[rows] = tris[col]
                    bary[rows] = weights.reshape((-1, width, 3))[improve, col]

        visit(self.root, np.arange(len(points)))
        return np.sqrt(best), face_ids, bary


def _stats(values):
    maximum = float(np.max(values))
    if not np.isfinite(maximum):
        raise ValueError("Comparison distances exceeded the numeric range.")
    scaled = values / maximum if maximum else values
    return {"mean": float(np.mean(scaled) * maximum),
            "rms": float(np.sqrt(np.mean(scaled ** 2)) * maximum),
            "p95": float(np.percentile(scaled, 95) * maximum), "max": maximum}


def _direction(source, destination, count, rng, source_diagonal, translation):
    points, ids, weights = source.sample(count, rng)
    offset = (source.origin - destination.origin) + translation
    points = (points * source.diagonal + offset) / destination.diagonal
    if not np.isfinite(points).all() or np.max(np.abs(points)) > 1e150:
        raise ValueError("Relative mesh placement or scale exceeded the numeric range.")
    distance, matches, match_weights = _TriangleTree(destination.triangles).query(points)
    dot = np.sum(source.normals[ids] * destination.normals[matches], axis=1)
    angles = np.degrees(np.arccos(np.clip(dot, -1, 1)))
    uv = None
    if source.uv_complete and destination.uv_complete:
        a = np.einsum("ni,nij->nj", weights, source.uv[ids])
        b = np.einsum("ni,nij->nj", match_weights, destination.uv[matches])
        distances = np.linalg.norm(a - b, axis=1)
        if np.isfinite(distances).all():
            uv = _stats(distances)
    return {
        "samples": count,
        "uvSamples": count if uv is not None else 0,
        "distance": _stats(distance * destination.diagonal),
        "distanceNormalized": _stats(distance * (destination.diagonal / source_diagonal)),
        "geometricNormalAngleDegrees": _stats(angles),
        "uvDistance": uv,
    }


def _silhouette(source, target, translation, resolution):
    a = source.triangles * source.diagonal
    b = target.triangles * target.diagonal + ((target.origin - source.origin) + translation)
    lo = np.minimum(a.min(axis=(0, 1)), b.min(axis=(0, 1)))
    hi = np.maximum(a.max(axis=(0, 1)), b.max(axis=(0, 1)))

    def raster(tris, axes, scale, center):
        px = np.rint((tris[:, :, axes] - center) * scale + (resolution - 1) / 2).astype(np.int32)
        image = Image.new("1", (resolution, resolution))
        draw = ImageDraw.Draw(image)
        # Repeated projected pixels are common on dense meshes. Sorting the
        # vertices makes equivalent raster triangles independent of winding.
        packed = px[:, :, 0] * resolution + px[:, :, 1]
        for row in np.unique(np.sort(packed, axis=1), axis=0):
            draw.polygon([(int(v // resolution), int(v % resolution)) for v in row], fill=1)
        return np.asarray(image)

    views = {}
    for name, axes in (("xy", [0, 1]), ("xz", [0, 2]), ("yz", [1, 2])):
        scale = (resolution - 1) / float((hi - lo)[axes].max())
        center = lo[axes] + (hi - lo)[axes] * 0.5
        left, right = raster(a, axes, scale, center), raster(b, axes, scale, center)
        intersection, union = int((left & right).sum()), int((left | right).sum())
        views[name] = {"iou": intersection / union if union else None,
                       "sourcePixels": int(left.sum()), "targetPixels": int(right.sum())}
    return {"resolution": resolution, "method": "orthographic triangle raster, common bounds per view",
            "views": views}


def run_compare(source_scene: trimesh.Scene, target_scene: trimesh.Scene, options: CompareOptions) -> dict:
    source, target = _Surface(source_scene), _Surface(target_scene)
    translation = source.origin - target.origin if options.alignment == "center" else np.zeros(3)
    limitations = [
        "Surface distances are deterministic area-weighted samples to the closest nondegenerate triangle, not an exhaustive Hausdorff distance.",
        "Source and target statistics retain their original world bounds. Topology uses the Game-Ready position-weld tolerance, with a centered grid so placement does not change the comparison.",
        "Normal angles compare oriented geometric face normals; vertex normals and shading are not evaluated. Nearest-face ties may be ambiguous.",
        "UV distances compare raw per-vertex UV coordinates via barycentric interpolation at nearest surface points. UV seams, wrapping, atlas changes and material assignments can make correspondence ambiguous; texture fidelity is not measured.",
        "Projected silhouettes use finite-resolution orthographic triangle masks (including edge-on lines); they do not measure hidden surface changes.",
        "Material and texture counts use loaded scene objects. Shader parameters, pixels, vertex colors, animation and appearance fidelity are not compared.",
    ]
    if not (source.uv_complete and target.uv_complete):
        limitations.append("UV correspondence is unavailable because one or both surfaces lack complete finite UV coverage.")
    rng = np.random.default_rng(42)
    result = {
        "source": source.report, "target": target.report,
        "alignment": {"mode": options.alignment, "targetTranslation": translation.tolist()},
        "surface": {
            "samplesPerDirection": options.samples, "sourceBoundingBoxDiagonal": source.diagonal,
            "method": "deterministic area-weighted samples to closest surface triangles",
            "distanceUnits": "model units",
            "normalization": "source bounding box diagonal",
            "sourceToTarget": _direction(source, target, options.samples, rng, source.diagonal, -translation),
            "targetToSource": _direction(target, source, options.samples, rng, source.diagonal, translation),
        },
        "silhouette": _silhouette(source, target, translation, options.silhouette_resolution),
        "materials": {key + "_delta": target.report["materials"][key] - source.report["materials"][key]
                      for key in ("material_count", "texture_count", "largest_texture")},
        "limitations": limitations,
    }
    if source.uv_complete and target.uv_complete and any(
        result["surface"][direction]["uvDistance"] is None
        for direction in ("sourceToTarget", "targetToSource")
    ):
        limitations.append("Some UV correspondence distances exceeded the numeric range and are unavailable.")
    # Guard the API's JSON contract even for hostile or extreme numeric inputs.
    json.dumps(result, allow_nan=False)
    return result
