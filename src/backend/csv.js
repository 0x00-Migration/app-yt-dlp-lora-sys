const COLUMNS = ['id', 'title', 'mode', 'file', 'size', 'sha256', 'tags', 'createdAt', 'finishedAt']

// Excel treats a cell that starts with one of these as a formula. A leading
// apostrophe keeps the text as text; Excel hides the apostrophe in the cell.
const FORMULA_START = /^[=+\-@\t\r]/

function escape(value, formulaSafe) {
  let text = value === null || value === undefined ? '' : String(value)
  if (formulaSafe && FORMULA_START.test(text)) text = `'${text}`
  if (/[",\r\n]/.test(text)) text = `"${text.replaceAll('"', '""')}"`
  return text
}

function row(entry) {
  return COLUMNS.map((column) => {
    if (column === 'tags') return escape((entry.tags ?? []).join(';'), true)
    // size is a number the reader should keep numeric; the rest are text.
    return escape(entry[column], column !== 'size')
  }).join(',')
}

export function historyCsv(entries) {
  const lines = [COLUMNS.join(',')]
  for (const entry of entries) lines.push(row(entry))
  return `﻿${lines.join('\r\n')}\r\n`
}
