import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalizeCatKey } from '../../../ui/lib/settings/settings-cats.mjs'

export const INTENDED_DIR = '../test/golden/shots-intended'

export const baseSettingKeys = async ui => {
  const load = rel => import(pathToFileURL(path.join(ui, rel)).href)
  try {
    const [cats, narrow] = await Promise.all([load('lib/settings/settings-cats.mjs'), load('lib/roster/narrow-settings.mjs')])
    return { desk: cats.SETTING_CATS.map(c => c.key), phone: [...narrow.narrowSettingKeys({ phone: true })] }
  } catch (e) {
    console.log(`::warning::讀不到基準版的設定分類清單，新分類的情境照舊算錯誤：${e.message}`)
    return null
  }
}

export const isNewSettingPage = (sc, keys) => {
  const known = sc.probe?.setPage ? keys?.[sc.probe.mode] : null
  if (!known?.length) return false
  return !known.includes(sc.probe.key) || known.some(k => k !== sc.probe.key && normalizeCatKey(k) === sc.probe.key)
}

export const setPageProblem = (sc, why, isNew) => (why && sc.probe?.setPage && !isNew ? `設定頁沒有畫出來（${why}）` : '')

export const mountFailure = (why, isNew = false) => isNew
  ? { problem: '', probeWhy: `基準版沒有這一類設定，開不到那一頁：${why}` }
  : { problem: `沒有掛上：${why}`, probeWhy: '' }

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
