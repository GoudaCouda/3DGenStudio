import unittest

import numpy as np
import trimesh
from PIL import Image
from pydantic import ValidationError

from app.meshio import load_scene
from app.schemas import CompareOptions
from app.services.compare import run_compare


def scene(mesh):
    return trimesh.Scene(mesh)


def compare(a, b, **kwargs):
    return run_compare(a, b, CompareOptions(samples=128, **kwargs))


def triangle(uv=None):
    mesh = trimesh.Trimesh(vertices=[[0, 0, 0], [1, 0, 0], [0, 1, 0]],
                           faces=[[0, 1, 2]], process=False)
    if uv is not None:
        mesh.visual = trimesh.visual.TextureVisuals(
            uv=uv, material=trimesh.visual.material.SimpleMaterial(
                image=Image.new("RGB", (4, 4))))
    return mesh


class CompareTests(unittest.TestCase):
    def test_identical_is_deterministic(self):
        mesh = trimesh.creation.box()
        report = compare(scene(mesh), scene(mesh))
        self.assertEqual(report, compare(scene(mesh), scene(mesh)))
        self.assertEqual(report["source"]["faces"], 12)
        self.assertTrue(report["source"]["topology"]["watertight"])
        for direction in ("sourceToTarget", "targetToSource"):
            self.assertLess(report["surface"][direction]["distance"]["max"], 1e-12)
            self.assertAlmostEqual(report["surface"][direction]["geometricNormalAngleDegrees"]["mean"], 0)
            self.assertIsNone(report["surface"][direction]["uvDistance"])
        for view in report["silhouette"]["views"].values():
            self.assertEqual(view["iou"], 1)

    def test_alignment_translation_only(self):
        a = triangle()
        b = a.copy()
        b.apply_translation([0, 0, 5])
        world = compare(scene(a), scene(b))
        self.assertAlmostEqual(world["surface"]["sourceToTarget"]["distance"]["mean"], 5)
        self.assertAlmostEqual(world["surface"]["targetToSource"]["distanceNormalized"]["mean"], 5 / np.sqrt(2))
        center = compare(scene(a), scene(b), alignment="center")
        self.assertEqual(center["alignment"]["targetTranslation"], [0, 0, -5])
        self.assertLess(center["surface"]["sourceToTarget"]["distance"]["max"], 1e-12)
        self.assertEqual(center["target"]["bounds"][0], [0, 0, 5])
        b.apply_scale(2)
        scaled = compare(scene(a), scene(b), alignment="center")
        self.assertEqual(scaled["target"]["extents"], [2, 2, 0])
        self.assertGreater(scaled["surface"]["targetToSource"]["distance"]["max"], 0.2)
        self.assertLess(scaled["silhouette"]["views"]["xy"]["iou"], 0.5)

    def test_uv_and_material_changes(self):
        uv = np.array([[0, 0], [1, 0], [0, 1]])
        a, b = triangle(uv), triangle(uv + [0.25, 0])
        report = compare(scene(a), scene(b))
        self.assertEqual(report["source"]["uv"]["availability"], "complete")
        self.assertAlmostEqual(report["surface"]["sourceToTarget"]["uvDistance"]["mean"], 0.25)
        self.assertAlmostEqual(report["surface"]["targetToSource"]["uvDistance"]["mean"], 0.25)
        self.assertEqual(report["source"]["materials"]["texture_count"], 1)
        bare = compare(scene(a), scene(triangle()))
        self.assertIsNone(bare["surface"]["sourceToTarget"]["uvDistance"])
        self.assertEqual(bare["materials"]["texture_count_delta"], -1)
        multi = scene(a)
        multi.add_geometry(triangle(), node_name="bare", transform=trimesh.transformations.translation_matrix([2, 0, 0]))
        partial = compare(multi, scene(b))["source"]["uv"]
        self.assertEqual(partial["availability"], "partial")
        self.assertAlmostEqual(partial["surfaceAreaCoverage"], 0.5)

    def test_winding_and_degenerate_inputs(self):
        a = triangle()
        b = a.copy()
        b.invert()
        reverse = compare(scene(a), scene(b))
        self.assertAlmostEqual(reverse["surface"]["sourceToTarget"]["geometricNormalAngleDegrees"]["mean"], 180)
        c = trimesh.Trimesh(vertices=a.vertices.copy(), faces=[[0, 1, 2], [0, 0, 1]], process=False)
        self.assertEqual(compare(scene(a), scene(c))["target"]["topology"]["degenerate_faces"], 1)
        d = trimesh.Trimesh(vertices=a.vertices.copy(), faces=[[0, 0, 1]], process=False)
        with self.assertRaisesRegex(ValueError, "nondegenerate"):
            compare(scene(a), scene(d))
        b.vertices[0] = [np.nan, 0, 0]
        with self.assertRaisesRegex(ValueError, "nonfinite"):
            compare(scene(a), scene(b))

    def test_world_transforms_and_instances_survive_glb(self):
        mesh = triangle()
        transform = np.diag([-2., 3., 1., 1.])
        transform[:3, 3] = [3, 5, 7]
        placed = trimesh.Scene()
        placed.add_geometry(mesh, node_name="placed", transform=transform)
        placed.add_geometry(mesh, node_name="second", transform=np.eye(4))
        flat = trimesh.util.concatenate(placed.dump())
        loaded = load_scene(placed.export(file_type="glb"), "nodes.glb")
        report = compare(scene(flat), loaded)
        self.assertEqual(report["target"]["faces"], 2)
        self.assertEqual(report["target"]["bounds"], [[0, 0, 0], [3, 8, 7]])
        self.assertLess(report["surface"]["targetToSource"]["distance"]["max"], 1e-12)
        self.assertAlmostEqual(report["surface"]["targetToSource"]["geometricNormalAngleDegrees"]["mean"], 0)

    def test_option_bounds(self):
        for bad in ({"samples": 127}, {"samples": 8193}, {"alignment": "rotate"},
                    {"silhouette_resolution": 31}, {"silhouette_resolution": 257}):
            with self.assertRaises(ValidationError):
                CompareOptions(**bad)


if __name__ == "__main__":
    unittest.main()
