import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { cacheDir } from './paths.js'
import { binaries, run } from './engine/binaries.js'

// The Dopame web engine decodes WebM (VP8/Opus) and MP3. It rejects MP4 with
// MEDIA_ERR_SRC_NOT_SUPPORTED, and the guest has no default media app, so a
// file in another codec is converted before the in-app player opens it.
const DIRECT = {
  audio: new Set(['.mp3']),
  video: new Set(['.webm']),
}

const pending = new Map()
const running = new Set()

// The backend must not leave a conversion behind when the app closes.
export function killPreviews() {
  for (const child of running) child.kill('SIGKILL')
  running.clear()
}

function cacheKey(file) {
  const stat = statSync(file)
  return createHash('sha256')
    .update(`${file}:${stat.size}:${stat.mtimeMs}`)
    .digest('hex')
    .slice(0, 32)
}

export function playbackKind(entry) {
  return entry.mode === 'audio' ? 'audio' : 'video'
}

async function transcode(source, target, kind) {
  const bins = await binaries()
  const temp = `${target}.part`
  const args =
    kind === 'audio'
      ? ['-y', '-loglevel', 'error', '-i', source, '-vn', '-c:a', 'libmp3lame', '-b:a', '192k', temp]
      : [
          '-y',
          '-loglevel',
          'error',
          '-i',
          source,
          '-map',
          '0:v:0',
          '-map',
          '0:a:0?',
          '-c:v',
          'libvpx',
          '-deadline',
          'realtime',
          '-cpu-used',
          '8',
          '-crf',
          '10',
          '-b:v',
          '0',
          '-c:a',
          'libopus',
          '-b:a',
          '96k',
          '-f',
          'webm',
          temp,
        ]
  const result = await run(bins.ffmpeg, args, 600_000, (child) => {
    running.add(child)
    child.on('close', () => running.delete(child))
  })
  if (result.code !== 0) {
    try {
      unlinkSync(temp)
    } catch {
      // The conversion may have failed before it created the temporary file.
    }
    throw new Error(`ffmpeg could not prepare a preview: ${result.stderr.trim().slice(-400)}`)
  }
  renameSync(temp, target)
  return { file: target, preview: true }
}

export async function preparePlayback(file, kind) {
  if (DIRECT[kind]?.has(extname(file).toLowerCase())) return { file, preview: false }

  const target = join(cacheDir(), 'previews', `${cacheKey(file)}.${kind === 'audio' ? 'mp3' : 'webm'}`)
  if (existsSync(target)) return { file: target, preview: true }

  // Two clicks on Open must share one conversion, not start two ffmpeg runs
  // that write the same file.
  let task = pending.get(target)
  if (!task) {
    mkdirSync(dirname(target), { recursive: true })
    task = transcode(file, target, kind).finally(() => pending.delete(target))
    pending.set(target, task)
  }
  return task
}
