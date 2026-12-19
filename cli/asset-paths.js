import fs from 'node:fs'
import path from 'node:path'
import { StudioError } from './studio.js'

function invalid() {
  throw new StudioError('INVALID_ARGUMENT', 'cli')
}

export function absoluteFolder(folder) {
  // A destination is interpreted by the selected Studio host.
  if (/[\x00-\x1f\x7f]/.test(folder) || folder !== folder.trim()) invalid()
  const networkRoot = /^[\\/]{2}/.test(folder)
  if (networkRoot && !/^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+(?:[\\/]|$)/.test(folder)) invalid()
  const style = networkRoot || /^[a-z]:[\\/]/i.test(folder) ? path.win32 : path.posix
  if (!style.isAbsolute(folder) || folder.split(/[\\/]/).some(part => part === '.' || part === '..')) invalid()
  if (style === path.win32 && (
    /[<>:"|?*]/.test(folder.slice(2)) ||
    folder.split(/[\\/]/).some(part => /[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))
  )) invalid()
}

export function localFileName(name) {
  if (!name || name !== name.trim() || /[\\/<>:"|?*\x00-\x1f\x7f]/.test(name) ||
      /[. ]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) invalid()
}

export function localFolder(folder) {
  absoluteFolder(folder)
  if (!path.isAbsolute(folder) || (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(folder))) invalid()
}

export function localSource(file) {
  localFolder(file)
  if (/[\\/]$/.test(file)) invalid()
  localFileName(path.basename(file))
  try {
    if (!fs.statSync(fs.realpathSync(file)).isFile()) invalid()
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) invalid()
    if (['EACCES', 'EPERM'].includes(error.code)) throw new StudioError('ACCESS_DENIED', 'local source')
    throw error
  }
}

// The storage layer recognizes both slash styles and a legacy ./ prefix.
// Validate the reference without changing the bytes passed to the server.
export function storageReference(file) {
  let checked = file.replace(/^\.[\\/]/, '')
  for (;;) {
    if (!checked || /^[\\/]/.test(checked) || /[:\x00-\x1f\x7f]/.test(checked) ||
        checked.split(/[\\/]/).some(part => !part || /^[. ]+$/.test(part))) invalid()
    const decoded = checked.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    if (decoded === checked) return
    // Encoded separators are unsafe even if they happen to form a relative path.
    if (/%(?:2f|5c)/i.test(checked)) invalid()
    checked = decoded
  }
}
