import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, expect, test } from 'acdev/test'
import { root, serveSample } from './media'

const { server, port } = serveSample()
const mediaUrl = `http://127.0.0.1:${port}/sample.mp4`
const ffprobe = join(root, 'public', 'bin', 'ffprobe')

test('inspect, download video, download MP3, keep both files', async ({ app }) => {
  const page = app!
  await page.getByLabel('Media URL').fill(mediaUrl)

  const health = await page.evaluate<{
    ok: boolean
    binaries: { ytdlp: { version: string }; ffmpeg: { version: string }; ffprobe: { version: string } }
    dirs: { downloads: string }
  }>(`fetch('/api/health').then((response) => response.json())`)
  expect(health.ok).toBe(true)
  expect(health.binaries.ytdlp.version).toContain('2026.11.23')
  expect(health.binaries.ffmpeg.version).toContain('ffmpeg version')
  expect(health.binaries.ffprobe.version).toContain('ffprobe version')

  await page.getByRole('button', { name: 'Inspect' }).click()
  await page.getByRole('heading', { level: 3 }).waitFor({ state: 'visible', timeout: 30_000 })
  await expect(page.getByRole('heading', { level: 3 })).toHaveText(/sample/)

  await page.getByRole('button', { name: 'Download video' }).click()
  await expect(page.locator('#message')).toHaveText(/^Saved .*\.mp4/, { timeout: 120_000 })

  await page.getByRole('button', { name: 'Download MP3' }).click()
  await expect(page.locator('#message')).toHaveText(/^Saved .*\.mp3/, { timeout: 120_000 })

  await expect(page.getByRole('listitem')).toHaveCount(2)
  const files = readdirSync(health.dirs.downloads)
  const mp3 = files.find((name) => name.endsWith('.mp3'))
  const mp4 = files.find((name) => name.endsWith('.mp4'))
  expect(mp3).toBeDefined()
  expect(mp4).toBeDefined()
  expect(statSync(join(health.dirs.downloads, mp4!)).size).toBeGreaterThan(1000)
  expect(statSync(join(health.dirs.downloads, mp3!)).size).toBeGreaterThan(1000)

  const probe = spawnSync(ffprobe, [
    '-v',
    'error',
    '-show_entries',
    'format=format_name',
    '-of',
    'default=nw=1:nk=1',
    join(health.dirs.downloads, mp3!),
  ])
  expect(probe.stdout.toString().trim()).toContain('mp3')
})

afterAll(() => server.stop(true))
