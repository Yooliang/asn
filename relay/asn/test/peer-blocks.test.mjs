// 「認得的電腦」三塊共用元件 AsnPeerBlocked／AsnPeerFingerprint／AsnForgetConfirm（#1763 C7b-2a，U10，資安 R12）。
// 兩個殼都真的掛載：電腦掛 SettingsPanel，手機用 m.html 裡真的那幾個開頭標籤配上記錄呼叫的假處理函式（真的處理函式在 m.js，行為一行沒動）。
// 版面是否溢出、計算樣式是否一致要用真瀏覽器量（happy-dom 不排版），在 PR 的計算樣式比對裡做；忘記流程在電腦殼的逐步驟效果紀錄見 peer-blocks-effects.test.mjs（搬家前後同一份）。
// 「只改一邊」：沒有動 CSS；兩邊的 class（dv-*、m-dv-*）都沿用原本的。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnPeerBlocked, AsnPeerFingerprint, AsnForgetConfirm, PEER_BLOCKED_LAYOUTS } from '../ui/parts/known-peers.mjs'
import { SettingsPanel } from '../ui/lib/settings-panel.mjs'
import { FP_MARK_TEXT } from '../ui/lib/fp-mark.mjs'
import { capsAndroid } from '../ui/shells/caps-android.mjs'
import { capsDesktop } from '../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../ui/shells/caps-web.mjs'
import { ATTRS_ANDROID, ATTRS_DESKTOP } from '../ui/shells/platform-attrs.mjs'
import { TEXT as M_KNOWN } from '../ui/lib/mobile-known-peers.mjs'
import { withIdentity } from './helpers/with-identity.mjs'
import { mountComponent } from './helpers/render.mjs'; import { jsSource } from './helpers/js-module.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '')

const HTML = read('../ui/m.html'), MJS = jsSource('ui/m.js'), PANEL = read('../ui/lib/settings-panel.mjs')
const tag = (name, src = HTML) => new RegExp(`<${name}[\\s\\S]*?</${name}>`).exec(src)?.[0]
const BLOCKED_TAG = tag('asn-peer-blocked'), FP_TAG = tag('asn-peer-fingerprint')
// m.js 裡「被擋下的提示」用的版面：從原始碼讀出它取自哪個平台的 platform-attrs（手機改成別的版面，這裡就會跟著變，下面的畫面測試就紅）
const PHONE_LAYOUT = ({ ATTRS_ANDROID, ATTRS_DESKTOP })[/const peerBlockedLayout = (ATTRS_\w+)\.layout/.exec(MJS)?.[1]]?.layout

const NODE = 'B'
const phoneBlockedHost = ({ confirming = false, busy = false } = {}) => {
  const calls = []
  const Host = {
    components: { AsnPeerBlocked },
    setup() {
      const { reactive, ref } = globalThis.Vue
      const reaccept = ref(confirming ? NODE : '')
      const curKnown = { node: NODE, blocked: true }
      return {
        peerBlockedLayout: PHONE_LAYOUT, curKnown, reaccept, kp: reactive({ busy }), acctCur: { identity: { title: '被擋的電腦' } }, KNOWN_TEXT: M_KNOWN,
        reacceptAsk: node => { calls.push(['reacceptAsk', node]); reaccept.value = node }, reacceptNo: () => { calls.push(['reacceptNo']); reaccept.value = '' }, reacceptYes: () => { calls.push(['reacceptYes']); reaccept.value = '' },
      }
    },
    template: `<div>${BLOCKED_TAG}</div>`,
  }
  return { Host, calls }
}
const BLOCKED_PROPS = { notice: '提示', reaccept: '重新認這台', confirmText: '確定？', cancel: '取消', yes: '確定重新認' }
const KNOWN_OK = { node: 'Q', confirmed: true, fpShow: '3fa2 c91b', firstSeen: '2026/1/1 08:00:00' }
const KNOWN_NO = { node: 'M1', confirmed: false, fpShow: '', firstSeen: '2026/1/2 09:00:00' }
const FP_TEXTS = { fpLabel: '指紋', confirmButton: '確認', firstSeen: s => `第一次連線：${s}` }

