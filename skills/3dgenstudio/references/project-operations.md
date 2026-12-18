# Project and settings operations

- Discover Studio, pin its origin and select a project by ID using the inventory instructions.
- Inspect the command schema offline. Pass detail `full` in the JSON input to project list or get when preset, status and other upstream fields matter.
- Use `projects create` and `projects update` for project changes. Supply only the requested updates. Inspect the returned project ID and fields.
- Before mutation, validate with `--dry-run`. Backend checks remain unverified. Execute only the authorized change. Inspect the result before taking another action.
- Deletion is permanent. Use `projects delete --confirm` with the selected `projectId`. Explicitly verify authorization for deleting asset files before setting `deleteAssets` to true.
- For project export and import, use an absolute folder local to the Studio host. Export returns the bundle folder. Import requires a previously exported folder with one .3dgp manifest. Verify the selected path and name before execution.
- Use `settings get` before selecting settings to update. Supply only the changed keys inside the `settings` object and keep credentials in Studio's Settings dialog. Settings outputs redact them.
- Use `system stats` for the Studio host's CPU, RAM and GPU usage.
- If a mutation fails or times out, verify the actual Studio state before deciding whether to retry.

See the [CLI reference](../../../docs/cli.md) for commands and examples.
