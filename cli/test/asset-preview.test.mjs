import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodePng, decodePng } from '../../vfx/png.js'
import { registerAssetTools, registerAssetOperations } from '../../mcp/tools/assets.js'
import { collectOperations } from '../shared-operations.js'

test('all asset tools can be collected and raw preview matches MCP content', async () => {
  const assets = [
    { id: 1, name: 'photo', filename: 'images/photo.jpg', type: 'image' },
    { id: 2, name: 'mesh', filename: 'meshes/model.glb', thumbnail: 'thumb.png', type: 'mesh' },
    { id: 3, name: 'no preview', filename: 'meshes/none.glb', type: 'mesh' },
    { id: 4, name: 'large', filename: 'large.jpg', type: 'image' },
  ]
  const api = {
    apiJson: async () => assets,
    assetUrl: file => 'http://localhost/assets/' + file,
    fetchAssetBuffer: async file => file === 'large.jpg' ? Buffer.alloc(900 * 1024) : Buffer.from(file),
  }
  const operations = collectOperations(registerAssetOperations, api)
  assert.equal(Object.keys(operations).length, 14)
  let handler
  registerAssetTools({ registerTool(name, _, fn) { if (name === 'view_asset') handler = fn } }, { api })
  const raw = operations.view_asset.operation
  for (const id of [1, 2]) {
    const args = { projectId: 1, assetId: id }
    const preview = await raw(args)
    assert.equal(preview.image.data, Buffer.from(id === 1 ? 'images/photo.jpg' : 'thumb.png').toString('base64'))
    assert.equal(preview.image.mimeType, id === 1 ? 'image/jpeg' : 'image/png')
    assert.match(preview.text, id === 1 ? /photo.jpg/ : /thumbnail preview/)
    assert.deepEqual(await handler(args), {
      content: [{type: 'image', ...preview.image}, { type: 'text', text: preview.text }],
    })
  }
  for (const [id, message] of [[3, /no viewable image/], [4, /too large to view inline/]]) {
    const args = { projectId: 1, assetId: id }
    await assert.rejects(raw(args), message)
    const result = await handler(args)
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, message)
  }
})

test('raw PNG preview preserves resize, alpha diagnostics and optional checkerboard', async () => {
  const pixels = Buffer.alloc(64 * 64 * 4)
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      pixels[(y * 64 + x) * 4 + 3] = x < 32 ? 0 : 255
    }
  }
  const png = encodePng(64, pixels, 64)
  const api = {
    apiJson: async () => [{ id: 1, filename: 'sprite.png', name: 'sprite', type: 'image' }],
    assetUrl: file => 'http://localhost/assets/' + file,
    fetchAssetBuffer: async () => png,
  }
  const raw = collectOperations(registerAssetOperations, api).view_asset.operation
  const args = { projectId: 1, assetId: 1, maxWidth: 32 }
  const preview = await raw(args)
  assert.equal(preview.image.mimeType, 'image/png')
  assert.match(preview.text, /Shown at 32x32/)
  assert.match(preview.text, /grey checkerboard/)
  assert.match(preview.text, /"alpha":\{"clear":50,"soft":0,"solid":50\}/)
  const checked = decodePng(Buffer.from(preview.image.data, 'base64'))
  assert.equal(checked.rgba[3], 255)
  const flat = await raw({ ...args, alpha: 'off' })
  assert.equal(decodePng(Buffer.from(flat.image.data, 'base64')).rgba[3], 0)
  assert.doesNotMatch(flat.text, /grey checkerboard/)
})
