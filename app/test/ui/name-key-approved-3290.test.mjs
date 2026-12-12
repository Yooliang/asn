import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { APPROVED_HITS, applyNotPartner, checkNotPartner } from '../helpers/name-key-compare.mjs'
import { scanSources } from '../helpers/name-key-scan.mjs'

const CONSENT = 'app/src-tauri/src/device/consent.rs'
const ANDROID = 'app/src-tauri/src/android/android.rs'
const ALIAS = 'app/src-tauri/src/bridge/known/alias.rs'
const OTHER = 'app/src-tauri/src/device/other.rs'
const entries = JSON.parse(fs.readFileSync(new URL('../name-key-baseline/entries.json', import.meta.url), 'utf8'))
const source = file => fs.readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const hitsOf = (file, text) => scanSources([{ file, text }], entries).hits
const notPartner = JSON.parse(fs.readFileSync(new URL('../name-key-baseline/not-partner.json', import.meta.url), 'utf8')).entries
const left = (file, text) => applyNotPartner(applyNotPartner(hitsOf(file, text), notPartner).rest, APPROVED_HITS).rest
const [compare, , , , lookup] = APPROVED_HITS.map(e => e.text)

test('#3290 名字守門放行共七處、逐處指定檔案與那一行', () => {
  assert.deepEqual(checkNotPartner(APPROVED_HITS), [])
  assert.deepEqual(APPROVED_HITS.map(e => `${e.rule} ${e.file} ${e.count}`), [
    `R2 ${CONSENT} 1`, `R5 ${CONSENT} 1`, `R5 ${CONSENT} 1`, `R5 ${CONSENT} 1`, `R5 ${CONSENT} 1`, `R5 ${ANDROID} 1`, `R1 ${ALIAS} 2`,
  ])
  const both = [...hitsOf(CONSENT, source(CONSENT)), ...hitsOf(ANDROID, source(ANDROID)), ...hitsOf(ALIAS, source(ALIAS))]
  assert.deepEqual(applyNotPartner(both, APPROVED_HITS).stale, [])
  assert.equal(left(CONSENT, source(CONSENT)).length, 0)
  assert.equal(left(ALIAS, source(ALIAS)).length, 0)
})

test('#3290 放行的檔裡多寫一處名字比對或名字參數，照樣抓得到', () => {
  const added = (file, line) => left(file, `${source(file)}\n${line}\n`).length - left(file, source(file)).length
  assert.equal(added(CONSENT, `fn again(g: &Grant, node: &str) -> bool { ${compare} }`), 1, '同樣的比對第二次就超過處數')
  assert.equal(added(CONSENT, `fn other(g: &Grant) -> bool { ${compare.split(' && ').at(-1)} }`), 1, '別的寫法的比對')
  assert.equal(added(CONSENT, `${lookup.replace('granted', 'another')} { false }`), 1, '多一個收名字的函式')
  assert.equal(added(ANDROID, `${lookup} { false }`), 1)
  assert.equal(added(ALIAS, 'fn again(a: &str, b: &str) -> bool { same_name(a, b) }'), 1, '撞名比對以外再多寫一處同名判斷')
  assert.equal(left(OTHER, `fn f(g: G, node: &str) -> bool { ${compare} }`).length, 1, '別的檔寫一樣的字不放行')
})
