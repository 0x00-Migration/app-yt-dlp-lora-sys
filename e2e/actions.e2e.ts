import { statSync } from 'node:fs'
import { afterAll, expect, test } from 'acdev/test'
import { ensureLongSample, root, serveMedia, serveSample } from './media'

const { port, close } = await serveSample()
const mediaUrl = `http://127.0.0.1:${port}/sample.mp4`

const slow = await (async () => {
  ensureLongSample()
  return serveMedia(`${root}/.acde/test-media`, { bytesPerSecond: 40_000 })
})()
const slowUrl = `http://127.0.0.1:${slow.port}/long.mp4`

afterAll(() => {
  close()
  slow.close()
})

test('inspect_media returns the title and formats of a real URL', async ({ acde }) => {
  const answer = await acde.action('ytdlp', 'inspect_media', { url: mediaUrl })
  expect(answer).toMatchObject({ ok: true })
  const output = (answer as { output: { title: string; webpageUrl: string; formats: unknown[] } }).output
  expect(output.title).toContain('sample')
  expect(output.webpageUrl).toBe(mediaUrl)
  expect(output.formats.length).toBeGreaterThan(0)
})

test('inspect_media rejects a non-http URL', async ({ acde }) => {
  const answer = await acde.action('ytdlp', 'inspect_media', { url: 'file:///etc/passwd' })
  expect(answer).toMatchObject({ error: { code: 'bad_args' } })
})

test('download_audio makes a real MP3 and open_download plays it', async ({ acde, app }) => {
  const answer = await acde.action('ytdlp', 'download_audio', { url: mediaUrl })
  expect(answer).toMatchObject({ ok: true })
  const output = (answer as { output: { jobId: string; file: string; size: number; sha256: string } }).output
  expect(output.file.endsWith('.mp3')).toBe(true)
  expect(statSync(output.file).size).toBeGreaterThan(1000)
  expect(output.sha256).toMatch(/^[0-9a-f]{64}$/)

  const opened = await acde.action('ytdlp', 'open_download', { id: output.jobId })
  expect(opened).toMatchObject({ ok: true })
  const played = (opened as { output: { url: string; kind: string; sha256: string } }).output
  expect(played.kind).toBe('audio')
  expect(played.url).toBe(`/api/play/${output.jobId}`)
  expect(played.sha256).toBe(output.sha256)
  await expect(app!.locator('#player-dialog')).toHaveAttribute('open', '')
})

test('download_media reports progress and finishes a video file', async ({ acde }) => {
  const updates: unknown[] = []
  const answer = await acde.action(
    'ytdlp',
    'download_media',
    { url: mediaUrl },
    { update: (update) => updates.push(update) },
  )
  expect(answer).toMatchObject({ ok: true })
  const output = (answer as { output: { file: string; size: number } }).output
  expect(output.file.endsWith('.mp4')).toBe(true)
  expect(output.size).toBeGreaterThan(1000)
  expect(updates.some((update) => (update as { kind: string }).kind === 'progress')).toBe(true)
})

test('a cancelled download_media call stops the job', async ({ acde }) => {
  const controller = new AbortController()
  const answer = await acde.action(
    'ytdlp',
    'download_media',
    { url: slowUrl },
    {
      signal: controller.signal,
      update: (update) => {
        if ((update as { kind: string }).kind === 'progress') controller.abort()
      },
    },
  )
  expect(answer).toMatchObject({ error: { code: 'cancelled' } })
})
