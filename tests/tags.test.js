import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let dir
let tags
let store

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ytdlp-tags-'))
  process.env.ACDE_APP_DATA = dir
  tags = await import('../src/backend/tags.js')
  store = await import('../src/backend/store.js')
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

function seed(entries) {
  writeFileSync(join(dir, 'history.json'), JSON.stringify(entries))
}

test('normalizeTags trims edges, keeps inner spaces and case, and dedupes', () => {
  expect(tags.normalizeTags(['  Work  ', 'work', 'two words', '中文 标签', 'Work'])).toEqual({
    tags: ['Work', 'work', 'two words', '中文 标签'],
  })
})

test('normalizeTags accepts an empty list to clear every tag', () => {
  expect(tags.normalizeTags([])).toEqual({ tags: [] })
})

test('normalizeTags rejects a value that is not an array', () => {
  expect(tags.normalizeTags('work').error).toBeTruthy()
  expect(tags.normalizeTags(null).error).toBeTruthy()
})

test('normalizeTags rejects non-string and blank tags', () => {
  expect(tags.normalizeTags([42]).error).toBeTruthy()
  expect(tags.normalizeTags(['   ']).error).toBeTruthy()
})

test('normalizeTags counts characters, not bytes, for the length limit', () => {
  expect(tags.normalizeTags(['中'.repeat(32)]).tags).toEqual(['中'.repeat(32)])
  expect(tags.normalizeTags(['中'.repeat(33)]).error).toBeTruthy()
})

test('normalizeTags rejects the separators used by the editor and the CSV', () => {
  for (const tag of ['a,b', 'a，b', 'a;b']) {
    expect(tags.normalizeTags([tag]).error).toBeTruthy()
  }
})

test('normalizeTags accepts ten tags and rejects eleven', () => {
  const ten = Array.from({ length: 10 }, (_, index) => `tag ${index}`)
  expect(tags.normalizeTags(ten).tags).toHaveLength(10)
  expect(tags.normalizeTags([...ten, 'eleven']).error).toBeTruthy()
})

test('readHistory adds an empty tag list to entries written before tags existed', () => {
  seed([{ id: 'old', title: 'old', finishedAt: '2026-01-01T00:00:00.000Z' }])
  expect(store.readHistory()[0].tags).toEqual([])
})

test('readHistory drops tag values that are not strings', () => {
  seed([{ id: 'mixed', title: 'mixed', tags: ['keep', 7, null] }])
  expect(store.readHistory()[0].tags).toEqual(['keep'])
})

test('updateHistory persists tags through the history file', () => {
  seed([{ id: 'job-1', title: 'clip', tags: [] }])
  const updated = store.updateHistory('job-1', { tags: ['音乐', 'work'] })
  expect(updated.tags).toEqual(['音乐', 'work'])
  expect(JSON.parse(readFileSync(join(dir, 'history.json'), 'utf8'))[0].tags).toEqual(['音乐', 'work'])
  expect(store.readHistory()[0].tags).toEqual(['音乐', 'work'])
})
