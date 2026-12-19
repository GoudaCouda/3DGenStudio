# Studio CLI

The CLI provides Studio's project, asset, workflow, generation, mesh, batch, animation, building, tree, VFX and settings operations. It requires Node.js 20 or later and uses Studio's existing HTTP API and local graph compilers. Run commands from the repository root after installing the existing project dependencies. The CLI requires no separate package or build step.

## Launch Studio without the UI

Run the existing local backend in the background with `backend start`. The command waits until Studio answers its health endpoint and returns the origin, PID, data root and startup log path. A running backend for the same workspace is reused, including a backend started by the desktop application. No browser or Electron window opens.

```sh
node cli/index.js backend start --dry-run
node cli/index.js backend start
node cli/index.js --base-url http://127.0.0.1:3001 projects list
node cli/index.js backend stop --confirm
```

Pin the returned origin for subsequent connected commands. The backend requires the repository's runtime dependencies (`npm install`) and uses the local SQLite workspace. `dataRoot` selects the absolute directory that contains `data/`. It defaults to `GENSTUDIO_DATA_ROOT`, an existing checkout or desktop workspace, then the checkout directory. Set an explicit `dataRoot` to choose a different workspace or reuse the desktop data directory when the app is closed. `port` defaults to `PORT` or 3001. A port collision requires a different port. Use the same data root when stopping. `backend start` and `backend stop` are local lifecycle commands that select a workspace by `dataRoot`. Omit `--base-url` on both, even for dry runs. Use the returned origin only for subsequent connected operations.

```sh
node cli/index.js backend start --json '{"dataRoot":"/absolute/workspace","port":3002,"timeoutSeconds":60}'
node cli/index.js --base-url http://127.0.0.1:3002 projects list
node cli/index.js backend stop --json '{"dataRoot":"/absolute/workspace"}' --confirm
```

The headless backend listens on loopback. Stop only affects a backend launched by the CLI, requires `--confirm`, and should be used after active generation and batch work finish. Stop the headless backend before opening the desktop app against that same workspace. Startup and shutdown leave the workspace intact. Logs are written to `logs/headless-backend.log` under the selected root. An interrupted startup can leave `data/headless-start.lock`; verify the recorded launcher PID and `data/runtime.json` before clearing a stale lock.

If `BACKEND_START_FAILED` reports `ERR_MODULE_NOT_FOUND` in the startup log, install the checkout's runtime dependencies before retrying. A successful startup dry run validates the input and does not check dependency availability.

If startup succeeds but a subsequent command returns `UNREACHABLE`, check the reported PID, log and pinned origin. Isolated shell runners may terminate background processes when an invocation ends or isolate loopback connections. Run the backend and its client commands in the same execution environment. If the runner cleans up background processes on exit, group startup, the work and shutdown in one invocation or use a persistent terminal.

ComfyUI and optional Python mesh, rigging and motion services use their existing Studio settings and must be running at their configured URLs when a command needs them. Headless launch starts the Node backend; Electron's service provisioning and on-demand service launcher remain separate. Use the existing configured service or its documented platform launcher.

Desktop builds include the CLI under `resources/app/cli/` (macOS uses `Contents/Resources/app/cli/`). Use the bundled Electron executable in Node mode to match its SQLite native module. For Windows PowerShell, replace the installation path if necessary.

```powershell
$studio = "$env:LOCALAPPDATA\Programs\3D Gen Studio"
$previous = $env:ELECTRON_RUN_AS_NODE
try {
  $env:ELECTRON_RUN_AS_NODE = '1'
  & "$studio\3D Gen Studio.exe" "$studio\resources\app\cli\index.js" backend start | Out-String
} finally {
  $env:ELECTRON_RUN_AS_NODE = $previous
}
```

## List and summarize projects

```sh
node cli/index.js status
node cli/index.js --base-url http://127.0.0.1:3001 projects list
node cli/index.js schema projects.summary
```

The status result contains the resolved `origin`, `mode` and `version`. Replace the sample URL with the returned origin for each subsequent operation. Project names can repeat. Select the numeric ID of the intended project from the returned list before reading its assets.

Pass the selected ID as a JSON object. Replace `123` with the actual ID.

```powershell
'{"id":123}' | node cli/index.js --base-url http://127.0.0.1:3001 projects summary --json -
```

```sh
printf '%s\n' '{"id":123}' | node cli/index.js --base-url http://127.0.0.1:3001 projects summary --json -
```

