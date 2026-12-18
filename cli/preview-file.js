import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { StudioError } from './studio.js'

const extensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'],
])

export async function writePreviewFile(bytes, mimeType, operation, stem = 'preview') {
  const extension = extensions.get(mimeType)
  if (!extension) throw new StudioError('INVALID_RESPONSE', operation)
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'studio-preview-'))
  const file = path.join(folder, stem + '.' + extension)
  try {
    await fs.writeFile(file, bytes, { flag: 'wx' })
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true }).catch(() => {})
    throw error
  }
  return { path: file, mimeType }
}