// ---- 前提：切得到殼裡真的標籤，版面取自平台設定 ----
test('前提：兩個殼都用這幾個元件，版面取自 platform-attrs（電腦 split、手機 stack），沒有再自己刻', () => {
  assert.ok(BLOCKED_TAG && FP_TAG, 'm.html 找得到兩個元件的標籤')
  assert.deepEqual([...PEER_BLOCKED_LAYOUTS], ['split', 'stack'])
  assert.equal(ATTRS_DESKTOP.layout, 'split'); assert.equal(ATTRS_ANDROID.layout, 'stack')
  assert.match(PANEL, /const peerBlockedLayout = ATTRS_DESKTOP\.layout/)
  assert.equal(PHONE_LAYOUT, 'stack', 'm.js 的被擋下版面必須是手機的 stack')
  assert.match(BLOCKED_TAG, /\s:layout="peerBlockedLayout"/, '元件預設是 split，手機沒傳 :layout 會靜默畫成電腦版面')
  assert.match(PANEL, /<asn-peer-blocked v-if="curBlocked && curKnown" :layout="peerBlockedLayout"/)
  assert.match(MJS, /app\.component\('AsnPeerBlocked', AsnPeerBlocked\)/); assert.match(MJS, /app\.component\('AsnPeerFingerprint', AsnPeerFingerprint\)/)
  assert.match(MJS, /\bpeerBlockedLayout, caps, KNOWN_TEXT/, '手機殼把 caps 與版面交給樣板')
  assert.equal((HTML.match(/m-dv-block|m-dv-fprow|m-dv-fp\b/g) || []).length, 0, 'm.html 不再有自己刻的被擋下與指紋列樣板')
  assert.equal((PANEL.match(/class="dv-block"|dv-reaccept|class="forget-cancel"|<asn-dialog v-if="forgetBox"/g) || []).length, 0, 'settings-panel 不再有自己刻的被擋下與忘記確認框樣板')
})

