import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCliApi } from '../shared-operations.js'
import { fixture, json } from './fixture.mjs'

test('multipart preserves file bytes, names, content types and metadata; binary returns bytes', async t => {
  const bytes = Buffer.from([0, 255, 2, 1, 128])
  const { origin } = await fixture(t, async (req, res) => {
    if (req.method === 'POST') {
      const body = []
      for await (const chunk of req) body.push(chunk)
      const multipart = new Response(Buffer.concat(body), { headers: { 'Content-Type': req.headers['content-type'] } })
      const form = await multipart.formData()
      const file = form.get('files')
      json(res, { name: file.name, type: file.type, bytes: [...new Uint8Array(await file.arrayBuffer())], kind: form.get('assetType') })
    } else {
      res.end(bytes)
    }
  })
  const api = createCliApi(origin)
  const form = new FormData()
  form.append('files', new Blob([bytes], { type: 'model/gltf-binary' }), 'example.glb')
  form.append('assetType', 'mesh')
  assert.deepEqual(await api.apiForm('POST', '/assets/library/import', form), {
    name: 'example.glb', type: 'model/gltf-binary', bytes: [...bytes], kind: 'mesh',
  })
  assert.deepEqual(await api.fetchAssetBuffer('data/assets/meshes/example.glb'), bytes)
})

test('binary transport rejects unsafe paths, redirects, denial and cancellation', async t => {
  const { origin: outside, requests: outsideRequests } = await fixture(t, (_, res) => res.end('secret'))
  const { origin, requests } = await fixture(t, (req, res) => {
    if (req.url.endsWith('redirect')) {
      res.writeHead(302, { Location: outside }); res.end()
    } else if (req.url.endsWith('stall')) {
      res.writeHead(200); res.write('partial')
    } else {
      json(res, { error: 'secret' }, 403)
    }
  })
  const api = createCliApi(origin)
  for (const bad of ['https://other.test/a', '//other.test/a', '../api/a', 'x/../a', '%2e%2e/api', 'x/%2f..%2fa', 'x/%5c..', 'x/%252f', 'x\\..\\a']) {
    await assert.rejects(api.fetchAssetBuffer(bad), { code: 'INVALID_ARGUMENT' })
  }
  assert.deepEqual(requests, [])
  await assert.rejects(api.fetchAssetBuffer('redirect'), { code: 'HTTP_ERROR', status: 302 })
  await assert.rejects(api.fetchAssetBuffer('denied'), { code: 'ACCESS_DENIED', status: 403 })
  assert.deepEqual(outsideRequests, [])
  const controller = new AbortController()
  const request = api.fetchAssetBuffer('stall', { signal: controller.signal })
  setTimeout(() => controller.abort(), 50)
  await assert.rejects(request, { code: 'ABORTED' })
})

test('multipart malformed responses and binary header timeouts are classified', async t => {
  const { origin } = await fixture(t, (req, res) => {
    if (req.method === 'POST') res.end('secret invalid JSON')
  })
  const api = createCliApi(origin)
  await assert.rejects(api.apiForm('POST', '/assets/library/import', new FormData()), { code: 'INVALID_RESPONSE' })
  await assert.rejects(api.fetchAssetBuffer('stall'), { code: 'TIMEOUT' })
})

