import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
const { bindNarrowBoxBack, bindNarrowClaimBack } = await import('../../ui/pages/list/narrow-claim-back.mjs')
const { reactive, ref, computed, nextTick } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async () => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await nextTick() } }
const CASE = new Map(cases().map(c => [c.name, c])).get('claude|idle|P|ok')
const USAGE_V = { mode: 'none', none: '無用量資料' }
const SLOT = { node: 't5-cloud1', label: 'Claude 雲端-AB12' }
const CHANNELS = { channels: [{ key: 'main', name: 'Claude', self: false, joined: null }] }
const BIND = { vendor: 'claude', account: 'me@example.com' }
const ACCOUNTS_PAGE = { kind: 'acct', node: '' }

function rig({ narrow = true, column = 'chat' } = {}) {
  const entries = [{ state: null }]
  let idx = 0
  const queue = []
  const history = {
    get state() { return entries[idx].state },
    pushState(s) { entries.splice(idx + 1); entries.push({ state: structuredClone(s) }); idx = entries.length - 1 },
    replaceState(s) { entries[idx] = { state: structuredClone(s) } },
    back() { queue.push(-1) },
    go(d) { if (d) queue.push(d) },
  }
  const env = { narrow, column }
  const nav = reactive({ sheet: '' })
  const back = createNarrowBack({ history, isNarrow: () => env.narrow, column: () => (env.narrow ? env.column : ''), hasChat: () => true, showList() { env.column = 'list' }, showChat() { env.column = 'chat' }, setSheet: record => { nav.sheet = record } })
  const fourthSt = reactive(narrowFourthState())
  const fourth = createNarrowFourth({ history, st: fourthSt, isNarrow: () => env.narrow, column: () => (env.narrow ? env.column : ''), showList() { env.column = 'list' } })
  const flush = () => {
    while (queue.length) {
      const to = Math.max(0, Math.min(entries.length - 1, idx + queue.shift()))
      if (to === idx) continue
      idx = to
      back.onPop(entries[idx].state)
      fourth.onPop(entries[idx].state)
    }
  }
  const had = Object.getOwnPropertyDescriptor(globalThis, 'history')
  Object.defineProperty(globalThis, 'history', { value: history, configurable: true, writable: true })
  return {
    env, nav, back, fourth, fourthSt, flush,
    sheetNav: { nav, push: record => back.pushSheet(record), gate: { busy: () => back.busy() || fourth.busy(), whenSettled: () => Promise.all([back.whenSettled(), fourth.whenSettled()]).then(() => {}) } },
    depth: () => idx,
    pending: () => queue.length,
    records: record => entries.slice(0, idx + 1).filter(e => e.state?.asnNarrowSheet === record).length,
    press: () => { history.back(); flush() },
    end: () => { if (had) Object.defineProperty(globalThis, 'history', had); else delete globalThis.history },
  }
}

function usageRig({ runOp = () => {} } = {}) {
  assert.ok(CASE, '對照表少了 claude|idle|P|ok')
  const t = rig()
  t.back.enter()
  const resets = []
  const other = { id: 'P/other', nick: 'other', node: 'P', status: 'idle', partnerId: 'p_00000000000000000099' }
  const ui = reactive({ active: CASE.friend.id })
  const paneState = reactive({ usageV: USAGE_V, keyRowShown: false, urlRow: null, jumpMember() {}, usageSince() {}, usageRecalc() {}, usageSinceReset() { resets.push(ui.active) } })
  const api = useNarrowChat({
    ui, paneOnly: ref('chat'), mergedTabs: ref([CASE.friend, other]), skin: ref('aero'), askBox: ref(null),
    paneOf: () => paneState, opsCtx: computed(() => CASE.ctx), refreshOpsCtx() {}, runOp, openGroup() {},
    voice: { state: { mic: { phase: 'idle' }, tts: { error: '' } }, speak() {} },
    sheetNav: t.sheetNav,
  })
  return { ...t, api, ui, paneState, resets }
}

function claimRig(opts) {
  const t = rig(opts)
  const api = { channels: async () => CHANNELS, invite: async () => ({}), peek: async () => ({}), claim: async () => ({}) }
  const flow = createCloudClaim({ api, reactive })
  bindNarrowClaimBack({ flow, sheetNav: t.sheetNav })
  return { ...t, flow }
}

