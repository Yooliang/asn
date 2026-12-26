import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOG_FILE, SOURCES, catalogText, generate, readTable } from '../../../ci/gen-i18n-catalog.mjs'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { tmpDir } from '../helpers/tmp-dir.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n')
const realTables = () => Object.fromEntries(Object.entries(SOURCES).map(([lang, file]) => [lang, readTable(read(file), file)]))
const HOW = '字串表改了要重新產生：在倉庫根執行 node ci/gen-i18n-catalog.mjs，三個檔一起提交（產出檔不要手改）'

const sandbox = texts => {
  const dir = tmpDir('asn-i18n-6509-')
  fs.mkdirSync(path.join(dir, 'shared/i18n'), { recursive: true })
  for (const [lang, text] of Object.entries(texts)) fs.writeFileSync(path.join(dir, SOURCES[lang]), text)
  return { dir, out: file => fs.readFileSync(path.join(dir, file), 'utf8') }
}

test('#6509 catalog.mjs 跟兩份正本重新產生的內容逐字相同', () => {
  assert.equal(read(CATALOG_FILE), catalogText(realTables()), HOW)
})

test('#6509 正本改一句沒重新產生就對不上；每個鍵的兩種語言都在同一行', () => {
  const tables = realTables()
  const [key] = Object.keys(tables.en)
  assert.notEqual(read(CATALOG_FILE), catalogText({ ...tables, en: { ...tables.en, [key]: 'Changed' } }))
  for (const [lang, table] of Object.entries(tables)) for (const [k, text] of Object.entries(table)) assert.equal(CATALOG[k]?.[lang], text, `${lang} ${k}`)
  const lines = read(CATALOG_FILE).trimEnd().split('\n')
  assert.equal(lines.length, Object.keys(CATALOG).length + 2, '一鍵一行')
  assert.ok(lines.slice(1, -1).every(l => l.endsWith(' },')), '每一行結尾都有逗號，加新鍵才不會動到別人的那一行')
})

test('#6509 產生腳本：正本順序亂了會排好，引號與換行照原樣，重跑結果不變', () => {
  const box = sandbox({ 'zh-Hant': '{ "b.two": "說「好」\\n\\"引號\\"", "a.one_other": "{count} 個" }', en: '{"b.two": "Say \\"key\\": it\'s ok", "a.one_other": "{count} items", "a.one_one": "{count} item"}' })
  generate(box.dir)
  assert.equal(box.out(SOURCES.en), '{\n  "a.one_one": "{count} item",\n  "a.one_other": "{count} items",\n  "b.two": "Say \\"key\\": it\'s ok"\n}\n')
  const files = [...Object.values(SOURCES), CATALOG_FILE]
  const first = files.map(box.out)
  assert.equal(first[2], [
    'export const CATALOG = {',
    '  "a.one_one": { "en": "{count} item" },',
    '  "a.one_other": { "zh-Hant": "{count} 個", "en": "{count} items" },',
    '  "b.two": { "zh-Hant": "說「好」\\n\\"引號\\"", "en": "Say \\"key\\": it\'s ok" },',
    '}\n',
  ].join('\n'))
  generate(box.dir)
  assert.deepEqual(files.map(box.out), first)
})

test('#6509 產生腳本：同一個鍵寫兩次、合併衝突沒解完都停下來，不動任何檔', () => {
  for (const [bad, why] of [['{\n  "a.b": "One",\n  "a.b": "Two"\n}\n', /en\.json 有鍵寫了兩次：a\.b/], ['{\n<<<<<<< HEAD\n  "a.b": "One"\n}\n', /en\.json 不是完整的 JSON/]]) {
    const zh = '{"b.c":"乙","a.b":"甲"}'
    const box = sandbox({ 'zh-Hant': zh, en: bad })
    assert.throws(() => generate(box.dir), why)
    assert.equal(box.out(SOURCES['zh-Hant']), zh)
    assert.equal(box.out(SOURCES.en), bad)
    assert.ok(!fs.existsSync(path.join(box.dir, CATALOG_FILE)))
  }
})
