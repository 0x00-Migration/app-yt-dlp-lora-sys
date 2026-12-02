import { openPath } from 'acde:openPath'

const healthEl = document.querySelector('#health')
const form = document.querySelector('#inspect-form')
const urlInput = document.querySelector('#url')
const inspectButton = document.querySelector('#inspect-button')
const messageEl = document.querySelector('#message')
const mediaEl = document.querySelector('#media')
const titleEl = document.querySelector('#title')
const metaEl = document.querySelector('#meta')
const formatSelect = document.querySelector('#format')
const downloadVideo = document.querySelector('#download-video')
const downloadAudio = document.querySelector('#download-audio')
const progressBox = document.querySelector('#progress-box')
const progressEl = document.querySelector('#progress')
const progressText = document.querySelector('#progress-text')
const cancelButton = document.querySelector('#cancel')
const historyEl = document.querySelector('#history')
const historyEmpty = document.querySelector('#history-empty')

let media = null
let pollTimer = null
let activeJob = null

function say(text, isError = false) {
  messageEl.textContent = text
  messageEl.dataset.error = isError ? 'true' : 'false'
}

async function api(path, options) {
  const response = await fetch(path, options)
  let data = null
  try {
    data = await response.json()
  } catch {
    data = { error: `HTTP ${response.status}` }
  }
  if (!response.ok) throw new Error(data?.error ?? `HTTP ${response.status}`)
  return data
}

function bytes(value) {
  if (!value) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

function duration(seconds) {
  if (!seconds) return null
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

async function loadHealth() {
  try {
    const health = await api('/api/health')
    const tools = health.binaries
    if (health.ok) {
      healthEl.textContent = `${tools.ytdlp.version} · ${tools.ffmpeg.version.split(' ').slice(0, 3).join(' ')}`
    } else {
      healthEl.textContent = `Runtime unavailable: ${tools.error ?? 'a bundled program failed to start'}`
    }
    healthEl.dataset.ok = health.ok ? 'true' : 'false'
  } catch (error) {
    healthEl.textContent = `Runtime unavailable: ${error.message}`
    healthEl.dataset.ok = 'false'
  }
}

function renderFormats(info) {
  formatSelect.replaceChildren()
  if (info.formats.length === 0) {
    const option = document.createElement('option')
    option.value = ''
    option.textContent = 'Best available'
    formatSelect.append(option)
    return
  }
  info.formats.forEach((format, index) => {
    const option = document.createElement('option')
    option.value = String(index)
    option.textContent = format.label
    formatSelect.append(option)
  })
  const combined = info.formats.findIndex(
    (format) => format.vcodec && format.vcodec !== 'none' && format.acodec && format.acodec !== 'none',
  )
  formatSelect.value = String(combined >= 0 ? combined : 0)
}

function renderMedia(info) {
  media = info
  titleEl.textContent = info.title
  const parts = [info.extractor, info.duration ? duration(info.duration) : null, `${info.formats.length} formats`]
  metaEl.textContent = parts.filter(Boolean).join(' · ')
  renderFormats(info)
  mediaEl.hidden = false
  downloadVideo.disabled = false
  downloadAudio.disabled = false
}

function setBusy(busy) {
  inspectButton.disabled = busy
  inspectButton.textContent = busy ? 'Inspecting…' : 'Inspect'
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const url = urlInput.value.trim()
  if (!url) return
  say('Inspecting…')
  setBusy(true)
  mediaEl.hidden = true
  downloadVideo.disabled = true
  downloadAudio.disabled = true
  try {
    const info = await api('/api/info', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    renderMedia(info)
    say('')
  } catch (error) {
    say(error.message, true)
  } finally {
    setBusy(false)
  }
})

function stopPolling() {
  if (pollTimer) clearInterval(pollTimer)
  pollTimer = null
}

function renderProgress(job) {
  const { downloaded, total, speed, eta, percent } = job.progress
  progressEl.value = Math.max(0, Math.min(100, percent || 0))
  const parts = [`${(percent || 0).toFixed(1)}%`]
  if (total) parts.push(`${bytes(downloaded)} / ${bytes(total)}`)
  else parts.push(bytes(downloaded))
  if (speed) parts.push(`${bytes(speed)}/s`)
  if (eta) parts.push(`ETA ${duration(eta)}`)
  progressText.textContent = `${job.mode === 'audio' ? 'MP3' : 'Video'} · ${parts.join(' · ')}`
}

function finishJob(job) {
  stopPolling()
  activeJob = null
  cancelButton.disabled = true
  if (job.status === 'done') {
    say(`Saved ${job.file} (${bytes(job.size)})`)
    progressBox.hidden = true
    loadHistory()
  } else if (job.status === 'cancelled') {
    say('Download cancelled')
    progressBox.hidden = true
  } else {
    say(job.error || 'Download failed', true)
    progressBox.hidden = true
  }
}

async function pollJob() {
  if (!activeJob) return
  try {
    const { job } = await api(`/api/jobs/${activeJob}`)
    renderProgress(job)
    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') finishJob(job)
  } catch (error) {
    stopPolling()
    activeJob = null
    say(error.message, true)
  }
}

async function startDownload(mode) {
  if (!media) return
  const index = formatSelect.value
  const format = index === '' ? null : media.formats[Number(index)]
  say('Starting download…')
  progressBox.hidden = false
  progressEl.value = 0
  progressText.textContent = mode === 'audio' ? 'MP3 · starting…' : 'Video · starting…'
  cancelButton.disabled = false
  try {
    const { job } = await api('/api/download', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: media.webpageUrl,
        title: media.title,
        mode,
        formatId: mode === 'audio' ? null : (format?.formatId ?? null),
        mergeAudio: mode === 'video' && Boolean(format?.mergeAudio),
      }),
    })
    activeJob = job.id
    stopPolling()
    pollTimer = setInterval(pollJob, 500)
    pollJob()
  } catch (error) {
    progressBox.hidden = true
    say(error.message, true)
  }
}

downloadVideo.addEventListener('click', () => startDownload('video'))
downloadAudio.addEventListener('click', () => startDownload('audio'))

cancelButton.addEventListener('click', async () => {
  if (!activeJob) return
  cancelButton.disabled = true
  try {
    await api(`/api/jobs/${activeJob}/cancel`, { method: 'POST' })
  } catch (error) {
    say(error.message, true)
  }
})

async function loadHistory() {
  try {
    const { entries } = await api('/api/history')
    historyEl.replaceChildren()
    historyEmpty.hidden = entries.length > 0
    for (const entry of entries) {
      const item = document.createElement('li')
      const text = document.createElement('div')
      const title = document.createElement('p')
      title.className = 'history-title'
      title.textContent = entry.title
      const meta = document.createElement('p')
      meta.className = 'history-meta'
      meta.textContent = [
        entry.mode === 'audio' ? 'MP3' : 'Video',
        bytes(entry.size),
        new Date(entry.finishedAt).toLocaleString(),
      ].join(' · ')
      text.append(title, meta)
      const open = document.createElement('button')
      open.type = 'button'
      open.textContent = 'Open'
      open.setAttribute('aria-label', `Open ${entry.title}`)
      open.addEventListener('click', async () => {
        try {
          const result = await api('/api/open', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: entry.id }),
          })
          await openPath(result.file)
          say(`Opened ${result.file}`)
        } catch (error) {
          say(error.message, true)
        }
      })
      item.append(text, open)
      historyEl.append(item)
    }
  } catch (error) {
    say(error.message, true)
  }
}

loadHealth()
loadHistory()
