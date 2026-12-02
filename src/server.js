import { readdirSync, realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { binaries, run } from './backend/engine/binaries.js'
import { inspect, startDownload } from './backend/engine/ytdlp.js'
import { cacheDir, dataDir, downloadsDir } from './backend/paths.js'
import {
  addHistory,
  createJob,
  dropChild,
  getChild,
  getJob,
  killAllChildren,
  publicJob,
  readHistory,
  setChild,
} from './backend/store.js'

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

function fail(message, status = 400) {
  return json({ error: message }, status)
}

async function body(request) {
  try {
    return await request.json()
  } catch {
    return null
  }
}

function mediaUrl(value) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function firstLine(text) {
  return text.split('\n')[0].trim()
}

async function health() {
  const checks = {}
  let bins = null
  try {
    bins = await binaries()
    const [ytdlp, ffmpeg, ffprobe] = await Promise.all([
      run(bins.ytdlp, ['--version'], 15_000),
      run(bins.ffmpeg, ['-version'], 15_000),
      run(bins.ffprobe, ['-version'], 15_000),
    ])
    checks.ytdlp = { exitCode: ytdlp.code, version: firstLine(ytdlp.stdout) || firstLine(ytdlp.stderr) }
    checks.ffmpeg = { exitCode: ffmpeg.code, version: firstLine(ffmpeg.stdout) || firstLine(ffmpeg.stderr) }
    checks.ffprobe = { exitCode: ffprobe.code, version: firstLine(ffprobe.stdout) || firstLine(ffprobe.stderr) }
  } catch (error) {
    checks.error = error.message
  }

  return {
    ok: Boolean(bins) && Object.values(checks).every((check) => check.exitCode === 0),
    binaries: bins ? { dir: bins.dir, ...checks } : checks,
    runtime: {
      platform: process.platform,
      arch: process.arch,
      bun: typeof Bun !== 'undefined' ? Bun.version : null,
      node: process.versions.node,
    },
    dirs: { data: dataDir(), downloads: downloadsDir(), cache: cacheDir() },
  }
}

function newestDownload(since) {
  const dir = downloadsDir()
  let best = null
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.part') || name.endsWith('.ytdl')) continue
    const file = join(dir, name)
    const stat = statSync(file)
    if (!stat.isFile() || stat.mtimeMs < since) continue
    if (!best || stat.mtimeMs > best.mtimeMs) best = { file, mtimeMs: stat.mtimeMs, size: stat.size }
  }
  return best
}

function download(request) {
  return body(request).then(async (input) => {
    const url = mediaUrl(input?.url)
    if (!url) return fail('url must be an http(s) URL')
    const mode = input?.mode === 'audio' ? 'audio' : 'video'
    const formatId = typeof input?.formatId === 'string' && input.formatId ? input.formatId : null
    const mergeAudio = input?.mergeAudio === true

    const job = createJob({
      url,
      title: typeof input?.title === 'string' && input.title ? input.title : url,
      mode,
    })
    const startedAt = Date.now()

    startDownload({ url, formatId, mode, mergeAudio }, {
      onProgress(progress) {
        job.progress = progress
      },
      onFile(file) {
        job.file = file
      },
      onDone() {
        if (job.status === 'cancelled') return
        let found = job.file ? { file: job.file } : null
        if (!found) found = newestDownload(startedAt - 2000)
        if (!found) {
          job.status = 'error'
          job.error = 'yt-dlp exited successfully but produced no file'
          job.finishedAt = new Date().toISOString()
          return
        }
        try {
          job.file = found.file
          job.size = statSync(found.file).size
          job.status = 'done'
          job.progress = { ...job.progress, percent: 100, downloaded: job.size }
          job.finishedAt = new Date().toISOString()
          addHistory({
            id: job.id,
            title: job.title,
            url: job.url,
            mode: job.mode,
            file: job.file,
            size: job.size,
            finishedAt: job.finishedAt,
          })
        } catch (error) {
          job.status = 'error'
          job.error = error.message
          job.finishedAt = new Date().toISOString()
        }
      },
      onError(message) {
        if (job.status === 'cancelled') return
        job.status = 'error'
        job.error = message
        job.finishedAt = new Date().toISOString()
      },
    })
      .then((child) => {
        setChild(job.id, child)
        job.status = 'running'
        child.on('close', () => dropChild(job.id))
      })
      .catch((error) => {
        job.status = 'error'
        job.error = error.message
        job.finishedAt = new Date().toISOString()
      })

    return json({ job: publicJob(job) }, 202)
  })
}

function cancel(id) {
  const job = getJob(id)
  if (!job) return fail('job not found', 404)
  if (job.status === 'done' || job.status === 'error') return fail('job already finished', 409)
  job.status = 'cancelled'
  job.finishedAt = new Date().toISOString()
  const child = getChild(id)
  if (child) {
    child.kill('SIGTERM')
    setTimeout(() => child.kill('SIGKILL'), 3000).unref()
  }
  return json({ job: publicJob(job) })
}

async function open(request) {
  const input = await body(request)
  const entry = readHistory().find((item) => item.id === input?.id)
  if (!entry) return fail('history entry not found', 404)

  try {
    const file = realpathSync(entry.file)
    if (!file.startsWith(realpathSync(downloadsDir()) + sep)) return fail('file is outside the download folder')
    statSync(file)
    return json({ ok: true, file })
  } catch (error) {
    return fail(`file is not available: ${error.message}`, 404)
  }
}

async function route(request) {
  const url = new URL(request.url)
  const path = url.pathname

  if (request.method === 'GET' && path === '/api/health') return json(await health())
  if (request.method === 'GET' && path === '/api/history') return json({ entries: readHistory() })

  if (request.method === 'POST' && path === '/api/info') {
    const input = await body(request)
    const url = mediaUrl(input?.url)
    if (!url) return fail('url must be an http(s) URL')
    try {
      return json(await inspect(url))
    } catch (error) {
      return fail(error.message, 502)
    }
  }

  if (request.method === 'POST' && path === '/api/download') return download(request)
  if (request.method === 'POST' && path === '/api/open') return open(request)

  const match = path.match(/^\/api\/jobs\/([^/]+)$/)
  if (match && request.method === 'GET') {
    const job = getJob(match[1])
    return job ? json({ job: publicJob(job) }) : fail('job not found', 404)
  }
  const cancelMatch = path.match(/^\/api\/jobs\/([^/]+)\/cancel$/)
  if (cancelMatch && request.method === 'POST') return cancel(cancelMatch[1])

  return fail('not found', 404)
}

export default {
  fetch(request) {
    return route(request).catch((error) => fail(error.message, 500))
  },
}

process.on('SIGTERM', () => {
  killAllChildren()
  setTimeout(() => process.exit(0), 500)
})
