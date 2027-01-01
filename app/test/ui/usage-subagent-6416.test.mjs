import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { usageOf } from '../../ui/lib/roster/roster.mjs'
import { mergeLocalUsage, usageView } from '../../ui/lib/usage/usage-model.mjs'
import { DEFAULT_LANG, setLang } from '../../ui/lib/i18n/lang.mjs'
import { UsageBar, UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'

const doc = readFileSync(new URL('../../../docs/design/USAGE-VENDORS.md', import.meta.url), 'utf8')
const SYNCED = { here: 410_000, cache_read: 37_770_000, sub: 90_000, compact: 2, before: 1_270_000, age_s: 60, device: '工作機', total: 1_680_000, first_at: null, since_at: null, since_total: null, compact_limit: 4, custom_config: false }
const LOCAL = { total: 1_700_000, here: 430_000, before: 1_270_000, sub: 800_000, cache_read: 38_000_000, age_s: 5, kept_old: false, custom_config: false }
const viewOf = (usage, engine = 'claude') => usageView({ engine, contextPct: 62, usage })
const rowsOf = (usage, engine) => viewOf(usage, engine).tokens.rows.map(r => [r.key, r.value])
const without = key => { const o = { ...SYNCED }; delete o[key]; return o }

test('#6416 後台那份用量：「本視窗」下面多一行「其中子代理」，合計、本視窗、之前的視窗都不變', () => {
  const t = viewOf(usageOf(SYNCED)).tokens
  assert.deepEqual(t.rows.map(r => [r.label, r.value]), [['這位夥伴合計', '168 萬'], ['本視窗', '41 萬'], ['其中子代理', '9 萬'], ['之前的視窗', '127 萬']])
  assert.equal(t.text, '168 萬')
  const plain = viewOf(usageOf({ ...SYNCED, sub: 0 })).tokens
  assert.deepEqual(plain.rows, t.rows.filter(r => r.key !== 'sub'))
  assert.equal(plain.text, t.text)
})

test('#6420 sub 是 0、沒送、或沒有「本視窗」那一行時不出現', () => {
  assert.deepEqual(rowsOf(usageOf({ ...without('compact'), sub: 0 }), 'codex').map(r => r[0]), ['total', 'here', 'before'])
  assert.deepEqual(rowsOf(usageOf({ ...without('compact'), sub: 0 }), 'pi').map(r => r[0]), ['total', 'here', 'before'])
  assert.deepEqual(rowsOf(usageOf(without('sub'))).map(r => r[0]), ['total', 'here', 'before'])
  assert.deepEqual(rowsOf(usageOf(without('here'))).map(r => r[0]), ['total', 'before'])
})

test('#6430 本機夥伴也只算目前這段對話：用後台的 sub，不用本機帳本各視窗加總的 sub', () => {
  assert.deepEqual(rowsOf(mergeLocalUsage(usageOf(SYNCED), LOCAL)), [['total', '170 萬'], ['here', '43 萬'], ['sub', '9 萬'], ['before', '127 萬']])
  assert.deepEqual(rowsOf(mergeLocalUsage(null, LOCAL)).map(r => r[0]), ['total', 'here', 'before'], '後台還沒有這位的用量時，不拿加總充數')
})

test('#6430 剛換到新對話、後台那份還是上一段的：不把上一段的子代理用量放在新的「本視窗」下面', () => {
  const moved = { ...LOCAL, here: 20_000, before: 1_680_000, total: 1_700_000 }
  assert.deepEqual(rowsOf(mergeLocalUsage(usageOf(SYNCED), moved)), [['total', '170 萬'], ['here', '2 萬'], ['before', '168 萬']])
})

test('#6430 上一段很短、新的一段已經超過它：看「之前的視窗」變多就認得出換過對話，不放上一段的子代理用量', () => {
  const short = usageOf({ ...SYNCED, here: 5_000, sub: 3_000, before: 1_270_000, total: 1_275_000 })
  const moved = { ...LOCAL, here: 9_000, before: 1_275_000, total: 1_284_000 }
  assert.deepEqual(rowsOf(mergeLocalUsage(short, moved)), [['total', '128 萬'], ['here', '9,000'], ['before', '128 萬']])
  const same = { ...LOCAL, here: 9_000, before: 1_270_000, total: 1_279_000 }
  assert.deepEqual(rowsOf(mergeLocalUsage(short, same)).map(r => r[0]), ['total', 'here', 'sub', 'before'], '還是同一段、只是本機數字比較新，照樣顯示')
})

test('#6430 夥伴在別台也開過視窗、後台的「之前的視窗」本來就比較大：只剩「本視窗變小」看得出換過對話，照樣不放上一段的子代理用量', () => {
  const both = usageOf({ ...SYNCED, here: 410_000, sub: 90_000, before: 5_000_000, total: 5_410_000 })
  const moved = { ...LOCAL, here: 20_000, before: 1_680_000, total: 1_700_000 }
  assert.deepEqual(rowsOf(mergeLocalUsage(both, moved)).map(r => r[0]), ['total', 'here', 'before'])
})

test('#6416 換成英文後「其中子代理」那一行的字跟著換', t => {
  t.after(() => setLang(DEFAULT_LANG))
  const label = () => viewOf(usageOf(SYNCED)).tokens.rows.find(r => r.key === 'sub').label
  assert.equal(label(), '其中子代理')
  setLang('en')
  assert.equal(label(), 'Of which subagents')
})

test('#6416 電腦明細浮層與手機抽屜畫同一份列，「其中子代理」沿用縮排列', () => {
  const view = viewOf(usageOf(SYNCED))
  const desk = mountComponent(UsageBar, { view, phone: false }), sheet = mountComponent(UsageSheet, { view })
  try {
    const read = (m, sel) => m.findAll(`${sel} .usage-row`).map(r => [r.querySelector('.usage-row-lab').textContent, r.querySelector('b').textContent, r.classList.contains('is-sub')])
    const rows = read(desk, '.usage-pop')
    assert.deepEqual(rows[2], ['其中子代理', '9 萬', true])
    assert.deepEqual(read(sheet, '.usage-sheet'), rows)
  } finally { desk.unmount(); sheet.unmount() }
})

test('#6430 文件寫的口徑跟程式一致：sub 含在合計內、只算目前這段對話、大於 0 才出現', () => {
  const row = doc.split('\n').find(l => l.startsWith('| `sub` |'))
  assert.match(row, /目前這段對話/)
  assert.match(row, /已含在 `here` 與 `total` 裡/)
  assert.doesNotMatch(doc, /子代理用量，另列、不進 `total`/)
  assert.match(doc, /「其中子代理 N」，`sub` 大於 0 才出現/)
  assert.match(doc, /「之前的視窗」含那些視窗的子代理/)
})
