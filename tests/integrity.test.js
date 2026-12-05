import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let dir
let integrity
let store

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ytdlp-integrity-'))
  process.env.ACDE_APP_DATA = dir
  integrity = await import('../src/backend/integrity.js')
  store = await import('../src/backend/store.js')
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

const BODY = 'integrity test body'

function seed(sha256 = null) {
  const downloads = join(dir, 'downloads')
  mkdirSync(downloads, { recursive: true })
  const file = join(downloads, 'clip.mp3')
  writeFileSync(file, BODY)
  const entry = {
    id: 'job-1',
    title: 'clip',
    file,
    size: BODY.length,
    sha256,
    finishedAt: new Date().toISOString(),
  }
  writeFileSync(join(dir, 'history.json'), JSON.stringify([entry]))
  return entry
}

const digest = createHash('sha256').update(BODY).digest('hex')

test('hashFile matches node:crypto', async () => {
  const entry = seed()
  expect(await integrity.hashFile(entry.file)).toBe(digest)
})

test('verifyEntry records a baseline when the entry has no hash', async () => {
  seed(null)
  const result = await integrity.verifyEntry('job-1')
  expect(result).toEqual({ status: 'baseline', sha256: digest })
  expect(store.readHistory()[0].sha256).toBe(digest)
})

test('verifyEntry matches the recorded hash', async () => {
  seed(digest)
  expect(await integrity.verifyEntry('job-1')).toEqual({ status: 'match', sha256: digest })
})

test('verifyEntry reports a changed file and does not overwrite the record', async () => {
  const entry = seed('0'.repeat(64))
  expect(await integrity.verifyEntry('job-1')).toEqual({
    status: 'changed',
    expected: '0'.repeat(64),
    actual: digest,
  })
  expect(store.readHistory()[0].sha256).toBe(entry.sha256)
})

test('verifyEntry reports a missing file', async () => {
  const entry = seed(digest)
  rmSync(entry.file)
  expect(await integrity.verifyEntry('job-1')).toEqual({ status: 'missing' })
})

test('verifyEntry reports an unreadable file', async () => {
  seed(digest)
  const list = JSON.parse(readFileSync(join(dir, 'history.json'), 'utf8'))
  list[0].file = join(dir, 'downloads')
  writeFileSync(join(dir, 'history.json'), JSON.stringify(list))
  const result = await integrity.verifyEntry('job-1')
  expect(result.status).toBe('unreadable')
  expect(result.error).toBeTruthy()
})

test('verifyEntry reports an unknown entry', async () => {
  seed(digest)
  expect(await integrity.verifyEntry('missing')).toEqual({ status: 'not-found' })
})

test('updateHistory returns null for an unknown id', () => {
  seed(digest)
  expect(store.updateHistory('missing', { title: 'x' })).toBeNull()
})

test('addHistory keeps one entry per job id', () => {
  seed(digest)
  store.addHistory({ id: 'job-1', title: 'again', sha256: null })
  const list = store.readHistory()
  expect(list).toHaveLength(1)
  expect(list[0].title).toBe('again')
})
