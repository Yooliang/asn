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
  assert.ok(probe.includes("['chat', 'plus', 'roster', 'settings', 'inner', 'account', 'device', 'notice', 'swipe'].includes(kind)"))
  assert.ok(probe.includes('STRUCTURE_JS'))
  for (const sel of ['.m-tabs', '.m-chathead', '.m-plus-wrap > button', '.m-plus-menu button']) assert.ok(STRUCTURE_JS.includes(sel), sel)
})

test('#3497 甲：分頁圖示照外觀實際（Aero 藏線條圖示、LINE 對話藏分頁列），窄版對話夾具保留選中的分頁', () => {
  assert.equal(EXPECTED_STRUCTURE.chat.aero.phone.tabs.icons, 0)
  assert.equal(EXPECTED_STRUCTURE.chat.modern.phone.tabs.icons, 4)
  assert.equal(EXPECTED_STRUCTURE.chat.line.phone.tabs.icons, 0)
  assert.ok(!EXPECTED_STRUCTURE.chat.line.phone.head.includes('喚醒'))
  assert.ok(EXPECTED_STRUCTURE.chat.line.narrow.head.includes('喚醒'))
  const base = { store_load: { values: { me: JSON.stringify({ tabs: ['P~demo'] }) } } }
  const t = width390.table({ probe: { width390: 'chat' } }, base)
  const me = JSON.parse(t.store_load.values.me)
  assert.equal(me.winMode, 'merged')
  assert.deepEqual(me.tabs, ['P~demo'])
  assert.equal(t.relay_list.members[0].agents[0].online, false)
})

test('#3497 甲：手機與窄版對話餵同一份離線可喚醒夥伴資料，已知差異只剩喚醒一條掛 #3186', () => {
  const base = { store_load: { values: { me: JSON.stringify({ session: { tabs: [{ id: 'x' }], active: { id: 'x' } } }) } } }
  const phone = width390.table({ probe: { width390: 'phone-chat' } }, base)
  const narrow = width390.table({ probe: { width390: 'chat' } }, base)
  assert.deepEqual(phone.relay_list, narrow.relay_list)
  assert.deepEqual(phone.android_launchers, narrow.relay_launchers)
  assert.equal(phone.relay_list.members[0].agents[0].online, false)
  assert.equal(phone.android_launchers.machines[0].node, phone.relay_list.members[0].id)
  assert.equal(phone.android_launchers.machines[0].online, true)
  assert.ok(phone.android_launchers.machines[0].launcher)
  assert.deepEqual(KNOWN_DIFFS.map(d => d.issue), [3186])
  assert.deepEqual(EXPECTED_STRUCTURE.chat.line.narrow.head, ['返回', '名牌（名字、副標）', '喚醒', '更多'])
  assert.ok(KNOWN_DIFFS[0].why.includes('不主動查電腦狀態'))
  assert.ok(KNOWN_DIFFS[0].why.includes('開過「⋯」選單載入後才出現喚醒'))
  assert.ok(KNOWN_DIFFS[0].why.includes('換根後消失'))
})

test('#3497 甲還原驗證四：已登記差異的同一處多一項沒登記會紅並點名那一項', () => {
  const changed = clone(EXPECTED_STRUCTURE)
  changed.chat.line.narrow.head = [...changed.chat.line.narrow.head, '終端']
  const problems = knownDiffProblems(changed)
  assert.ok(problems.some(p => p.includes('chat/line/head') && p.includes('「終端」') && p.includes('沒登記')), problems.join('\n'))
})

test('#3497 甲還原驗證三：喚醒差異修好卻還留在清單會紅並點名 #3186', () => {
  const fixed = clone(EXPECTED_STRUCTURE)
  fixed.chat.line.phone.head = ['返回', '名牌（名字、副標）', '喚醒', '更多']
  const problems = knownDiffProblems(fixed)
  assert.ok(problems.some(p => p.includes('#3186') && p.includes('只准減少')), problems.join('\n'))
})

