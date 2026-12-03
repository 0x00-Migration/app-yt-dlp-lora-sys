import { afterAll, expect, test, type AppWindow } from 'acdev/test'
import { ensureSample, ensureWebmSample, root, serveMedia } from './media'
import { readJson } from './page'
import { join } from 'node:path'

const media = await serveMedia(join(root, '.acde', 'test-media'))
const base = `http://127.0.0.1:${media.port}`

ensureSample()
ensureWebmSample()

async function download(page: AppWindow, url: string, mode: 'video' | 'audio') {
  await page.getByLabel('Media URL').fill(url)
  await page.getByRole('button', { name: 'Inspect' }).click()
  await expect(page.getByRole('heading', { level: 3 })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: mode === 'video' ? 'Download video' : 'Download MP3' }).click()
  await expect(page.locator('#message')).toHaveText(/^Saved /, { timeout: 90_000 })
}

async function historyLength(page: AppWindow) {
  const history = await page.evaluate<{ entries: unknown[] }>(readJson('/api/history'))
  return history.entries.length
}

// The list reloads after a download finishes. Wait for this download's entry,
// then open it. The newest entry is first, so the click cannot hit an older
// download from a previous test.
async function downloadAndOpen(page: AppWindow, url: string, mode: 'video' | 'audio') {
  const before = await historyLength(page)
  await download(page, url, mode)
  await expect.poll(() => historyLength(page), { timeout: 15_000 }).toBe(before + 1)
  await expect
    .poll(() => page.evaluate<number>(`document.querySelectorAll('#history li').length`), {
      timeout: 15_000,
    })
    .toBe(before + 1)
  await page.getByRole('button', { name: /^Open / }).first().click()
  await expect(page.locator('#player-dialog')).toBeVisible()
}

async function waitForPlayback(page: AppWindow, selector: string) {
  const element = page.locator(selector)
  await expect
    .poll(() => element.evaluate((node) => (node as HTMLMediaElement).duration), {
      timeout: 60_000,
    })
    .toBeGreaterThan(1)
  await expect
    .poll(() => element.evaluate((node) => (node as HTMLMediaElement).currentTime), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0)
  await expect.poll(() => page.locator('#player-status').textContent()).toBe('')
  await expect(page.locator('#player-toggle')).toBeEnabled()
}

// F04: a downloaded file must open and play in the app, not in an external
// placeholder that has no media program behind it. The runtime decodes WebM
// directly, so this path proves the player itself works.
test('F04: plays a downloaded WebM without conversion', { timeout: 120_000 }, async ({ app }) => {
  const page = app!
  await downloadAndOpen(page, `${base}/sample.webm`, 'video')
  await waitForPlayback(page, '#player-media')

  const size = await page
    .locator('#player-media')
    .evaluate((node) => [(node as HTMLVideoElement).videoWidth, (node as HTMLVideoElement).videoHeight])
  expect(size).toEqual([640, 360])

  // The runtime paints no native controls, so the dialog's own controls must
  // pause and resume real playback.
  await page.locator('#player-toggle').click()
  await expect
    .poll(() => page.locator('#player-media').evaluate((node) => (node as HTMLMediaElement).paused))
    .toBe(true)
  await page.locator('#player-toggle').click()
  await expect
    .poll(() => page.locator('#player-media').evaluate((node) => (node as HTMLMediaElement).paused))
    .toBe(false)
  await page.locator('#player-close').click()
})

// The runtime rejects MP4 with MEDIA_ERR_SRC_NOT_SUPPORTED. Opening an MP4
// download must therefore convert it to a decodable WebM and still play it.
test('F04: converts a downloaded MP4 and plays it', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  await downloadAndOpen(page, `${base}/sample.mp4`, 'video')
  await waitForPlayback(page, '#player-media')

  const width = await page
    .locator('#player-media')
    .evaluate((node) => (node as HTMLVideoElement).videoWidth)
  expect(width).toBe(640)
  await page.locator('#player-close').click()
})

// MP3 extraction is a core function; its output must open and play as audio.
test('F04: plays a downloaded MP3', { timeout: 120_000 }, async ({ app }) => {
  const page = app!
  await downloadAndOpen(page, `${base}/sample.mp4`, 'audio')
  await waitForPlayback(page, '#player-audio')
  await expect(page.locator('#player-time')).not.toHaveText('0:00 / 0:00')
  await page.locator('#player-close').click()
})

afterAll(() => media.close())
