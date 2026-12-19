# Rigging and animation in Studio

Select the exact GLB version to work on. Use `animation describe-rig` to read the body axes and chain labels. Use `bones:true` when an edit needs exact names. Check the coloured preview for incorrect facing or chain assignments and correct them with `animation annotate-rig`. Contact chains drive foot-sliding checks. Inspect the rig with `animation inspect-rig` before posing.

## Build or repair a rig

- For automatic AI rigging through Studio's rigging service, use `mesh auto-rig`. Where a matching rigged source exists, use `mesh transfer-rig` with the unrigged target and rigged source as described in [mesh processing](mesh-processing.md). Use the shape or rigid-parts commands below when the skeleton structure itself needs controlling.
- For an organic mesh, run `animation analyze-shape` and use its numbered tips in `animation build-rig`. The mesh-tools service extracts the curve skeleton. For mechanical pieces, use `animation rig-rigid-parts`. If using numbered parts, pass the same part-reading settings used by `mesh describe`. Use the same settings for rigid part binding with `animation rebind-weights`.
- Use a new version for bone edits and weight repairs. Read the rig again after renaming, adding or splitting bones. Compare `deformationBefore`, `deformationAfter` and `weightIssuesAfter` for a rebind. Rebuilding an existing rig with `replace:true` drops its clips from the resulting mesh. Keep the source available if its motion is needed.

## Preview, save and export motion

- Animate with the chain labels from the current rig. A chain target poses the whole chain from its base, `chain.*` distributes the control, and `chain[i]` targets one bone. Controls and offsets use the rig’s body axes. Start with a pose to check direction, then preview a full spec. Use layers for recurring steps or swings and keys for distinct poses. For retargeting, use a clip from `animation list-motion-library` or another project mesh. Check the returned chain mapping before using the motion.
- Run `animation preview` directly without `--dry-run`. Inspect motion checks for sliding, floor penetration, pops and loop seams, and consult its PNG filmstrip when appearance or motion needs visual verification. Save the same spec to the version it was previewed against. `animation list` on the saved version verifies the clip and can retrieve its stored spec. Use `animation publish` for a reusable clip in Studio’s custom library.
- Export the **saved mesh version ID** with `mesh export` for GLB or `mesh convert-fbx` for an engine-specific FBX. Check that the output includes the expected clips. If Studio reports a saved mesh with a rig profile warning, inspect that version before retrying the edit.