test('#4291 窄版用量抽屜：開抽屜推一筆記錄，返回鍵只收抽屜、人還在對話，就地確認歸零', async () => {
  const t = usageRig()
  try {
    const base = t.depth()
    t.api.openUsage()
    await settle()
    assert.equal(t.api.usageOpen.value, true)
    assert.deepEqual([t.nav.sheet, t.depth(), t.records('usage')], ['usage', base + 1, 1], '開抽屜多一筆記錄')
    t.api.openUsage()
    await settle()
    assert.equal(t.depth(), base + 1, '已開著再叫不再推')
    t.press()
    await settle()
    assert.deepEqual([t.api.usageOpen.value, t.nav.sheet, t.depth(), t.pending()], [false, '', base, 0], '返回鍵收起抽屜、沒有多退')
    assert.equal(t.back.pushed(), true, '還在對話那一筆上')
    assert.equal(t.env.column, 'chat', '人還在對話')
    assert.deepEqual(t.resets, [CASE.friend.id], '收起時就地確認歸零')
  } finally { t.end() }
})

test('#4291 窄版用量抽屜：點外面收起、或換了對話對象自動收起，都退掉那一筆記錄，不留殘記錄', async () => {
  const scenes = [
    ['點外面或關閉鈕', t => t.api.closeUsage()],
    ['換了對話對象', t => { t.ui.active = 'P/other' }],
    ['用量不能看了', t => { t.paneState.usageV = null }],
  ]
  for (const [why, change] of scenes) {
    const t = usageRig()
    try {
      const base = t.depth()
      t.api.openUsage()
      await settle()
      assert.equal(t.depth(), base + 1, why)
      change(t)
      await settle()
      assert.equal(t.api.usageOpen.value, false, why + '：抽屜收起')
      assert.equal(t.pending(), 1, why + '：叫了退一筆')
      t.flush()
      await settle()
      assert.deepEqual([t.nav.sheet, t.depth(), t.records('usage'), t.env.column], ['', base, 0, 'chat'], why + '：記錄退乾淨、人還在對話')
    } finally { t.end() }
  }
})

test('#4291 窄版加入夥伴框：從設定頁的帳號卡開，推一筆記錄；返回鍵只關框，設定頁還在', async () => {
  const t = claimRig({ column: 'list' })
  try {
    assert.equal(t.fourth.open(ACCOUNTS_PAGE), true, '前提：開了設定頁')
    t.flush()
    const base = t.depth()
    t.flow.partners.show(SLOT)
    await settle()
    assert.deepEqual([t.flow.partners.state.open, t.nav.sheet, t.depth(), t.records('partners')], [true, 'partners', base + 1, 1], '開框多一筆記錄')
    t.press()
    await settle()
    assert.deepEqual([t.flow.partners.state.open, t.nav.sheet, t.depth(), t.pending()], [false, '', base, 0], '返回鍵關框、沒有多退')
    assert.equal(t.fourthSt.viewing, true, '設定頁還在')
  } finally { t.end() }
})

test('#4291 窄版加入夥伴框與配對框：按取消關框時退掉那一筆記錄；同一個框連開兩次只推一筆', async () => {
  for (const [name, open, close, state] of [
    ['partners', f => f.partners.show(SLOT), f => f.partners.hide(), f => f.partners.state],
    ['claim', f => f.show(BIND), f => f.hide(), f => f.state],
  ]) {
    const t = claimRig()
    try {
      t.back.enter()
      const base = t.depth()
      open(t.flow)
      await settle()
      open(t.flow)
      await settle()
      assert.deepEqual([state(t.flow).open, t.nav.sheet, t.depth(), t.records(name)], [true, name, base + 1, 1], name + '：只推一筆')
      close(t.flow)
      await settle()
      assert.equal(t.pending(), 1, name + '：關框叫了退一筆')
      t.flush()
      await settle()
      assert.deepEqual([state(t.flow).open, t.nav.sheet, t.depth(), t.records(name), t.env.column], [false, '', base, 0, 'chat'], name + '：記錄退乾淨、人還在對話')
    } finally { t.end() }
  }
})

test('#4291 配對框：按返回鍵只關框、人還在對話', async () => {
  const t = claimRig()
  try {
    t.back.enter()
    const base = t.depth()
    t.flow.show(BIND)
    await settle()
    assert.deepEqual([t.flow.state.open, t.nav.sheet, t.depth()], [true, 'claim', base + 1])
    t.press()
    await settle()
    assert.deepEqual([t.flow.state.open, t.nav.sheet, t.depth(), t.env.column], [false, '', base, 'chat'])
  } finally { t.end() }
})

