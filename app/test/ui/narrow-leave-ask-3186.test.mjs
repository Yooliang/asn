import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { bindSheetBack } from '../../ui/lib/mobile/sheet-back.mjs'
import { createNarrowLeaveAsk, narrowLeaveState } from '../../ui/lib/roster/narrow-leave-ask.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { CLOUD_KEY_REPORT, CloudInvitePanel } from '../../ui/lib/account/cloud-invite.mjs'
import { CLOUD_LEAVE_TEXT } from '../../ui/lib/mobile/mobile-cloud.mjs'
import { AsnLeaveAsk } from '../../ui/parts/leave-ask.mjs'
import { makeHost, setHost, host as originalHost } from '../../ui/lib/core/host.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8')
const FAKE_KEY = 'TEST-KEY-0000'
const CLOUD_PAGE = { kind: 'setting', cat: 'notify' }
const GUIDE_PAGE = { kind: 'guide', guide: '' }
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }

function fakeHistory() {
  const entries = [{ state: null }]
  let index = 0
  const h = {
    get state() { return entries[index].state },
    get index() { return index },
    onpop: () => {},
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go(d) {
      const to = index + d
      if (to < 0 || to >= entries.length) return
      index = to
      h.onpop(entries[index].state)
    },
    back() { h.go(-1) },
  }
  return h
}

function fakeBackend() {
  return async (cmd, args) => {
    if (cmd === 'auth_status') return { signed_in: true, email: 'me@example.com' }
    if (cmd === 'cloud_agent_list') return { nodes: [] }
    if (cmd === 'cloud_agent_create') return { id: 'C9', name: args.name, key: FAKE_KEY, invite: '假的邀請說明' }
    return null
  }
}

const Reporter = {
  props: { report: { type: Function, default: null } },
  setup(props, { slots }) {
    globalThis.Vue.provide(CLOUD_KEY_REPORT, v => props.report?.(v))
    return () => slots.default?.()
  },
}

async function shell() {
  setHost(makeHost({ core: { invoke: fakeBackend() } }))
  const history = fakeHistory()
  const box = {}
  const Host = {
    components: { CloudInvitePanel, AsnLeaveAsk, Reporter },
    setup() {
      const { reactive } = globalThis.Vue
      const fourthSt = reactive(narrowFourthState())
      const askSt = reactive(narrowLeaveState())
      const nav = reactive({ sheet: '' })
      const sheetEnv = { column: 'list' }
      const sheetBack = createNarrowBack({ history, isNarrow: () => true, column: () => sheetEnv.column, hasChat: () => false, showList: () => { sheetEnv.column = 'list' }, showChat: () => { sheetEnv.column = 'chat' }, setSheet: r => { nav.sheet = r } })
      box.records = sheetBack
      const back = bindSheetBack({ record: 'narrow-leave', nav, push: r => sheetBack.pushSheet(r), gate: { busy: () => sheetBack.busy() || box.ctl.busy(), whenSettled: () => Promise.all([sheetBack.whenSettled(), box.ctl.whenSettled()]).then(() => {}) }, isOpen: () => askSt.open, onBack: () => leaveAsk.finish() })
      const leaveAsk = createNarrowLeaveAsk({ st: askSt, open: back.open })
      box.nav = nav
      box.ask = leaveAsk
      const wide = globalThis.Vue.ref(false)
      box.wide = wide
      const env = { column: 'list' }
      box.ctl = createNarrowFourth({ history, st: fourthSt, isNarrow: () => true, column: () => env.column, showList: () => { env.column = 'list' }, guard: leaveAsk })
      box.fourthSt = fourthSt
      return { fourthSt, askSt, answer: leaveAsk.answer, setKey: leaveAsk.setKey, wide }
    },
    template: `<div><reporter :report="setKey"><cloud-invite-panel v-if="fourthSt.viewing && fourthSt.fourth?.page?.cat === 'notify'" layout="split"></cloud-invite-panel></reporter><section v-if="wide" id="wide"><cloud-invite-panel layout="split"></cloud-invite-panel></section><asn-leave-ask :st="askSt" @answer="answer"></asn-leave-ask></div>`,
  }
  const m = mountComponent(Host, {}, { globals: { history } })
  history.onpop = state => { box.records.onPop(state); box.ctl.onPop(state) }
  const click = async text => {
    const b = m.findAll('button').find(x => x.textContent.trim() === text)
    assert.ok(b, `找不到按鈕「${text}」`)
    await m.trigger(b, 'click')
    await settle()
  }
  return { m, ask: box.ask, wide: box.wide, ctl: box.ctl, history, nav: box.nav, fourthSt: box.fourthSt, click, done: () => { m.unmount(); setHost(originalHost) } }
}