test('#3497 乙：名單、設定首頁、設定內頁三頁三套外觀都有手機與窄版期望結構，差異清單仍一致', () => {
  for (const page of ['roster', 'settings', 'inner']) {
    assert.deepEqual(Object.keys(EXPECTED_STRUCTURE[page]), ['aero', 'modern', 'line'], page)
    for (const sides of Object.values(EXPECTED_STRUCTURE[page])) {
      assert.deepEqual(Object.keys(sides.phone), ['tabs', 'head', 'blocks'], page)
      assert.deepEqual(sides.phone, sides.narrow, page)
    }
  }
  assert.equal(EXPECTED_STRUCTURE.roster.line.phone.tabs.place, '下')
  assert.equal(EXPECTED_STRUCTURE.inner.aero.phone.tabs.cur, '個人')
  for (const page of ['roster', 'settings', 'inner']) for (const side of ['phone', 'narrow']) {
    assert.equal(EXPECTED_STRUCTURE[page].aero[side].tabs.icons, 0, `${page}/${side}/aero`)
    assert.equal(EXPECTED_STRUCTURE[page].modern[side].tabs.icons, 4, `${page}/${side}/modern`)
    assert.equal(EXPECTED_STRUCTURE[page].line[side].tabs.icons, 4, `${page}/${side}/line`)
  }
  assert.deepEqual(knownDiffProblems(), [])
})

test('#3497 乙還原驗證：三頁任一邊多一處沒登記差異會紅，修好留清單也會紅', () => {
  const changed = clone(EXPECTED_STRUCTURE)
  changed.settings.modern.narrow.blocks = ['設定列']
  assert.ok(knownDiffProblems(changed).some(p => p.includes('settings/modern/blocks')))
  const listed = [...KNOWN_DIFFS, { page: 'roster', skin: 'aero', item: 'head', issue: 3498, why: '假登記' }]
  assert.ok(knownDiffProblems(EXPECTED_STRUCTURE, listed).some(p => p.includes('roster/aero/head') && p.includes('只准減少')))
})

test('#3497 乙：390 情境手機名單／設定／內頁與窄版三頁都接上同一份結構擷取，情境探測與探測分支拿掉任一邊都紅', () => {
  const wiring = {
    'm-390-roster': 'phone-plus',
    'm-390-chat': 'phone-chat',
    'm-390-settings': 'phone-settings',
    'list-390-roster': 'roster',
    'list-390-chat': 'chat',
    'list-390-chat-ops': 'chat-ops',
    'list-390-settings': 'settings',
    'list-390-inner': 'inner',
    'list-390-notice': 'notice',
    'list-390-plus': 'plus',
    'list-390-swipe': 'swipe',
    'm-390-account': 'phone-account',
    'm-390-device': 'phone-device',
    'm-390-notice': 'phone-notice',
    'm-390-swipe': 'phone-swipe',
    'list-390-account': 'account',
    'list-390-device': 'device',
  }
  for (const [prefix, kind] of Object.entries(wiring)) {
    const scenarioNames = new Set(['aero', 'modern', 'line'].map(label => `${prefix}-${label}`))
    const rows = width390.scenarios.filter(scenario => scenarioNames.has(scenario.name))
    assert.equal(rows.length, 3, prefix)
    for (const row of rows) assert.equal(row.probe?.width390, kind, row.name)
  }
  const program = width390.source({ width390: 'phone-settings' })
  for (const branch of [
    "if (kind === 'phone-chat')",
    "if (kind === 'phone-plus')",
    "if (kind === 'phone-settings')",
    "['chat', 'plus', 'roster', 'settings', 'inner', 'account', 'device', 'notice', 'swipe'].includes(kind)",
    "structureWhy('chat', expected.chat[skinKey].phone)",
    "structureWhy('roster', expected.roster[skinKey].phone)",
    "structureWhy('plus', expected.plus[skinKey].phone)",
    "structureWhy('settings', expected.settings[skinKey].phone)",
    "structureWhy('inner', expected.inner[skinKey].phone)",
    'structureWhy(kind, expected[kind][skinKey].narrow)',
  ]) assert.ok(program.includes(branch), branch)
  for (const call of ["structureWhy('chat', expected.chat[skinKey].phone)", 'structureWhy(kind, expected[kind][skinKey].narrow)']) {
    assert.equal(program.split(call).length - 1, 2, call)
  }
  for (const sel of ['.m-set-list .m-row-btn', '.m-guide-entry .m-row-btn', '.nf-host .nf-body']) assert.ok(STRUCTURE_JS.includes(sel), sel)
  assert.ok(STRUCTURE_JS.includes("['inner', 'account', 'device'].includes(page) ? '.m-fourth .m-head, .nf-host .m-head'"), '內頁頁頭要限定內頁，不能抓到別頁頁頭')
  assert.ok(program.includes("await until(() => !structureWhy('inner', expected.inner[skinKey].phone), 30)"), '手機內頁要等結構到位再量')
})

