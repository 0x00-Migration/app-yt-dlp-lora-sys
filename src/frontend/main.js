import { api } from './api.js'
import { registerActions } from './actions.js'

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
const historyFilter = document.querySelector('#history-filter')
const exportButton = document.querySelector('#export-csv')
const tasksSection = document.querySelector('#tasks-section')
const tasksEl = document.querySelector('#tasks')
const tagsDialog = document.querySelector('#tags-dialog')
const tagsForm = document.querySelector('#tags-form')
const tagsInput = document.querySelector('#tags-input')
const tagsStatus = document.querySelector('#tags-status')
const tagsSave = document.querySelector('#tags-save')
const tagsCancel = document.querySelector('#tags-cancel')
const playerDialog = document.querySelector('#player-dialog')
const playerTitle = document.querySelector('#player-title')
const playerStatus = document.querySelector('#player-status')
const playerMedia = document.querySelector('#player-media')
const playerAudio = document.querySelector('#player-audio')
const playerToggle = document.querySelector('#player-toggle')
const playerSeek = document.querySelector('#player-seek')
const playerTime = document.querySelector('#player-time')
const playerClose = document.querySelector('#player-close')

let media = null
let pollTimer = null
let activeJob = null
let starting = false
let currentPlayer = null
let playerToken = 0
let currentTag = ''
let editingEntry = null
let historyToken = 0

function say(text, isError = false) {
  messageEl.textContent = text
  messageEl.dataset.error = isError ? 'true' : 'false'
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
  setDownloadBusy(false)
}

function setBusy(busy) {
  inspectButton.disabled = busy
  inspectButton.textContent = busy ? 'Inspecting…' : 'Inspect'
}

// One download at a time: the buttons stay disabled from the first click
// until the active job finishes, including the gap before the backend replies.
function setDownloadBusy(busy) {
  const locked = busy || Boolean(activeJob) || starting || !media
  downloadVideo.disabled = locked
  downloadAudio.disabled = locked
  formatSelect.disabled = locked
}

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const url = urlInput.value.trim()
  if (!url) return
  say('Inspecting…')
  setBusy(true)
  mediaEl.hidden = true
  setDownloadBusy(true)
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

const TASK_STATUS = { queued: 'Queued', running: 'Downloading', interrupted: 'Interrupted' }

function taskMeta(job) {
  const mode = job.mode === 'audio' ? 'MP3' : 'Video'
  const status = TASK_STATUS[job.status] ?? job.status
  const percent = job.status === 'queued' ? '' : ` · ${(job.progress?.percent || 0).toFixed(1)}%`
  return `${mode} · ${status}${percent}`
}

let taskSignature = null
const taskRows = new Map()

function renderTasks(jobs) {
  const active = jobs.filter((job) => TASK_STATUS[job.status])
  const signature = active.map((job) => `${job.id}:${job.status}`).join('|')
  if (signature !== taskSignature) {
    taskSignature = signature
    tasksEl.replaceChildren()
    taskRows.clear()
    tasksSection.hidden = active.length === 0
    for (const job of active) {
      const item = document.createElement('li')
      const text = document.createElement('div')
      const title = document.createElement('div')
      title.className = 'task-title'
      title.textContent = job.title
      const meta = document.createElement('div')
      meta.className = 'task-meta'
      text.append(title, meta)

      const actions = document.createElement('div')
      actions.className = 'task-actions'
      if (job.status === 'interrupted') {
        const resume = document.createElement('button')
        resume.type = 'button'
        resume.textContent = 'Resume'
        resume.setAttribute('aria-label', `Resume ${job.title}`)
        resume.addEventListener('click', () => resumeJob(job, resume))
        actions.append(resume)
      }
      const cancel = document.createElement('button')
      cancel.type = 'button'
      cancel.textContent = 'Cancel'
      cancel.setAttribute('aria-label', `Cancel ${job.title}`)
      cancel.addEventListener('click', () => cancelTask(job, cancel))
      actions.append(cancel)

      item.append(text, actions)
      tasksEl.append(item)
      taskRows.set(job.id, { item, meta })
    }
  }
  // Progress changes only rewrite the meta line, so a running task does not
  // rebuild the row under the pointer.
  for (const job of active) {
    const row = taskRows.get(job.id)
    if (!row) continue
    row.meta.textContent = taskMeta(job)
    row.item.setAttribute('aria-label', `${job.title}, ${taskMeta(job)}`)
  }
}

