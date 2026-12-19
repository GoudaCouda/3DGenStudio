# Batch projects in Studio

Use `batch get` to verify the project and read its recipe, validation problems and saved grid. Workflows must produce an image or mesh. Discover workflow parameter IDs with `workflows list` and the selected workflow ID. Run a small row selection first when checking a new recipe.

## Edit a recipe

- `batch update` replaces each supplied section. Read it before sending a replacement. Omit sections you are leaving alone. A variable renamed with `renameFrom` keeps its values and bindings. Keeping the same stage action and workflow at the same position preserves its identity. Group replacement matches by name first.
- Bind a parameter to `variable:<name>` or `stage:<n>`, where `n` is the 1-based position of an earlier stage. A stage binding uses the output from the same row. Supply scalar manual values as fallbacks for blank group variables. File inputs need bindings to asset variables or an earlier output.
- For a row edit, use `batch add-groups`, `batch update-group` or `batch remove-groups`. Identify rows by name or 1-based position. Use positions when names repeat. A group update merges values. Null or an empty string clears a value. Removing a group leaves the generated assets in the project.

## Run and recover

- `batch run` defaults to `continue`. Completed cells are kept, including earlier stages needed by selected downstream stages. Editing a row does not regenerate its existing results. Use `mode:"restart"` with `--confirm` and an explicit row/stage selection when the user wants regeneration there. Include downstream stages when they also need refreshing. Omitting both filters restarts the whole grid.
- Use one runner per project. Check `status`, `stopped` and per-cell results. The reported asset IDs and kept/generated states establish orchestration. When a cell lacks achieved triangle counts or other operation metrics, inspect the exact saved assets or export them to verify the resulting geometry. A finished walk can include errors or skipped cells. When a cell timed out or its outcome is uncertain, check its `promptId` with `workflows status`. Then inspect `batch get` and the project assets. Resume after the existing job settles. A completed workflow can have a saved edit or version before its grid link is recorded. A `linkPending` result can be reused on continue.
- Use `executionOrder:"stage"` when grouping work by stage reduces repeated model loads. A run-time override is also saved to the recipe. The whole-call budget controls starting new cells, and a built-in mesh action already in flight can finish beyond it.
