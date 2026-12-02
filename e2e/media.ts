import { spawnSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'

export const root = process.cwd()
const mediaRoot = join(root, '.acde', 'test-media')

export const sample = join(mediaRoot, 'sample.mp4')
export const webmSample = join(mediaRoot, 'sample.webm')
export const longSample = join(mediaRoot, 'long.mp4')
export const hlsRoot = join(mediaRoot, 'hls')

function ffmpeg(args: string[]) {
  mkdirSync(mediaRoot, { recursive: true })
  const result = spawnSync(join(root, 'public', 'bin', 'ffmpeg'), ['-y', '-loglevel', 'error', ...args], {
    encoding: 'utf8',
  })
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${result.stderr}`)
}

// A real generated clip: testsrc video plus a sine tone, so both video
// download and MP3 extraction have genuine media to work on.
export function ensureSample() {
  if (existsSync(sample)) return sample
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=640x360:rate=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=44100',
    '-t',
    '6',
    '-c:v',
    'mpeg4',
    '-q:v',
    '5',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    sample,
  ])
  return sample
}

// VP8 + Opus: the codecs the runtime's web engine can actually decode, so the
// in-app player test proves playback and not only container parsing.
export function ensureWebmSample() {
  if (existsSync(webmSample)) return webmSample
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=640x360:rate=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=48000',
    '-t',
    '4',
    '-c:v',
    'libvpx',
    '-b:v',
    '600k',
    '-c:a',
    'libopus',
    '-b:a',
    '96k',
    webmSample,
  ])
  return webmSample
}

// A larger clip served at a limited rate, so progress has time to report
// values between 0 and 100.
export function ensureLongSample() {
  if (existsSync(longSample)) return longSample
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=640x360:rate=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:sample_rate=44100',
    '-t',
    '20',
    '-c:v',
    'mpeg4',
    '-b:v',
    '800k',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    longSample,
  ])
  return longSample
}

const RENDITIONS = [
  { name: '360', scale: '640:360', resolution: '640x360', bandwidth: 800_000 },
  { name: '480', scale: '854:480', resolution: '854x480', bandwidth: 1_400_000 },
  { name: '720', scale: '1280:720', resolution: '1280x720', bandwidth: 2_800_000 },
]

// An HLS master playlist with three renditions. The generic extractor lists
// each rendition as its own format, which is what F01 and F02 need.
export function ensureHls() {
  const master = join(hlsRoot, 'master.m3u8')
  if (existsSync(master)) return hlsRoot
  mkdirSync(hlsRoot, { recursive: true })

  for (const rendition of RENDITIONS) {
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=1280x720:rate=30',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=44100',
      '-t',
      '4',
      '-vf',
      `scale=${rendition.scale}`,
      '-c:v',
      // H.264 remuxes cleanly into MP4; MPEG-4 part 2 in MPEG-TS fails
      // yt-dlp's postprocessing step.
      'libopenh264',
      '-b:v',
      String(Math.round(rendition.bandwidth * 0.7)),
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-f',
      'hls',
      '-hls_time',
      '2',
      '-hls_playlist_type',
      'vod',
      '-hls_segment_filename',
      join(hlsRoot, `${rendition.name}_%03d.ts`),
      join(hlsRoot, `${rendition.name}.m3u8`),
    ])
  }

  const lines = ['#EXTM3U']
  for (const rendition of RENDITIONS) {
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${rendition.bandwidth},RESOLUTION=${rendition.resolution}`,
      `${rendition.name}.m3u8`,
    )
  }
  writeFileSync(master, `${lines.join('\n')}\n`)
  return hlsRoot
}

const TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
}

function rangeOf(header: string | undefined, size: number) {
  if (!header) return { start: 0, end: size - 1, status: 200 }
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (match[1] === '' && match[2] === '')) return null
  let start = 0
  let end = size - 1
  if (match[1] === '') start = Math.max(0, size - Number(match[2]))
  else start = Number(match[1])
  if (match[2]) end = Math.min(Number(match[2]), size - 1)
  if (start > end || start >= size) return null
  return { start, end, status: 206 }
}

function sendThrottled(
  response: ServerResponse,
  file: string,
  start: number,
  end: number,
  bytesPerSecond: number,
) {
  const data = readFileSync(file)
  const chunk = 16 * 1024
  let position = start
  const pump = () => {
    if (position > end || response.destroyed) {
      response.end()
      return
    }
    const next = Math.min(end + 1, position + chunk)
    const bytes = data.subarray(position, next)
    position = next
    response.write(bytes)
    setTimeout(pump, (bytes.length / bytesPerSecond) * 1000)
  }
  pump()
}

async function serveFile(
  request: IncomingMessage,
  response: ServerResponse,
  file: string,
  bytesPerSecond?: number,
) {
  let stat
  try {
    stat = statSync(file)
  } catch {
    response.writeHead(404).end('not found')
    return
  }
  if (!stat.isFile()) {
    response.writeHead(404).end('not found')
    return
  }

  const range = rangeOf(request.headers.range, stat.size)
  if (!range) {
    response.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end()
    return
  }

  // node:http keeps content-length on a paced body, so yt-dlp knows the total
  // size while the bytes arrive. A chunked body leaves the total unknown.
  const headers: Record<string, string> = {
    'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': String(range.end - range.start + 1),
    'accept-ranges': 'bytes',
  }
  if (range.status === 206) headers['content-range'] = `bytes ${range.start}-${range.end}/${stat.size}`
  response.writeHead(range.status, headers)
  if (request.method === 'HEAD') {
    response.end()
    return
  }

  if (bytesPerSecond) {
    sendThrottled(response, file, range.start, range.end, bytesPerSecond)
  } else {
    createReadStream(file, { start: range.start, end: range.end }).pipe(response)
  }
}

export async function serveMedia(
  dir: string,
  options: { hostname?: string; bytesPerSecond?: number } = {},
) {
  const base = resolve(dir)
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname)
    const file = resolve(base, `.${path}`)
    if (file !== base && !file.startsWith(base + sep)) {
      response.writeHead(404).end('not found')
      return
    }
    serveFile(request, response, file, options.bytesPerSecond).catch((error) => {
      response.destroy(error)
    })
  })
  await new Promise<void>((done, fail) => {
    server.once('error', fail)
    server.listen(0, options.hostname ?? '127.0.0.1', done)
  })
  const address = server.address()
  return {
    port: typeof address === 'object' && address ? address.port : 0,
    close: () => server.close(),
  }
}

export async function serveSample(hostname = '127.0.0.1') {
  ensureSample()
  return serveMedia(mediaRoot, { hostname })
}
