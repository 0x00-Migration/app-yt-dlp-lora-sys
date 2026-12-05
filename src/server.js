import { readdirSync, realpathSync, statSync } from 'node:fs'
import { basename, extname, join, sep } from 'node:path'
import { binaries, run } from './backend/engine/binaries.js'
import { inspect, startDownload } from './backend/engine/ytdlp.js'
import { hashFile, verifyEntry } from './backend/integrity.js'
import { cacheDir, dataDir, downloadsDir } from './backend/paths.js'
import { killPreviews, playbackKind, preparePlayback } from './backend/playback.js'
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
  updateHistory,
} from './backend/store.js'
import { normalizeTags } from './backend/tags.js'
import { historyCsv } from './backend/csv.js'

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

// Hashing runs after the file is complete. A hash failure does not fail the
// download; the history entry stays without a baseline and verify reports the
// unreadable file.
async function finishDownload(job, found) {
  if (job.status === 'cancelled') return
  try {
    job.file = found.file
    job.size = statSync(found.file).size
    let sha256 = null
    try {
      sha256 = await hashFile(found.file)
    } catch {
      sha256 = null
    }
    if (job.status === 'cancelled') return
    job.sha256 = sha256
    job.progress = { ...job.progress, percent: 100, downloaded: job.size }
    job.status = 'done'
    job.finishedAt = new Date().toISOString()
    addHistory({
      id: job.id,
      title: job.title,
      url: job.url,
      mode: job.mode,
      file: job.file,
      size: job.size,
      sha256,
      finishedAt: job.finishedAt,
    })
  } catch (error) {
    job.status = 'error'
    job.error = error.message
    job.finishedAt = new Date().toISOString()
  }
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
        void finishDownload(job, found)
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

function historyFile(entry) {
  const file = realpathSync(entry.file)
  if (!file.startsWith(realpathSync(downloadsDir()) + sep)) {
    throw new Error('file is outside the download folder')
  }
  statSync(file)
  return file
}

async function open(request) {
  const input = await body(request)
  const entry = readHistory().find((item) => item.id === input?.id)
  if (!entry) return fail('history entry not found', 404)

  let file
  try {
    file = historyFile(entry)
  } catch (error) {
    return fail(`file is not available: ${error.message}`, 404)
  }

  const kind = playbackKind(entry)
  try {
    const prepared = await preparePlayback(file, kind)
    return json({
      ok: true,
      kind,
      url: `/api/play/${encodeURIComponent(entry.id)}`,
      name: basename(prepared.file),
      preview: prepared.preview,
      file,
      sha256: typeof entry.sha256 === 'string' ? entry.sha256 : null,
    })
  } catch (error) {
    return fail(error.message, 500)
  }
}

function csv() {
  return new Response(historyCsv(readHistory()), {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="ytdlp-history.csv"',
    },
  })
}

// Tags are matched exactly, after the same trim the editor applies, so a
// filter picked from the list always finds its entries.
function listHistory(request) {
  const url = new URL(request.url)
  const tag = url.searchParams.get('tag')?.trim()
  const entries = readHistory()
  return json({ entries: tag ? entries.filter((entry) => entry.tags.includes(tag)) : entries })
}

async function setTags(request, id) {
  const input = await body(request)
  const result = normalizeTags(input?.tags)
  if (result.error) return fail(result.error)
  const entry = updateHistory(id, { tags: result.tags })
  return entry ? json({ entry }) : fail('history entry not found', 404)
}

async function verify(id) {
  const result = await verifyEntry(id)
  if (result.status === 'not-found') return fail('history entry not found', 404)
  if (result.status === 'missing') return json({ ok: false, status: 'missing', error: 'file is missing' }, 404)
  if (result.status === 'unreadable') {
    return json({ ok: false, status: 'unreadable', error: result.error }, 500)
  }
  if (result.status === 'changed') {
    return json({ ok: false, status: 'changed', expected: result.expected, actual: result.actual }, 409)
  }
  return json({ ok: true, status: result.status, sha256: result.sha256 })
}

async function play(request, id) {
  const entry = readHistory().find((item) => item.id === id)
  if (!entry) return fail('history entry not found', 404)

  let file
  try {
    file = historyFile(entry)
  } catch (error) {
    return fail(`file is not available: ${error.message}`, 404)
  }

  try {
    const prepared = await preparePlayback(file, playbackKind(entry))
    return streamFile(request, prepared.file)
  } catch (error) {
    return fail(error.message, 500)
  }
}

// The player serves the downloaded file or the prepared preview, so these two
// types cover every response.
const MEDIA_TYPES = {
  '.mp3': 'audio/mpeg',
  '.webm': 'video/webm',
}

function streamFile(request, file) {
  let stat
  try {
    stat = statSync(file)
  } catch (error) {
    return fail(`file is not available: ${error.message}`, 404)
  }
  if (!stat.isFile()) return fail('file is not available', 404)

  const size = stat.size
  const range = request.headers.get('range')
  let start = 0
  let end = size - 1
  let status = 200
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (!match || (match[1] === '' && match[2] === '')) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
    }
    if (match[1] === '') {
      start = Math.max(0, size - Number(match[2]))
    } else {
      start = Number(match[1])
      if (match[2]) end = Number(match[2])
    }
    if (start > end || start >= size) {
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
    }
    end = Math.min(end, size - 1)
    status = 206
  }

  const headers = {
    'content-type': MEDIA_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': String(end - start + 1),
    'accept-ranges': 'bytes',
  }
  if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${size}`
  if (request.method === 'HEAD') return new Response(null, { status, headers })
  // A Node stream makes Bun send chunked encoding and drop content-length,
  // which leaves media players without a known duration. Bun.file keeps the
  // length and streams lazily.
  return new Response(Bun.file(file).slice(start, end + 1), { status, headers })
}

async function route(request) {
  const url = new URL(request.url)
  const path = url.pathname

  if (request.method === 'GET' && path === '/api/health') return json(await health())
  if (request.method === 'GET' && path === '/api/history.csv') return csv()
  if (request.method === 'GET' && path === '/api/history') return listHistory(request)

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

  const verifyMatch = path.match(/^\/api\/history\/([^/]+)\/verify$/)
  if (verifyMatch && request.method === 'POST') {
    return verify(decodeURIComponent(verifyMatch[1]))
  }

  const tagsMatch = path.match(/^\/api\/history\/([^/]+)\/tags$/)
  if (tagsMatch && request.method === 'PATCH') {
    return setTags(request, decodeURIComponent(tagsMatch[1]))
  }

  const playMatch = path.match(/^\/api\/play\/([^/]+)$/)
  if (playMatch && (request.method === 'GET' || request.method === 'HEAD')) {
    return play(request, decodeURIComponent(playMatch[1]))
  }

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
  killPreviews()
  setTimeout(() => process.exit(0), 500)
})