async function loadTasks() {
  try {
    const { jobs } = await api('/api/jobs')
    renderTasks(jobs)
  } catch {
    // A failed refresh keeps the last list; the next tick retries.
  }
}

async function resumeJob(job, button) {
  button.disabled = true
  try {
    const { job: resumed } = await api(`/api/jobs/${job.id}/resume`, { method: 'POST' })
    activeJob = resumed.id
    setDownloadBusy(true)
    progressBox.hidden = false
    progressEl.value = resumed.progress?.percent || 0
    progressText.textContent =
      resumed.status === 'queued' ? 'Waiting for another download to finish…' : 'Resuming…'
    cancelButton.disabled = false
    stopPolling()
    pollTimer = setInterval(pollJob, 500)
    pollJob()
  } catch (error) {
    say(error.message, true)
    button.disabled = false
  }
  loadTasks()
}

async function cancelTask(job, button) {
  button.disabled = true
  try {
    await api(`/api/jobs/${job.id}/cancel`, { method: 'POST' })
  } catch (error) {
    say(error.message, true)
    button.disabled = false
  }
  loadTasks()
}

function finishJob(job) {
  stopPolling()
  activeJob = null
  setDownloadBusy(false)
  cancelButton.disabled = true
  loadTasks()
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
    if (job.status === 'queued') progressText.textContent = 'Waiting for another download to finish…'
    else renderProgress(job)
    if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') finishJob(job)
  } catch (error) {
    stopPolling()
    activeJob = null
    setDownloadBusy(false)
    say(error.message, true)
  }
}

