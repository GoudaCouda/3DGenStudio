---
name: 3dgenstudio
description: Use when generating, editing, inspecting, rigging, animating or exporting 3D assets in 3D Gen Studio, running ComfyUI workflows, creating procedural trees, buildings or VFX, managing Studio projects, assets and batch recipes, or starting Studio headlessly.
---

# 3D Gen Studio

Use Studio's CLI to choose a workflow, inspect the actual inputs, execute the authorized operation and verify its result. The command schema is the source of truth for argument names and options.

## Choose the operation

| Goal | Commands and reference |
| --- | --- |
| Local image/mesh generation, background removal or image editing | Discover and run a saved ComfyUI workflow with `workflows list`, `workflows run` and `workflows status`. [Workflows](references/workflows.md) |
| Image or mesh generation/editing through a configured provider, including custom texture or rigging APIs | `images generate`, `images edit`, `mesh generate-tencent`, `mesh generate-tripo`, `mesh generate-hitem`, `mesh generate` for custom generators, `mesh result`, `mesh edit`, `mesh texture`, `mesh rig-api`. [Generation](references/generation.md) |
| Geometry cleanup, UVs, baking, LODs, collision and file export | `mesh inspect`, the relevant typed mesh tool, and `mesh compare` for source-to-version measurement. [Mesh processing](references/mesh-processing.md) |
| Skeletons, skin weights, pose and motion | Choose from the rigging table below. [Animation](references/animation.md) |
| Repeated generations or multi-stage recipes | `batch get`, `batch update`, `batch run`. [Batch](references/batch.md) |
| Procedural trees, buildings and particles | `tree`, `building`, `vfx` command groups. [Procedural generation](references/procedural.md) |
| Import local files into a project or global library | `assets upload` (project), `assets import-library` (global). [Asset operations](references/asset-operations.md) |
| Find, preview, transfer, tag or manage assets | `assets list`, `assets library`, `assets link`, and other `assets` commands. [Asset operations](references/asset-operations.md) |
| Wire graph nodes or organize Kanban cards | `graph` and `cards` commands. [Graph and Kanban](references/graph-cards.md) |
| Project inventories, bundles, settings or system information | `projects`, `settings` and `system stats`. [Project operations](references/project-operations.md) |

### Rigging and animation selection

| Starting point or goal | Command |
| --- | --- |
| Unrigged mesh, automatic AI rigging through Studio's local rigging service | `mesh auto-rig` |
| Unrigged target and a matching rigged source | `mesh transfer-rig` |
| Organic shape needing an explicit skeleton and chain control | `animation analyze-shape` → `animation build-rig` |
| Mechanical or articulated rigid pieces | `mesh describe` → `animation rig-rigid-parts` |
| Existing rig needing inspection, labels, bone edits or weight repair | `animation describe-rig`, `animation inspect-rig`, then the specific edit command |
| Existing clip, custom pose or new motion | `animation preview` with `clip`, `pose` or `spec`; `animation save` to bake new motion |
| Configured custom rigging API | `mesh rig-api` |
| Export a saved rig or motion | `mesh export` (GLB) or `mesh convert-fbx` (FBX) |

## Execute and verify

1. Run Node.js 20 or later from the selected 3DGenStudio checkout with its dependencies installed. Discover commands with `node cli/index.js schema` and inspect one with `node cli/index.js schema <dotted-command-name>`.
2. Local building graph operations and inline `vfx compile` work offline. For a new headless workspace, inspect `backend.start` and pass its explicit absolute `dataRoot` and unused `port`. For an existing workspace, discover Studio with `status` or launch it with `backend start` if closed. Pin the selected origin with `--base-url` for subsequent connected commands. `backend start` and `backend stop` select by `dataRoot`. Omit `--base-url` for both and use the same root when stopping. See the [headless launch reference](../../docs/cli.md#launch-studio-without-the-ui) for runtime dependencies, packaged invocation, service prerequisites and shutdown.
3. For project-scoped operations, use known project and asset IDs when their identity is established. Otherwise resolve the project by name with `projects list` and the exact derivative with `assets list` using `includeChildren:true` and `detail:"full"`. Ask the user to resolve ambiguous target IDs before operating on them. Global library operations may need no project.
4. Pass a JSON object with `--json` or pipe it to `--json -`. Use `--dry-run` for commands with `mutates:true` to validate locally. Run read-only preview commands directly. Use `--confirm` only when the requested destructive action requires it. Save a new mesh version by default.
5. Read stdout as JSON only on exit 0. Verify outputs by their saved IDs, diagnostics and requested graph or card placement. For completed workflow assets, use `resultAssetId` for the exact saved output. Use text measurements to assess requested changes and consult rendered previews or screenshots when those measurements do not establish appearance. Restrict large reads with `--fields` or supported NDJSON.

## Failures and recovery

Read the structured error on stderr. Report the code and attempted operation. For a connection failure before execution, check the selected Studio instance and its startup log if applicable. If a write may have succeeded (`retrySafe:false`), inspect the actual target state before repeating it. Preserve and use workflow `promptId` or provider `recovery` when present. For access denial or cancellation, stop. Use the workflow, generation or batch reference for recovery steps.

See the [CLI reference](../../docs/cli.md) for invocation, connection options and errors.