On shells that preserve JSON quoting, `--json '{"id":123}'` accepts the same object inline. `--json -` reads stdin until EOF. Input is limited to 1 MiB. Omitted input is equivalent to an empty object. Unknown input properties and invalid IDs are rejected before connecting.

## Discover commands and schemas

```sh
node cli/index.js --help
node cli/index.js schema
node cli/index.js schema assets.list
```

Help and schema commands work with Studio closed. The schema catalog (`schema` without arguments) returns a version and command names. A command schema returns the version, dotted command name, input JSON Schema, supported output fields and formats, and whether the command mutates state. Inspect the relevant dotted command schema before constructing a request.

| Command | JSON input | Result |
| --- | --- | --- |
| `status` | `{}` | `{origin, mode, version}` |
| `projects list` | `{}` | Project IDs and names |
| `projects get` | `{"id":123}` | One project ID and name |
| `projects create` | `{"name":"Props","preset":"graph"}` | Created project |
| `projects update` | `{"projectId":123,"status":"active"}` | Updated project |
| `projects delete --confirm` | `{"projectId":123,"deleteAssets":false}` | Deletion result |
| `projects export` | `{"projectId":123,"folder":"/absolute/destination"}` | Bundle folder and counts |
| `projects import` | `{"folder":"/absolute/bundle"}` | Imported project |
| `settings get` | `{}` | Redacted settings |
| `settings update` | `{"settings":{"apis":{"comfyui":{"url":"http://127.0.0.1","port":"8188"}}}}` | Merged, redacted settings |
| `system stats` | `{}` | CPU, RAM and GPU statistics |
| `projects summary` | `{"id":123}` | Project identity and unique linked asset ID/type pairs |
| `assets list` | `{"projectId":123,"includeChildren":true}` | Scoped asset ID/type pairs, in server row order |
| `assets library` | `{}` | Separate shared library inventory |

Project and asset IDs are positive safe integers. By default, `assets list` returns compact ID/type rows for top-level assets. Set `includeChildren:true` to request linked edits and versions as additional rows, including linked children whose parents are outside the project. Set `detail:"full"` for full records with nested edits/versions and URLs. `projects summary` automatically includes linked derivatives and counts each linked ID once. The shared library groups entries into `images`, `meshes`, `brushes`, `trees`, `vfx` and `buildings`. Its string display ID and numeric `assetId` identify an item, and its name may be present.

## Project and settings changes

The default project list and get outputs remain compact. Use JSON input
`{"detail":"full"}` with `projects list` or `{"id":123,"detail":"full"}` with
`projects get` to read the original records, including preset and status.
The project mutation commands use `projectId` rather than `id`. Creation
accepts the presets `graph` (default), `kanban`, `batch` and `workspace`.
Update accepts a partial object containing name, description or status.

Before changes, use the command schema and `--dry-run` to validate the
payload offline. The result describes the intended side effect and marks
backend checks as unverified. A dry run makes no requests or file writes.
Use `--dry-run` only for commands whose schema has `mutates:true`. Run
read-only commands, including `animation preview`, `tree preview-skeleton`
and `vfx render-preview`, directly. Use `--confirm` only for the specific
destructive action that requires it, such as deletion, restart, replacement
or overwriting a saved graph. Creating a new VFX asset needs no confirmation.

```powershell
'{"name":"Props","preset":"graph"}' | node cli/index.js projects create --json - --dry-run
'{"projectId":123}' | node cli/index.js projects delete --json - --dry-run
```

Permanent deletion requires `--confirm` on execution. `deleteAssets` defaults
to false. Export and import require an absolute folder path on the Studio
host without traversal components or control characters. Export writes a
bundle beneath the destination folder and returns its path. Import expects
a bundle folder containing exactly one .3dgp manifest. Both accept an
optional name override. Use a host-appropriate Windows or POSIX path. A double-leading slash is
interpreted as a Windows UNC path and requires both a server and share.
Device namespaces are refused.

Settings reads and update results redact credential values. Updates deep-merge
the supplied settings object and refuse credential-looking keys at any depth.
Set credentials in Studio's Settings dialog. For an external ComfyUI service,
set its base URL and port separately under `settings.apis.comfyui` as shown
above, then verify the merged settings before running a workflow. New broad object operations
emit JSON without field selection. A mutation failure should be investigated
before deciding whether another request is needed.

## Find, inspect and manage assets

