import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { APPROVED_HITS, applyNotPartner, checkNotPartner } from '../helpers/name-key-compare.mjs'
import { scanSources } from '../helpers/name-key-scan.mjs'

const CONSENT = 'app/src-tauri/src/device/consent.rs'
const ANDROID = 'app/src-tauri/src/android/android.rs'
const ALIAS = 'app/src-tauri/src/bridge/known/alias.rs'
const OTHER = 'app/src-tauri/src/device/other.rs'
const CLOUD_DIR = 'plugins/cloud-agent/node/'
const CLOUD_FILES = ['inbox', 'recv'].map(n => `${CLOUD_DIR}${n}.mjs`)
const entries = JSON.parse(fs.readFileSync(new URL('../name-key-baseline/entries.json', import.meta.url), 'utf8'))
const source = file => fs.readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const hitsOf = (file, text) => scanSources([{ file, text }], entries).hits
const notPartner = JSON.parse(fs.readFileSync(new URL('../name-key-baseline/not-partner.json', import.meta.url), 'utf8')).entries
const left = (file, text) => applyNotPartner(applyNotPartner(hitsOf(file, text), notPartner).rest, APPROVED_HITS).rest
const [compare, , , , lookup] = APPROVED_HITS.map(e => e.text)

test('#3290 #5508 名字守門放行共十處（雲端代理範本三處：後端只給名字、沒夥伴代號，搬家不改行為）、逐處指定檔案與那一行', () => {
  assert.deepEqual(checkNotPartner(APPROVED_HITS), [])
  assert.deepEqual(APPROVED_HITS.map(e => `${e.rule} ${e.file} ${e.count}`), [
    `R2 ${CONSENT} 1`, `R5 ${CONSENT} 1`, `R5 ${CONSENT} 1`, `R5 ${CONSENT} 1`, `R5 ${CONSENT} 1`, `R5 ${ANDROID} 1`, `R1 ${ALIAS} 1`,
    `R2 ${CLOUD_FILES[0]} 1`, `R6 ${CLOUD_FILES[1]} 1`, `R6 ${CLOUD_FILES[1]} 1`,
  ])
  const both = [...hitsOf(CONSENT, source(CONSENT)), ...hitsOf(ANDROID, source(ANDROID)), ...hitsOf(ALIAS, source(ALIAS)), ...CLOUD_FILES.flatMap(f => hitsOf(f, source(f)))]
  assert.deepEqual(applyNotPartner(both, APPROVED_HITS).stale, [])
  assert.equal(left(CONSENT, source(CONSENT)).length, 0)
  assert.equal(left(ALIAS, source(ALIAS)).length, 0)
  for (const f of CLOUD_FILES) assert.equal(left(f, source(f)).length, 0, f)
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

const piece = (...parts) => parts.join('')
const STRICT_EQ = piece('=', '=', '=')

test('#5508 雲端代理範本資料夾：登記的三處之外，多寫一處同樣的名字比對或用名字組鍵，照樣抓得到；別的檔寫一樣的字也不放行', () => {
  const [inbox, recv] = CLOUD_FILES
  const added = (file, line) => left(file, `${source(file)}\n${line}\n`).length - left(file, source(file)).length
  const sameOwner = piece('const again = list.filter(m => !agent || owner(m) ', STRICT_EQ, ' agent)')
  const sameKey = piece("const other_key = crypto.createHash('sha256').update(`${cfg.node}", '/', "${name}`).digest('hex')")
  const newCompare = piece('const found = rows.filter(r => r.agent ', STRICT_EQ, ' name)')
  assert.equal(added(inbox, sameOwner), 1, '收件人名字比對第二次')
  assert.equal(added(recv, sameKey), 1, '用名字組鍵第二次')
  assert.equal(added(`${CLOUD_DIR}send.mjs`, newCompare), 1, '資料夾裡別的檔新寫名字比對')
  assert.equal(left(`${CLOUD_DIR}newfile.mjs`, newCompare).length, 1, '資料夾裡新檔案新寫名字比對')
  assert.equal(left('plugins/other/inbox.mjs', source(inbox)).length, 1, '別的資料夾寫一樣的字不放行')
})