test('#4291 配對中、產生加入碼中按返回鍵：框關不掉，那一筆記錄補回來；之後完成關框時再退乾淨', async () => {
  const scenes = [
    ['claim', 'joining', t => t.flow, t => t.flow.show(BIND)],
    ['partners', 'inviting', t => t.flow.partners, t => t.flow.partners.show(SLOT)],
  ]
  for (const [name, busy, part, open] of scenes) {
    const t = claimRig()
    try {
      t.back.enter()
      const base = t.depth()
      open(t)
      await settle()
      part(t).state.stage = busy
      t.press()
      await settle()
      assert.deepEqual([part(t).state.open, t.nav.sheet, t.depth(), t.records(name), t.pending()], [true, name, base + 1, 1, 0], name + '：框還開著，記錄補回一筆')
      assert.equal(t.env.column, 'chat', name + '：人還在對話')
      part(t).state.stage = 'code'
      part(t).hide()
      await settle()
      t.flush()
      await settle()
      assert.deepEqual([part(t).state.open, t.nav.sheet, t.depth(), t.records(name), t.env.column], [false, '', base, 0, 'chat'], name + '：完成後關框，記錄退乾淨')
    } finally { t.end() }
  }
})

test('#4291 配對中按返回鍵時導覽正忙、記錄補不回去：等導覽忙完再補上', async () => {
  const t = rig()
  let held = false
  let release = () => {}
  const sheetNav = {
    nav: t.nav,
    push: record => (held ? false : t.sheetNav.push(record)),
    gate: { busy: () => held || t.sheetNav.gate.busy(), whenSettled: () => (held ? new Promise(done => { release = () => { held = false; done() } }) : t.sheetNav.gate.whenSettled()) },
  }
  const api = { channels: async () => CHANNELS, invite: async () => ({}), peek: async () => ({}), claim: async () => ({}) }
  const flow = createCloudClaim({ api, reactive })
  bindNarrowClaimBack({ flow, sheetNav })
  try {
    t.back.enter()
    const base = t.depth()
    flow.show(BIND)
    await settle()
    flow.state.stage = 'joining'
    held = true
    t.press()
    await settle()
    assert.deepEqual([flow.state.open, t.nav.sheet, t.depth(), t.records('claim')], [true, '', base, 0], '導覽正忙：記錄還沒補')
    release()
    await settle()
    assert.deepEqual([flow.state.open, t.nav.sheet, t.depth(), t.records('claim'), t.env.column], [true, 'claim', base + 1, 1, 'chat'], '導覽忙完：記錄補回一筆、人還在對話')
  } finally { t.end() }
})

test('#4291 配對中按返回鍵、導覽不忙卻補不回去：不重試，寫一行紀錄', async () => {
  const t = rig()
  let pushes = 0
  const sheetNav = { nav: t.nav, push: record => (++pushes > 1 ? false : t.sheetNav.push(record)), gate: t.sheetNav.gate }
  const api = { channels: async () => CHANNELS, invite: async () => ({}), peek: async () => ({}), claim: async () => ({}) }
  const flow = createCloudClaim({ api, reactive })
  bindNarrowClaimBack({ flow, sheetNav })
  const info = console.info
  const logs = []
  console.info = (...a) => { logs.push(a) }
  try {
    t.back.enter()
    flow.show(BIND)
    await settle()
    assert.equal(t.records('claim'), 1)
    flow.state.stage = 'joining'
    t.press()
    await settle()
    assert.deepEqual([flow.state.open, t.records('claim'), pushes, t.pending()], [true, 0, 2, 0], '補一次沒成功就停手')
    assert.deepEqual(logs, [['[ASN] 窄版框還開著，返回記錄補不回去', 'claim', '']])
  } finally { console.info = info; t.end() }
})

test('#4291 寬版（並排）開加入夥伴框與配對框：照常開、不推記錄；關掉也不退記錄', async () => {
  const t = claimRig({ narrow: false })
  try {
    const base = t.depth()
    t.flow.partners.show(SLOT)
    await settle()
    assert.deepEqual([t.flow.partners.state.open, t.nav.sheet, t.depth()], [true, '', base])
    t.flow.partners.hide()
    t.flow.show(BIND)
    await settle()
    assert.deepEqual([t.flow.state.open, t.nav.sheet, t.depth()], [true, '', base])
    t.flow.hide()
    await settle()
    assert.deepEqual([t.flow.state.open, t.pending(), t.depth()], [false, 0, base])
  } finally { t.end() }
})

function opRig(opts) {
  const t = rig(opts)
  const dlg = reactive({ open: false })
  bindNarrowBoxBack('partner-op', { state: dlg, hide() { dlg.open = false } }, t.sheetNav)
  return { ...t, dlg }
}

test('#3284 窄版夥伴操作框（詳情、改名、換班接手共用）：返回鍵只關框、人還在對話', async () => {
  const t = opRig()
  try {
    t.back.enter()
    const base = t.depth()
    t.dlg.open = true
    await settle()
    assert.deepEqual([t.nav.sheet, t.depth(), t.records('partner-op')], ['partner-op', base + 1, 1], '開框多一筆記錄')
    t.press()
    await settle()
    assert.deepEqual([t.dlg.open, t.nav.sheet, t.depth(), t.pending(), t.env.column], [false, '', base, 0, 'chat'])
  } finally { t.end() }
})

