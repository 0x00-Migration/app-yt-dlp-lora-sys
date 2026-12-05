import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let dir
let store

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ytdlp-jobs-'))
  process.env.ACDE_APP_DATA = dir
  store = await import('../src/backend/store.js')
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

function record(overrides = {}) {
  return {
    id: 'job-1',
    url: 'http://127.0.0.1:1/sample.mp4',
    title: 'Sample',
    mode: 'video',
    formatId: null,
    mergeAudio: false,
    status: 'done',
    progress: { downloaded: 0, total: null, speed: null, eta: null, percent: 0 },
    file: null,
    size: null,
    sha256: null,
    error: null,
    createdAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    ...overrides,
  }
}

function seed(records) {
  writeFileSync(join(dir, 'jobs.json'), JSON.stringify(records))
  return records
}

function persisted() {
  return JSON.parse(readFileSync(join(dir, 'jobs.json'), 'utf8'))
}

test('createJob writes a queued record with its parameters', () => {
  const job = store.createJob({
    url: 'http://127.0.0.1:1/a.mp4',
    title: 'A',
    mode: 'audio',
    formatId: null,
    mergeAudio: false,
  })
  const saved = persisted().find((item) => item.id === job.id)
  expect(saved.status).toBe('queued')
  expect(saved.mode).toBe('audio')
  expect(saved.url).toBe('http://127.0.0.1:1/a.mp4')
})

test('loadJobs turns a running task into interrupted and keeps its progress', () => {
  seed([record({ status: 'running', progress: { downloaded: 2048, total: 4096, percent: 50 } })])
  const jobs = store.loadJobs()
  expect(jobs).toHaveLength(1)
  expect(jobs[0].status).toBe('interrupted')
  expect(jobs[0].progress.downloaded).toBe(2048)
  expect(persisted()[0].status).toBe('interrupted')
})

test('loadJobs keeps a queued task queued', () => {
  seed([record({ status: 'queued', finishedAt: null })])
  expect(store.loadJobs()[0].status).toBe('queued')
})

test('loadJobs prunes finished tasks older than seven days', () => {
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
  seed([
    record({ id: 'old', finishedAt: old }),
    record({ id: 'recent', finishedAt: new Date().toISOString() }),
  ])
  expect(store.loadJobs().map((job) => job.id)).toEqual(['recent'])
})

test('loadJobs keeps at most fifty finished tasks, newest first', () => {
  const now = Date.now()
  const records = Array.from({ length: 55 }, (_, index) =>
    record({ id: `job-${index}`, finishedAt: new Date(now - index * 60_000).toISOString() }),
  )
  seed(records)
  const jobs = store.loadJobs()
  expect(jobs).toHaveLength(50)
  expect(jobs.some((job) => job.id === 'job-54')).toBe(false)
  expect(jobs.some((job) => job.id === 'job-49')).toBe(true)
})

test('loadJobs never prunes unfinished tasks', () => {
  const now = Date.now()
  const records = Array.from({ length: 60 }, (_, index) =>
    record({ id: `done-${index}`, finishedAt: new Date(now - index * 60_000).toISOString() }),
  )
  records.push(
    record({ id: 'interrupted', status: 'interrupted', finishedAt: null }),
    record({ id: 'queued', status: 'queued', finishedAt: null }),
  )
  seed(records)
  const jobs = store.loadJobs()
  expect(jobs).toHaveLength(52)
  expect(jobs.some((job) => job.id === 'interrupted')).toBe(true)
  expect(jobs.some((job) => job.id === 'queued')).toBe(true)
})

test('cleanup keeps the media file of a pruned task', () => {
  const downloads = join(dir, 'downloads')
  mkdirSync(downloads, { recursive: true })
  const file = join(downloads, 'keep.mp3')
  writeFileSync(file, 'media')
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
  seed([record({ id: 'old', finishedAt: old, file, size: 5 })])
  store.loadJobs()
  expect(existsSync(file)).toBe(true)
})

test('requeueInterrupted moves an interrupted task back to queued with the same id', () => {
  seed([record({ id: 'job-1', status: 'interrupted', finishedAt: null })])
  store.loadJobs()
  const result = store.requeueInterrupted('job-1')
  expect(result.job.id).toBe('job-1')
  expect(result.job.status).toBe('queued')
  expect(persisted()[0].status).toBe('queued')
})

test('requeueInterrupted refuses a second resume of the same task', () => {
  seed([record({ id: 'job-1', status: 'interrupted', finishedAt: null })])
  store.loadJobs()
  store.requeueInterrupted('job-1')
  expect(store.requeueInterrupted('job-1')).toEqual({
    error: 'only an interrupted task can be resumed',
    status: 409,
  })
})

test('requeueInterrupted refuses a finished task', () => {
  seed([record({ id: 'job-1', status: 'done' })])
  store.loadJobs()
  expect(store.requeueInterrupted('job-1').status).toBe(409)
})

test('requeueInterrupted reports an unknown task', () => {
  seed([])
  store.loadJobs()
  expect(store.requeueInterrupted('missing')).toEqual({ error: 'job not found', status: 404 })
})

test('loadJobs tolerates a corrupt file and rewrites it', () => {
  writeFileSync(join(dir, 'jobs.json'), '{not json')
  expect(store.loadJobs()).toEqual([])
  expect(persisted()).toEqual([])
})

test('loadJobs drops records without an id or url', () => {
  seed([record(), { id: 'no-url' }, { url: 'http://127.0.0.1:1/x.mp4' }])
  expect(store.loadJobs().map((job) => job.id)).toEqual(['job-1'])
})