// ---- AsnPeerBlocked ----
test('AsnPeerBlocked（電腦 split）：提示加一顆危險鈕「重新認這台」；按下去只送 ask，不自己做任何事；處理中不能按', async () => {
  const m = mountComponent(AsnPeerBlocked, { layout: 'split', ...BLOCKED_PROPS })
  try {
    const root = m.find('div.dv-block')
    assert.ok(root && root.getAttribute('role') === 'alert')
    assert.equal(text(root.querySelector('p.pair-warn')), '提示')
    assert.equal(!!m.find('.m-dv-block'), false, '電腦版面沒有手機版面的 class')
    const btn = root.querySelector('.asn-actions.dv-card-act button.dv-reaccept')
    assert.ok(btn && btn.className.includes('st-danger') && text(btn) === '重新認這台')
    await m.trigger(btn, 'click')
    assert.deepEqual(m.emitted('ask'), [[]]); assert.deepEqual(m.emitted('yes'), []); assert.deepEqual(m.emitted('no'), [])
  } finally { m.unmount() }
  const b = mountComponent(AsnPeerBlocked, { layout: 'split', ...BLOCKED_PROPS, busy: true })
  try { assert.equal(b.find('button.dv-reaccept').disabled, true); await b.trigger(b.find('button.dv-reaccept'), 'click'); assert.deepEqual(b.emitted('ask'), []) } finally { b.unmount() }
})
test('AsnPeerBlocked（手機 stack）：提示加原位確認；沒在確認時只有一顆「重新認這台」；確認中取消在左、確定在右，各送自己的事件；處理中確定不能按', async () => {
  const m = mountComponent(AsnPeerBlocked, { layout: 'stack', ...BLOCKED_PROPS })
  try {
    const root = m.find('div.m-dv-block')
    assert.ok(root && root.getAttribute('role') === 'alert')
    assert.equal(text(root.querySelector('p.m-err')), '提示')
    assert.equal(!!m.find('.dv-block'), false, '手機版面沒有電腦版面的 class')
    assert.equal(!!m.find('.m-dv-confirm'), false, '還沒按之前沒有確認區')
    const ask = root.querySelector(':scope > button.m-btn.m-dv-danger')
    assert.ok(ask && text(ask) === '重新認這台')
    await m.trigger(ask, 'click')
    assert.deepEqual(m.emitted('ask'), [[]])
  } finally { m.unmount() }
  const c = mountComponent(AsnPeerBlocked, { layout: 'stack', ...BLOCKED_PROPS, confirming: true })
  try {
    const box = c.find('.m-dv-block > .m-dv-confirm')
    assert.ok(box && box.getAttribute('role') === 'alertdialog' && text(box.querySelector('p')) === '確定？')
    assert.equal(!!c.find('.m-dv-block > button.m-dv-danger'), false, '確認中不再畫「重新認這台」')
    const [no, yes] = [...box.querySelectorAll('.m-dv-sbtns button')]
    assert.deepEqual([text(no), text(yes)], ['取消', '確定重新認']); assert.ok(yes.className.includes('m-dv-danger'))
    await c.trigger(no, 'click'); await c.trigger(yes, 'click')
    assert.deepEqual(c.emitted('no'), [[]]); assert.deepEqual(c.emitted('yes'), [[]]); assert.deepEqual(c.emitted('ask'), [])
  } finally { c.unmount() }
  const b = mountComponent(AsnPeerBlocked, { layout: 'stack', ...BLOCKED_PROPS, confirming: true, busy: true })
  try { const [no, yes] = [...b.findAll('.m-dv-sbtns button')]; assert.equal(yes.disabled, true); assert.equal(no.disabled, false, '取消永遠能按') } finally { b.unmount() }
  const f = mountComponent(AsnPeerBlocked, { layout: '亂填', ...BLOCKED_PROPS })
  try { assert.equal(!!f.find('.dv-block'), true, '填別的值一律當 split') } finally { f.unmount() }
})
test('版面接線（手機）：m.html 真的那個標籤——被擋下畫 stack 版面；按「重新認這台」→ 取消／確定，殼的處理函式依序被叫到、參數照舊', async () => {
  const { Host, calls } = phoneBlockedHost()
  const m = mountComponent(Host)
  try {
    await settle(m)
    assert.ok(m.find('div.m-dv-block'), '手機畫 m-dv-block（手機版面改成 split 會是 dv-block，這裡就紅）')
    assert.equal(!!m.find('.dv-block'), false)
    assert.equal(text(m.find('p.m-err')), M_KNOWN.reacceptNotice('被擋的電腦'))
    await m.trigger(m.find('.m-dv-block > button'), 'click'); await settle(m)
    assert.deepEqual(calls, [['reacceptAsk', NODE]], '按下去叫 reacceptAsk(那台的 node)')
    assert.equal(text(m.find('.m-dv-confirm p')), M_KNOWN.reacceptConfirm('被擋的電腦'))
    await m.trigger(m.findByText(M_KNOWN.cancel, '.m-dv-sbtns button'), 'click'); await settle(m)
    assert.deepEqual(calls.at(-1), ['reacceptNo']); assert.equal(!!m.find('.m-dv-confirm'), false, '取消就收起確認')
    await m.trigger(m.find('.m-dv-block > button'), 'click'); await settle(m)
    await m.trigger(m.findByText(M_KNOWN.reacceptYes, '.m-dv-sbtns button'), 'click'); await settle(m)
    assert.deepEqual(calls, [['reacceptAsk', NODE], ['reacceptNo'], ['reacceptAsk', NODE], ['reacceptYes']], '每一步叫到的函式與參數逐步驟一致')
  } finally { m.unmount() }
  const busy = phoneBlockedHost({ busy: true })
  const b = mountComponent(busy.Host)
  try { assert.equal(b.find('.m-dv-block > button').disabled, true, '處理中（kp.busy）不能按'); await b.trigger(b.find('.m-dv-block > button'), 'click'); assert.deepEqual(busy.calls, []) } finally { b.unmount() }
})