test('#3284 窄版夥伴操作框：按取消關框時退掉那一筆記錄；寬版不推記錄', async () => {
  const t = opRig()
  try {
    t.back.enter()
    const base = t.depth()
    t.dlg.open = true
    await settle()
    t.dlg.open = false
    await settle()
    assert.equal(t.pending(), 1, '關框叫了退一筆')
    t.flush()
    await settle()
    assert.deepEqual([t.nav.sheet, t.depth(), t.records('partner-op'), t.env.column], ['', base, 0, 'chat'])
  } finally { t.end() }
  const wide = opRig({ narrow: false })
  try {
    const base = wide.depth()
    wide.dlg.open = true
    await settle()
    assert.deepEqual([wide.dlg.open, wide.nav.sheet, wide.depth()], [true, '', base])
  } finally { wide.end() }
})

test('#3284 清單頁真的接上：操作框用窄版那一份返回記錄', () => {
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /bindNarrowBoxBack\('partner-op', \{ state: opDlg, hide: closeOpDlg \}, \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \}\)/)
})

function opsRig() {
  const ran = []
  const dlg = reactive({ open: false })
  const t = usageRig({ runOp: (f, key) => { ran.push(key); dlg.open = true } })
  bindNarrowBoxBack('partner-op', { state: dlg, hide() { dlg.open = false } }, t.sheetNav)
  return { ...t, dlg, ran }
}
const drain = async t => { for (let i = 0; i < 3; i++) { await settle(); t.flush() } await settle() }

test('#4532 窄版「⋯」選單：返回鍵只收選單、人還在對話；點外面收起時退掉那一筆記錄', async () => {
  const t = opsRig()
  try {
    const base = t.depth()
    t.api.openOps()
    await settle()
    assert.deepEqual([t.api.opsOpen.value, t.nav.sheet, t.depth(), t.records('ops')], [true, 'ops', base + 1, 1], '開選單多一筆記錄')
    t.press()
    await settle()
    assert.deepEqual([t.api.opsOpen.value, t.nav.sheet, t.depth(), t.env.column], [false, '', base, 'chat'])
    t.api.openOps()
    await settle()
    t.api.closeOps()
    await drain(t)
    assert.deepEqual([t.nav.sheet, t.depth(), t.records('ops'), t.env.column], ['', base, 0, 'chat'])
  } finally { t.end() }
})

test('#4532 窄版「⋯」選單接著開操作框：等選單那一筆退完才開，框開著按返回只關框', async () => {
  const t = opsRig()
  try {
    const base = t.depth()
    t.api.openOps()
    await settle()
    t.api.pickOps({ kind: 'op', key: 'rename' })
    assert.deepEqual(t.ran, [], '選單那一筆還沒退完，先不開')
    await drain(t)
    assert.deepEqual([t.ran, t.dlg.open, t.nav.sheet, t.depth()], [['rename'], true, 'partner-op', base + 1])
    t.press()
    await settle()
    assert.deepEqual([t.dlg.open, t.nav.sheet, t.depth(), t.env.column], [false, '', base, 'chat'])
  } finally { t.end() }
})

test('#4532 窄版「⋯」選單接著開用量抽屜：抽屜照樣開得起來，返回鍵只收抽屜', async () => {
  const t = opsRig()
  try {
    const base = t.depth()
    t.api.openOps()
    await settle()
    t.api.pickOps({ kind: 'usage', key: 'usage' })
    await drain(t)
    assert.deepEqual([t.api.usageOpen.value, t.nav.sheet, t.depth()], [true, 'usage', base + 1])
    t.press()
    await settle()
    assert.deepEqual([t.api.usageOpen.value, t.depth(), t.env.column], [false, base, 'chat'])
  } finally { t.end() }
})

test('#4532 清單頁真的接上：邀請與成員設定框用窄版那一份返回記錄', () => {
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /bindNarrowBoxBack\('group', \{ state: \{ get open\(\) \{ return \['invite', 'manage'\]\.includes\(groupFlow\.state\.view\) \} \}, hide: \(\) => groupFlow\.close\(\) \}, \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \}\)/)
})

test('#4291 清單頁真的接上：配對流程交給 bindNarrowClaimBack，用窄版那一份返回記錄', () => {
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /const cloudClaim = createCloudClaim\(\{ api: cloudApi, reactive \}\)\n\s+bindNarrowClaimBack\(\{ flow: cloudClaim, sheetNav: \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \} \}\)/)
  assert.match(js, /useNarrowChat\(\{[^\n]*sheetNav: \{ nav: narrowSheetNav, push: pushNarrowSheet, gate: narrowSheetGate \}/)
})
