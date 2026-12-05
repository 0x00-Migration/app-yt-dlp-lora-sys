// The Dopame runtime can hand the last body byte to the page without the
// end-of-stream event, so response.json() waits forever. Read the declared
// length instead. This builds the page code that page.evaluate runs.
const readBody = `async (response) => {
  const header = response.headers.get('content-length')
  const length = header === null ? NaN : Number(header)
  if (!response.body || !Number.isFinite(length) || length < 0) return response.json()
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  while (total < length) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
  }
  try { reader.cancel()?.catch(() => {}) } catch {}
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return JSON.parse(new TextDecoder().decode(bytes))
}`

export function readJson(path: string): string {
  return `(async () => (${readBody})(await fetch(${JSON.stringify(path)})))()`
}

// Send a JSON request from the page and return its status with the parsed body.
export function requestJson(path: string, init: Record<string, unknown> = {}): string {
  return `(async () => {
    const response = await fetch(${JSON.stringify(path)}, ${JSON.stringify(init)})
    return { status: response.status, body: await (${readBody})(response) }
  })()`
}
