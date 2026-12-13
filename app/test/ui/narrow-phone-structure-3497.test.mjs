import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { EXPECTED_STRUCTURE, KNOWN_DIFFS, STRUCTURE_JS, knownDiffProblems, structureDiffs } from '../smoke/structure-compare.mjs'
import width390 from '../smoke/probes/width390.mjs'

const clone = v => JSON.parse(JSON.stringify(v))

test('#3497 甲：對話頁與「＋」選單三套外觀都有手機與窄版的期望結構，已知差異清單與實際差異一致', () => {
  assert.deepEqual(Object.keys(EXPECTED_STRUCTURE.chat), ['aero', 'modern', 'line'])
  assert.deepEqual(Object.keys(EXPECTED_STRUCTURE.plus), ['aero', 'modern', 'line'])
  for (const page of Object.values(EXPECTED_STRUCTURE)) for (const sides of Object.values(page)) {
    assert.ok(sides.phone && sides.narrow)
  }
  assert.deepEqual(knownDiffProblems(), [])
  assert.ok(KNOWN_DIFFS.every(d => d.issue && d.why))
})

test('#3497 甲還原驗證一：窄版多一處沒登記的結構差異會紅', () => {
  const changed = clone(EXPECTED_STRUCTURE)
  changed.chat.aero.narrow.tabs.place = '下'
  const problems = knownDiffProblems(changed)
  assert.ok(problems.some(p => p.includes('chat/aero/tabs')), problems.join('\n'))
  assert.ok(structureDiffs(changed.chat.aero.phone, changed.chat.aero.narrow).length > 0)
})

test('#3497 甲還原驗證二：已知差異修好卻還留在清單會紅，清單只准減少', () => {
  const fixed = clone(EXPECTED_STRUCTURE)
  fixed.chat.line.narrow.head = clone(fixed.chat.line.phone.head)
  const problems = knownDiffProblems(fixed)
  assert.ok(problems.some(p => p.includes('chat/line/head') && p.includes('只准減少')), problems.join('\n'))
})

test('#3497 甲：390 情境兩邊都接上同一份結構擷取，手機對話、手機「＋」、窄版對話、窄版「＋」都在', () => {
  const probe = fs.readFileSync(new URL('../smoke/probes/width390.mjs', import.meta.url), 'utf8')
  for (const kind of ['phone-chat', 'phone-plus']) assert.ok(probe.includes(`width390: '${kind}'`), kind)
  assert.ok(probe.includes("kind === 'chat' || kind === 'plus'"))
  assert.ok(probe.includes('STRUCTURE_JS'))
  for (const sel of ['.m-tabs', '.m-chathead', '.m-plus-wrap > button', '.m-plus-menu button']) assert.ok(STRUCTURE_JS.includes(sel), sel)
})

test('#3497 甲：分頁圖示照外觀實際（Aero 藏線條圖示、LINE 對話藏分頁列），窄版對話夾具保留選中的分頁', () => {
  assert.equal(EXPECTED_STRUCTURE.chat.aero.phone.tabs.icons, 0)
  assert.equal(EXPECTED_STRUCTURE.chat.modern.phone.tabs.icons, 4)
  assert.equal(EXPECTED_STRUCTURE.chat.line.phone.tabs.icons, 0)
  assert.ok(!EXPECTED_STRUCTURE.chat.line.phone.head.includes('喚醒'))
  const base = { store_load: { values: { me: JSON.stringify({ tabs: ['P~demo'] }) } } }
  const t = width390.table({ probe: { width390: 'chat' } }, base)
  const me = JSON.parse(t.store_load.values.me)
  assert.equal(me.winMode, 'merged')
  assert.deepEqual(me.tabs, ['P~demo'])
  assert.equal(t.relay_list.members[0].agents[0].online, false)
})
