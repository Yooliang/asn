import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { bannerSink, toastSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { createBannerHost, AsnBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
import { OP_LABEL } from '../../ui/lib/partner/partner-ops.mjs'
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

const byName = new Map(cases().map(x => [x.name, x]))
const tick = () => new Promise(resolve => setImmediate(resolve))

function rig(name, { isPhone = true, visible = true, toastOn = false, show = true } = {}) {
  const c = byName.get(name)
  const host = createBannerHost({ setTimer: () => 1, clearTimer: () => {}, log: () => {} })
  const toasts = []
  const offA = registerSink('A', bannerSink(host))
  const offF = registerSink('F', toastSink({ showToast: async t => { toasts.push(t) } }, { isOn: () => toastOn }))
  const ui = reactive({ active: '' })
  const paneOnly = ref('list')
  const steps = []
  let settle = () => {}
  const gate = { busy: () => false, whenSettled: () => new Promise(resolve => { settle = () => { steps.push('settled'); resolve() } }) }
  const narrow = useNarrowChat({
    ui, paneOnly, mergedTabs: ref([c.friend]), skin: ref('aero'), askBox: ref(null), paneOf: () => null,
    opsCtx: computed(() => c.ctx), refreshOpsCtx: async () => { steps.push('refresh') },
    runOp: (f, key) => steps.push(`op:${f.id}:${key}`), openGroup: () => {}, voice: null, caps: isPhone ? capsAndroid : capsDesktop, isPhone,
    sheetNav: { nav: reactive({ sheet: '' }), push: () => {}, gate },
    open: async id => { steps.push(`open:${id}`); ui.active = id; if (show) paneOnly.value = 'chat' },
    visible: () => visible, log: m => steps.push(`log:${m}`),
  })
  const off = () => { offA(); offF() }
  return { c, host, toasts, narrow, steps, settle: () => settle(), off }
}

const contextNotice = f => ({ kind: 'context', friend: f, pct: 92, line: `${f.nick} 的上下文已用 92%，快要壓縮了`, toast: true })

test('#4291 第 8 項：手機窄版上下文快滿，頂端橫幅帶「換班接手」；按下去開那位的對話，能換手就直接到換班接手的確認框', async () => {
  const r = rig('claude|idle|Q|ok')
  try {
    r.narrow.onNotice(contextNotice(r.c.friend))
    const cur = r.host.current()
    assert.ok(cur, '手機沒有右下角小視窗，這則要落到頂端橫幅')
    assert.equal(cur.text, `${r.c.friend.nick} 的上下文已用 92%，快要壓縮了`)
    assert.equal(cur.action, OP_LABEL.handover)
    assert.equal(r.toasts.length, 0)
    assert.equal(r.host.act(cur.key), true)
    await tick()
    assert.ok(!r.steps.some(s => s.startsWith('op:')), '換頁還沒退完，不能搶先開框')
    r.settle()
    await tick()
    const after = r.steps.slice(r.steps.indexOf('settled'))
    assert.equal(r.steps[0], `open:${r.c.friend.id}`)
    assert.deepEqual(after, ['settled', 'refresh', `op:${r.c.friend.id}:handover`], '退完、重查一次選單條件，才開換班接手')
    assert.equal(r.narrow.opsOpen.value, false)
  } finally { r.off() }
})

test('#4605：直接走 handover() 開對話、等退完、重查條件後送換班，不丟 ReferenceError', async () => {
  const r = rig('claude|idle|Q|ok')
  try {
    const done = r.narrow.handover(r.c.friend.id)
    await tick()
    r.settle()
    await done
    assert.equal(r.steps[0], `open:${r.c.friend.id}`)
    assert.deepEqual(r.steps.slice(r.steps.indexOf('settled')), ['settled', 'refresh', `op:${r.c.friend.id}:handover`])
  } finally { r.off() }
})

test('#4291 第 8 項：不能換手（沒登入、離線）時停在「⋯」選單，由選單寫原因，不送換班', async () => {
  for (const name of ['claude|idle|Q|signedOut', 'claude|offline|Q|ok']) {
    const r = rig(name)
    try {
      r.narrow.onNotice(contextNotice(r.c.friend))
      r.host.act(r.host.current().key)
      await tick()
      r.settle()
      await tick()
      assert.ok(!r.steps.some(s => s.startsWith('op:')), name)
      assert.equal(r.narrow.opsOpen.value, true, name)
      assert.equal(r.narrow.ops.value.rows.find(x => x.key === 'handover')?.ok, false, name)
    } finally { r.off() }
  }
})

test('#4291 第 8 項：App 不在前景、一般訊息、電腦（走右下角小視窗）都不出這條橫幅', () => {
  const away = rig('claude|idle|Q|ok', { visible: false })
  try {
    away.narrow.onNotice(contextNotice(away.c.friend))
    away.narrow.onNotice({ kind: 'msg', friend: away.c.friend, line: '在嗎' })
    assert.equal(away.host.current(), null)
  } finally { away.off() }
  const msg = rig('claude|idle|Q|ok')
  try {
    msg.narrow.onNotice({ kind: 'msg', friend: msg.c.friend, line: '在嗎' })
    assert.equal(msg.host.current(), null)
  } finally { msg.off() }
  const desk = rig('claude|idle|P|ok', { isPhone: false, toastOn: true })
  try {
    desk.narrow.onNotice(contextNotice(desk.c.friend))
    assert.equal(desk.host.current(), null)
    assert.equal(desk.toasts.length, 0, '電腦的小視窗由 chat-open 的 notifyToast 出，窄版這裡不重複')
  } finally { desk.off() }
})

test('#4291 第 8 項：打開的不是那一位（名單裡已經沒有）就不動選單，寫 log', async () => {
  const r = rig('claude|idle|Q|ok')
  try {
    const gone = { ...r.c.friend, id: 'Q/不在了' }
    r.narrow.onNotice(contextNotice(gone))
    r.host.act(r.host.current().key)
    await tick()
    r.settle()
    await tick()
    assert.ok(!r.steps.some(s => s.startsWith('op:')))
    assert.equal(r.narrow.opsOpen.value, false)
    assert.ok(r.steps.some(s => s.startsWith('log:換班接手')))
  } finally { r.off() }
})

test('#4516 併 #4291：那位是目前分頁、但畫面停在名單（對話沒打開）就不送換班、不開選單，寫 log', async () => {
  const r = rig('claude|idle|Q|ok', { show: false })
  try {
    r.narrow.onNotice(contextNotice(r.c.friend))
    r.host.act(r.host.current().key)
    await tick()
    r.settle()
    await tick()
    assert.ok(!r.steps.some(s => s.startsWith('op:')))
    assert.equal(r.narrow.opsOpen.value, false)
    assert.ok(r.steps.some(s => s.startsWith('log:換班接手')))
  } finally { r.off() }
})

test('#4291 第 8 項：訊息表的備援序是右下角小視窗、否則頂端橫幅，橫幅的動作是換班接手；清單頁有接上', () => {
  const row = MESSAGES.find(m => m.key === 'context_near_full')
  assert.deepEqual(row.place, ['F', 'A'])
  assert.equal(row.action, OP_LABEL.handover)
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /useNarrowChat\(\{[^\n]*open: openChat, visible: \(\) => listScreen\.visible\(\),[^\n]*\}\)\)/)
  assert.match(list, /core\.on\('notify', narrow\.onNotice\)/)
})

