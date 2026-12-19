import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { promisify } from 'node:util'

const exec = promisify(execFile)

test('saving a workflow image edit retains prompt and workflow provenance in the asset record', async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'studio-edit-provenance-'))
  t.after(() => rm(workspace, { recursive: true, force: true }))
  const storageUrl = new URL('../../storage.js', import.meta.url).href
  const dataStoreUrl = new URL('../../dataStore.js', import.meta.url).href
  const script = `
    import { initializeStorage, createProject, getAssetRecordById } from ${JSON.stringify(storageUrl)};
    import { saveRootAsset, saveAssetEdit } from ${JSON.stringify(dataStoreUrl)};
    await initializeStorage();
    const project = await createProject({ name: 'Provenance', preset: 'Graph' });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aF5sAAAAASUVORK5CYII=', 'base64');
    const root = await saveRootAsset({ projectId: project.id, name: 'Source', bytes, extension: 'png', width: 1, height: 1 });
    const child = await saveAssetEdit({
      parentAssetId: root.id, projectId: project.id, name: 'Generated edit', bytes, width: 1, height: 1,
      metadata: { source: 'COMFYUI', provider: 'ComfyUI', workflowId: 9, promptId: 'prompt-fixture', outputNodeId: '3' },
    });
    const record = await getAssetRecordById(child.id);
    console.log(JSON.stringify({ id: child.id, parentId: child.parentId, metadata: JSON.parse(record.metadata) }));
  `
  const env = { ...process.env, GENSTUDIO_MODE: 'local', GENSTUDIO_DATA_ROOT: workspace }
  delete env.GENSTUDIO_DATABASE_URL
  delete env.GENSTUDIO_DATABASE
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', script], { cwd: workspace, env, timeout: 30000 })
  const record = JSON.parse(stdout.trim().split(/\r?\n/).at(-1))
  assert.notEqual(record.id, record.parentId)
  assert.deepEqual(record.metadata, {
    source: 'IMAGE EDIT', provider: 'ComfyUI', workflowId: 9, promptId: 'prompt-fixture', outputNodeId: '3',
    editId: record.metadata.editId,
  })
  assert.ok(record.metadata.editId)
})
