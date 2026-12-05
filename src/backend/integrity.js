import { createHash } from 'node:crypto'
import { createReadStream, realpathSync } from 'node:fs'
import { sep } from 'node:path'
import { downloadsDir } from './paths.js'
import { readHistory, updateHistory } from './store.js'

export function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

// Resolving the real path first stops a symlink from pointing the hash at a
// file outside the download folder.
function insideDownloads(file) {
  const real = realpathSync(file)
  if (!real.startsWith(`${realpathSync(downloadsDir())}${sep}`)) {
    throw new Error('file is outside the download folder')
  }
  return real
}

// The four outcomes stay separate so the page can tell a deleted file from a
// changed one and from a file it may not read.
export async function verifyEntry(id) {
  const entry = readHistory().find((item) => item.id === id)
  if (!entry) return { status: 'not-found' }
  if (typeof entry.file !== 'string' || !entry.file) return { status: 'missing' }

  let file
  try {
    file = insideDownloads(entry.file)
  } catch (error) {
    return error.code === 'ENOENT'
      ? { status: 'missing' }
      : { status: 'unreadable', error: error.message }
  }

  let actual
  try {
    actual = await hashFile(file)
  } catch (error) {
    return error.code === 'ENOENT'
      ? { status: 'missing' }
      : { status: 'unreadable', error: error.message }
  }

  const expected = typeof entry.sha256 === 'string' && entry.sha256 ? entry.sha256 : null
  if (!expected) {
    updateHistory(id, { sha256: actual })
    return { status: 'baseline', sha256: actual }
  }
  if (actual !== expected) return { status: 'changed', expected, actual }
  return { status: 'match', sha256: actual }
}
