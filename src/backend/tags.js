export const MAX_TAGS = 10
export const MAX_TAG_LENGTH = 32

// Comma separates tags in the editor; semicolon separates tags in the CSV
// export. A tag that contains either would not survive a round trip.
const SEPARATORS = /[,，;]/

export function normalizeTags(value) {
  if (!Array.isArray(value)) return { error: 'tags must be an array' }
  const tags = []
  for (const raw of value) {
    if (typeof raw !== 'string') return { error: 'each tag must be a string' }
    const tag = raw.trim()
    if (!tag) return { error: 'tags cannot be empty' }
    if ([...tag].length > MAX_TAG_LENGTH) {
      return { error: `each tag must be at most ${MAX_TAG_LENGTH} characters` }
    }
    if (SEPARATORS.test(tag)) return { error: 'tags cannot contain ",", "，" or ";"' }
    if (!tags.includes(tag)) tags.push(tag)
  }
  if (tags.length > MAX_TAGS) return { error: `at most ${MAX_TAGS} tags` }
  return { tags }
}
