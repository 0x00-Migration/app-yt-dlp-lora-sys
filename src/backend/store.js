import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { historyFile } from './paths.js'

const jobs = new Map()
const children = new Map()
const HISTORY_LIMIT = 200

export function createJob(fields) {
  const job = {
    id: randomUUID(),
    status: 'queued',
    progress: { downloaded: 0, total: null, speed: null, eta: null, percent: 0 },
    file: null,
    size: null,
    error: null,
    createdAt: new Date().toISOString(),
    finishedAt: null,
    ...fields,
  }
  jobs.set(job.id, job)
  return job
}

export function getJob(id) {
  return jobs.get(id) ?? null
}

export function setChild(id, child) {
  children.set(id, child)
}

export function getChild(id) {
  return children.get(id) ?? null
}

export function dropChild(id) {
  children.delete(id)
}

export function killAllChildren() {
  for (const child of children.values()) child.kill('SIGTERM')
}

export function publicJob(job) {
  return {
    id: job.id,
    url: job.url,
    title: job.title,
    mode: job.mode,
    status: job.status,
    progress: job.progress,
    file: job.file,
    size: job.size,
    sha256: job.sha256 ?? null,
    error: job.error,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  }
}

export function readHistory() {
  try {
    const parsed = JSON.parse(readFileSync(historyFile(), 'utf8'))
    if (!Array.isArray(parsed)) return []
    // Entries written before N02 have no tags; the array is added on read so
    // every caller sees the same shape.
    return parsed.map((entry) => ({
      ...entry,
      tags: Array.isArray(entry.tags) ? entry.tags.filter((tag) => typeof tag === 'string') : [],
    }))
  } catch {
    return []
  }
}

function writeHistory(list) {
  const file = historyFile()
  // A unique temporary name keeps two writers from overwriting each other's
  // half-written file before the rename.
  const temp = `${file}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(list.slice(0, HISTORY_LIMIT), null, 2))
  renameSync(temp, file)
}

export function addHistory(entry) {
  // One job makes one history entry even if a resumed job finishes twice.
  const list = readHistory().filter((item) => item.id !== entry.id)
  list.unshift(entry)
  writeHistory(list)
}

export function updateHistory(id, patch) {
  const list = readHistory()
  const index = list.findIndex((item) => item.id === id)
  if (index === -1) return null
  list[index] = { ...list[index], ...patch }
  writeHistory(list)
  return list[index]
}