Read the offline schemas with `node cli/index.js schema assets.<command>`. Use the
selected project ID and the numeric asset ID returned by Studio. An edit or
version has its own ID. Library entries have a string display `id` and a numeric
`assetId`. Pass the numeric ID for linking, tagging and other ID-based operations.

| Command | Example JSON input | Purpose |
| --- | --- | --- |
| `assets list` | `{"projectId":123,"includeChildren":true,"detail":"full"}` | Full records, nested edits/versions and URLs |
| `assets library` | `{"type":"image","search":"sprite","limit":25,"offset":0}` | Search a library bucket by case-insensitive name substring |
| `assets tags` | `{"assetId":456}` | Read one asset's tags, or omit ID for vocabulary counts |
| `assets tag` | `{"assetId":456,"add":["sprite"],"remove":["draft"]}` | Update the selected asset's tags |
| `assets find-by-tags` | `{"tags":["sprite","ready"],"projectId":123}` | Search by tags and optional project/type |
| `assets upload` | `{"projectId":123,"filePath":"/absolute/sprite.png"}` | Upload a local image or mesh to the project |
| `assets link` | `{"projectId":123,"assetId":456}` | Link the existing record to the project |
| `assets unlink` | `{"projectId":123,"assetId":456,"cascadeChildren":false}` | Remove a project's link and associated card/node references |
| `assets view` | `{"projectId":123,"assetId":456,"maxWidth":512,"alpha":"checker"}` | Save a local image preview |
| `assets download` | `{"projectId":123,"assetId":456,"folder":"/absolute/output"}` | Export the original file to the Studio host |
| `assets import-library` | `{"filePaths":["/absolute/sprite.png"]}` | Import files into the global library |
| `assets rename-library` | `{"kind":"edit","filePath":"images/edits/sprite.png","name":"Sprite"}` | Rename a library entry |
| `assets delete` | `{"assetId":456}` | Permanently delete the asset |
| `assets delete-library` | `{"kind":"version","filePath":"meshes/versions/mesh.glb"}` | Permanently delete the stored library entry |

Replace all sample IDs and paths with values from the selected Studio instance
or actual filesystem. Use the existing compact inventory for ID/type pairs.
For full records, leave off `--fields` and use JSON output to retain nested
details such as child IDs and URLs. The unfiltered compact library returns six
arrays. With `detail:"full"` or any filter, each selected library bucket includes
`assets`, `total`, `offset`, `returned` and a `more` hint where applicable.
Paging is per bucket (default 25, maximum 200). Increase the offset by the
returned count until it reaches the matching total. The backend supplies the
whole library and the CLI filters/paginates the response locally. Inspect `projectIds`
for project links in the full record. The singular `projectId` may be null. If
the links are unclear, verify against full inventories of the relevant projects.

For tags, read the vocabulary before creating labels and use the exact child's
ID when tagging a derivative. Tags are normalized by the server (trimmed,
whitespace-collapsed, lower-cased, up to 48 characters and 50 tags per asset).
Punctuation is retained. `add` and `remove` preserve the remaining tags. Removal
wins when both mention the same tag. `tags` replaces the entire set (an empty
array clears it) and cannot be combined with patching. The tag search defaults
to all tags, supports `matchAll:false` for any tag, and returns newest-first
hits with projects, tags and URLs.

Link prefers an existing numeric asset ID; the alternative `filename` identifies
a stored library file. Set `cascadeChildren:true` to link descendants too.
Unlink cascades by default. To import a local file into a project, use `assets upload`.
To import local files into the shared library, use `assets import-library`. It infers types unless
`assetType` is supplied (brushes must be PNG). Local uploads and imports read
absolute paths accessible to the CLI. Download writes the full original file on
the Studio host and returns the destination, written names and number of bytes.
Use an absolute destination folder and an optional single basename `fileName`.

Stored library identifiers such as `filename` and edit/version `filePath` are
storage-relative values from full library results. Preserve the returned value
exactly. Root rename/delete uses `kind:"asset"`, `type` and `filename`.
Edit rename/delete uses `kind:"edit"` and `filePath`. Version deletion uses
`kind:"version"` and `filePath`. Rename changes the display name only. Mesh
versions cannot be renamed.

