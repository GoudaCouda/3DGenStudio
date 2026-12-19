# Local mesh processing in Studio

Select the exact project mesh asset or version before processing. Inspect it with `mesh inspect` and use the returned checks, `fixCommand` and `fixArgs` to choose the changes it needs. Inspect the new version ID after a change to verify the actual result. Save new versions by default so the original stays available for baking and rig transfer.

## Geometry and shading

- Use `mesh repair` for targeted non-manifold cleanup. Keep `preserve_uv` enabled when the current texture mapping matters. Use `mesh auto-retopo` for a topology rebuild. Expect to restore UVs and weights if the rebuild removes them.
- Use `mesh optimize` for simplification. Check `stats.achieved_ratio` and `stats.seam_limited` before reporting that a budget was met. Raise `simplify_error` first. Allowing seam breaking can change normals and UVs.
- To preserve high-poly surface detail on a low-poly version, ensure the target has usable UVs, then pass its ID as `assetId` and the original as `sourceAssetId` to `mesh bake-maps`. Check `stats.coverage` and alignment even when PNGs were saved. Coverage appreciably below 0.95 warrants checking overlap and cage extrusion. The maps are separate assets. Apply them through the editor or the destination engine.

## Parts, rigs and export

- Use `mesh describe` to identify parts from the numbered PNG and part table. Pass the same `by` and `minPart` to `mesh edit-parts`. Parts can be renumbered after an edit. Read `after.parts` before addressing further parts on the new asset.
- Use `mesh move-pivot` for ground or centre placement. A no-op returns no new version. When restoring weights after a topology change, use the unrigged target as `assetId` and the matching rigged mesh as `sourceAssetId` in `mesh transfer-rig`. Check `far_sample_fraction` for mismatched geometry. A value appreciably above 0.05 warrants inspecting the two shapes before using the result.
- Use `mesh auto-rig` for automatic rigging through Studio's local rigging service. For explicit organic skeleton construction, mechanical rigid parts, modifying an existing rig or previewing motion, use the [animation reference](animation.md). A selected custom rigging provider uses `mesh rig-api` from the [generation reference](generation.md).
- For LODs, use a ratio of 1 for the original level and check the achieved counts on reduced levels. Collision hulls are separate assets and can use decomposition for concave shapes. For a direct copy use `mesh export`. For a rigged FBX with animation takes use `mesh convert-fbx`. Export folders belong to the CLI machine. If a folder export fails after Studio has saved outputs, use the returned asset IDs and inspect the folder before retrying.
