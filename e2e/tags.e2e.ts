import { join } from 'node:path'
import { afterAll, expect, test, type Acde, type AppWindow } from 'acdev/test'
import { ensureSample, root, serveMedia } from './media'
import { readJson } from './page'

const mediaRoot = join(root, '.acde', 'test-media')
const fast = await serveMedia(mediaRoot)
const base = `http://127.0.0.1:${fast.port}`

ensureSample()

type Entry = { id: string; title: string; tags: string[] }

async function download(acde: Acde, title: string) {
  const answer = await acde.action('ytdlp', 'download_audio', { url: `${base}/sample.mp4`, title })
  expect(answer).toMatchObject({ ok: true })
  return (answer as { output: { jobId: string } }).output
}

function patchTags(page: AppWindow, id: string, tags: string[]): Promise<number> {
  return page.evaluate<number>(`(async () => {
    const response = await fetch('/api/history/${id}/tags', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tags: ${JSON.stringify(tags)} }),
    })
    return response.status
  })()`)
}

async function history(page: AppWindow): Promise<Entry[]> {
  const { entries } = await page.evaluate<{ entries: Entry[] }>(readJson('/api/history'))
  return entries
}

test('N02: tags filter, persist, clear, and reject invalid input', { timeout: 240_000 }, async ({ acde, app }) => {
  const page = app!
  await download(acde, 'First clip')
  await download(acde, 'Second clip')
  await page.reload()

  const first = page.getByRole('listitem').filter({ hasText: 'First clip' })
  const second = page.getByRole('listitem').filter({ hasText: 'Second clip' })
  await expect(first).toBeVisible({ timeout: 15_000 })

  await page.getByRole('button', { name: 'Edit tags for First clip' }).click()
  const dialog = page.getByRole('dialog', { name: 'Tags' })
  await expect(dialog).toBeVisible()
  await dialog.getByRole('textbox', { name: 'Tags' }).fill('工作, music')
  await dialog.getByRole('button', { name: 'Save tags' }).click()
  await expect(dialog).toBeHidden({ timeout: 15_000 })
  await expect(first).toContainText('工作')
  await expect(first).toContainText('music')

  await page.reload()
  await expect(first).toContainText('工作', { timeout: 15_000 })

  const filter = page.getByRole('combobox', { name: 'Filter by tag' })
  await filter.selectOption('music')
  await expect(first).toBeVisible()
  await expect(second).toBeHidden({ timeout: 15_000 })

  await filter.selectOption('')
  await expect(second).toBeVisible({ timeout: 15_000 })

  const entries = await history(page)
  const id = entries.find((entry) => entry.title === 'First clip')!.id
  const tooMany = Array.from({ length: 11 }, (_, index) => `tag ${index}`)
  expect(await patchTags(page, id, tooMany)).toBe(400)
  expect(await patchTags(page, id, ['a;b'])).toBe(400)
  expect(await patchTags(page, id, ['x'.repeat(33)])).toBe(400)
  expect(await patchTags(page, id, ['  '])).toBe(400)
  const after = await history(page)
  expect(after.find((entry) => entry.id === id)!.tags).toEqual(['工作', 'music'])

  await page.getByRole('button', { name: 'Edit tags for First clip' }).click()
  await dialog.getByRole('textbox', { name: 'Tags' }).fill('')
  await dialog.getByRole('button', { name: 'Save tags' }).click()
  await expect(dialog).toBeHidden({ timeout: 15_000 })
  await expect(first).not.toContainText('工作')
})

afterAll(() => {
  fast.close()
})
