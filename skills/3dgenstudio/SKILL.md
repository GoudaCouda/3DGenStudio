---
name: 3dgenstudio
description: Use when working with 3D Gen Studio projects, assets, graph nodes, Kanban cards, batch recipes, saved ComfyUI workflows, AI generation, job recovery, mesh processing, rigging, animation, procedural trees, buildings, VFX, or Studio settings.
---

# Studio projects and assets

1. Locate the user's selected 3DGenStudio checkout and run Node.js 20 or later from its repository root. If the checkout is ambiguous, ask which one to use. See the [CLI reference](../../docs/cli.md) for syntax, connection options and errors.
2. Run `node cli/index.js status` to discover Studio. Use `--base-url <origin>` if the user specifies a target. Pin subsequent Studio operations to the resolved origin with `--base-url`.
3. Inspect the relevant command with `node cli/index.js schema <dotted-command-name>`. Use its input schema and supported output formats. Help and schema work offline.
4. For project-scoped work, run `node cli/index.js --base-url <origin> projects list`. If the list is empty, report that and stop the project-scoped task. Select the matching numeric project ID. When multiple projects match, present their names and IDs and wait for the user's selection before any project-specific reads.
5. For project inventories, use `projects summary` with `--json` and an object containing the selected `id`, or pipe the object to `--json -`. The summary includes the project identity and unique asset ID/type pairs for linked edits and versions. Preserve linked children with parents outside the project. Query `assets library` separately when requested.
6. For compact inventories, use `--fields` to limit output to needed fields, retaining project identity and asset IDs for verification. Use NDJSON for supported large flat lists. Verify the selected ID and count distinct asset IDs by type. Check that the sum equals the number of unique IDs. Report the project name, ID, compact counts and requested asset IDs.

## If a connection or read fails

Check exit status and parse stdout only for successful operations. On failure, report the structured error code and operation from stderr and the attempted target when known. For `UNREACHABLE` or `TIMEOUT`, ask the user to start or check Studio and verify the specified target before retrying. For access denial or cancellation, stop. Consult the CLI reference for other errors. Report failed or incomplete inventory as such.


## Project and settings operations

For full project records, project creation and updates, bundle import and export,
deletion, settings and system stats, follow the [project operations reference](references/project-operations.md).

## Asset operations

For library search and paging, exact edit/version selection, tags, previews,
file transfer and safe linking or deletion, follow the
[asset operations reference](references/asset-operations.md).

For wiring graph nodes, moving Kanban cards or targeting generation results, see the
[graph and Kanban reference](references/graph-cards.md).

For saved ComfyUI runs, input bindings or recovery by prompt ID, read the
[workflow reference](references/workflows.md).

For external image or mesh providers and recovery by provider job ID, read the
[generation reference](references/generation.md).

For inspecting, finishing, rigging or exporting a local mesh, read the
[mesh-processing reference](references/mesh-processing.md).

For group and stage recipes or batch resume and restart, read the
[batch reference](references/batch.md).

For rig analysis and edits, pose or clip previews, retargeting, or exports of animated meshes, read the
[animation reference](references/animation.md).

For procedural trees, building graphs and VFX effects, use the
[procedural generation reference](references/procedural.md).
