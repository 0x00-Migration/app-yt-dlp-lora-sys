import { afterAll, expect, test } from 'acdev/test'
import { serveSample } from './media'

// The guest reaches the host through QEMU's user-network gateway.
const { server, port } = serveSample('0.0.0.0')
const mediaUrl = process.env.YTDLP_TEST_MEDIA_URL ?? `http://10.0.2.2:${port}/sample.mp4`

test('desktop: inspect, download video, download MP3, open from history', async ({ app }) => {
  const page = app!
  await page.getByLabel('Media URL').fill(mediaUrl)

  const health = await page.evaluate<{ ok: boolean; binaries: { ytdlp: { version: string } } }>(
    `fetch('/api/health').then((response) => response.json())`,
  )
  expect(health.ok).toBe(true)
  expect(health.binaries.ytdlp.version).toContain('2026.11.23')

  await page.getByRole('button', { name: 'Inspect' }).click()
  await page.getByRole('heading', { level: 3 }).waitFor({ state: 'visible', timeout: 60_000 })
  await expect(page.getByRole('heading', { level: 3 })).toHaveText(/sample/)

  await page.getByRole('button', { name: 'Download video' }).click()
  await expect(page.locator('#message')).toHaveText(/^Saved .*\.mp4/, { timeout: 180_000 })

  await page.getByRole('button', { name: 'Download MP3' }).click()
  await expect(page.locator('#message')).toHaveText(/^Saved .*\.mp3/, { timeout: 180_000 })

  const history = await page.evaluate<{
    entries: { file: string; size: number; mode: string }[]
  }>(`fetch('/api/history').then((response) => response.json())`)
  expect(history.entries).toHaveLength(2)
  for (const entry of history.entries) expect(entry.size).toBeGreaterThan(1000)
  expect(history.entries.some((entry) => entry.file.endsWith('.mp3'))).toBe(true)
  expect(history.entries.some((entry) => entry.file.endsWith('.mp4'))).toBe(true)

  await page.getByRole('button', { name: /^Open / }).first().click()
  await expect(page.locator('#message')).toHaveText(/^Opened /, { timeout: 30_000 })
})

afterAll(() => server.stop(true))