async function openCloudWithKey(s) {
  assert.equal(s.ctl.open(CLOUD_PAGE), true)
  await settle()
  await s.click('邀請雲端代理')
  await s.click('建立')
  assert.equal(s.m.find('input[aria-label="金鑰"]').value, FAKE_KEY, '金鑰真的在畫面上')
  assert.equal(s.ask.needs(), true, '金鑰在畫面上，離開要先問')
}

const dialog = s => s.m.find('.m-ops > section.m-ops-panel.m-leave')

test('#3186 i-3 窄版金鑰還在畫面上按返回鈕：先跳出「金鑰還在畫面上」，留下什麼都不動，離開才丟金鑰退回', async () => {
  const s = await shell()
  try {
    await openCloudWithKey(s)
    assertNoEl(s.m, '.m-ops', '還沒按返回，不該有確認抽屜')
    assert.equal(s.ctl.back(), true)
    await settle()
    const panel = dialog(s)
    assert.ok(panel, '跳出確認抽屜（共用外殼）')
    assert.equal(panel.querySelector('h2.m-ops-h').textContent, CLOUD_LEAVE_TEXT.title)
    assert.ok(panel.textContent.includes(CLOUD_LEAVE_TEXT.lead), '問的話照舊頁原文')
    assert.equal(s.fourthSt.viewing, true, '問的時候還在原頁')
    assert.equal(s.nav.sheet, 'narrow-leave', '抽屜佔一筆記錄')
    assert.equal(s.history.index, 2, '內頁那一層沒動，確認多一筆')
    await s.click(CLOUD_LEAVE_TEXT.stay)
    assertNoEl(s.m, '.m-ops', '留下：抽屜收掉')
    assert.equal(s.history.index, 1, '留下：確認那一筆退掉，內頁還在')
    assert.equal(s.nav.sheet, '')
    assert.equal(s.fourthSt.viewing, true)
    assert.equal(s.m.find('input[aria-label="金鑰"]').value, FAKE_KEY, '留下：金鑰還在')
    assert.equal(s.ask.needs(), true)
    assert.equal(s.ctl.back(), true)
    await settle()
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assertNoEl(s.m, '.m-ops', '離開：抽屜收掉')
    assert.equal(s.fourthSt.viewing, false, '離開：退出內頁')
    assert.equal(s.fourthSt.fourth, null)
    assertNoEl(s.m, 'input[aria-label="金鑰"]', '離開：金鑰丟掉')
    assert.equal(s.ask.needs(), false)
  } finally { s.done() }
})

test('#3186 i-3 窄版金鑰還在畫面上按系統返回鍵：歷史補回、跳出確認；在確認上再按返回鍵等於留下；離開才真的退', async () => {
  const s = await shell()
  try {
    await openCloudWithKey(s)
    s.history.back()
    await settle()
    assert.ok(dialog(s), '系統返回鍵也先問')
    assert.equal(s.history.index, 2, '被吃掉的那一層補回來，再加確認那一筆')
    assert.equal(s.nav.sheet, 'narrow-leave')
    assert.equal(s.fourthSt.viewing, true)
    s.history.back()
    await settle()
    assertNoEl(s.m, '.m-ops', '確認開著再按返回鍵＝留下，抽屜收掉')
    assert.equal(s.history.index, 1, '只退掉確認，沒有離開內頁')
    assert.equal(s.fourthSt.viewing, true)
    assert.equal(s.m.find('input[aria-label="金鑰"]').value, FAKE_KEY)
    s.history.back()
    await settle()
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assert.equal(s.history.index, 0, '離開：真的退掉那一層')
    assert.equal(s.fourthSt.viewing, false)
    assertNoEl(s.m, 'input[aria-label="金鑰"]')
  } finally { s.done() }
})

