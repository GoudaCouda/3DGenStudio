# Studio CLI

The CLI provides project and settings operations, system statistics and asset inventory for a running 3D Gen Studio backend. It requires Node.js 20 or later and uses Studio's existing HTTP API. Run commands from the repository root. No additional dependencies or build step are needed.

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

Help and schema commands work with Studio closed. The schema catalog returns a version and command names. A command schema returns the version, dotted command name, input JSON Schema, supported output fields and formats, and whether the command mutates state. Inspect the relevant schema before constructing a request.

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
| `settings update` | `{"settings":{"comfyui":{"url":"http://127.0.0.1:8188"}}}` | Merged, redacted settings |
| `system stats` | `{}` | CPU, RAM and GPU statistics |
| `projects summary` | `{"id":123}` | Project identity and unique linked asset ID/type pairs |
| `assets list` | `{"projectId":123,"includeChildren":true}` | Scoped asset ID/type pairs, in server row order |
| `assets library` | `{}` | Separate shared library inventory |

Project and asset IDs are positive safe integers. The optional boolean `includeChildren` requests linked edits and versions as additional rows. The summary requests them automatically and counts each linked ID once. The shared library groups entries into `images`, `meshes`, `brushes`, `trees`, `vfx` and `buildings`. Its string display ID and numeric `assetId` identify an item, and its name may be present.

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
Set credentials in Studio's Settings dialog. New broad object operations
emit JSON without field selection. A mutation failure should be investigated
before deciding whether another request is needed.

## Control output size

```sh
node cli/index.js --base-url http://127.0.0.1:3001 projects list --fields id,name --output ndjson
```

Successful operations emit JSON on stdout. `--fields` selects documented top-level object keys or fields of each row in a flat list. For the library, it selects collection names. `--output ndjson` emits one compact JSON line per row for `projects list` and `assets list`. Empty NDJSON lists emit zero lines with exit 0. The server currently returns whole collections, so NDJSON formats those returned rows locally.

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

The first three explicit targets are authoritative. Runtime files supply valid loopback ports, and discovery skips missing, invalid or stale files. Access denial and cancellation stop discovery. Read requests have a five-second timeout and shared mutation requests have a sixty-second timeout. The CLI supports local unauthenticated Studio instances.

## Errors and exit status

Failure emits a JSON object on stderr with `code`, `operation`, `message` and HTTP `status` when available.

| Exit | Interpretation |
| --- | --- |
| 0 | Success, including an empty result |
| 1 | Non-retryable failure, such as invalid input, access denial, missing resource, cancellation or another non-retryable HTTP status |
| 2 | Potentially recoverable failure, such as timeout, unreachable Studio, invalid response, HTTP 408, 429, 5xx or internal failure |

For `UNREACHABLE` or `TIMEOUT`, check the intended Studio instance and start it if needed before retrying. For `ACCESS_DENIED` or `ABORTED`, stop. Other failures should be investigated using the structured error. A successful empty inventory is distinct from a failed command.

The `status`, `projects list` and selected project summary examples also serve as a smoke test with a running Studio instance.
