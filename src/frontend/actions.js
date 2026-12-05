import { api } from './api.js'

const MAX_URL = 4096
const MAX_FORMAT_ID = 128
const MAX_ID = 128

function httpUrl(value) {
  if (typeof value !== 'string' || value.length > MAX_URL) return null
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function error(code, message) {
  return { error: { code, message } }
}

// The config marks every action schema additionalProperties: false. The agent
// does not enforce that, so an unknown key is refused here instead of being
// silently ignored.
function rejectUnknown(args, allowed) {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) return error('bad_args', `Unknown argument "${key}".`)
  }
  return null
}

function progressText(progress, mode) {
  const label = mode === 'audio' ? 'MP3' : 'Video'
  const percent = Number(progress?.percent) || 0
  return `${label} · ${percent.toFixed(1)}%`
}

function report(call, done, text) {
  try {
    call.progress(done, text)
  } catch {
    // The caller may have stopped listening; the job still runs.
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function cancelJob(jobId) {
  try {
    await api(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' })
  } catch {
    // The job may have finished between the abort check and this request.
  }
}

// The UI polls the same job endpoint. A long action reports the same progress
// to the caller, and a cancelled call stops the yt-dlp child process.
async function waitForJob(jobId, mode, call) {
  report(call, 0, progressText(null, mode))
  while (true) {
    if (call.signal?.aborted) {
      await cancelJob(jobId)
      return error('cancelled', 'The download was cancelled.')
    }
    await sleep(400)
    let job
    try {
      ;({ job } = await api(`/api/jobs/${encodeURIComponent(jobId)}`))
    } catch (failure) {
      return error('failed', failure.message)
    }
    if (job.status === 'done') {
      report(call, 1, progressText({ percent: 100 }, mode))
      return {
        ok: true,
        output: {
          jobId: job.id,
          title: job.title,
          mode: job.mode,
          file: job.file,
          size: job.size,
          sha256: job.sha256 ?? null,
        },
      }
    }
    if (job.status === 'error') return error('failed', job.error || 'The download failed.')
    if (job.status === 'cancelled') return error('cancelled', 'The download was cancelled.')
    const percent = Number(job.progress?.percent) || 0
    report(call, Math.min(0.99, percent / 100), progressText(job.progress, mode))
  }
}

function startDownload(mode) {
  return async (args, call) => {
    if (!args || typeof args !== 'object') return error('bad_args', 'Arguments must be an object.')
    const unknown = rejectUnknown(args, mode === 'video' ? ['url', 'formatId', 'mergeAudio', 'title'] : ['url', 'title'])
    if (unknown) return unknown
    const url = httpUrl(args.url)
    if (!url) return error('bad_args', 'url must be an http(s) URL.')

    let formatId = null
    if (mode === 'video' && args.formatId !== undefined && args.formatId !== null) {
      if (typeof args.formatId !== 'string' || !args.formatId || args.formatId.length > MAX_FORMAT_ID) {
        return error('bad_args', 'formatId must be a short string.')
      }
      formatId = args.formatId
    }
    if (args.mergeAudio !== undefined && typeof args.mergeAudio !== 'boolean') {
      return error('bad_args', 'mergeAudio must be a boolean.')
    }
    if (args.title !== undefined && typeof args.title !== 'string') {
      return error('bad_args', 'title must be a string.')
    }

    let job
    try {
      ;({ job } = await api('/api/download', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          url,
          title: typeof args.title === 'string' && args.title ? args.title : undefined,
          mode,
          formatId,
          mergeAudio: args.mergeAudio === true,
        }),
        signal: call.signal,
      }))
    } catch (failure) {
      return error(call.signal?.aborted ? 'cancelled' : 'failed', failure.message)
    }
    return waitForJob(job.id, mode, call)
  }
}

async function inspectMedia(args, call) {
  if (!args || typeof args !== 'object') return error('bad_args', 'Arguments must be an object.')
  const unknown = rejectUnknown(args, ['url'])
  if (unknown) return unknown
  const url = httpUrl(args.url)
  if (!url) return error('bad_args', 'url must be an http(s) URL.')
  try {
    const info = await api('/api/info', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: call.signal,
    })
    return { ok: true, output: info }
  } catch (failure) {
    return error(call.signal?.aborted ? 'cancelled' : 'failed', failure.message)
  }
}

function openDownload(openEntry) {
  return async (args, call) => {
    if (!args || typeof args !== 'object') return error('bad_args', 'Arguments must be an object.')
    const unknown = rejectUnknown(args, ['id'])
    if (unknown) return unknown
    if (typeof args.id !== 'string' || !args.id || args.id.length > MAX_ID) {
      return error('bad_args', 'id must be a download history id.')
    }
    let entries
    try {
      ;({ entries } = await api('/api/history', { signal: call.signal }))
    } catch (failure) {
      return error('failed', failure.message)
    }
    const entry = entries.find((item) => item.id === args.id)
    if (!entry) return error('failed', `No download has the id ${args.id}.`)
    const result = await openEntry(entry)
    if (!result) return error('failed', 'The file could not be opened.')
    return {
      ok: true,
      output: {
        kind: result.kind,
        url: result.url,
        name: result.name,
        file: result.file,
        preview: result.preview,
        sha256: result.sha256 ?? null,
      },
    }
  }
}

export async function registerActions({ openEntry }) {
  let actions
  try {
    // A computed specifier keeps a runtime without acde:actions (0.1.3) from
    // failing the whole page at import time; there the import rejects and the
    // UI keeps working. Runtimes with actions (1.2.3 and later) register them.
    const specifier = ['acde', 'actions'].join(':')
    ;({ actions } = await import(/* @vite-ignore */ specifier))
  } catch {
    return false
  }
  if (!actions || typeof actions.handle !== 'function') return false
  actions.handle('inspect_media', inspectMedia)
  actions.handle('download_media', startDownload('video'))
  actions.handle('download_audio', startDownload('audio'))
  actions.handle('open_download', openDownload(openEntry))
  return true
}
