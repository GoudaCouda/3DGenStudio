import assert from 'node:assert/strict'
import { test } from 'node:test'
import { commands, validateInput } from '../commands.js'
import { fixture, json } from './fixture.mjs'

const root = {
  id: 12, type: 'image', filename: 'images/root.png',
  edits: [{ id: 13, type: 'image', filePath: 'images/child.png' }],
  versions: [{ id: 14, type: 'mesh', filename: 'meshes/v1.glb', thumbnail: 'images/thumb.png' }],
}
const library = {
  images: [
    { id: 'image:1', assetId: 1, name: 'Sci Fi One', filename: 'one.png' },
    { id: 'image:2', assetId: 2, name: 'Sci FI Two', filename: 'two.png' },
    { id: 'image:3', assetId: 3, name: 'Other', filename: 'other.png' },
  ],
  meshes: [], brushes: [], trees: [], vfx: [], buildings: [],
}

test('shared full asset and filtered library reads retain nested URLs and true totals', async t => {
  const { origin, requests } = await fixture(t, (req, res) => {
    if (req.url === '/api/assets?projectId=12&includeChildren=true') return json(res, [root])
    if (req.url === '/api/assets/library') return json(res, library)
    json(res, {}, 404)
  })
  const run = (name, input) => commands[name].run({ origin }, validateInput(name, input))
  const [full] = await run('assets.list', { projectId: 12, includeChildren: true, detail: 'full' })
  assert.equal(full.url, origin + '/assets/images/root.png')
  assert.equal(full.edits[0].url, origin + '/assets/images/child.png')
  assert.equal(full.versions[0].thumbnailUrl, origin + '/assets/images/thumb.png')
  const page = await run('assets.library', { detail: 'full', type: 'image', search: 'SCI fi', limit: 1, offset: 1 })
  assert.deepEqual(page, { images: { total: 2, offset: 1, returned: 1, assets: [
    { ...library.images[1], url: origin + '/assets/two.png' },
  ] } })
  const empty = await run('assets.library', { type: 'image', search: 'SCI fi', offset: 9 })
  assert.deepEqual(empty, { images: { total: 2, offset: 9, returned: 0, assets: [] } })
  const fullLibrary = await run('assets.library', { detail: 'full' })
  assert.equal(fullLibrary.images.total, 3)
  assert.deepEqual(fullLibrary.meshes, { total: 0, offset: 0, returned: 0, assets: [] })
  assert.deepEqual(requests, [
    'GET /api/assets?projectId=12&includeChildren=true',
    'GET /api/assets/library', 'GET /api/assets/library', 'GET /api/assets/library',
  ])
})

test('shared tag inputs preserve patch and replacement semantics and scoped reads', async t => {
  const bodies = []
  const { origin, requests } = await fixture(t, async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (chunks.length) bodies.push(JSON.parse(Buffer.concat(chunks)))
    if (req.url.startsWith('/api/assets/by-tags?')) return json(res, { assets: [{ ...root, tags: ['sci fi'], projects: [{ id: 12 }] }] })
    if (req.method === 'PUT') return json(res, { assetId: 13, tags: [] })
    if (req.method === 'PATCH') return json(res, { assetId: 13, tags: ['sci fi'] })
    if (req.url === '/api/assets/tags?type=image') return json(res, { tags: [{ tag: 'sci fi', count: 2 }] })
    if (req.url === '/api/assets/13/tags') return json(res, { tags: ['sci fi'] })
    json(res, {}, 404)
  })
  const run = (name, input) => commands[name].run({ origin }, validateInput(name, input))
  for (const input of [{ assetId: 13 }, { assetId: 13, tags: [], add: [] }, { assetId: 13, tags: [], remove: [] }, { assetId: -1, tags: [] }]) {
    assert.throws(() => validateInput('assets.tag', input, { dryRun: true }), { code: 'INVALID_ARGUMENT' })
  }
  assert.deepEqual(validateInput('assets.tag', { assetId: 13, tags: [] }, { dryRun: true }), { assetId: 13, tags: [] })
  assert.deepEqual(requests, [])
  assert.deepEqual(await run('assets.tags', { type: 'image' }), { tags: [{ tag: 'sci fi', count: 2 }] })
  assert.deepEqual(await run('assets.tags', { assetId: 13 }), { assetId: 13, tags: ['sci fi'] })
  assert.deepEqual(await run('assets.tag', { assetId: 13, add: ['Sci  Fi'], remove: ['old'] }), { assetId: 13, tags: ['sci fi'] })
  assert.deepEqual(await run('assets.tag', { assetId: 13, tags: [] }), { assetId: 13, tags: [] })
  assert.deepEqual(bodies, [{ add: ['Sci  Fi'], remove: ['old'] }, { tags: [] }])
  const found = await run('assets.find-by-tags', { tags: ['Sci  Fi'], matchAll: false, type: 'image', projectId: 12, limit: 5 })
  assert.equal(found.count, 1)
  assert.equal(found.assets[0].url, origin + '/assets/images/root.png')
  assert.deepEqual(found.assets[0].tags, ['sci fi'])
  assert.deepEqual(found.assets[0].projects, [{ id: 12 }])
  const search = new URL(requests.at(-1).slice(4), origin)
  assert.deepEqual(Object.fromEntries(search.searchParams), { tags: 'Sci  Fi', matchAll: 'false', type: 'image', projectId: '12', limit: '5' })
})
