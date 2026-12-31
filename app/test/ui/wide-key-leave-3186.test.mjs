import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { bindSheetBack } from '../../ui/lib/mobile/sheet-back.mjs'
import { createHangUpOnBack } from '../../ui/lib/mobile/phone-call.mjs'
import { createNarrowBack } from '../../ui/lib/roster/narrow-back.mjs'
import { createNarrowLeaveAsk, narrowLeaveState } from '../../ui/lib/roster/narrow-leave-ask.mjs'
import { createWideKeyLeave } from '../../ui/lib/roster/wide-key-leave.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { CLOUD_LEAVE_TEXT } from '../../ui/lib/mobile/mobile-cloud.mjs'
import { AsnLeaveAsk } from '../../ui/parts/leave-ask.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const FAKE_KEY = 'TEST-KEY-0000'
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
    forward() { h.go(1) },
  }
  return h
}

const fakeApi = () => ({
  list: async () => ({ nodes: [] }),
  create: async () => ({ id: 'C9', name: '雲端代理', key: FAKE_KEY }),
  revoke: async () => ({}),
})

async function shell({ narrow = false } = {}) {
  const history = fakeHistory()
  const box = {}
  const Host = {
    components: { SettingsPanel, AsnLeaveAsk },
    setup() {
      const { reactive, ref, watch } = globalThis.Vue
      const askSt = reactive(narrowLeaveState())
      const nav = reactive({ sheet: '' })
      const page = ref('setting')
      const isNarrow = ref(narrow)
      const records = createNarrowBack({ history, isNarrow: () => isNarrow.value, column: () => (isNarrow.value ? 'list' : ''), hasChat: () => true, showList: () => {}, showChat: () => {}, setSheet: r => { nav.sheet = r }, phone: () => true })
      const gate = { busy: () => records.busy(), whenSettled: () => records.whenSettled() }
      const sheet = bindSheetBack({ record: 'narrow-leave', nav, push: r => records.pushSheet(r), gate, isOpen: () => askSt.open, onBack: () => leave.finish() })
      const leave = createNarrowLeaveAsk({ st: askSt, open: sheet.open })
      const hang = createHangUpOnBack({ history, blocked: () => nav.sheet !== '' || records.busy(), ensureRecord: () => records.hold(), restores: () => isNarrow.value })
      const held = createWideKeyLeave({ watch, leave, st: askSt, nav, hold: hang.hold, isWide: () => !isNarrow.value })
      const claim = createCloudClaim({ api: fakeApi(), reactive, status: async () => ({ signed_in: true }) })
      const cloudKey = has => leave.setKey(has, () => { void claim.add.leave() })
      history.onpop = state => { if (hang.swallow()) return; records.onPop(state) }
      Object.assign(box, { leave, held, page, nav, askSt })
      return { askSt, answer: leave.answer, page, claim, cloudKey, st: { devices: [] } }
    },
    template: `<div><settings-panel v-if="page === 'setting'" :st="st" cat-key="devices" me-av="" :cloud-claim="claim" :cloud-key="cloudKey"></settings-panel><asn-leave-ask :st="askSt" @answer="answer"></asn-leave-ask></div>`,
  }
  const m = mountComponent(Host, {}, { globals: { history } })
  const press = async sel => {
    const b = m.find(sel)
    assert.ok(b, `找不到 ${sel}`)
    await m.trigger(b, 'click')
    await settle()
  }
  const click = async text => {
    const b = m.findAll('button', m.document.body).find(x => x.textContent.trim() === text)
    assert.ok(b, `找不到按鈕「${text}」`)
    await m.trigger(b, 'click')
    await settle()
  }
  const withKey = async () => {
    await press('.ad-add-agent')
    await press('.ad-way-password')
    await press('.ad-make')
    assert.equal(m.find('.ad-secret').value, FAKE_KEY, '金鑰真的在畫面上')
  }
  const dialog = () => m.find('.m-ops > section.m-ops-panel.m-leave', m.document.body)
  const back = async () => { history.back(); await settle() }
  return { m, history, press, click, withKey, dialog, back, box, done: () => m.unmount() }
}

test('#3186 寬版手機金鑰在畫面上按返回：先問；留下金鑰還在、再按還是先問；離開才丟金鑰，不留按了沒反應的返回', async () => {
  const s = await shell()
  try {
    await s.withKey()
    assert.equal(s.history.index, 1, '金鑰在畫面上，記一筆返回記錄')
    await s.back()
    assert.ok(s.dialog(), '返回先問')
    assert.equal(s.dialog().querySelector('h2.m-ops-h').textContent, CLOUD_LEAVE_TEXT.title)
    assert.equal(s.m.find('.ad-secret').value, FAKE_KEY)
    await s.click(CLOUD_LEAVE_TEXT.stay)
    assertNoEl(s.m.document.body, '.m-ops')
    assert.equal(s.m.find('.ad-secret').value, FAKE_KEY, '留下：金鑰還在')
    assert.equal(s.history.index, 1, '留下：返回記錄補回來')
    await s.back()
    assert.ok(s.dialog(), '再按返回還是先問')
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assertNoEl(s.m.document.body, '.m-ops')
    assertNoEl(s.m, '.ad-secret', '離開：金鑰丟掉')
    assert.equal(s.history.index, 0, '不留按了沒反應的返回')
  } finally { s.done() }
})

