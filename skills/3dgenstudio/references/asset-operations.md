# Asset operations

Use the [CLI command reference](../../../docs/cli.md#find-inspect-and-manage-assets)
and each dotted command's offline schema. Pin the resolved Studio origin.

- Use the known numeric project ID or resolve it from the project list. Read `assets list`
  with `detail:"full"` and `includeChildren:true` to locate exact versions or
  edits, including a linked child whose parent is outside the project. The
  default compact inventory gives top-level ID/type pairs. `includeChildren`
  adds linked derivatives as rows and `detail:"full"` retains nested records. Use the selected derivative's
  own numeric ID for view, download, tags and linking.
- For global search use `assets library` with `type`, `search`, `limit`
  and `offset`. Read each bucket's matching `total`, `returned` and `more`
  hint to continue paging. Inspect `projectIds` for project links (`projectId` may
  be null). When unclear, check full project inventories. Verify the actual
  name, type and derivative from the full record or its nested tree. Library `id` is a display string.
  `assetId` is the numeric database ID for linking and tagging.
- Review an exact derivative with `assets view`, passing its ID, project ID
  and a preview size such as `maxWidth:512`. Open the returned local image
  path. The checkerboard backdrop shows transparency on resized PNG previews.
  Check the description's original clear/soft/solid alpha percentages.
  Use `alpha:"off"` for an uncomposited resized preview. A mesh may yield a
  thumbnail. Download for the actual file.
- Read the vocabulary using `assets tags` before choosing tags. Inspect one
  record by ID. `assets tag` with `add` and/or `remove` preserves other tags.
  The `tags` replacement mode clears existing tags when passed an empty
  array. `assets find-by-tags` matches all supplied tags by default and can
  narrow by project and type. Tags belong to individual derivatives.
- To import a local file into a project, use `assets upload` with an absolute
  `filePath` and the selected `projectId`. For global import use
  `assets import-library` with absolute `filePaths`. Link an existing numeric asset ID into a project
  (preferred), or use its exact stored filename. Link cascades only when
  requested. Unlink cascades by default and removes corresponding card/node
  references. Verify the selected project's updated list.
- Download uses the project and exact asset IDs plus an absolute folder on
  the Studio host and optional basename. Check the returned destination,
  names and size. Local source and destination paths are filesystem paths.
  Library root filenames and derivative filePaths are storage-relative
  identifiers. For library rename/delete use the original stored identifier
  returned by the full library listing and the appropriate kind and type.
- Validate mutations with `--dry-run` first, including `assets view` and
  `assets download`.
  Dry runs make no requests or writes. Execute permanent deletion only after
  explicit approval using `--confirm`. If an entry is still linked, stop and
  obtain explicit approval for force-unlinking it as part of the deletion
  before executing with `force:true`. Check affected project links first.
