import { expect, test } from 'bun:test'
import { historyCsv } from '../src/backend/csv.js'

const header = 'id,title,mode,file,size,sha256,tags,createdAt,finishedAt'

function lines(text) {
  return text.split('\r\n')
}

function entry(overrides = {}) {
  return {
    id: 'job-1',
    title: 'clip',
    mode: 'video',
    file: '/downloads/clip.mp4',
    size: 1234,
    sha256: 'abc',
    tags: ['work', 'music'],
    createdAt: '2026-12-05T00:00:00.000Z',
    finishedAt: '2026-12-05T00:01:00.000Z',
    ...overrides,
  }
}

test('historyCsv starts with a BOM, writes the header, and ends with CRLF', () => {
  const text = historyCsv([])
  expect(text.startsWith('﻿')).toBe(true)
  expect(text).toBe(`﻿${header}\r\n`)
})

test('historyCsv writes every column and joins tags with a semicolon', () => {
  const text = historyCsv([entry()])
  expect(lines(text)[1]).toBe(
    'job-1,clip,video,/downloads/clip.mp4,1234,abc,work;music,2026-12-05T00:00:00.000Z,2026-12-05T00:01:00.000Z',
  )
})

test('historyCsv quotes commas, quotes, and newlines', () => {
  const text = historyCsv([entry({ title: 'a,b "quoted"\nnext' })])
  expect(lines(text)[1]).toContain('"a,b ""quoted""\nnext"')
})

test('historyCsv prefixes formula starts with an apostrophe', () => {
  for (const value of ['=SUM(A1)', '+1', '-1', '@cmd', '\tcmd']) {
    const text = historyCsv([entry({ title: value })])
    expect(lines(text)[1]).toContain(`'${value}`)
  }
})

test('historyCsv leaves numbers and the header untouched by the formula guard', () => {
  const text = historyCsv([entry({ size: -5, sha256: '-hash' })])
  expect(lines(text)[1]).toContain(',-5,')
  expect(lines(text)[1]).toContain(",'-hash,")
  expect(lines(text)[0]).toBe(`﻿${header}`)
})

test('historyCsv keeps Chinese text and empty fields', () => {
  const text = historyCsv([entry({ title: '中文, 标题', tags: [], file: null, sha256: null })])
  expect(lines(text)[1]).toBe(
    'job-1,"中文, 标题",video,,1234,,,2026-12-05T00:00:00.000Z,2026-12-05T00:01:00.000Z',
  )
})