const uiFile = f => readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const listHtml = uiFile('pages/list/list.html')
const pageCss = [...listHtml.matchAll(/<link[^>]*rel="stylesheet"[^>]*href="\.\.\/\.\.\/([^"]+)"/g)].map(x => uiFile(x[1])).join('\n')
const outletOf = re => { const m = listHtml.match(re); assert.ok(m, String(re)); return m[1].replace('<asn-banner-host', '<asn-banner-host :host="host"') }
const PhoneShell = {
  components: { AsnBannerHost },
  props: { host: Object, screen: String },
  template: `<div class="shell merged narrow-frame" :class="'only-' + screen"><div class="pane list-pane"><nav class="m-tabs"></nav>${outletOf(/<\/div>\n\s*(<asn-banner-host[^>]*><\/asn-banner-host>)\n\s*<nav class="top-tabs"/)}</div><section class="chat-area m-body"><div class="chat-stack"><template v-if="screen === 'chat'">${outletOf(/<\/asn-phone-chat-head>\s*(<asn-banner-host[^>]*><\/asn-banner-host>)/)}</template></div></section></div>`,
}
const shown = (m, el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const s = m.window.getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden') return false } return true }

test('#4291 第 8 項：手機開著對話也看得到上下文快滿的橫幅與「換班接手」，名單畫面照舊，同一時間只看得見一條', async () => {
  const root = globalThis.document.documentElement
  for (const skin of ['aero', 'modern', 'line']) for (const screen of ['chat', 'list']) {
    const r = rig('claude|idle|Q|ok')
    const m = mountComponent(PhoneShell, { host: r.host, screen })
    const style = m.document.createElement('style')
    style.textContent = pageCss
    m.document.head.appendChild(style)
    root.setAttribute('data-skin', skin)
    try {
      r.narrow.onNotice(contextNotice(r.c.friend))
      await m.nextTick()
      const seen = m.findAll('.asn-note').filter(el => shown(m, el))
      assert.equal(seen.length, 1, `${skin}／${screen}：要看得見剛好一條`)
      assert.match(seen[0].textContent, /上下文已用 92%/)
      const btn = [...seen[0].querySelectorAll('button')].find(b => b.textContent.trim() === OP_LABEL.handover)
      assert.ok(btn && shown(m, btn), `${skin}／${screen}：「換班接手」要看得見`)
      await m.trigger(btn, 'click')
      assert.equal(r.steps[0], `open:${r.c.friend.id}`)
    } finally { root.removeAttribute('data-skin'); style.remove(); m.unmount(); r.off() }
  }
})
