import { spawn } from 'node:child_process'
import { cacheDir, downloadsDir } from '../paths.js'
import { binaries, run } from './binaries.js'

const BASE_ARGS = [
  '--ignore-config',
  '--no-update',
  '--no-plugin-dirs',
  '--no-playlist',
  '--no-warnings',
  '--no-color',
]

const ANSI = /\x1b\[[0-9;]*m/g

function clean(text) {
  return text.replace(ANSI, '').trim()
}

function errorText(result) {
  const stderr = clean(result.stderr)
  const stdout = clean(result.stdout)
  return (stderr || stdout || `yt-dlp exited with code ${result.code}`).slice(-4000)
}

function needsAudio(format) {
  return Boolean(format.vcodec && format.vcodec !== 'none' && (!format.acodec || format.acodec === 'none'))
}

function describe(format) {
  // A single-file source often uses the container name as its format id
  // ("webm"), so repeat the extension only when it adds information.
  const parts = [format.format_id]
  if (format.ext && format.ext !== format.format_id) parts.push(format.ext)
  if (format.height) parts.push(`${format.height}p`)
  if (format.fps) parts.push(`${format.fps}fps`)
  if (format.vcodec && format.vcodec !== 'none') parts.push(format.vcodec.split('.')[0])
  if (format.acodec && format.acodec !== 'none') parts.push(format.acodec.split('.')[0])
  if (format.vcodec === 'none') parts.push('audio only')
  else if (format.acodec === 'none') parts.push('video only')
  const size = format.filesize ?? format.filesize_approx
  if (size) parts.push(`${(size / 1024 / 1024).toFixed(1)} MiB`)
  return parts.join(' · ')
}

export async function inspect(url) {
  const bins = await binaries()
  const result = await run(
    bins.ytdlp,
    [
      ...BASE_ARGS,
      '--dump-single-json',
      '--no-progress',
      '--cache-dir',
      cacheDir(),
      '--ffmpeg-location',
      bins.dir,
      '--',
      url,
    ],
    90_000,
  )
  if (result.code !== 0) throw new Error(errorText(result))

  let info
  try {
    info = JSON.parse(result.stdout)
  } catch {
    throw new Error(`yt-dlp returned unreadable JSON: ${clean(result.stdout).slice(0, 300)}`)
  }

  const raw = Array.isArray(info.formats) ? info.formats : []
  const formats = raw
    .filter((format) => format.url && format.format_id)
    .map((format) => ({
      formatId: format.format_id,
      ext: format.ext ?? null,
      height: format.height ?? null,
      fps: format.fps ?? null,
      vcodec: format.vcodec ?? null,
      acodec: format.acodec ?? null,
      filesize: format.filesize ?? format.filesize_approx ?? null,
      mergeAudio: needsAudio(format),
      label: describe(format),
    }))
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0))

  return {
    id: info.id ?? null,
    title: info.title ?? info.id ?? url,
    duration: info.duration ?? null,
    extractor: info.extractor_key ?? info.extractor ?? null,
    webpageUrl: info.webpage_url ?? url,
    formats,
    direct: formats.length === 0,
  }
}

export function startDownload({ url, formatId, mode, mergeAudio }, handlers) {
  const bins = binaries()
  return bins.then((bins) => {
    const args = [
      ...BASE_ARGS,
      '--newline',
      '--progress',
      '--no-simulate',
      '--print',
      'after_move:__FILE__%(filepath)s',
      '--progress-template',
      'download:__PROGRESS__%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress._percent_str)s',
      '-P',
      downloadsDir(),
      '--cache-dir',
      cacheDir(),
      '--ffmpeg-location',
      bins.dir,
      '-o',
      // The MP3 run downloads the same source as the video run; keep its
      // intermediate file under a different name so it cannot delete the video.
      // The format id keeps each rendition in its own file: yt-dlp skips a
      // download when the output name exists, which would return the previous
      // format's file for a new selection.
      mode === 'audio'
        ? '%(title).120B [%(id)s] [audio].%(ext)s'
        : '%(title).120B [%(id)s] [%(format_id)s].%(ext)s',
    ]

    if (mode === 'audio') {
      args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0', '-f', 'ba/b')
    } else if (formatId) {
      args.push('-f', mergeAudio ? `${formatId}+ba/b` : formatId)
    } else {
      args.push('-f', 'bv*+ba/b')
    }
    args.push('--', url)

    const child = spawn(bins.ytdlp, args, {
      // yt-dlp buffers stdout when it writes to a pipe. Unbuffered output is
      // what lets each progress line reach the job state while it runs.
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      let index
      while ((index = stdout.indexOf('\n')) !== -1) {
        const line = clean(stdout.slice(0, index))
        stdout = stdout.slice(index + 1)
        if (line.startsWith('__PROGRESS__')) {
          const [downloaded, total, estimate, speed, eta, percent] = line
            .slice('__PROGRESS__'.length)
            .split('|')
          handlers.onProgress?.({
            downloaded: Number(downloaded) || 0,
            total: Number(total) || Number(estimate) || null,
            speed: Number(speed) || null,
            eta: Number(eta) || null,
            percent: parseFloat(percent) || 0,
          })
        } else if (line.startsWith('__FILE__')) {
          handlers.onFile?.(line.slice('__FILE__'.length))
        }
      }
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000)
    })
    child.on('error', (error) => handlers.onError?.(error.message))
    child.on('close', (code) => {
      if (code === 0) handlers.onDone?.()
      else handlers.onError?.(clean(stderr).slice(-4000) || `yt-dlp exited with code ${code}`)
    })
    return child
  })
}
