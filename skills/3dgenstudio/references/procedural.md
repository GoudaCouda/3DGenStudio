# Procedural generation in Studio

## Trees

- Select a species with `tree list-presets`. Pass a preset ID to retrieve only that preset and its full TreeSpec. Use a saved spec as the source when reproducing a tree. Apply small changes with `overrides` and choose a new `seed` for a variant.
- Start with `tree preview-skeleton` to check bounds and branch density before building bark and foliage. Use `--fields spec,stats,bounds` for a compact review. Include the polylines and radii when you need the actual skeleton. Set `quality:1` to match generation resolution. Keep the returned spec when moving from preview to generation.
- Pass `projectId` to save into the selected project. Omitting it saves to the global library. Use `save:false` for stats only. When checking a saved result, verify the asset ID and its `metadata.treeSpec`. Use its GLB URL or export the project-linked mesh.
- Select bark and leaf textures from global image asset IDs. Leaf card cut-outs need alpha. Foliage, bark materials, and wind colours are separate from the skeleton preview. Keep the texture IDs with the resolved spec to repeat a textured result. Enable wind colours for a shader that reads them as wind data.

## Buildings

- The Building asset is a graph document in the global library. Discover nodes with `building describe-catalog` using `{"detail":"summary"}`, then request each required node by `type` for its full properties, ports and modes. Create a graph from ordered stages. Extract the returned `graph` object, preserve it as JSON and wrap it as `{"graph": ...}` for compile, edit and save commands. See the [building example](../../../docs/cli.md#procedural-buildings) for creating, preserving and checking a graph before saving.
- Use `building add-wing` for another separately roofed volume. Apply a style pack before custom stage edits because applying it rebuilds the pipeline.
- Use `building set-reference` for textures and models. Nodes refer to slot names, and the graph's references map those slots to asset IDs. Each slot accepts multiple entries. A texture is selected per building, and models can be selected per opening using the seed. Verify the referenced library assets.
- Compile after changing the graph. Inspect warnings as well as errors, since a misplaced facade or roof detail can compile without contributing. Check the summary’s storeys, roofs, slot counts and diagnostics against the intended structure. Request `includeIr:true` only to inspect actual geometry or opening placement. Save the checked document globally, using `--confirm` with the existing asset ID for an overwrite. Verify the returned ID with `building get`. The GPU-rendered thumbnail is produced in the editor.

## VFX

- Inspect `vfx describe-catalog` for block contexts, property value modes, operator frequencies and engine support. A system runs its ordered spawn, initialize, update and output contexts. For a sub-emitter, give the child an event context referring to the parent system ID before spawn.
- Use `vfx list-sprites` and `vfx install-sprite` for bundled images and meshes. `vfx set-texture` can update both the reference table and the chosen block property. Ensure the block points to the slot key. Texture colour uses sRGB and masks use linear.
- Compile and inspect diagnostics, particle capacity and engine gaps. Render a filmstrip with `vfx render-preview`; compare frames and drawn/clipped counts. The CPU preview draws simplified particles, so verify sprites, meshes and trails in the editor when they matter to the design.
- Save the checked graph with `vfx save-graph`. Export by saved asset ID using `vfx export-bundle` and the desired engine target. Pass a new absolute local folder to retrieve the manifest and dependencies together. Check warnings for missing references and unsupported blocks before importing.