test('#3186 寬版手機金鑰在畫面上切去別頁：先問；留下不切、離開才切', async () => {
  const s = await shell()
  try {
    await s.withKey()
    const ran = []
    const go = () => { ran.push('go'); s.box.page.value = 'chat' }
    assert.equal(s.box.held(go), true, '先擋下來')
    await settle()
    assert.ok(s.dialog())
    assert.deepEqual(ran, [])
    await s.click(CLOUD_LEAVE_TEXT.stay)
    assert.deepEqual(ran, [], '留下：不切')
    assert.equal(s.m.find('.ad-secret').value, FAKE_KEY)
    assert.equal(s.history.index, 1)
    assert.equal(s.box.held(go), true)
    await settle()
    await s.click(CLOUD_LEAVE_TEXT.leave)
    assert.deepEqual(ran, ['go'], '離開：切過去，只切一次')
    assertNoEl(s.m.document.body, '.m-ops')
    assertNoEl(s.m, '.ad-secret')
    assert.equal(s.history.index, 0, '不留按了沒反應的返回')
    assert.equal(s.box.held(go), false, '沒有金鑰了，之後直接放行')
  } finally { s.done() }
})

test('#3186 寬版手機確認開著再按返回＝留下', async () => {
  const s = await shell()
  try {
    await s.withKey()
    await s.back()
    assert.ok(s.dialog())
    await s.back()
    assertNoEl(s.m.document.body, '.m-ops')
    assert.equal(s.m.find('.ad-secret').value, FAKE_KEY)
    assert.equal(s.history.index, 1)
  } finally { s.done() }
})

test('#3186 寬版手機按「我記下了」收掉金鑰後：返回記錄一起收掉、切頁不問', async () => {
  const s = await shell()
  try {
    await s.withKey()
    await s.press('.ad-done')
    assert.equal(s.history.index, 0)
    assert.equal(s.box.held(() => {}), false)
  } finally { s.done() }
})

test('#3186 窄版手機由內頁那條路問，寬版這一道不插手', async () => {
  const s = await shell({ narrow: true })
  try {
    await s.withKey()
    assert.equal(s.box.held(() => {}), false)
    assert.equal(s.history.index, 0, '不另外記返回記錄')
  } finally { s.done() }
})

test('#3186 接線：寬版設定面板回報金鑰、返回鍵先給金鑰、離開設定頁的入口都先擋', () => {
  const html = read('../../ui/pages/list/list.html')
  assert.match(html, /<settings-panel :title="panelTitle\(k, ui\.panel\[k\]\)"[^\n]*:cloud-key="wideCloudKey"/)
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /const wideCloudKey = isPhone \? has => narrowLeave\.setKey\(has, \(\) => \{ void cloudClaim\.add\.leave\(\) \}\) : null/)
  assert.match(js, /cloudClaim, wideCloudKey,/)
  assert.match(js, /deviceCss: \(\) => isPhone \|\| wideDeviceShown\.value \|\| wideMeShown\.value,/, '手機寬版也載手機樣式表')
  assert.match(read('../../ui/themes/base/mobile.css'), /^\.m-ops\{position:fixed;/m, '確認框的定位在手機樣式表裡')
  for (const css of ['style.css', 'shared-look.css', 'kit.css']) assert.doesNotMatch(read(`../../ui/themes/base/${css}`), /^\.m-ops\{/m, css)
  const core = read('../../ui/pages/list/core-roster.mjs')
  assert.match(core, /createWideKeyLeave\(\{ watch, leave: narrowLeave, st: narrowLeaveSt, nav: narrowSheetNav, hold: wideKeyOnBack\.hold, isWide: \(\) => isPhone && !narrowNow\(\)\.narrow \}\)/)
  assert.ok(core.indexOf('if (wideKeyOnBack.swallow()) e.stopImmediatePropagation()') > 0 && core.indexOf('if (wideKeyOnBack.swallow())') < core.indexOf('if (narrowHangUpOnBack.swallow())'), '金鑰那一層在通話之前')
  const open = read('../../ui/pages/list/chat-open.mjs')
  for (const name of ['openNoticeRow', 'openChat', 'openPanel', 'closePanel']) {
    const from = open.indexOf(`export async function ${name}(`)
    assert.match(open.slice(from, open.indexOf('\n}', from)), /heldForKey\(\(\) => \w+\(/, name)
  }
  for (const name of ['activateTab', 'closeOneChatTab', 'applyChatTabClose']) {
    assert.match(open.match(new RegExp(`export const ${name} = [^\\n]*`))[0], new RegExp(`heldForKey\\(\\(\\) => ${name}\\(`), name)
  }
  assert.match(read('../../ui/pages/list/ads-terms.mjs'), /if \(heldForKey\(\(\) => openTermTab\(id\)\)\) return/)
})
