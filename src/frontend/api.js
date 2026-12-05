// The page and the action handlers read the backend through this one function,
// so both follow the same response contract.

// The Dopame runtime can hand the body chunks to the page but never signal the
// end of the stream, so response.text(), response.json() and
// response.arrayBuffer() can wait forever. Reading the declared length ends
// the body at the right byte even when the stream stays open. Responses
// without a length fall back to the runtime's own body reader.
export async function readBytes(response) {
  const header = response.headers.get('content-length')
  const length = header === null ? NaN : Number(header)
  if (!response.body || !Number.isFinite(length) || length < 0) {
    return new Uint8Array(await response.arrayBuffer())
  }
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  while (total < length) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    total += value.length
  }
  try {
    reader.cancel()?.catch(() => {})
  } catch {
    // The runtime may not support cancelling a reader; the bytes are already read.
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}

async function readBody(response) {
  return new TextDecoder().decode(await readBytes(response))
}

export async function api(path, options) {
  const response = await fetch(path, options)
  let data = null
  try {
    data = JSON.parse(await readBody(response))
  } catch {
    data = { error: `HTTP ${response.status}` }
  }
  if (!response.ok) {
    // Verify answers with details on 409, 404 and 500; keep them on the error
    // so the page can show both hashes or the missing-file reason.
    const error = new Error(data?.error ?? data?.status ?? `HTTP ${response.status}`)
    error.status = response.status
    error.data = data
    throw error
  }
  return data
}
