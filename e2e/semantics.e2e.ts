import { join } from 'node:path'
import { afterAll, expect, test, type AppWindow } from 'acdev/test'
import { ensureHls, ensureLongSample, ensureSample, hlsRoot, root, serveMedia } from './media'

// A steward operates this app by role, name and state only. Every locator in
// this file comes from the semantic tree; none uses a fixed coordinate, and
// none uses a CSS selector to act. Element handles are read only to confirm
// which option or value the semantic control now holds.
const mediaRoot = join(root, '.acde', 'test-media')
const fast = await serveMedia(mediaRoot)
const slow = await serveMedia(mediaRoot, { bytesPerSecond: 40 * 1024 })
const base = `http://127.0.0.1:${fast.port}`
const slowBase = `http://127.0.0.1:${slow.port}`

ensureSample()
ensureHls()
ensureLongSample()

function saved(match: RegExp) {
  return { hasText: match }
}

async function inspect(page: AppWindow, url: string) {
  await page.getByRole('textbox', { name: 'Media URL' }).fill(url)
  await page.getByRole('button', { name: 'Inspect' }).click()
  const title = page.getByRole('heading', { level: 3 })
  await expect(title).toBeVisible({ timeout: 30_000 })
  return title
}

async function openLatest(page: AppWindow) {
  const open = page.getByRole('button', { name: /^Open / }).first()
  await expect(open).toBeVisible({ timeout: 15_000 })
  await open.click()
  await expect(page.getByRole('dialog')).toBeVisible()
}

// Playback is proven by the app's own controls: the toggle becomes enabled,
// the seek slider advances with currentTime, and the label flips on pause.
async function expectPlayback(page: AppWindow) {
  const toggle = page.getByRole('button', { name: /preview$/ })
  await expect(toggle).toBeEnabled({ timeout: 60_000 })
  const seek = page.getByRole('slider', { name: 'Seek preview' })
  await expect(seek).toBeEnabled()
  await expect
    .poll(() => seek.evaluate((element) => Number((element as HTMLInputElement).value)), {
      timeout: 20_000,
    })
    .toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Pause preview' }).click()
  await expect(page.getByRole('button', { name: 'Play preview' })).toBeVisible()
  await page.getByRole('button', { name: 'Play preview' }).click()
  await expect(page.getByRole('button', { name: 'Pause preview' })).toBeVisible()
}

test('F01: a steward lists a title and formats by role and name', { timeout: 60_000 }, async ({ app }) => {
  const page = app!
  await expect(page.getByRole('heading', { level: 1, name: 'yt-dlp' })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Media URL' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Inspect' })).toBeEnabled()

  const title = await inspect(page, `${base}/sample.mp4`)
  await expect(title).toHaveText('sample')

  const formats = page.getByRole('combobox', { name: 'Format' })
  await expect(formats).toBeEnabled()
  const labels = await formats.evaluate((element) =>
    Array.from((element as HTMLSelectElement).options).map((option) => option.textContent ?? ''),
  )
  expect(labels.length).toBeGreaterThan(0)

  await expect(page.getByRole('button', { name: 'Download video' })).toBeEnabled()
  await expect(page.getByRole('button', { name: 'Download MP3' })).toBeEnabled()
})

test('F02: a steward selects a non-default format and downloads it', { timeout: 120_000 }, async ({ app }) => {
  const page = app!
  await inspect(page, `${base}/hls/master.m3u8`)

  const formats = page.getByRole('combobox', { name: 'Format' })
  const options = await formats.evaluate((element) =>
    Array.from((element as HTMLSelectElement).options).map((option) => ({
      value: option.value,
      label: option.textContent ?? '',
    })),
  )
  const target = options.find((option) => option.label.includes('360p'))
  expect(target).toBeDefined()

  await formats.selectOption(target!.value)
  const selected = await formats.evaluate(
    (element) => (element as HTMLSelectElement).selectedOptions[0]?.textContent ?? '',
  )
  expect(selected).toContain('360p')

  await page.getByRole('button', { name: 'Download video' }).click()
  await expect(page.getByRole('status').filter(saved(/^Saved .*\.mp4/))).toBeVisible({ timeout: 90_000 })
  await expect(page.getByRole('button', { name: /^Open / })).toBeVisible()
})

test('F02: a steward sees live progress on a throttled download', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  await inspect(page, `${slowBase}/long.mp4`)

  const progress = page.getByRole('progressbar')
  await page.getByRole('button', { name: 'Download video' }).click()
  await expect(progress).toBeVisible({ timeout: 30_000 })

  let intermediate = false
  await expect
    .poll(
      async () => {
        try {
          const value = await progress.evaluate((element) => (element as HTMLProgressElement).value)
          if (value > 0 && value < 100) intermediate = true
        } catch {
          // The progress bar hides when the job finishes; a late poll must not fail.
        }
        return intermediate
      },
      { timeout: 120_000 },
    )
    .toBe(true)
  await expect(page.getByRole('status').filter({ hasText: /^Video · / })).toBeVisible()
  await expect(page.getByRole('status').filter(saved(/^Saved .*\.mp4/))).toBeVisible({ timeout: 120_000 })
})

test('F03/F04: a steward downloads an MP3 and plays it from the history', { timeout: 120_000 }, async ({ app }) => {
  const page = app!
  await inspect(page, `${base}/sample.mp4`)

  await page.getByRole('button', { name: 'Download MP3' }).click()
  await expect(page.getByRole('status').filter(saved(/^Saved .*\.mp3/))).toBeVisible({ timeout: 120_000 })

  const entry = page.getByRole('listitem')
  await expect(entry).toHaveCount(1)
  await expect(entry).toContainText('MP3')

  await openLatest(page)
  await expectPlayback(page)
  await page.getByRole('button', { name: 'Close' }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
})

test('F04: a steward opens a downloaded MP4 and plays the preview', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  await inspect(page, `${base}/sample.mp4`)

  await page.getByRole('button', { name: 'Download video' }).click()
  await expect(page.getByRole('status').filter(saved(/^Saved .*\.mp4/))).toBeVisible({ timeout: 120_000 })

  await openLatest(page)
  await expectPlayback(page)
  await page.getByRole('button', { name: 'Close' }).click()
})

afterAll(() => {
  fast.close()
  slow.close()
})