View resolves the selected project asset, including its exact edit/version, and
returns a unique local temporary `path`, `mimeType` and text `description`.
Open the returned image to inspect it. Mesh previews use an available thumbnail.
Large supported PNGs are resized automatically. Specify `maxWidth` (32–2048)
to request a preview size. Resized transparent PNGs with sufficient clear pixels
show a grey checkerboard by default. The description supplies original alpha
percentages (clear, soft, solid). `alpha:"off"` leaves transparency uncomposited
when resizing. The checkerboard is a preview backdrop. Use download for original
bytes or when previewing fails. MCP callers receive image content directly via
`view_asset`.

Use `--dry-run` on mutations, including `assets view` and `assets download`, before execution.
A dry run performs local validation without making requests or writing files.
Permanent deletion requires `--confirm`. Library deletion defaults to
`force:false`. If linked entries block deletion, obtaining explicit approval
for their forced unlink and permanent removal is required before using
`force:true` with `--confirm`. Review the exact affected entry and project
links before confirming.

## Graph and Kanban

Run `node cli/index.js schema graph.connect-nodes` or `node cli/index.js schema cards.move` for exact inputs. The `graph` group reads the graph, creates, updates, moves and deletes nodes, and connects or disconnects edges. The `cards` group lists, creates, moves and deletes Kanban cards, and lists, creates, updates and deletes card attributes. Graph and card reads require a project ID. Card commands preserve numeric IDs and string keys returned by Studio. Node, card and attribute deletions require `--confirm`. See the [graph and Kanban reference](../skills/3dgenstudio/references/graph-cards.md) for selection and wiring guidance.

`assets link` establishes project membership only. `cards create` creates an empty Kanban card, and `graph update-node` edits a Graph page node. There is currently no general command to attach an existing asset to an existing Kanban card. Read `cards list-attributes` with `projectId` to list the project's attribute definitions.

## ComfyUI workflows

The `workflows` group lists saved workflows, inspects API-format graphs or Studio bundles, imports and updates saved workflows, and runs or checks a job. ComfyUI must be running for execution. Use `workflows list` with `{"workflowId":9}` to retrieve the inputs and outputs for the selected workflow. Default list output is compact. Use `detail:"inputs"` when changing which inputs or outputs an imported workflow exposes.

```sh
node cli/index.js schema workflows.run
printf '%s\n' '{"workflowId":9,"projectId":12,"inputs":{"6.image":8},"timeoutSeconds":30}' | node cli/index.js workflows run --json -
```

Replace the example IDs and parameter key with values from Studio. File-valued parameters accept the numeric asset ID, including the exact edit or version, or a CLI-local absolute file path in `fileInputs`. Explicit inputs override graph wiring. You can omit file bindings already supplied by the target node's incoming connections. Connect those nodes before running. In a graph project use `nodeId` to place outputs. In Kanban use the selected card's `cardId`.

Use `--dry-run` for local validation without queueing. Import validates and parses the supplied local file or inline graph before discovery, including during a dry run. Saved workflow compatibility, server-side file access and service availability are checked during execution. Inspection and import accept one source, either `workflowJson` or an absolute local `.json` or `.3dgw` file. Import uses the selected outputs or the bundle's configuration.

If the wait expires, the run returns `status:"running"` and a `promptId`. A lost queue response or progress stream can also carry a `promptId` in the error object on stderr. Query `workflows status` with `{"promptId":"<returned-id>"}` on the same Studio origin. Supply the original `tags` if they still need applying. A missing or expired server snapshot returns `unknown`. Check project assets and graph placement before requeueing. A status call can fetch results and apply tags but does not replay graph placement. The server's saved asset links and parent relationships can still be inspected. If generation completed but placement could not be confirmed, the run returns its assets with a warning.

For persisted outputs from `workflows run` and `workflows status`, use each entry's `resultAssetId` to select the exact newly saved asset for follow-up input, view, download or tagging. The original response fields are also retained. On a derivative, `id` identifies the new edit/version, while `assetId` may identify the parent (`parentId`). Verify the result in `assets list` with `includeChildren:true` and `detail:"full"`.

## Provider generation and editing

Use `images generate` or `images edit` with a provider ID from `settings get`. For a source image or mesh, use its numeric asset ID (including the exact edit or version ID). Studio also accepts `asset:<id>` and `edit:<stored-file-path>` references. Use `nodeId` for graph placement on image actions and the built-in mesh providers. Use `cardId` in Kanban. Image edit tags apply to the saved edits.