async function startDownload(mode) {
  if (!media || activeJob || starting) return
  starting = true
  setDownloadBusy(true)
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
    if (job.status === 'queued') progressText.textContent = 'Waiting for another download to finish…'
    stopPolling()
    pollTimer = setInterval(pollJob, 500)
    pollJob()
  } catch (error) {
    progressBox.hidden = true
    say(error.message, true)
  } finally {
    starting = false
    setDownloadBusy(false)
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

function shortHash(hash) {
  return typeof hash === 'string' && hash.length > 12 ? `${hash.slice(0, 12)}…` : hash
}

// The recorded value is never replaced by a mismatch; only a missing baseline
// writes one, so a changed file stays visible as changed.
async function verifyHistory(entry, statusEl, button) {
  button.disabled = true
  statusEl.textContent = 'Checking…'
  statusEl.dataset.state = 'checking'
  try {
    const result = await api(`/api/history/${encodeURIComponent(entry.id)}/verify`, { method: 'POST' })
    if (result.status === 'baseline') {
      statusEl.textContent = `Baseline recorded: ${shortHash(result.sha256)}`
      statusEl.dataset.state = 'match'
      say('SHA-256 baseline recorded')
      await loadHistory()
      return
    }
    statusEl.textContent = `Matched ${shortHash(result.sha256)}`
    statusEl.dataset.state = 'match'
  } catch (error) {
    const data = error.data
    if (data?.status === 'changed') {
      statusEl.textContent = `Changed: recorded ${shortHash(data.expected)}, file ${shortHash(data.actual)}`
      statusEl.dataset.state = 'changed'
    } else if (data?.status === 'missing') {
      statusEl.textContent = 'File missing'
      statusEl.dataset.state = 'error'
    } else if (data?.status === 'unreadable') {
      statusEl.textContent = `Cannot read file: ${data.error}`
      statusEl.dataset.state = 'error'
    } else {
      statusEl.textContent = error.message
      statusEl.dataset.state = 'error'
    }
  } finally {
    button.disabled = false
  }
}

// The filter offers every tag in the history, not only the tags of the
// entries currently shown, so choosing a tag never empties the list by itself.
function renderTagOptions(entries) {
  const tags = [...new Set(entries.flatMap((entry) => entry.tags))].sort((a, b) => a.localeCompare(b))
  if (currentTag && !tags.includes(currentTag)) currentTag = ''
  historyFilter.replaceChildren()
  const all = document.createElement('option')
  all.value = ''
  all.textContent = 'All tags'
  historyFilter.append(all)
  for (const tag of tags) {
    const option = document.createElement('option')
    option.value = tag
    option.textContent = tag
    historyFilter.append(option)
  }
  historyFilter.value = currentTag
}

function openTags(entry) {
  editingEntry = entry
  tagsInput.value = entry.tags.join(', ')
  tagsStatus.textContent = ''
  tagsStatus.dataset.error = 'false'
  tagsDialog.showModal()
  tagsInput.focus()
  tagsInput.select()
}

async function loadHistory() {
  const token = ++historyToken
  try {
    const { entries: all } = await api('/api/history')
    if (token !== historyToken) return
    renderTagOptions(all)
    const entries = currentTag
      ? (await api(`/api/history?tag=${encodeURIComponent(currentTag)}`)).entries
      : all
    if (token !== historyToken) return
    historyEl.replaceChildren()
    historyEmpty.textContent = currentTag ? 'No downloads with this tag.' : 'No downloads yet.'
    historyEmpty.hidden = entries.length > 0
    for (const entry of entries) {
      const item = document.createElement('li')
      const text = document.createElement('div')
      text.className = 'history-text'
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
      if (entry.tags.length) {
        const tags = document.createElement('div')
        tags.className = 'history-tags'
        for (const tag of entry.tags) {
          const chip = document.createElement('span')
          chip.className = 'history-tag'
          chip.textContent = tag
          tags.append(chip)
        }
        text.append(tags)
      }
      if (entry.sha256) {
        const hash = document.createElement('p')
        hash.className = 'history-hash'
        hash.textContent = `SHA-256 ${shortHash(entry.sha256)}`
        text.append(hash)
      }
      const verifyStatus = document.createElement('p')
      verifyStatus.className = 'history-verify'
      verifyStatus.setAttribute('role', 'status')
      text.append(verifyStatus)

      const actions = document.createElement('div')
      actions.className = 'history-actions'
      const editTags = document.createElement('button')
      editTags.type = 'button'
      editTags.textContent = 'Edit tags'
      editTags.setAttribute('aria-label', `Edit tags for ${entry.title}`)
      editTags.addEventListener('click', () => openTags(entry))
      const verify = document.createElement('button')
      verify.type = 'button'
      verify.textContent = 'Verify'
      verify.setAttribute('aria-label', `Verify ${entry.title}`)
      verify.addEventListener('click', () => verifyHistory(entry, verifyStatus, verify))
      const open = document.createElement('button')
      open.type = 'button'
      open.textContent = 'Open'
      open.setAttribute('aria-label', `Open ${entry.title}`)
      open.addEventListener('click', () => openEntry(entry))
      actions.append(editTags, verify, open)
      item.append(text, actions)
      historyEl.append(item)
    }
  } catch (error) {
    if (token === historyToken) say(error.message, true)
  }
}

function clock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`
}

function setPlayerStatus(text, isError = false) {
  playerStatus.textContent = text
  playerStatus.hidden = text === ''
  playerStatus.dataset.error = isError ? 'true' : 'false'
}

function setPlayerControls(enabled) {
  playerToggle.disabled = !enabled
  playerSeek.disabled = !enabled
}

function setToggleLabel(label) {
  playerToggle.textContent = label
  playerToggle.setAttribute('aria-label', `${label} preview`)
}

function renderPlayerTime() {
  const element = currentPlayer
  if (!element) return
  const total = element.duration
  playerTime.textContent = `${clock(element.currentTime)} / ${clock(total)}`
  if (Number.isFinite(total) && total > 0) {
    playerSeek.value = String(Math.round((element.currentTime / total) * 1000))
  }
}

function resetPlayer() {
  currentPlayer = null
  for (const element of [playerMedia, playerAudio]) {
    element.pause()
    element.removeAttribute('src')
    element.load()
  }
  playerMedia.hidden = true
  setPlayerStatus('')
  setPlayerControls(false)
  setToggleLabel('Play')
  playerSeek.value = '0'
  playerTime.textContent = '0:00 / 0:00'
}

async function openEntry(entry) {
  const token = ++playerToken
  resetPlayer()
  playerTitle.textContent = entry.title
  setPlayerStatus('Preparing preview…')
  if (!playerDialog.open) playerDialog.showModal()

  try {
    const result = await api('/api/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: entry.id }),
    })
    if (token !== playerToken) return null
    startPlayer(result)
    return result
  } catch (error) {
    if (token !== playerToken) return null
    setPlayerStatus(error.message, true)
    return null
  }
}

function startPlayer(result) {
  const audioOnly = result.kind === 'audio'
  const element = audioOnly ? playerAudio : playerMedia
  currentPlayer = element
  playerMedia.hidden = audioOnly
  element.src = result.url
  element.play().catch(() => {})
  say(`Opened ${playerTitle.textContent}`)
}

for (const element of [playerMedia, playerAudio]) {
  element.addEventListener('loadedmetadata', () => {
    if (element !== currentPlayer) return
    setPlayerStatus('')
    setPlayerControls(true)
    renderPlayerTime()
  })
  element.addEventListener('timeupdate', () => {
    if (element === currentPlayer) renderPlayerTime()
  })
  element.addEventListener('play', () => {
    if (element === currentPlayer) setToggleLabel('Pause')
  })
  element.addEventListener('pause', () => {
    if (element === currentPlayer) setToggleLabel('Play')
  })
  element.addEventListener('ended', () => {
    if (element !== currentPlayer) return
    setToggleLabel('Play')
    renderPlayerTime()
  })
  element.addEventListener('error', () => {
    if (element !== currentPlayer) return
    setPlayerStatus('This file cannot be played in the app.', true)
    setPlayerControls(false)
  })
}

playerToggle.addEventListener('click', () => {
  if (!currentPlayer) return
  if (currentPlayer.paused) currentPlayer.play().catch(() => {})
  else currentPlayer.pause()
})

playerSeek.addEventListener('input', () => {
  const element = currentPlayer
  if (!element || !Number.isFinite(element.duration) || element.duration <= 0) return
  element.currentTime = (Number(playerSeek.value) / 1000) * element.duration
  renderPlayerTime()
})

playerClose.addEventListener('click', () => playerDialog.close())
playerDialog.addEventListener('close', () => {
  playerToken += 1
  resetPlayer()
})

historyFilter.addEventListener('change', () => {
  currentTag = historyFilter.value
  loadHistory()
})

// The backend sends the exact bytes (BOM and CRLF included), so the file is
// written from the body buffer instead of decoded text.
async function exportCsv() {
  exportButton.disabled = true
  try {
    const response = await fetch('/api/history.csv')
    if (!response.ok) throw new Error(`Export failed (HTTP ${response.status})`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    const handle = await window.showSaveFilePicker({
      suggestedName: 'ytdlp-history.csv',
      types: [{ description: 'CSV report', accept: { 'text/csv': ['.csv'] } }],
    })
    const writable = await handle.createWritable()
    await writable.write(bytes)
    await writable.close()
    say('Exported ytdlp-history.csv')
  } catch (error) {
    if (error.name !== 'AbortError') say(error.message, true)
  } finally {
    exportButton.disabled = false
  }
}

exportButton.addEventListener('click', exportCsv)

tagsForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  if (!editingEntry) return
  // The editor splits on either comma and drops empty pieces, so trailing
  // commas and a blank field (which clears all tags) both work.
  const tags = tagsInput.value
    .split(/[,，]/)
    .map((tag) => tag.trim())
    .filter(Boolean)
  tagsSave.disabled = true
  tagsStatus.textContent = 'Saving…'
  tagsStatus.dataset.error = 'false'
  try {
    await api(`/api/history/${encodeURIComponent(editingEntry.id)}/tags`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tags }),
    })
    tagsDialog.close()
    say('Tags saved')
    await loadHistory()
  } catch (error) {
    tagsStatus.textContent = error.message
    tagsStatus.dataset.error = 'true'
  } finally {
    tagsSave.disabled = false
  }
})

tagsCancel.addEventListener('click', () => tagsDialog.close())
tagsDialog.addEventListener('close', () => {
  editingEntry = null
})

loadHealth()
loadHistory()
loadTasks()
// Actions can start downloads while the page is open, so the task list
// refreshes on its own. renderTasks skips the DOM work when nothing changed.
setInterval(loadTasks, 2000)
registerActions({ openEntry })
