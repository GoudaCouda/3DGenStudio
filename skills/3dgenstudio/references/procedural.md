# Procedural generation in Studio

## Trees

- Select a species with `tree list-presets`. Pass a preset ID to retrieve only that preset and its full TreeSpec. Use a saved spec as the source when reproducing a tree. Apply small changes with `overrides` and choose a new `seed` for a variant.
- Start with `tree preview-skeleton` to check bounds and branch density before building bark and foliage. Use `--fields spec,stats,bounds` for a compact review. Include the polylines and radii when you need the actual skeleton. Set `quality:1` to match generation resolution. Keep the returned spec when moving from preview to generation.
- Pass `projectId` to save into the selected project. Omitting it saves to the global library. Use `save:false` for stats only. When checking a saved result, verify the asset ID and its `metadata.treeSpec`. Use its GLB URL or export the project-linked mesh.
- Select bark and leaf textures from global image asset IDs. Leaf card cut-outs need alpha. Foliage, bark materials, and wind colours are separate from the skeleton preview. Keep the texture IDs with the resolved spec to repeat a textured result. Enable wind colours for a shader that reads them as wind data.

## Buildings

- The Building asset is a graph document in the global library. Discover nodes, ports, properties and modes with `building describe-catalog`. Create a graph from ordered stages and keep the returned document. Use `building add-wing` for another separately roofed volume. Apply a style pack before custom stage edits because applying it rebuilds the pipeline.
- Use `building set-reference` for textures and models. Nodes refer to slot names, and the graph's references map those slots to asset IDs. Each slot accepts multiple entries. A texture is selected per building, and models can be selected per opening using the seed. Verify the referenced library assets.
- Compile after changing the graph. Inspect warnings as well as errors, since a misplaced facade or roof detail can compile without contributing. Check the summary’s storeys, roofs, slot counts and diagnostics against the intended structure. Save the checked document globally, using `--confirm` with the existing asset ID for an overwrite. The GPU-rendered thumbnail is produced in the editor.