The built-in mesh providers have typed commands `mesh generate-tencent`, `mesh generate-tripo` and `mesh generate-hitem`. Inspect each command's `options` and defaults with `schema`. Tencent and Tripo take either a prompt or a source image. Hitem3D takes a source image. Use `mesh generate` for a configured custom mesh generation API or the legacy provider option object. Mesh editing, texturing and rigging APIs use `mesh edit`, `mesh texture` and `mesh rig-api` with the corresponding configured custom provider.

```sh
node cli/index.js schema mesh.generate-tripo
printf '%s\n' '{"projectId":12,"name":"Stone well","imageSource":8,"submitOnly":true}' | node cli/index.js mesh generate-tripo --json - --dry-run
```

Provider runs can consume credits. Dry runs validate locally. Studio checks providers and credentials during execution. Use the [workflow commands](#comfyui-workflows) for locally configured ComfyUI operations.

A built-in mesh generation that reaches its wait limit or uses `submitOnly:true` returns `status:"running"` and a `recovery` object. Pass that exact object to `mesh result --json -` on the same Studio origin. It includes the job IDs and any placement or tagging inputs needed to save the result. Failed result requests can also carry `recovery` on stderr. Poll sequentially. Studio saves the mesh when the result call sees completion, and repeating a completed result request can create duplicate assets. Check the project after an ambiguous response. If generation failed before any job ID was returned, inspect the card or provider dashboard for an accepted job before submitting again.

## Local mesh tools

Start with `mesh inspect` for mesh-readiness checks, or `mesh describe` for numbered parts and a PNG preview. Inspection includes a `fixCommand` and `fixArgs` where Studio has a corresponding tool. For part edits, pass the same `by` and `minPart` values used to describe the mesh. Read the returned part IDs again after each edit.

When preserving an original mesh during refinement, run the read-only `mesh compare` with the exact target version as `assetId` and the original as `sourceAssetId` in the same project. Inspect the schema for the `options` fields `samples`, `alignment` (`world` or `center`) and `silhouette_resolution`. World alignment preserves positional differences. Center alignment translates the bounding-box centers into alignment. Both modes preserve orientation and scale.

```sh
node cli/index.js schema mesh.compare
printf '%s\n' '{"projectId":12,"assetId":9,"sourceAssetId":8,"options":{"alignment":"center"}}' | node cli/index.js mesh compare --json -
```

Use sampled bidirectional surface distances, geometric normal angular deviation, UV correspondence where available, and orthographic silhouette overlap to assess shape preservation. Read the reported alignment, sampling and limitations with the measurements. Use `mesh inspect` on the target for readiness checks. These geometric estimates cannot establish semantic fidelity or texture appearance. Use the PNG from `mesh describe` for numbered geometry, `assets view` for an available saved mesh thumbnail, or a rendered viewport screenshot when visual evidence is needed.

```sh
node cli/index.js schema mesh.optimize
printf '%s\n' '{"projectId":12,"assetId":8,"options":{"simplify_ratio":0.5}}' | node cli/index.js mesh optimize --json - --dry-run
```

Use the typed `mesh` commands for UV unwrap, retopology, repair, optimization, pivot moves, auto-rigging, rig transfer, LODs, collision hulls, texture baking and FBX conversion. Use `mesh run-tool` for the legacy free-form operation options. Mesh-changing commands default to saving a new version. Replacing the selected asset file requires both `"saveMode":"replace"` in JSON and `--confirm` on the command line. Dry runs validate the request locally. Studio verifies asset access and service availability during execution.

`mesh generate-lods` saves reduced levels as mesh versions. A ratio of 1 exports the original bytes and skips creating a version. `mesh generate-collision` saves a separate mesh asset, and `mesh bake-maps` saves separate project images. These three commands accept `save:false` and an optional `targetFolder`. `mesh export` copies the source file into `folder`, and `mesh convert-fbx` writes the converted file into `targetFolder`.

Mesh exports write to the CLI machine and protect existing files. A multi-file export can write earlier files before it encounters an error. If project outputs were already saved, the CLI returns those assets with a warning for the failed folder export. Inspect the project and folder before retrying. The `preview.path` from mesh parts commands points to a local temporary PNG.

Optimization, LODs, pivot moves and rig transfer run in Studio’s backend. The Python mesh-tools service handles inspection, comparison, UVs, retopology, repair, bake, collision and FBX conversion. Auto-rigging uses the separate rigging service. See the [mesh-processing reference](../skills/3dgenstudio/references/mesh-processing.md) for operation order and result checks.

## Batch projects

Use `batch get` to inspect a Batch project’s recipe and saved results. Set `includeResults:false` to read only the recipe. Variables declare what can vary, groups supply row values, and stages run one action per row. Stage sources are `manual`, `variable:<name>`, or `stage:<position>`. Use saved workflows that output an image or mesh, or Studio’s built-in batch mesh actions. The schema lists the supported actions.

`batch update` replaces each supplied recipe section and keeps omitted sections. Within an existing compatible stage, inputs and bindings are merged. Use `batch add-groups`, `batch update-group`, and `batch remove-groups` to edit rows without resending the other rows. A row update merges values. A null or empty string clears the value so the stage’s manual fallback applies. Use asset IDs for image or mesh variables. Studio links those assets to the project.

```sh
node cli/index.js schema batch.run
printf '%s\n' '{"projectId":12,"groups":[2],"stages":[3],"mode":"restart"}' | node cli/index.js batch run --json - --dry-run
```

`batch run` defaults to `continue`, reusing completed cells as inputs to downstream stages. Changing row inputs and then continuing keeps existing completed outputs. A restart requires `--confirm`. Supply group and stage names or 1-based positions to limit a restart. A filtered restart keeps the existing grid and regenerates the selected cells. A full restart starts a new grid and retains older project assets. Check downstream dependencies if changed outputs should be propagated. The returned cell statuses and `assetId` values verify which outputs were kept or regenerated. Inspect the exact saved results with `mesh inspect` or export when a cell does not report achieved triangle counts or other operation metrics.

Use one runner per project at a time. The CLI checks for an active Batch page run and in-flight batch cards before starting or editing. These checks do not reserve the project across simultaneous clients. `maxSeconds` limits when the CLI starts additional cells. A built-in action in flight can finish beyond that budget. For a timed-out or uncertain ComfyUI cell, check the returned `promptId` with `workflows status`, then inspect the saved results before resuming. When the cell has no linked result, the CLI can recover a saved output with that cell’s metadata and attempt to link it on continue. A missing progress snapshot is inconclusive.

## Animation and rigging

Use `animation describe-rig` to read a GLB’s body plan, facing, chains and clips. Set `bones:true` for exact bone names. Use `animation inspect-rig` for deformation and weight checks. Its issues include `fixCommand` and `fixArgs` where Studio identifies a fix. Correct facing or chain labels with `animation annotate-rig`. Profile updates merge by default. Replacing or clearing a profile requires `replace:true` and `--confirm`.

Use `animation analyze-shape` and `animation build-rig` for an organic shape. Shape-skeleton extraction needs the mesh-tools service. For mechanical pieces, use `animation rig-rigid-parts` with islands or part numbers from `mesh describe`. Its Smart Segmentation mode also uses the mesh-tools service. `animation rename-bones`, `animation add-bone`, `animation split-bone` and `animation rebind-weights` edit existing skins. These commands default to a new version. Replacing the selected file requires `saveMode:"replace"` and `--confirm`.

```sh
node cli/index.js schema animation.preview
printf '%s\n' '{"projectId":12,"assetId":8,"clip":"Idle","frames":4}' | node cli/index.js animation preview --json -
```

`animation preview` accepts exactly one of `pose`, `spec`, or a stored `clip`. Run preview directly without `--dry-run`. Check the returned motion diagnostics before saving and consult the local PNG in `preview.path` for timing or appearance the diagnostics do not establish. `animation save` bakes a spec into the GLB and preserves other clips. It replaces a clip with the same name in the output version. `animation list` with a clip `name` returns its saved spec when available. `animation list-motion-library` lists retargeting sources, `animation publish` copies a clip into Studio’s custom library, and `animation delete` removes one clip with `--confirm`.

To export, choose the saved version ID. Use `mesh export` for the GLB with its embedded clips or `mesh convert-fbx` for Blender conversion with animation takes. Both write to the CLI machine and protect existing files.

## Procedural trees

Use `tree list-presets` to discover species and their complete TreeSpecs. Pass `{"preset":"oak"}` to select one. The tree commands use Studio’s Python mesh-tools service.

```sh
printf '%s\n' '{"preset":"oak","seed":208}' | node cli/index.js tree preview-skeleton --json - --fields spec,stats,bounds
printf '%s\n' '{"preset":"oak","seed":208,"save":false}' | node cli/index.js tree generate --json -
```

`tree preview-skeleton` returns branch polylines, radii, bounds, and the resolved spec. Default quality is 0.2 for fast iteration. Use `quality:1` when you need the generation-resolution skeleton. Pass the returned `spec` into generation to reuse the exact shape settings. A full spec takes precedence over the preset. Explicit `seed` and sparse `overrides` change the supplied base, with the explicit seed taking precedence over a seed in the spec. Use the command schema for supported sparse `overrides` keys, such as `{"crown":{"radius_ratio":0.4}}`. For other TreeSpec fields, edit the complete spec returned by the selected preset or preview and pass it as `spec`.

`tree generate` saves a GLB to the selected project or to the global library when `projectId` is omitted. Use `save:false` for resolved settings and mesh statistics without creating an asset. The saved asset includes the TreeSpec in `metadata.treeSpec`, and `savedAsset.url` serves the GLB. Use `mesh export` to copy a project-linked tree to a local folder.

Texture inputs take numeric image asset IDs from the global library. Supply alpha cut-outs in `leafImageAssetIds` or a prebuilt `leafAtlasAssetId`. Leaf cut-outs take precedence if both are supplied. Keep the texture references with your generation inputs when reproducing a textured result.

## Procedural buildings

Read the node catalog with `building describe-catalog`. Use `detail:"summary"` for discovery or `type:"mass"` for a single node’s full definition. Graph creation, compilation, wings, styles and reference edits work offline. List and get saved Building assets through the global library.

For example, this PowerShell sequence builds a two-storey workshop with openings and a gable roof, saves the graph document locally and compiles the same graph. It works with Studio closed.

```powershell
$design = '{"name":"Workshop","seed":0,"shape":{"outer":[[-4,-3],[4,-3],[4,3],[-4,3]]},"stages":[{"type":"mass","props":{"levelCount":2}},{"type":"facade","props":{"placeDoor":true}},{"type":"roof","modes":{"kind":"gable"}}]}'
$created = $design | node cli/index.js building create-graph --json - | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or -not $created.ok) { throw 'Graph creation failed' }
$created.graph | ConvertTo-Json -Depth 100 | Set-Content -Encoding utf8 workshop.json
$graph = Get-Content -Raw workshop.json | ConvertFrom-Json
$payload = @{ graph = $graph } | ConvertTo-Json -Depth 100 -Compress
$payload | node cli/index.js building compile --json -
```

Use the returned `graph` as input for subsequent edits. Add a separately roofed volume with `building add-wing`. Applying a style pack rebuilds the stages between the footprint and output. Use `building set-reference` to append a library image or mesh to a slot, or set `replace:true` to replace that slot’s list. Node properties refer to slot names and the graph stores the asset IDs in its reference table.

Run `building compile` and inspect the diagnostics before saving. `summary.stats.roofHeight` is the height of the tallest roof. Use `includeIr:true` and inspect the roof face coordinates or opening transforms when verifying precise elevations or opening placements. `building save` creates a global Building document with its reference digest. Pass `assetId` and `--confirm` to overwrite a Building. A graph that fails compilation requires an explicit `allowIncomplete:true` to save. New building thumbnails are rendered by the editor when opened and saved there.

After reviewing the compilation, reuse `$payload` with the selected Studio origin in `$origin`. Validate and save with `node cli/index.js --base-url $origin building save --json - --dry-run` and then `node cli/index.js --base-url $origin building save --json -`, piping `$payload` into each command. Verify the returned `assetId` with `building get`.

## Procedural VFX

Use `vfx describe-catalog` to discover block, operator and context definitions, including value modes and engine support. Narrow by `context`, `search`, `include` and `detail`. Read the [VFX graph document schema](VFX_GRAPH_SCHEMA.md) before authoring a graph. Block properties in curve mode use `{"mode":"curve","v":1,"curve":{"keys":[{"t":0,"v":1},{"t":1,"v":0}]}}`. Read a saved document with `vfx get-graph`. The compiler runs offline for inline graphs and accepts a saved `assetId` when connected to Studio. Review the normalized signature and diagnostics to check that authored properties compiled as intended.

`vfx list-sprites` lists bundled sprites and meshes. Install a file with `vfx install-sprite` to get its library asset ID. Repeated installs reuse the existing asset. Use `vfx set-texture` with a graph, slot and asset ID to change the reference table. Supply `blockId` and optionally `prop` to connect the block property to that slot in the same edit.

`vfx render-preview` requires a running Studio backend even with an inline graph. It is read-only and accepts either a graph or a saved asset ID. Pass `filmstrip:true` to render several moments into one PNG. The response includes local paths in `previews`, the frame times, alive/drawn/clipped counts and diagnostics. This is Studio's CPU preview with simplified particles, so texture appearance, trail rendering and mesh particles need the editor viewport for verification.

Use `vfx compile` before `vfx save-graph`. The latter stores the document and its reference digest in the global library. A compilation error requires `allowIncomplete:true` to save the incomplete effect. Overwriting a saved effect requires its `assetId` and `--confirm`. The editor produces the thumbnail when it opens and saves the effect.

```sh
node cli/index.js schema vfx.export-bundle
printf '%s\n' '{"assetId":42,"engineTarget":"unity"}' | node cli/index.js vfx export-bundle --json -
```

`vfx export-bundle` returns the engine export plan by default, including files, references, warnings and compatibility gaps. Use `includeManifest:true` for the full manifest. To create the importable folder, pass a new absolute `folder` on the CLI machine. The CLI downloads the files from the selected Studio origin and writes the existing export manifest last. Existing folders are protected. If a download fails, inspect the partial folder before choosing a new output path.

## Control output size

```sh
node cli/index.js --base-url http://127.0.0.1:3001 projects list --fields id,name --output ndjson
```

Successful operations emit JSON on stdout. `--fields` selects documented top-level object keys or fields of each row in a flat list. Mutation responses preserve status, prompt IDs, recovery and warning fields when present. For the library, it selects collection names. `--output ndjson` emits one compact JSON line per row for `projects list` and `assets list`. Empty NDJSON lists emit zero lines with exit 0. The server currently returns whole collections, so NDJSON formats those returned rows locally.

## Connection discovery

Discovery checks targets in the following order.

1. `--base-url`, for example `http://127.0.0.1:3001`.
2. The `GENSTUDIO_URL` environment variable.
3. The `PORT` environment variable, using loopback.
4. `data/runtime.json` under each directory below, in order.
   - `GENSTUDIO_DATA_ROOT`, when set.
   - The current working directory.
   - The platform app data directory for Studio (`%APPDATA%/3DGenStudio` on Windows, `~/Library/Application Support/3DGenStudio` on macOS or `$XDG_CONFIG_HOME/3DGenStudio` on Linux, with `~/.config` as the Linux default).
5. `http://127.0.0.1:3001`.

The first three explicit targets are authoritative. Runtime files supply valid loopback ports, and discovery skips missing, invalid or stale files. Access denial and cancellation stop discovery. Read requests have a five-second timeout. Shared mutation requests have a sixty-second timeout, with up to five minutes per provider action request and ten minutes per local mesh, rigging, or tree generation request, including processing streams. A provider polling budget controls when the CLI stops starting new result requests. An in-flight request can still finish beyond that budget. The CLI supports local unauthenticated Studio instances.

## Errors and exit status

Failure emits a JSON object on stderr with `code`, `operation`, `message` and HTTP `status` when available. Schema validation failures can include `issues` with input field paths and validation codes, including the offending key names for unrecognized object properties.

| Exit | Interpretation |
| --- | --- |
| 0 | Success, including an empty result |
| 1 | Non-retryable failure, such as invalid input, access denial, missing resource, cancellation or another non-retryable HTTP status |
| 2 | Potentially recoverable failure, such as timeout, unreachable Studio, invalid response, HTTP 408, 429, 5xx or internal failure |

For connection failures before execution, verify the intended Studio instance. A potentially recoverable failure after a mutating command starts has `retrySafe:false`. Check project, asset or local output state and use any supplied `promptId` or `recovery` object before repeating the command. For `ACCESS_DENIED` or `ABORTED`, stop. Other failures should be investigated using the structured error. A successful empty inventory is distinct from a failed command.

### Existing backend limitations

- Completed provider result polls can save duplicate assets. Use one poller, stop after completion and inspect saved assets before recovering an uncertain result.
- Batch busy checks cannot reserve a project across separate CLI processes. Use one batch runner per project and await completion before editing the recipe.
- External mutation events are published by the in-process MCP and agent hosts. Standalone CLI changes use the REST API, so an open Studio page may require a refresh to reflect them.

The `status`, `projects list` and selected project summary examples also serve as a smoke test with a running Studio instance.