test('#3186 i-3 窄版金鑰還在畫面上換開別的內頁：也要先問；沒有金鑰時返回與換頁都直接做、不問', async () => {
  const s = await shell()
  try {
    await openCloudWithKey(s)
    assert.equal(s.ctl.open(GUIDE_PAGE), true)
    await settle()
    assert.ok(dialog(s), '換開別頁先問')
    assert.equal(s.fourthSt.fourth.page.kind, 'setting', '問的時候還在雲端頁')
    await s.click(CLOUD_LEAVE_TEXT.stay)
    assert.equal(s.fourthSt.fourth.page.kind, 'setting')
    assert.equal(s.ctl.open(GUIDE_PAGE), true)
    await settle()
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assert.equal(s.fourthSt.fourth.page.kind, 'guide', '離開：換成別頁')
    assert.equal(s.ask.needs(), false)
    assert.equal(s.ctl.back(), true)
    await settle()
    assertNoEl(s.m, '.m-ops', '沒有金鑰：返回不問')
    assert.equal(s.fourthSt.viewing, false)
  } finally { s.done() }
})

test('#3186 i-3 接線：核心把確認交給內頁、清單頁掛了抽屜、問的話與舊手機頁同一份', () => {
  const core = read('../../ui/pages/list/core-roster.mjs')
  assert.match(core, /bindSheetBack\(\{ record: 'narrow-leave', nav: narrowSheetNav,[^\n]*isOpen: \(\) => narrowLeaveSt\.open, onBack: \(\) => narrowLeave\.finish\(\) \}\)/)
  assert.match(core, /export const narrowLeave = createNarrowLeaveAsk\(\{ st: narrowLeaveSt, open: narrowLeaveBack\.open \}\)/)
  assert.match(core, /push: record => pushNarrowSheet\(record\)/, '離開確認的記錄走主線 narrow-back 的 pushSheet')
  assert.ok(!core.includes('narrowSheets') && !core.includes('createSheetRecords'), '不另建第二份抽屜歷史')
  assert.ok(core.includes("addEventListener('popstate', e => { narrowBack.onPop(e.state); narrowFourth.onPop(e.state) })"), '抽屜記錄（narrowBack）要比內頁先收到系統返回鍵')
  assert.ok(core.indexOf('export const narrowSheetNav') < core.indexOf("bindSheetBack({ record: 'narrow-leave'"), '導覽狀態要先於抽屜綁定建立')
  assert.match(read('../../test/ui/m-ops-ratchet.test.mjs'), /'ui\/parts\/leave-ask\.mjs': 'narrow-leave'/)
  assert.match(core, /createNarrowFourth\(\{\s*guard: narrowLeave,/)
  const html = read('../../ui/pages/list/list.html')
  assert.match(html, /<asn-leave-ask :st="narrowLeaveSt" @answer="narrowLeave\.answer"><\/asn-leave-ask>/)
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /app\.component\('AsnLeaveAsk', AsnLeaveAsk\)/)
  assert.match(js, /narrowLeave, narrowLeaveSt, fourthViewing,/)
  assert.equal(narrowLeaveState().text, CLOUD_LEAVE_TEXT)
  assert.match(read('../../ui/lib/account/cloud-invite.mjs'), /watch\(created, c => \{ reportKey\?\.\(!!c\) \}\)/)
  assert.match(read('../../ui/pages/list/list.html'), /<settings-panel v-if="narrowSet\.panel" v-bind="narrowSet\.panel" :cloud-key="narrowLeave\.setKey"/)
  const panelSrc = read('../../ui/lib/settings/settings-panel.mjs')
  assert.match(panelSrc, /watch\(\(\) => Boolean\(addSt\.value\?\.secret\), has => props\.cloudKey\?\.\(has\)\)/)
  assert.match(panelSrc, /add\.value\.leave\(\)\r?\n      props\.cloudKey\?\.\(false\)/)
  assert.ok(!/cloudKeyScreen/.test(read('../../ui/lib/account/cloud-invite.mjs') + read('../../ui/lib/roster/narrow-leave-ask.mjs')), '沒有模組全域旗標')
})

test('#3186 i-3 窄版金鑰還在畫面上點大分頁、滑動換分頁、開對話（都走 leave）：先問；留下不動、離開才換、只問一次', async () => {
  const s = await shell()
  try {
    await openCloudWithKey(s)
    const ran = []
    assert.equal(s.ctl.leave({ run: () => ran.push('go') }), true)
    await settle()
    assert.ok(dialog(s), '離開內頁換去別處先問')
    assert.deepEqual(ran, [], '問的時候還沒換')
    assert.equal(s.fourthSt.viewing, true)
    await s.click(CLOUD_LEAVE_TEXT.stay)
    assert.deepEqual(ran, [], '留下：不換')
    assert.equal(s.fourthSt.viewing, true)
    assert.equal(s.m.find('input[aria-label="金鑰"]').value, FAKE_KEY)
    assert.equal(s.ctl.leave({ run: () => ran.push('go') }), true)
    await settle()
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assert.deepEqual(ran, ['go'], '離開：才換')
    assert.equal(s.fourthSt.viewing, false)
    assertNoEl(s.m, '.m-ops', '只問一次，沒有第二次詢問')
    assert.equal(s.ask.needs(), false)
    assertNoEl(s.m, 'input[aria-label="金鑰"]')
  } finally { s.done() }
})

test('#3186 i-3 窄版金鑰還在畫面上換開別的內頁（open）先問一次就好，離開後不會再問第二次', async () => {
  const s = await shell()
  try {
    await openCloudWithKey(s)
    assert.equal(s.ctl.open(GUIDE_PAGE), true)
    await settle()
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assert.equal(s.fourthSt.fourth.page.kind, 'guide')
    assertNoEl(s.m, '.m-ops', 'open 已經問過，裡面的 leave 不再問')
  } finally { s.done() }
})

test('#3186 i-3 窄版金鑰還在畫面上在內頁裡換層（pushLayer）：先問；留下不換、離開才換', async () => {
  const s = await shell()
  try {
    await openCloudWithKey(s)
    assert.equal(s.ctl.pushLayer(GUIDE_PAGE), true)
    await settle()
    assert.ok(dialog(s), '換層先問')
    assert.equal(s.fourthSt.fourth.page.kind, 'setting')
    await s.click(CLOUD_LEAVE_TEXT.stay)
    assert.equal(s.fourthSt.fourth.page.kind, 'setting')
    assert.equal(s.ctl.pushLayer(GUIDE_PAGE), true)
    await settle()
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assert.equal(s.fourthSt.fourth.page.kind, 'guide')
    assertNoEl(s.m, 'input[aria-label="金鑰"]')
  } finally { s.done() }
})

test('#3186 i-3 窄版沒有金鑰在畫面上：離開內頁、換層都直接做、不問', async () => {
  const s = await shell()
  try {
    assert.equal(s.ctl.open(CLOUD_PAGE), true)
    await settle()
    assert.equal(s.ctl.pushLayer(GUIDE_PAGE), true)
    assertNoEl(s.m, '.m-ops')
    assert.equal(s.fourthSt.fourth.page.kind, 'guide')
    const ran = []
    assert.equal(s.ctl.leave({ run: () => ran.push('go') }), true)
    await settle()
    assertNoEl(s.m, '.m-ops')
    assert.deepEqual(ran, ['go'])
  } finally { s.done() }
})

test('#3186 i-3 接線：點大分頁、滑動、開對話、通知頁的離開都走同一個 narrowFourth.leave，沒有繞過的出口', () => {
  const voice = read('../../ui/pages/list/use-devices-voice.mjs')
  assert.equal(voice.match(/narrowFourth\.leave\(/g).length, 2, '點分頁（滑動也走它）與換分頁各一處')
  assert.match(read('../../ui/pages/list/core-roster.mjs'), /narrowFourth\.leave\(\{ run: narrowBack\.enter, returning: true \}\)/)
  assert.match(read('../../ui/lib/roster/narrow-goto.mjs'), /fourth\.leave\(\{ run: drop \}\)/)
  const fourth = read('../../ui/lib/roster/narrow-fourth.mjs')
  assert.match(fourth, /return \{ open, resume, comeBack, forget, back, close, leave, pushLayer,/, '對外的 leave、pushLayer 是有守門的那一個')
  assert.ok(!/return \{[^}]*leaveNow/.test(fourth), '沒有把不守門的版本交出去')
})

const LOOK_PAGE = { kind: 'setting', cat: 'look' }

async function wideKey(s) {
  s.wide.value = true
  await settle()
  const root = s.m.find('#wide')
  const press = async text => {
    const b = [...root.querySelectorAll('button')].find(x => x.textContent.trim() === text)
    assert.ok(b, `寬版找不到按鈕「${text}」`)
    await s.m.trigger(b, 'click')
    await settle()
  }
  await press('邀請雲端代理')
  await press('建立')
  assert.equal(root.querySelector('input[aria-label="金鑰"]').value, FAKE_KEY, '寬版金鑰在畫面上')
}

test('#3186 i-3 寬窄雙實例：寬版建了金鑰、窄版沒有金鑰，窄版開外觀與關於都直接做、不跳確認', async () => {
  const s = await shell()
  try {
    await wideKey(s)
    assert.equal(s.ask.needs(), false, '寬版的金鑰不算窄版的')
    assert.equal(s.ctl.open(LOOK_PAGE), true)
    await settle()
    assertNoEl(s.m, '.m-ops', '外觀不問')
    assert.equal(s.fourthSt.viewing, true)
    assert.equal(s.fourthSt.fourth.page.cat, 'look')
    assert.equal(s.ctl.open(GUIDE_PAGE), true)
    await settle()
    assertNoEl(s.m, '.m-ops', '換開別頁不問')
  } finally { s.done() }
})

test('#3186 i-3 寬窄雙實例：窄版進出雲端代理，不會把寬版金鑰清掉，窄版自己的金鑰仍然會問', async () => {
  const s = await shell()
  try {
    await wideKey(s)
    await openCloudWithKey(s)
    assert.equal(s.ctl.open(LOOK_PAGE), true)
    await settle()
    assert.ok(dialog(s), '窄版自己的金鑰還是先問')
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assert.equal(s.ask.needs(), false)
    assert.equal(s.fourthSt.fourth.page.cat, 'look')
    assert.equal(s.m.find('#wide input[aria-label="金鑰"]').value, FAKE_KEY, '窄版卸載後寬版金鑰還在')
    assert.equal(s.ctl.open(GUIDE_PAGE), true)
    await settle()
    assertNoEl(s.m, '.m-ops', '離開後不再問')
  } finally { s.done() }
})

test('#3186 i-3 不在看內頁（viewing 為假）時，即使旗標為真，open 也不跳確認', () => {
  const history = fakeHistory()
  const st = narrowFourthState()
  const asked = []
  const ctl = createNarrowFourth({ history, st, isNarrow: () => true, column: () => 'list', showList: () => {}, guard: { needs: () => true, ask: run => asked.push(run) } })
  assert.equal(st.viewing, false)
  assert.equal(ctl.open(LOOK_PAGE), true)
  assert.deepEqual(asked, [], '沒在看內頁不問')
  assert.equal(st.viewing, true)
})

test('#3186 i-3 離開雲端代理後，窄版開外觀、再開關於都不跳確認', async () => {
  const s = await shell()
  try {
    await openCloudWithKey(s)
    assert.equal(s.ctl.open(LOOK_PAGE), true)
    await settle()
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assert.equal(s.ctl.open({ kind: 'setting', cat: 'about' }), true)
    await settle()
    assertNoEl(s.m, '.m-ops')
    assert.equal(s.fourthSt.fourth.page.cat, 'about')
  } finally { s.done() }
})

test('#3041 窄版金鑰確認連答兩次：只照先答的做一次、只退一筆，後答不蓋掉先答', async () => {
  const run = async answers => {
    const s = await shell()
    try {
      await openCloudWithKey(s)
      assert.equal(s.ctl.back(), true)
      await settle()
      assert.ok(dialog(s), '跳出確認抽屜')
      let moves = 0
      const go = s.history.go.bind(s.history)
      s.history.go = d => { moves++; go(d) }
      for (const a of answers) s.ask.answer(a)
      await settle()
      return { moves, index: s.history.index, viewing: s.fourthSt.viewing, open: !!dialog(s), needs: s.ask.needs() }
    } finally { s.done() }
  }
  const once = await run([true])
  assert.deepEqual([once.viewing, once.open, once.needs], [false, false, false], '答一次離開：退出內頁、抽屜收掉')
  assert.deepEqual(await run([true, false]), once, '先答離開、再答留下：跟只答一次離開一樣，退的筆數也一樣')
  const stay = await run([false])
  assert.equal(stay.viewing, true, '答留下：內頁還在')
  assert.deepEqual(await run([false, true]), stay, '先答留下、再答離開：跟只答一次留下一樣')
})
