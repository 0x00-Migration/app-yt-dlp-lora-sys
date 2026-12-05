import { join } from 'node:path'
import { afterAll, expect, test, type AppWindow } from 'acdev/test'
import { ensureLongSample, root, serveMedia } from './media'

const mediaRoot = join(root, '.acde', 'test-media')
const slow = await serveMedia(mediaRoot, { bytesPerSecond: 80 * 1024 })
const base = `http://127.0.0.1:${slow.port}`

ensureLongSample()

async function post(page: AppWindow, path: string, body?: unknown) {
  return page.evaluate(
    async ([url, payload]) => {
      const response = await fetch(url as string, {
        method: 'POST',
        headers: payload === null ? undefined : { 'content-type': 'application/json' },
        body: payload === null ? undefined : JSON.stringify(payload),
      })
      return { status: response.status, body: await response.json() }
    },
    [path, body ?? null] as const,
  )
}

async function jobs(page: AppWindow) {
  return page.evaluate(async () => {
    const response = await fetch('/api/jobs')
    return (await response.json()).jobs as Array<{ id: string; status: string; title: string }>
  })
}

async function historyCount(page: AppWindow) {
  return page.evaluate(async () => {
    const response = await fetch('/api/history')
    return (await response.json()).entries.length as number
  })
}

test('N01: tasks queue one at a time and cancel without leaving history', { timeout: 180_000 }, async ({ app }) => {
  const page = app!
  await page.getByRole('textbox', { name: 'Media URL' }).fill(`${base}/long.mp4`)
  await page.getByRole('button', { name: 'Inspect' }).click()
  await expect(page.getByRole('heading', { level: 3 })).toBeVisible({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Download MP3' }).click()

  const running = page.getByRole('button', { name: 'Cancel long' })
  await expect(running).toBeVisible({ timeout: 15_000 })
  await expect(page.getByRole('listitem', { name: /^long, MP3 · Downloading/ })).toBeVisible()

  // A second request while the first download runs stays queued.
  const second = await post(page, '/api/download', { url: `${base}/long.mp4`, title: 'long', mode: 'video' })
  expect(second.status).toBe(202)
  expect(second.body.job.status).toBe('queued')
  await expect(page.getByRole('listitem', { name: 'long, Video · Queued' })).toBeVisible({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Cancel long' })).toHaveCount(2)

  const statuses = (await jobs(page)).map((job) => job.status)
  expect(statuses.filter((status) => status === 'running')).toHaveLength(1)
  expect(statuses.filter((status) => status === 'queued')).toHaveLength(1)

  // Resume is refused for a queued or running task, so a second worker cannot
  // start the same record.
  const runningId = (await jobs(page)).find((job) => job.status === 'running')!.id
  expect((await post(page, `/api/jobs/${runningId}/resume`)).status).toBe(409)
  expect((await post(page, `/api/jobs/${second.body.job.id}/resume`)).status).toBe(409)

  const cancelled = await post(page, `/api/jobs/${second.body.job.id}/cancel`)
  expect(cancelled.status).toBe(200)
  await expect(page.getByRole('listitem', { name: 'long, Video · Queued' })).toBeHidden({ timeout: 10_000 })
  await expect(page.getByRole('button', { name: 'Cancel long' })).toHaveCount(1)
  expect(await historyCount(page)).toBe(0)

  // The only remaining task row is the running one.
  await page.getByRole('button', { name: 'Cancel long' }).click()
  await expect(page.getByText('Download cancelled')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: 'Cancel long' })).toHaveCount(0, { timeout: 10_000 })
  expect(await historyCount(page)).toBe(0)

  expect((await post(page, `/api/jobs/${runningId}/resume`)).status).toBe(409)
  expect((await post(page, '/api/jobs/missing/resume')).status).toBe(404)
})

test('N01: a failed task is not resumable', { timeout: 60_000 }, async ({ app }) => {
  const page = app!
  const started = await post(page, '/api/download', {
    url: 'http://127.0.0.1:1/missing.mp4',
    title: 'missing',
    mode: 'video',
  })
  expect(started.status).toBe(202)
  await expect
    .poll(
      () =>
        page.evaluate(async (id) => {
          const response = await fetch(`/api/jobs/${id}`)
          return (await response.json()).job.status as string
        }, started.body.job.id),
      { timeout: 30_000 },
    )
    .toBe('error')
  expect((await post(page, `/api/jobs/${started.body.job.id}/resume`)).status).toBe(409)
  await expect(page.getByRole('button', { name: 'Cancel missing' })).toBeHidden()
})

afterAll(() => {
  slow.close()
})
