import { spawn } from 'node:child_process'
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  statSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataDir } from '../paths.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const NAMES = ['yt-dlp', 'ffmpeg', 'ffprobe']

// The backend runs from different places: the project root during development,
// src/ during dev bundling, and .acde/backend in a built package.
const CANDIDATES = [
  process.env.YTDLP_BIN_DIR,
  // Built package: .acde/backend -> .acde/web/bin
  join(HERE, '..', 'web', 'bin'),
  join(HERE, 'web', 'bin'),
  join(HERE, '..', '..', 'web', 'bin'),
  // Development: project root or src/
  join(HERE, 'public', 'bin'),
  join(HERE, '..', 'public', 'bin'),
  join(HERE, '..', '..', 'public', 'bin'),
].filter(Boolean)

function isExecutable(file) {
  try {
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function hasAll(dir) {
  return NAMES.every((name) => existsSync(join(dir, name)))
}

function makeExecutable(dir) {
  if (NAMES.every((name) => isExecutable(join(dir, name)))) return dir

  const fallback = join(dataDir(), 'bin')
  let target = dir
  try {
    for (const name of NAMES) chmodSync(join(dir, name), 0o755)
  } catch {
    // A read-only package cannot be chmodded; run from a writable copy instead.
    target = fallback
  }
  if (target === fallback) {
    mkdirSync(fallback, { recursive: true })
    for (const name of NAMES) copyFileSync(join(dir, name), join(fallback, name))
    for (const name of NAMES) chmodSync(join(fallback, name), 0o755)
  }
  return target
}

let ready

export function binaries() {
  ready ??= prepare()
  return ready
}

async function prepare() {
  const dir = CANDIDATES.find(hasAll)
  if (!dir) {
    throw new Error(
      'Bundled yt-dlp/ffmpeg/ffprobe not found. Run scripts/fetch-binaries.sh before building.',
    )
  }
  const finalDir = makeExecutable(dir)
  const paths = {
    dir: finalDir,
    ytdlp: join(finalDir, 'yt-dlp'),
    ffmpeg: join(finalDir, 'ffmpeg'),
    ffprobe: join(finalDir, 'ffprobe'),
  }
  for (const name of NAMES) statSync(join(finalDir, name))
  return paths
}

export function run(file, args, timeout = 120_000, onSpawn) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    onSpawn?.(child)
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeout)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: error.message })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({
        code: timedOut ? -1 : (code ?? -1),
        stdout,
        stderr: timedOut ? `${stderr}\ntimed out after ${timeout} ms` : stderr,
      })
    })
  })
}
