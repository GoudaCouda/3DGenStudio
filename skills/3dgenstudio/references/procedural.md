# Procedural generation in Studio

## Trees

- Select a species with `tree list-presets`. Pass a preset ID to retrieve only that preset and its full TreeSpec. Use a saved spec as the source when reproducing a tree. Apply small changes with `overrides` and choose a new `seed` for a variant.
- Start with `tree preview-skeleton` to check bounds and branch density before building bark and foliage. Use `--fields spec,stats,bounds` for a compact review. Include the polylines and radii when you need the actual skeleton. Set `quality:1` to match generation resolution. Keep the returned spec when moving from preview to generation.
- Pass `projectId` to save into the selected project. Omitting it saves to the global library. Use `save:false` for stats only. When checking a saved result, verify the asset ID and its `metadata.treeSpec`. Use its GLB URL or export the project-linked mesh.
- Select bark and leaf textures from global image asset IDs. Leaf card cut-outs need alpha. Foliage, bark materials, and wind colours are separate from the skeleton preview. Keep the texture IDs with the resolved spec to repeat a textured result. Enable wind colours for a shader that reads them as wind data.
