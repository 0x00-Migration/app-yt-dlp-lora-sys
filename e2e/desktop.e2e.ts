import { afterAll, expect, test } from 'acdev/test'
import { serveSample } from './media'

// Status: UNVERIFIED. This file has not run in the dopame desktop: the host
// run fails without a session manager (ACDE_MANAGER_FD), and the guest session
// cannot be started by `acdev vm login` (see issue #1). `acdev test` skips it
// because a headless app session has no desktop; set YTDLP_DESKTOP_E2E=1 and
// run it in a real desktop session, then replace this note with the result.
//
// Network modes:
// - host desktop: the sample server is reached at 127.0.0.1.
// - guest desktop: the guest reaches the host through QEMU's user-network
//   gateway at 10.0.2.2, so set YTDLP_TEST_GUEST=1.
// YTDLP_TEST_MEDIA_URL overrides the URL for a different media source.
const { port, close } = await serveSample('0.0.0.0')
const host = process.env.YTDLP_TEST_GUEST ? '10.0.2.2' : '127.0.0.1'
const mediaUrl = process.env.YTDLP_TEST_MEDIA_URL ?? `http://${host}:${port}/sample.mp4`
const desktopTest = process.env.YTDLP_DESKTOP_E2E === '1' ? test : test.skip

desktopTest('desktop: inspect, download video, download MP3, open from history', async ({ app }) => {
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
  await expect(page.locator('#player-dialog')).toBeVisible({ timeout: 30_000 })
  await expect
    .poll(
      () =>
        page
          .locator('#player-media')
          .evaluate((element) => (element as HTMLVideoElement).duration),
      { timeout: 30_000 },
    )
    .toBeGreaterThan(1)
})

afterAll(() => close())
