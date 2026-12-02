import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

export const root = process.cwd()
export const sample = join(root, '.acde', 'test-media', 'sample.mp4')

// A real generated clip: testsrc video plus a sine tone, so both video
// download and MP3 extraction have genuine media to work on.
export function ensureSample() {
  if (existsSync(sample)) return sample
  mkdirSync(join(root, '.acde', 'test-media'), { recursive: true })
  const generated = spawnSync(
    join(root, 'public', 'bin', 'ffmpeg'),
    [
      '-y',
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
    ],
    { encoding: 'utf8' },
  )
  if (generated.status !== 0) throw new Error(`ffmpeg failed: ${generated.stderr}`)
  return sample
}

export function serveSample(hostname = '127.0.0.1') {
  ensureSample()
  const media = Bun.file(sample)
  const server = Bun.serve({
    hostname,
    port: 0,
    fetch(request) {
      if (new URL(request.url).pathname !== '/sample.mp4') return new Response('not found', { status: 404 })
      return new Response(media, {
        headers: { 'content-type': 'video/mp4', 'accept-ranges': 'bytes' },
      })
    },
  })
  return { server, port: server.port }
}
