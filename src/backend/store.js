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
    error: job.error,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  }
}

export function readHistory() {
  try {
    const parsed = JSON.parse(readFileSync(historyFile(), 'utf8'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function addHistory(entry) {
  const list = readHistory()
  list.unshift(entry)
  const file = historyFile()
  const temp = `${file}.tmp`
  writeFileSync(temp, JSON.stringify(list.slice(0, HISTORY_LIMIT), null, 2))
  renameSync(temp, file)
}
