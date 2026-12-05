import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, expect, test, type AppWindow } from 'acdev/test'
import { ensureSample, root, serveMedia } from './media'
import { readJson } from './page'

const mediaRoot = join(root, '.acde', 'test-media')
const fast = await serveMedia(mediaRoot)
const base = `http://127.0.0.1:${fast.port}`

ensureSample()

type Entry = { id: string; title: string; file: string; size: number; sha256: string | null }

function historyFile(entry: Entry): string {
  return join(dirname(dirname(entry.file)), 'history.json')
}

function rewriteHistory(entry: Entry, patch: (item: Entry) => Entry): void {
  const file = historyFile(entry)
  const list = JSON.parse(readFileSync(file, 'utf8')) as Entry[]
  writeFileSync(file, JSON.stringify(list.map((item) => (item.id === entry.id ? patch(item) : item)), null, 2))
}

async function downloadMp3(page: AppWindow): Promise<Entry> {
  await page.getByRole('textbox', { name: 'Media URL' }).fill(`${base}/sample.mp4`)
  await page.getByRole('button', { name: 'Inspect' }).click()
  await expect(page.getByRole('heading', { level: 3 })).toHaveText('sample', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Download MP3' }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Saved .*\.mp3/ })).toBeVisible({ timeout: 120_000 })
  const { entries } = await page.evaluate<{ entries: Entry[] }>(readJson('/api/history'))
  expect(entries).toHaveLength(1)
  return entries[0]
}

test('N03: records the SHA-256 of a download and verifies it', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  const entry = await downloadMp3(page)
  const actual = createHash('sha256').update(readFileSync(entry.file)).digest('hex')
  expect(entry.sha256).toBe(actual)

  await expect(page.getByRole('listitem')).toContainText(`SHA-256 ${actual.slice(0, 12)}`)
  await page.getByRole('button', { name: 'Verify sample' }).click()
  await expect(page.getByRole('listitem')).toContainText('Matched', { timeout: 30_000 })
})

test('N03: reports a changed file and keeps the recorded hash', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  const entry = await downloadMp3(page)
  const bytes = readFileSync(entry.file)
  bytes[Math.floor(bytes.length / 2)] ^= 0xff
  writeFileSync(entry.file, bytes)

  await page.getByRole('button', { name: 'Verify sample' }).click()
  await expect(page.getByRole('listitem')).toContainText('Changed: recorded', { timeout: 30_000 })

  const { entries } = await page.evaluate<{ entries: Entry[] }>(readJson('/api/history'))
  expect(entries[0].sha256).toBe(entry.sha256)
})

test('N03: reports a missing file', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  const entry = await downloadMp3(page)
  rmSync(entry.file)

  await page.getByRole('button', { name: 'Verify sample' }).click()
  await expect(page.getByRole('listitem')).toContainText('File missing', { timeout: 30_000 })
})

test('N03: records a baseline for an entry that has none', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  const entry = await downloadMp3(page)
  rewriteHistory(entry, (item) => ({ ...item, sha256: null }))

  await page.getByRole('button', { name: 'Verify sample' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'SHA-256 baseline recorded' })).toBeVisible({
    timeout: 30_000,
  })
  const { entries } = await page.evaluate<{ entries: Entry[] }>(readJson('/api/history'))
  expect(entries[0].sha256).toMatch(/^[0-9a-f]{64}$/)
})

test('N03: reports a file it cannot read', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  const entry = await downloadMp3(page)
  const dir = join(dirname(entry.file), 'read-failure')
  mkdirSync(dir, { recursive: true })
  rewriteHistory(entry, (item) => ({ ...item, file: dir }))

  await page.getByRole('button', { name: 'Verify sample' }).click()
  await expect(page.getByRole('listitem')).toContainText('Cannot read file', { timeout: 30_000 })
})

afterAll(() => {
  fast.close()
})
