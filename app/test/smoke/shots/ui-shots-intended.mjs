import fs from 'node:fs'
import path from 'node:path'

export const INTENDED_DIR = '../test/golden/shots-intended'

const readList = ui => {
  const dir = path.resolve(ui, INTENDED_DIR)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(file => ({ file, text: fs.readFileSync(path.join(dir, file), 'utf8') }))
}

export const parseIntended = (files, known) => {
  const names = new Map(), problems = []
  for (const { file, text } of files) {
    let doc
    try { doc = JSON.parse(text) } catch (e) { problems.push(`${file} 不是合法的 JSON：${e.message}`); continue }
    const reason = typeof doc?.reason === 'string' ? doc.reason.trim() : ''
    const list = Array.isArray(doc?.scenarios) ? doc.scenarios : []
    if (!reason) { problems.push(`${file} 缺 reason（為什麼故意改）`); continue }
    if (!list.length) { problems.push(`${file} 的 scenarios 要列情境全名，至少一個`); continue }
    for (const name of list) {
      if (known.has(name)) names.set(name, { file, reason })
      else problems.push(`${file} 列了不會比到的情境「${name}」（要寫全名）`)
    }
  }
  return { names, problems }
}

export const loadIntended = (baseUi, newUi, known) => {
  const old = new Set(readList(baseUi).map(f => f.file))
  return parseIntended(readList(newUi).filter(f => !old.has(f.file)), known)
}