// ---- AsnPeerFingerprint ----
const phoneFpHost = (known, { caps = capsAndroid, busy = false } = {}) => {
  const calls = []
  const Host = {
    components: { AsnPeerFingerprint },
    setup() {
      const { reactive } = globalThis.Vue
      return { acctCur: { self: false }, curKnown: known, caps, kp: reactive({ busy }), vp: reactive({ busy: false }), KNOWN_TEXT: { ...M_KNOWN } , confirmKnown: p => calls.push(['confirmKnown', p.node]) }
    },
    template: `<div>${FP_TAG}</div>`,
  }
  return { Host, calls }
}
test('AsnPeerFingerprint（手機）：已確認＝指紋圖示加字加指紋（有就畫）；沒確認＝灰圖示加字加「確認」鈕；第一次見到那一行有紀錄才畫', async () => {
  const a = mountComponent(AsnPeerFingerprint, { known: KNOWN_OK, caps: capsAndroid, texts: FP_TEXTS })
  try {
    const row = a.find('p.m-dv-fprow')
    assert.ok(row && text(row.querySelector(':scope > span:not(.fpm)')) === FP_MARK_TEXT.phoneOn, '已確認那一列')
    assert.equal(row.querySelector('.fpm').getAttribute('data-kind'), 'confirmed')
    assert.equal(text(row.querySelector('code.m-dv-fp')), '3fa2 c91b'); assert.equal(row.querySelector('code').getAttribute('aria-label'), '指紋')
    assert.equal(!!a.find('.m-dv-fprow button'), false, '已確認沒有確認鈕')
    assert.equal(text(a.find('p.m-fine')), '第一次連線：2026/1/1 08:00:00')
  } finally { a.unmount() }
  const u = mountComponent(AsnPeerFingerprint, { known: { ...KNOWN_NO, firstSeen: '' }, caps: capsAndroid, texts: FP_TEXTS })
  try {
    const row = u.find('p.m-dv-fprow')
    assert.equal(text(row.querySelector(':scope > span:not(.fpm)')), FP_MARK_TEXT.phoneOff); assert.equal(row.querySelector('.fpm').getAttribute('data-kind'), 'unconfirmed'); assert.equal(!!row.querySelector('code'), false, '沒確認的不碰指紋')
    const btn = row.querySelector('button.m-btn'); assert.ok(btn && text(btn) === '確認')
    await u.trigger(btn, 'click'); assert.deepEqual(u.emitted('confirm'), [[]])
    assert.equal(!!u.find('p.m-fine'), false, '沒有第一次見到的紀錄就不畫那一行')
  } finally { u.unmount() }
  const bz = mountComponent(AsnPeerFingerprint, { known: KNOWN_NO, caps: capsAndroid, texts: FP_TEXTS, busy: true })
  try { assert.equal(bz.find('.m-dv-fprow button').disabled, true, '處理中不能按') } finally { bz.unmount() }
})
test('AsnPeerFingerprint 的 caps：「確認」鈕只在平台有生物辨識或掃 QR 時畫；手機（兩個都 true）有，電腦與網頁（兩個都 false）沒有；只有其一也有', async () => {
  assert.deepEqual([capsAndroid.biometric, capsAndroid.qrScan], [true, true]); assert.deepEqual([capsDesktop.biometric, capsDesktop.qrScan], [false, false]); assert.deepEqual([capsWeb.biometric, capsWeb.qrScan], [false, false])
  const has = async caps => { const m = mountComponent(AsnPeerFingerprint, { known: KNOWN_NO, caps, texts: FP_TEXTS }); try { return !!m.find('.m-dv-fprow button') } finally { m.unmount() } }
  assert.equal(await has(capsAndroid), true, '手機：有確認鈕（跟搬家前一樣）')
  assert.equal(await has(capsDesktop), false, '電腦能力表：不畫確認鈕')
  assert.equal(await has(capsWeb), false, '網頁能力表：不畫確認鈕')
  assert.equal(await has({ biometric: true, qrScan: false }), true); assert.equal(await has({ biometric: false, qrScan: true }), true)
  assert.equal(await has({}), false, '沒給能力表就當都沒有')
  // 沒有確認鈕時，指紋圖示、字與「第一次見到」照畫（只有入口依平台）
  const d = mountComponent(AsnPeerFingerprint, { known: KNOWN_NO, caps: capsDesktop, texts: FP_TEXTS })
  try { assert.equal(text(d.find('.m-dv-fprow > span:not(.fpm)')), FP_MARK_TEXT.phoneOff); assert.equal(text(d.find('p.m-fine')), '第一次連線：2026/1/2 09:00:00') } finally { d.unmount() }
})
test('版面接線（手機）：m.html 真的那個標籤——手機的 caps 是 capsAndroid，確認鈕畫得出來；按下去叫 confirmKnown(那台)；已確認的沒有鈕', async () => {
  assert.match(FP_TAG, /:caps="caps"/); assert.match(MJS, /export const caps = capsAndroid/)
  const { Host, calls } = phoneFpHost(KNOWN_NO)
  const m = mountComponent(Host)
  try {
    await settle(m)
    const btn = m.find('.m-dv-fprow button.m-btn'); assert.ok(btn, '手機有確認鈕（把 caps 判斷反過來，這裡就紅）')
    await m.trigger(btn, 'click'); assert.deepEqual(calls, [['confirmKnown', 'M1']])
  } finally { m.unmount() }
  const ok = mountComponent(phoneFpHost(KNOWN_OK).Host)
  try { await settle(ok); assert.equal(!!ok.find('.m-dv-fprow button'), false); assert.equal(text(ok.find('code.m-dv-fp')), '3fa2 c91b') } finally { ok.unmount() }
})
test('電腦本來就沒有這一列：詳情不畫指紋列與確認鈕（沒確認的別台也一樣），殼沒有用這個元件、也沒有 confirmKnown', async () => {
  const dev = (key, label, o = {}) => withIdentity({ key, label, self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [], ...o })
  const ACCT = { list: [], current: null, codexLine: '', busy: false, confirmDel: '', msg: '', allowSwitch: true, remote: { node: '', devices: [], list: [], loading: false, busy: false, msg: '' } }
  const peer = { node: 'W', label: 'W', name: 'W', fingerprint: '0123456789abcdef', firstSeen: '', firstSeenMs: 0, loginOk: false }
  for (const known of [peer, { ...peer, blocked: true }]) {
    const m = mountComponent(SettingsPanel, { st: { devices: [dev('H', '家用機', { self: true }), dev('W', '工作機')], accounts: ACCT, known: { ownFp: 'AABB', qr: null, busy: false, peers: [known], error: '', renameError: '' } }, meAv: '', catKey: 'devices', dev: 'W' })
    try {
      await settle(m)
      assert.ok(m.find('section.dv-dev'), '前提：真的進到詳情')
      assert.equal(!!m.find('.m-dv-fprow'), false, '電腦沒有指紋列')
      assert.equal(!!m.findByText('確認', 'button'), false, '電腦沒有「確認」鈕')
    } finally { m.unmount() }
  }
  assert.doesNotMatch(PANEL, /asn-peer-fingerprint|AsnPeerFingerprint|confirmKnown|m-dv-fprow/)
  assert.deepEqual([capsDesktop.biometric, capsDesktop.qrScan], [false, false])
})

