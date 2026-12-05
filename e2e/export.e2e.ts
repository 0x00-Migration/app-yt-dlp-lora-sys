import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, type Acde, type AppWindow } from 'acdev/test'
import { ensureSample, root, serveMedia } from './media'
import { readJson } from './page'

const mediaRoot = join(root, '.acde', 'test-media')
const fast = await serveMedia(mediaRoot)
const base = `http://127.0.0.1:${fast.port}`
const dir = mkdtempSync(join(tmpdir(), 'ytdlp-export-'))

ensureSample()

const HEADER = ['id', 'title', 'mode', 'file', 'size', 'sha256', 'tags', 'createdAt', 'finishedAt']

// A small RFC 4180 reader, independent of the exporter, so the test checks the
// bytes rather than the code that wrote them.
function parseCsv(input: string): string[][] {
  // A UTF-8 BOM is a byte-order mark, not part of the first field.
  const text = input.replace(/^﻿/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += char
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

async function download(acde: Acde, title: string) {
  const answer = await acde.action('ytdlp', 'download_audio', { url: `${base}/sample.mp4`, title })
  expect(answer).toMatchObject({ ok: true })
}

async function exportTo(acde: Acde, page: AppWindow, path: string) {
  await acde.chooseSaveFile(path)
  await page.getByRole('button', { name: 'Export CSV' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Exported ytdlp-history.csv' })).toBeVisible({
    timeout: 15_000,
  })
}

test('N04: exports every field with BOM, CRLF and CSV escaping', { timeout: 180_000 }, async ({ acde, app }) => {
  const page = app!
  const title = 'A, "quoted" 标题'
  await download(acde, title)
  await page.reload()

  const { entries } = await page.evaluate<{ entries: { id: string }[] }>(readJson('/api/history'))
  const id = entries[0].id
  const tags = ['标签 "one"', 'second']
  const status = await page.evaluate<number>(`(async () => {
    const response = await fetch('/api/history/${id}/tags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tags: ${JSON.stringify(tags)} }),
    })
    return response.status
  })()`)
  expect(status).toBe(200)

  const headers = await page.evaluate<{ type: string; disposition: string }>(`(async () => {
    const response = await fetch('/api/history.csv')
    return {
      type: response.headers.get('content-type'),
      disposition: response.headers.get('content-disposition'),
    }
  })()`)
  expect(headers.type).toContain('text/csv')
  expect(headers.disposition).toBe('attachment; filename="ytdlp-history.csv"')

  const path = join(dir, 'report.csv')
  await exportTo(acde, page, path)
  const bytes = readFileSync(path)
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf])

  const rows = parseCsv(bytes.toString('utf8'))
  expect(rows[0]).toEqual(HEADER)
  expect(rows).toHaveLength(2)
  const data = rows[1]
  expect(data[1]).toBe(title)
  expect(data[2]).toBe('audio')
  expect(data[3].endsWith('.mp3')).toBe(true)
  expect(Number(data[4])).toBeGreaterThan(0)
  expect(data[6]).toBe(tags.join(';'))
})

test('N04: exports only the header when history is empty', async ({ acde, app }) => {
  const path = join(dir, 'empty.csv')
  await exportTo(acde, app!, path)
  expect(readFileSync(path, 'utf8')).toBe(`﻿${HEADER.join(',')}\r\n`)
})

afterAll(() => {
  fast.close()
  rmSync(dir, { recursive: true, force: true })
})
