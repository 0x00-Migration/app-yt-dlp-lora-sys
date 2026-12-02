import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterAll, expect, test, type AppWindow } from 'acdev/test'
import { ensureHls, ensureLongSample, hlsRoot, longSample, root, serveMedia } from './media'

const hls = await serveMedia(hlsRoot, { hostname: '0.0.0.0' })
const slow = await serveMedia(join(root, '.acde', 'test-media'), {
  hostname: '0.0.0.0',
  bytesPerSecond: 400 * 1024,
})
const masterUrl = `http://127.0.0.1:${hls.port}/master.m3u8`
const longUrl = `http://127.0.0.1:${slow.port}/long.mp4`
const ffprobe = join(root, 'public', 'bin', 'ffprobe')

ensureHls()
ensureLongSample()

async function inspect(page: AppWindow, url: string) {
  await page.getByLabel('Media URL').fill(url)
  await page.getByRole('button', { name: 'Inspect' }).click()
  await expect(page.getByRole('heading', { level: 3 })).toBeVisible({ timeout: 30_000 })
}

// The real format list comes from yt-dlp parsing the HLS master playlist.
test('F01/F02: lists every rendition and downloads a non-default one', { timeout: 120_000 }, async ({ app }) => {
  const page = app!
  await inspect(page, masterUrl)
  await expect(page.locator('#meta')).toContainText('3 formats')

  const labels = await page.evaluate<string[]>(
    `Array.from(document.querySelectorAll('#format option')).map((option) => option.textContent)`,
  )
  expect(labels).toHaveLength(3)
  expect(labels.join(' ')).toContain('720p')
  expect(labels.join(' ')).toContain('360p')

  // The app preselects the highest combined format. Pick 360p instead, so the
  // downloaded resolution proves the selected format reached yt-dlp.
  const selected = await page.evaluate<string>(
    `document.querySelector('#format').selectedOptions[0].textContent`,
  )
  expect(selected).toContain('720p')
  const index = labels.findIndex((label) => label.includes('360p'))
  await page.locator('#format').selectOption(String(index))
  const chosen = await page.evaluate<string>(
    `document.querySelector('#format').selectedOptions[0].textContent`,
  )
  expect(chosen).toContain('360p')

  await page.getByRole('button', { name: 'Download video' }).click()
  await expect(page.locator('#message')).toHaveText(/^Saved .*\.mp4/, { timeout: 90_000 })

  const health = await page.evaluate<{ dirs: { downloads: string } }>(
    `fetch('/api/health').then((response) => response.json())`,
  )
  const files = readdirSync(health.dirs.downloads).filter((name) => name.endsWith('.mp4'))
  expect(files).toHaveLength(1)
  const probe = spawnSync(
    ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0',
      join(health.dirs.downloads, files[0]),
    ],
    { encoding: 'utf8' },
  )
  expect(probe.stdout.trim()).toBe('640,360')
})

// A throttled source makes the download last long enough for the page to show
// intermediate progress instead of jumping from 0 to 100.
test('F02: reports progress values between 0 and 100', { timeout: 120_000 }, async ({ app }) => {
  const page = app!
  await inspect(page, longUrl)

  const samples: Array<[number, string]> = []
  await page.evaluate(`window.__samples = []`)
  await page.getByRole('button', { name: 'Download video' }).click()
  await expect
    .poll(
      async () => {
        await page.evaluate(`(() => {
          const element = document.querySelector('#progress')
          window.__samples.push([
            element.value,
            document.querySelector('#progress-text').textContent,
          ])
        })()`)
        return page.locator('#message').textContent()
      },
      { timeout: 90_000 },
    )
    .toMatch(/^Saved /)

  const observed = await page.evaluate<Array<[number, string]>>(`window.__samples`)
  expect(observed.some(([value]) => value > 0 && value < 100)).toBe(true)
})

// The single-job model must ignore a second start request while the first one
// is still pending, and it must keep the active job.
test('ignores a second start request while a download is pending', { timeout: 120_000 }, async ({ app }) => {
  const page = app!
  await inspect(page, longUrl)

  await page.evaluate(`(() => {
    const button = document.querySelector('#download-video')
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })()`)
  await expect(page.locator('#message')).toHaveText(/^Saved /, { timeout: 90_000 })

  const history = await page.evaluate<{ entries: unknown[] }>(
    `fetch('/api/history').then((response) => response.json())`,
  )
  expect(history.entries).toHaveLength(1)
})

afterAll(() => {
  hls.close()
  slow.close()
})
