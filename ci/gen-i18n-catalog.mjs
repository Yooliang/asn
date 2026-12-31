import fs from 'node:fs'
import path from 'node:path'
import { writeFileDeep } from '../build/lib/file-out.mjs'
import { isMainScript, repoRoot } from '../build/lib/root.mjs'

export const SOURCES = { 'zh-Hant': 'shared/i18n/zh-Hant.json', en: 'shared/i18n/en.json' }
export const CATALOG_FILE = 'app/ui/lib/i18n/catalog.mjs'

export function readTable(text, file) {
  const keys = [...text.matchAll(/"((?:[^"\\]|\\.)*)"(\s*:)?/g)].filter(m => m[2]).map(m => m[1])
  const twice = keys.filter((k, i) => keys.indexOf(k) !== i)
  if (twice.length) throw new Error(`${file} 有鍵寫了兩次：${[...new Set(twice)].join('、')}。留下要用的那一句，再重跑一次`)
  try { return JSON.parse(text) } catch (e) { throw new Error(`${file} 不是完整的 JSON（少逗號，或合併衝突還沒解完？）：${e.message}`) }
}

export const tableText = table => JSON.stringify(Object.fromEntries(Object.entries(table).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2) + '\n'

export function catalogText(tables) {
  const langs = Object.keys(SOURCES)
  const keys = [...new Set(langs.flatMap(lang => Object.keys(tables[lang])))].sort()
  const cells = key => langs.filter(lang => key in tables[lang]).map(lang => `${JSON.stringify(lang)}: ${JSON.stringify(tables[lang][key])}`).join(', ')
  return `export const CATALOG = {\n${keys.map(key => `  ${JSON.stringify(key)}: { ${cells(key)} },\n`).join('')}}\n`
}

export function generate(dir = repoRoot) {
  const at = file => path.join(dir, file)
  const tables = Object.fromEntries(Object.entries(SOURCES).map(([lang, file]) => [lang, readTable(fs.readFileSync(at(file), 'utf8'), file)]))
  for (const [lang, file] of Object.entries(SOURCES)) fs.writeFileSync(at(file), tableText(tables[lang]))
  writeFileDeep(at(CATALOG_FILE), catalogText(tables))
  return tables
}

if (isMainScript(import.meta.url)) {
  try {
    const tables = generate()
    console.log(`已寫入 ${CATALOG_FILE}：${Object.entries(tables).map(([lang, t]) => `${lang} ${Object.keys(t).length} 句`).join('、')}`)
  } catch (e) { console.error(e.message); process.exitCode = 1 }
}
