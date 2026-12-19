# Graph nodes and Kanban cards

Check the project's preset first. Use `graph get` for graph nodes and connections, and `cards list` for Kanban columns and cards. Keep the project ID in every request. Pass a graph node's numeric `nodeId` when a generation operation asks for a graph result target. For a Kanban target use the actual `cardId` returned by Studio, preserving whether it is a number or string key.

Create and connect input nodes before running a saved workflow on a target node. Match compatible handles and inspect `graph get` afterward to verify the edge. Value nodes use metadata with `outputType` and `outputValue`. When moving a card, pass the column name and its zero-based position. Read `cards list-attributes` with the project ID to resolve an attribute's position and type before updating it.

To reuse an asset in another project, use `assets link`, which establishes project membership. `cards create` creates an empty Kanban card. `graph update-node` addresses Graph page nodes. There is currently no general command to attach an existing asset to an existing Kanban card.

Inspect the relevant command schema for inputs. Use `--dry-run` on mutations to validate locally. Permanent node, card and attribute deletion requires `--confirm`. Deleting a node removes its connections. Deleting a node or card keeps the linked asset files.