// ---- AsnForgetConfirm ----
test('AsnForgetConfirm：標題、問句、取消在左、確認在右（危險鈕）；取消與 Esc 與點遮罩送 no，確認送 yes；一開就把焦點放在取消', async () => {
  const box = { title: '忘記這台設備？', text: '問句\n第二行', yes: '忘記' }
  const m = mountComponent(AsnForgetConfirm, { box, cancel: '取消' })
  try {
    await settle(m)
    const d = document.body.querySelector('.dlg'); assert.ok(d && d.getAttribute('aria-label') === '忘記這台設備？')
    assert.equal(text(d.querySelector('.dlg-head h3')), '忘記這台設備？'); assert.equal(text(d.querySelector('p.launch-notice-body')), '問句 第二行')
    const [no, yes] = [...d.querySelectorAll('.asn-actions.partner-actions button')]
    assert.deepEqual([text(no), text(yes)], ['取消', '忘記']); assert.ok(no.classList.contains('forget-cancel')); assert.ok(yes.className.includes('st-danger') && !no.className.includes('st-danger'))
    assert.equal(document.activeElement === no, true, '預設焦點在取消')
    await m.trigger(no, 'click'); await m.trigger(yes, 'click')
    assert.deepEqual(m.emitted('no'), [[]]); assert.deepEqual(m.emitted('yes'), [[]])
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await settle(m)
    assert.equal(m.emitted('no').length, 2, 'Esc 也是取消')
  } finally { m.unmount() }
})
