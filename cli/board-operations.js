import { registerGraphOperations, graphNodeUpdates } from '../mcp/tools/graph.js'
import { registerCardOperations, resolveColumnId } from '../mcp/tools/cards.js'
import { sharedCommands } from './shared-commands.js'
import { StudioError } from './studio.js'

const graph = sharedCommands(registerGraphOperations, ['projectId', 'nodeId', 'sourceNodeId', 'targetNodeId'])
const card = sharedCommands(registerCardOperations, ['projectId', 'attributeTypeId'])

function safeKey(key) {
  if (key === undefined) return
  if (typeof key === 'number' && Number.isSafeInteger(key) && key > 0) return
  if (typeof key === 'string' && key.trim() && !/^(?:\.|\.\.)$|[\\/%?#\x00-\x1f\x7f]/.test(key)) return
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

function validateCard({ cardId, column, position }) {
  safeKey(cardId)
  if (column !== undefined) resolveColumnId(column)
  if (position !== undefined && position < 0) throw new StudioError('INVALID_ARGUMENT', 'cli')
}

function validateEdge({ outputId, inputId }) {
  safeKey(outputId)
  safeKey(inputId)
}

export const boardCommands = {
  'graph.get': graph('get_graph', { outputFields: ['nodes', 'connections'] }),
  'graph.create-node': graph('create_node', {
    validate: ({ assetId }) => safeKey(assetId), sideEffect: 'Create a graph node',
  }),
  'graph.update-node': graph('update_node', {
    validate({ projectId, nodeId, ...updates }) {
      if (updates.assetId !== null) safeKey(updates.assetId)
      graphNodeUpdates(updates)
    },
    sideEffect: 'Update the graph node',
  }),
  'graph.move-node': graph('move_node', { sideEffect: 'Move the graph node' }),
  'graph.delete-node': graph('delete_node', { sideEffect: 'Delete the node and its connections. Keep linked assets' }),
  'graph.connect-nodes': graph('connect_nodes', { validate: validateEdge, sideEffect: 'Connect the graph nodes' }),
  'graph.disconnect-nodes': graph('disconnect_nodes', { validate: validateEdge, sideEffect: 'Remove the graph connection' }),
  'cards.list': card('list_cards'),
  'cards.create': card('create_card', { validate: validateCard, sideEffect: 'Create a Kanban card' }),
  'cards.move': card('move_card', { validate: validateCard, sideEffect: 'Move the Kanban card' }),
  'cards.delete': card('delete_card', { validate: validateCard, sideEffect: 'Delete the card. Keep linked assets' }),
  'cards.list-attributes': card('list_card_attributes', { outputFields: ['attributes', 'types'] }),
  'cards.create-attribute': card('create_card_attribute', { validate: validateCard, sideEffect: 'Add a card attribute' }),
  'cards.update-attribute': card('update_card_attribute', { validate: validateCard, sideEffect: 'Update the card attribute' }),
  'cards.delete-attribute': card('delete_card_attribute', { validate: validateCard, sideEffect: 'Delete the card attribute' }),
}
