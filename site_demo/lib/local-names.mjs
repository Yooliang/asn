// 本機私有換名表：site_demo/lib/names.local.mjs（在 site_demo/.gitignore，不進版控）。
// 有這個檔就套用，沒有就只做通用檢查（見 names.mjs）。檔案匯出兩個陣列，資料形狀如下：
//   RENAMES          [[正規表示式, 取代字串], …]    建置時換掉
//   EXTRA_FORBIDDEN  [{ label, re }, …]              輸出裡不准出現（通用檢查之外再加的）
// 兩個都可以省略一個，但不能兩個都沒有；形狀不對就丟錯，不默默略過。
import fs from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { GENERIC_FORBIDDEN } from './names.mjs'

export const LOCAL_NAMES_FILE = fileURLToPath(new URL('./names.local.mjs', import.meta.url))

const isRegExp = v => v instanceof RegExp

// 換名一定要全部換：沒有 g 的規則只會換第一處，其餘默默留著
const asRename = (item, i) => {
  if (!Array.isArray(item) || item.length !== 2 || !isRegExp(item[0]) || typeof item[1] !== 'string') {
    throw new Error(`本機換名表格式不對：RENAMES 第 ${i + 1} 項要是 [正規表示式, 取代字串]`)
  }
  return [item[0].global ? item[0] : new RegExp(item[0].source, `${item[0].flags}g`), item[1]]
}

// 掃描用 exec 逐行比對：有 g 或 y 會記住上一次的位置，同一條規則第二行就漏掉
const asForbidden = (item, i) => {
  if (!item || typeof item.label !== 'string' || !item.label || !isRegExp(item.re)) {
    throw new Error(`本機換名表格式不對：EXTRA_FORBIDDEN 第 ${i + 1} 項要是 { label: 類別名稱, re: 正規表示式 }`)
  }
  return { label: item.label, re: new RegExp(item.re.source, item.re.flags.replace(/[gy]/g, '')) }
}

const asList = (value, name) => {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error(`本機換名表格式不對：${name} 要是陣列`)
  return value
}

// → { renames, forbidden, local }；file 只給測試換位置用
export const loadNameRules = async ({ file = LOCAL_NAMES_FILE, log = console.log } = {}) => {
  if (!fs.existsSync(file)) {
    log('沒有本機換名表，只做通用檢查')
    return { renames: [], forbidden: GENERIC_FORBIDDEN, local: false }
  }
  const mod = await import(pathToFileURL(file).href)
  if (mod.RENAMES === undefined && mod.EXTRA_FORBIDDEN === undefined) {
    throw new Error('本機換名表格式不對：沒有匯出 RENAMES 或 EXTRA_FORBIDDEN')
  }
  const renames = asList(mod.RENAMES, 'RENAMES').map(asRename)
  const extra = asList(mod.EXTRA_FORBIDDEN, 'EXTRA_FORBIDDEN').map(asForbidden)
  log(`有本機換名表：換名 ${renames.length} 條、額外檢查 ${extra.length} 條`)
  return { renames, forbidden: [...GENERIC_FORBIDDEN, ...extra], local: true }
}
