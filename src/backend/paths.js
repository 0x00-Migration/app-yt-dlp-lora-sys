import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

function ensure(dir) {
  mkdirSync(dir, { recursive: true })
  return dir
}

export function dataDir() {
  return ensure(process.env.ACDE_APP_DATA || join(process.cwd(), '.data'))
}

export function downloadsDir() {
  return ensure(join(dataDir(), 'downloads'))
}

export function cacheDir() {
  return ensure(join(dataDir(), 'cache'))
}

export function historyFile() {
  return join(dataDir(), 'history.json')
}

export function jobsFile() {
  return join(dataDir(), 'jobs.json')
}