test('#3498 第 4 步：390 探測原始碼每種 kind 都解析得過，少一個大括號就紅', () => {
  const kinds = [...new Set(width390.scenarios.map(s => s.probe?.width390).filter(Boolean))]
  assert.ok(kinds.includes('chat-ops') && kinds.includes('roster') && kinds.includes('chat'))
  for (const kind of kinds) assert.doesNotThrow(() => new Function(`return ${width390.source({ width390: kind })}`), kind)
})

test('#3497 丙：帳號、設備詳情、通知、左右滑三套外觀都有手機與窄版期望結構，差異清單仍一致', () => {
  for (const page of ['account', 'device', 'notice']) {
    assert.deepEqual(Object.keys(EXPECTED_STRUCTURE[page]), ['aero', 'modern', 'line'], page)
    for (const sides of Object.values(EXPECTED_STRUCTURE[page])) {
      assert.deepEqual(Object.keys(sides.phone), ['tabs', 'head', 'blocks'], page)
      assert.deepEqual(sides.phone, sides.narrow, page)
    }
  }
  assert.deepEqual(Object.keys(EXPECTED_STRUCTURE.swipe), ['aero', 'modern', 'line'])
  for (const sides of Object.values(EXPECTED_STRUCTURE.swipe)) assert.deepEqual(sides.phone, sides.narrow)
  assert.deepEqual(EXPECTED_STRUCTURE.swipe.aero.phone.swipe.pages, ['夥伴', '對話', '設定', '通知'])
  assert.deepEqual(knownDiffProblems(), [])
})

test('#3497 丙還原驗證：四項任一邊多一處沒登記差異會紅，修好留清單也會紅', () => {
  const changed = clone(EXPECTED_STRUCTURE)
  changed.account.modern.narrow.blocks = []
  assert.ok(knownDiffProblems(changed).some(p => p.includes('account/modern/blocks')))
  const changed2 = clone(EXPECTED_STRUCTURE)
  changed2.swipe.line.narrow.swipe.pager = '沒拖動'
  assert.ok(knownDiffProblems(changed2).some(p => p.includes('swipe/line/swipe')))
  for (const page of ['device', 'notice']) {
    const c = clone(EXPECTED_STRUCTURE)
    c[page].aero.narrow.blocks = []
    assert.ok(knownDiffProblems(c).some(p => p.includes(page + '/aero/blocks')), page)
  }
  const probe = fs.readFileSync(new URL('../smoke/probes/width390.mjs', import.meta.url), 'utf8')
  for (const branch of ["kind === 'phone-account'", "kind === 'phone-device'", "kind === 'phone-notice'", "kind === 'phone-swipe'"]) assert.ok(probe.includes(branch), branch)
  const base = { store_load: { values: { me: '{}' } } }
  const t = width390.table({ probe: { width390: 'account' } }, base)
  assert.equal(JSON.parse(t.store_load.values.me).winMode, 'merged')
  const listed = [...KNOWN_DIFFS, { page: 'notice', skin: 'aero', item: 'head', issue: 3498, why: '假登記' }]
  assert.ok(knownDiffProblems(EXPECTED_STRUCTURE, listed).some(p => p.includes('notice/aero/head') && p.includes('只准減少')))
})
