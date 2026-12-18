# External generation in Studio

For local generation, background removal or retouching from a saved ComfyUI graph, use the [workflow reference](workflows.md). External provider commands can consume credits. Use the provider the user selected and check its Studio configuration with `settings get`. Credentials stay in Studio settings.

## Choose the action and target

- Use `images generate` for a prompt and `images edit` for a prompt plus a project image. Studio saves an edit under the source. Confirm the new IDs from `savedEdits`. Tags apply to those IDs.
- Prefer `mesh generate-tencent`, `mesh generate-tripo` or `mesh generate-hitem` for their typed options. Tencent and Tripo take a prompt or one image. Hitem3D requires an image. Check the schema before setting model-specific options. Tripo's v3 models require texture, PBR and quad disabled when generating parts.
- Use `mesh generate` for a configured custom generator. Use `mesh edit`, `mesh texture` or `mesh rig-api` for the corresponding configured custom API. For built-in providers and image actions, pass `nodeId` when the result belongs on a graph node. Pass `cardId` for Kanban. Source assets are explicit. Use the numeric ID for the exact image edit or mesh version you intend to send.

## Recover a provider mesh

1. Set `submitOnly:true` if the calling process needs to hand off the job quickly. Keep the returned `recovery` object and the Studio origin. The same object is provided if generation reaches its wait limit.
2. Pipe the object itself to `mesh result --json -` on the same origin. The object carries the provider ID, project, name, job identifiers and any original placement or tags. When reconstructing it manually, Tencent uses `jobId` and the original `modelVersion`. Tripo uses `taskId`. Keep both Hitem3D identifiers if supplied.
3. A running response can be followed by another sequential result poll. On completion check `assets`, `nodeAttachment` and any warnings. Fetch the asset or check the graph if the user needs to verify the result. Studio saves on a completed poll, so use a single poller per job and stop polling after completion.
4. If a result response is lost, check project assets and the target before polling again. The server can save an asset before the response reaches the CLI, and another completed poll can save another copy. If a submission response is lost before there is a job ID, check for an active or completed job on the card or provider dashboard before submitting again.
