import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { createNotify, registerSink } from '../../ui/lib/notice/notify.mjs'
import { bannerSink, toastSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { notifyToast } from '../../ui/lib/notice/toast-notify.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { useNarrowChat } = await import('../../ui/pages/list/use-narrow-chat.mjs')
const { reactive, ref, computed } = probe.Vue
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const friend = { id: 'M1/p1', nick: '甲', status: 'busy' }
const contextNotice = f => ({ kind: 'context', friend: f, pct: 92, line: `${f.nick} 的上下文已用 92%，快要壓縮了`, toast: true })

test('#5501 第一片：recordOnly 只進通知分頁，右下角小視窗與頂端橫幅都不跳', () => {
  const shown = [], written = []
  const sink = p => ({ visible: () => true, show: () => shown.push(p), write: e => written.push(e) })
  const r = createNotify({ sinks: { F: sink('F'), A: sink('A'), D: sink('D') }, log: () => {} })
  assert.deepEqual(r.notify('context_near_full', { peer: '甲', pct: 92 }, { friendId: friend.id, recordOnly: true }), { ok: true, shown: [], wroteD: true })
  assert.deepEqual(shown, [])
  assert.deepEqual(written.map(e => [e.key, e.friendId, e.text]), [['context_near_full', friend.id, '甲 的上下文已用 92%，快要壓縮了']])
})

test('#5501 第一片：電腦關掉右下角通知，接近滿載照記進通知分頁、不改跳頂端橫幅', () => {
  const host = createBannerHost({ setTimer: () => 1, clearTimer: () => {}, log: () => {} })
  const toasts = [], written = []
  const offF = registerSink('F', toastSink({ showToast: async t => { toasts.push(t) } }, { isOn: () => false }))
  const offA = registerSink('A', bannerSink(host))
  const offD = registerSink('D', { write: e => written.push(e) })
  try {
    assert.deepEqual(notifyToast(contextNotice(friend), {}, { recordOnly: true }), { ok: true, shown: [], wroteD: true })
    assert.equal(toasts.length, 0)
    assert.equal(host.current(), null, '關掉右下角通知不能改成跳頂端橫幅')
    assert.deepEqual(written.map(e => e.key), ['context_near_full'])
    const list = jsSource('ui/pages/list/list.js')
    assert.match(list, /if \(plan\.toast \|\| \(n\.kind === 'context' && caps\.desktopToast\)\) notifyToast\(n,[^\n]*\{ recordOnly: !plan\.toast \}\)/, '電腦端由 chat-open 負責記，手機不走這條（避免與窄版重複記）')
  } finally { offF(); offA(); offD() }
})

function rig({ isPhone = true, visible = true } = {}) {
  const c = cases().find(x => x.friend.id === 'Q/claude' && x.friend.status === 'idle' && x.ctx.signedIn && x.ctx.machines.Q?.launcher)
  const host = createBannerHost({ setTimer: () => 1, clearTimer: () => {}, log: () => {} })
  const written = []
  const offA = registerSink('A', bannerSink(host))
  const offF = registerSink('F', toastSink({ showToast: async () => {} }, { isOn: () => false }))
  const offD = registerSink('D', { write: e => written.push(e) })
  const narrow = useNarrowChat({
    ui: reactive({ active: '' }), paneOnly: ref('list'), mergedTabs: ref([c.friend]), skin: ref('aero'), askBox: ref(null),
    paneOf: () => null, opsCtx: computed(() => c.ctx), refreshOpsCtx: async () => {}, runOp: () => {}, openGroup: () => {},
    voice: null, caps: isPhone ? capsAndroid : capsDesktop, isPhone,
    open: async () => {}, visible: () => visible, log: () => {},
  })
  return { c, host, written, narrow, off: () => { offA(); offF(); offD() } }
}

test('#5501 第一片：手機在背景或前景都照記進通知分頁、不跳橫幅，且只記一次', () => {
  const away = rig({ visible: false })
  try {
    away.narrow.onNotice(contextNotice(away.c.friend))
    assert.equal(away.host.current(), null, '背景不跳橫幅')
    assert.deepEqual(away.written.map(e => e.key), ['context_near_full'])
  } finally { away.off() }
  const front = rig({ visible: true })
  try {
    front.narrow.onNotice(contextNotice(front.c.friend))
    assert.equal(front.host.current(), null, '前景也不跳橫幅，換成對話最下面的換班接手卡片（第二片）')
    assert.deepEqual(front.written.map(e => e.key), ['context_near_full'], '只記一次')
  } finally { front.off() }
})

test('#5501 第一片：電腦窄版不重複記（由 chat-open 負責），一般訊息在手機背景不記', () => {
  const desk = rig({ isPhone: false, visible: false })
  try {
    desk.narrow.onNotice(contextNotice(desk.c.friend))
    assert.deepEqual(desk.written, [])
    assert.equal(desk.host.current(), null)
  } finally { desk.off() }
  const phone = rig({ visible: false })
  try {
    phone.narrow.onNotice({ kind: 'msg', friend: phone.c.friend, line: '在嗎' })
    phone.narrow.onNotice({ kind: 'login', friend: phone.c.friend })
    assert.deepEqual(phone.written, [], '只有接近滿載無條件記')
  } finally { phone.off() }
})
