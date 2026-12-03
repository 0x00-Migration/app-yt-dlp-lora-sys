#!/usr/bin/env bun
// Media fixtures for the guest desktop E2E.
//
// Generates real clips with the bundled FFmpeg, then serves them to the guest:
// the fast server (8099) for the direct WebM/MP4 downloads and the throttled
// server (8100) for the HLS master, so download progress has time to report
// values between 0 and 100. Nothing here is a mock: yt-dlp downloads the bytes
// this process serves.

import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'

const ROOT = resolve(process.env.VM_E2E_MEDIA_DIR || join(tmpdir(), 'ytdlp-vm-media'))
const FFMPEG = process.env.VM_E2E_FFMPEG || join(process.cwd(), 'public', 'bin', 'ffmpeg')
const FAST_PORT = Number(process.env.VM_E2E_MEDIA_PORT || 8099)
const SLOW_PORT = Number(process.env.VM_E2E_SLOW_PORT || 8100)
const SLOW_RATE = Number(process.env.VM_E2E_SLOW_RATE || 160_000)

const generateOnly = process.argv.includes('--generate-only')

function ffmpeg(args) {
  mkdirSync(ROOT, { recursive: true })
  const r = spawnSync(FFMPEG, ['-y', '-loglevel', 'error', ...args], { encoding: 'utf8' })
  if (r.error) throw new Error(`${FFMPEG}: ${r.error.message}`)
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`)
}

function ensure(name, args) {
  const file = join(ROOT, name)
  if (existsSync(file)) return file
  console.log(`media: generating ${name}`)
  ffmpeg(args)
  return file
}

// The guest web engine decodes VP8/Opus, so the direct-play test uses WebM.
// 6 seconds at 600 kbps stays above the harness's 400 KB check.
function ensureWebm() {
  return ensure('sample.webm', [
    '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '6', '-c:v', 'libvpx', '-b:v', '600k', '-c:a', 'libopus', '-b:a', '96k',
    join(ROOT, 'sample.webm'),
  ])
}

function ensureMp4() {
  return ensure('sample.mp4', [
    '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '6', '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'aac', '-b:a', '96k',
    join(ROOT, 'sample.mp4'),
  ])
}

function ensureMp3() {
  return ensure('sample.mp3', [
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
    '-t', '6', '-c:a', 'libmp3lame', '-b:a', '192k',
    join(ROOT, 'sample.mp3'),
  ])
}

// Two renditions, matching the labels the harness selects ("900 · mp4 · 360p").
const RENDITIONS = [
  { name: '360', scale: '640:360', resolution: '640x360', bandwidth: 900_000 },
  { name: '720', scale: '1280:720', resolution: '1280x720', bandwidth: 3_000_000 },
]

function ensureHls() {
  const master = join(ROOT, 'long', 'master.m3u8')
  if (existsSync(master)) return master
  mkdirSync(join(ROOT, 'long'), { recursive: true })
  for (const r of RENDITIONS) {
    ffmpeg([
      '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-t', '16', '-vf', `scale=${r.scale}`,
      '-c:v', 'libopenh264', '-b:v', String(Math.round(r.bandwidth * 0.7)),
      // A keyframe every 2 seconds lets the HLS muxer cut 2-second segments.
      '-g', '60', '-keyint_min', '60', '-sc_threshold', '0',
      '-c:a', 'aac', '-b:a', '96k',
      '-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod',
      '-hls_segment_filename', join(ROOT, 'long', `${r.name}_%03d.ts`),
      join(ROOT, 'long', `${r.name}.m3u8`),
    ])
  }
  const lines = ['#EXTM3U']
  for (const r of RENDITIONS) {
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${r.bandwidth},RESOLUTION=${r.resolution}`, `${r.name}.m3u8`)
  }
  writeFileSync(master, `${lines.join('\n')}\n`)
  return master
}

const TYPES = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
}

function rangeOf(header, size) {
  if (!header) return { start: 0, end: size - 1, status: 200 }
  const m = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!m || (m[1] === '' && m[2] === '')) return null
  let start = 0
  let end = size - 1
  if (m[1] === '') start = Math.max(0, size - Number(m[2]))
  else start = Number(m[1])
  if (m[2]) end = Math.min(Number(m[2]), size - 1)
  if (start > end || start >= size) return null
  return { start, end, status: 206 }
}

function sendThrottled(res, file, start, end, bytesPerSecond) {
  const data = readFileSync(file)
  const chunk = 64 * 1024
  let pos = start
  const pump = () => {
    if (pos > end || res.destroyed) return res.end()
    const next = Math.min(end + 1, pos + chunk)
    const bytes = data.subarray(pos, next)
    pos = next
    res.write(bytes)
    setTimeout(pump, (bytes.length / bytesPerSecond) * 1000)
  }
  pump()
}

function serve(req, res, throttle) {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)
  const file = resolve(ROOT, `.${path}`)
  if (file !== ROOT && !file.startsWith(ROOT + sep)) {
    res.writeHead(404).end('not found')
    return
  }
  let stat
  try {
    stat = statSync(file)
  } catch {
    res.writeHead(404).end('not found')
    return
  }
  if (!stat.isFile()) {
    res.writeHead(404).end('not found')
    return
  }
  const range = rangeOf(req.headers.range, stat.size)
  if (!range) {
    res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end()
    return
  }
  const headers = {
    'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': String(range.end - range.start + 1),
    'accept-ranges': 'bytes',
  }
  if (range.status === 206) headers['content-range'] = `bytes ${range.start}-${range.end}/${stat.size}`
  res.writeHead(range.status, headers)
  if (req.method === 'HEAD') return res.end()
  if (throttle) return sendThrottled(res, file, range.start, range.end, throttle)
  createReadStream(file, { start: range.start, end: range.end }).pipe(res)
}

function listen(port, throttle) {
  const server = createServer((req, res) => serve(req, res, throttle))
  server.listen(port, '0.0.0.0', () => console.log(`media: http://0.0.0.0:${port} (${ROOT})`))
  return server
}

ensureWebm()
ensureMp4()
ensureMp3()
ensureHls()
console.log(`media: fixtures ready in ${ROOT}`)
if (generateOnly) process.exit(0)

listen(FAST_PORT, 0)
listen(SLOW_PORT, SLOW_RATE)
console.log('media: serving; press Ctrl-C to stop')
