import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { historyFile, jobsFile } from './paths.js'

const jobs = new Map()
const children = new Map()
const HISTORY_LIMIT = 200
const FINISHED_LIMIT = 50
const FINISHED_TTL = 7 * 24 * 60 * 60 * 1000
const TERMINAL = new Set(['done', 'error', 'cancelled'])
const KNOWN_STATUS = new Set(['queued', 'running', 'interrupted', 'done', 'error', 'cancelled'])

export function createJob(fields) {
  const job = {
    id: randomUUID(),
    status: 'queued',
    progress: { downloaded: 0, total: null, speed: null, eta: null, percent: 0 },
    file: null,
    size: null,
    sha256: null,
    error: null,
    formatId: null,
    mergeAudio: false,
    createdAt: new Date().toISOString(),
    finishedAt: null,
    ...fields,
  }
  jobs.set(job.id, job)
  saveJobs()
  return job
}

export function getJob(id) {
  return jobs.get(id) ?? null
}

export function listJobs() {
  return [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

// Tasks are written on every state change so a restart can see them. Only the
// persisted fields are written; the child process handle stays in memory.
function record(job) {
  return {
    id: job.id,
    url: job.url,
    title: job.title,
    mode: job.mode,
    formatId: job.formatId ?? null,
    mergeAudio: job.mergeAudio === true,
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

function validProgress(progress) {
  const value = progress && typeof progress === 'object' ? progress : {}
  return {
    downloaded: Number(value.downloaded) || 0,
    total: Number(value.total) || null,
    speed: Number(value.speed) || null,
    eta: Number(value.eta) || null,
    percent: Number(value.percent) || 0,
  }
}

function writeJobs(list) {
  const file = jobsFile()
  const temp = `${file}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(list, null, 2))
  renameSync(temp, file)
}

export function saveJobs() {
  writeJobs([...jobs.values()].map(record))
}

// A process that stopped while a download ran leaves a `running` record. The
// child is gone, so the job becomes `interrupted` and keeps its last progress
// and .part file until the user resumes it.
export function loadJobs() {
  let parsed = []
  try {
    const value = JSON.parse(readFileSync(jobsFile(), 'utf8'))
    if (Array.isArray(value)) parsed = value
  } catch {
    parsed = []
  }
  jobs.clear()
  for (const raw of parsed) {
    if (!raw || typeof raw.id !== 'string' || typeof raw.url !== 'string') continue
    jobs.set(raw.id, {
      id: raw.id,
      url: raw.url,
      title: typeof raw.title === 'string' && raw.title ? raw.title : raw.url,
      mode: raw.mode === 'audio' ? 'audio' : 'video',
      formatId: typeof raw.formatId === 'string' ? raw.formatId : null,
      mergeAudio: raw.mergeAudio === true,
      status:
        raw.status === 'running' || !KNOWN_STATUS.has(raw.status) ? 'interrupted' : raw.status,
      progress: validProgress(raw.progress),
      file: typeof raw.file === 'string' ? raw.file : null,
      size: Number(raw.size) || null,
      sha256: typeof raw.sha256 === 'string' ? raw.sha256 : null,
      error: typeof raw.error === 'string' ? raw.error : null,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(),
      finishedAt: typeof raw.finishedAt === 'string' ? raw.finishedAt : null,
    })
  }
  cleanupJobs()
  saveJobs()
  return listJobs()
}

// Finished tasks are pruned; unfinished tasks are always kept. Pruning drops
// records only, never media files.
export function cleanupJobs(now = Date.now()) {
  const finished = listJobs()
    .filter((job) => TERMINAL.has(job.status))
    .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))
  const keep = new Set()
  for (const job of finished) {
    if (keep.size >= FINISHED_LIMIT) break
    const at = Date.parse(job.finishedAt)
    if (Number.isFinite(at) && now - at > FINISHED_TTL) continue
    keep.add(job.id)
  }
  for (const job of [...jobs.values()]) {
    if (TERMINAL.has(job.status) && !keep.has(job.id)) jobs.delete(job.id)
  }
}

// Only an interrupted task can resume: a queued or running task is already
// scheduled, and a finished one must not download again.
export function requeueInterrupted(id) {
  const job = jobs.get(id)
  if (!job) return { error: 'job not found', status: 404 }
  if (job.status !== 'interrupted') {
    return { error: 'only an interrupted task can be resumed', status: 409 }
  }
  job.status = 'queued'
  job.error = null
  job.finishedAt = null
  saveJobs()
  return { job }
}

// Called on SIGTERM before the child is killed, so the persisted progress is
// the last one yt-dlp reported.
export function interruptRunning() {
  let changed = false
  for (const job of jobs.values()) {
    if (job.status === 'running') {
      job.status = 'interrupted'
      changed = true
    }
  }
  return changed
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
