import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { cases } from '../partner-menu-cases.mjs'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { registerSink } from '../../ui/lib/notice/notify.mjs'
import { bannerSink, toastSink } from '../../ui/lib/notice/notify-sinks.mjs'
import { createBannerHost } from '../../ui/lib/notice/banner-host.mjs'
import { MESSAGES } from '../../ui/lib/notice/message-table.mjs'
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

test('#5501 第二片：手機窄版上下文快滿不再跳頂端橫幅（前景、背景都一樣），只記進通知分頁', () => {
  for (const visible of [true, false]) {
    const r = rig('claude|idle|Q|ok', { visible })
    try {
      r.narrow.onNotice(contextNotice(r.c.friend))
      assert.equal(r.host.current(), null, `visible=${visible}：不放橫幅`)
      assert.equal(r.toasts.length, 0)
    } finally { r.off() }
  }
})

test('#4605：直接走 handover() 開對話、等退完、重查條件後送換班，不丟 ReferenceError', async () => {
  const r = rig('claude|idle|Q|ok')
  try {
    const done = r.narrow.handover(r.c.friend.id)
    await tick()
    assert.ok(!r.steps.some(s => s.startsWith('op:')), '換頁還沒退完，不能搶先開框')
    r.settle()
    await done
    assert.equal(r.steps[0], `open:${r.c.friend.id}`)
    assert.deepEqual(r.steps.slice(r.steps.indexOf('settled')), ['settled', 'refresh', `op:${r.c.friend.id}:handover`])
    assert.equal(r.narrow.opsOpen.value, false)
  } finally { r.off() }
})

test('#4291 第 8 項：不能換手（沒登入、離線）時停在「⋯」選單，由選單寫原因，不送換班', async () => {
  for (const name of ['claude|idle|Q|signedOut', 'claude|offline|Q|ok']) {
    const r = rig(name)
    try {
      const done = r.narrow.handover(r.c.friend.id)
      await tick()
      r.settle()
      await done
      assert.ok(!r.steps.some(s => s.startsWith('op:')), name)
      assert.equal(r.narrow.opsOpen.value, true, name)
      assert.equal(r.narrow.ops.value.rows.find(x => x.key === 'handover')?.ok, false, name)
    } finally { r.off() }
  }
})

test('#4291 第 8 項：打開的不是那一位（名單裡已經沒有）就不動選單，寫 log', async () => {
  const r = rig('claude|idle|Q|ok')
  try {
    const done = r.narrow.handover('Q/不在了')
    await tick()
    r.settle()
    await done
    assert.ok(!r.steps.some(s => s.startsWith('op:')))
    assert.equal(r.narrow.opsOpen.value, false)
    assert.ok(r.steps.some(s => s.startsWith('log:換班接手')))
  } finally { r.off() }
})

test('#4516 併 #4291：畫面停在名單（對話沒打開）就不送換班、不開選單，寫 log', async () => {
  const r = rig('claude|idle|Q|ok', { show: false })
  try {
    const done = r.narrow.handover(r.c.friend.id)
    await tick()
    r.settle()
    await done
    assert.ok(!r.steps.some(s => s.startsWith('op:')))
    assert.equal(r.narrow.opsOpen.value, false)
    assert.ok(r.steps.some(s => s.startsWith('log:換班接手')))
  } finally { r.off() }
})

test('#5501 第二片：訊息表接近滿載只走右下角小視窗、沒有橫幅動作；清單頁沒有接近滿載的橫幅宿主，窄版有接上換班卡片', () => {
  const row = MESSAGES.find(m => m.key === 'context_near_full')
  assert.deepEqual(row.place, ['F'])
  assert.equal(row.action, undefined)
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /useNarrowChat\(\{[^\n]*open: openChat,[^\n]*\}\)\)/)
  assert.match(list, /core\.on\('notify', narrow\.onNotice\)/)
  assert.match(list, /const onHandover = \(f, e\) => \(narrow\.on \? narrow\.handover\(f\.id\) : handoverFromCard\(f, e\)\)/)
  assert.match(jsSource('ui/pages/list/list.html'), /:handover="onHandover"/)
  assert.doesNotMatch(jsSource('ui/pages/list/list.html'), /only="context_near_full"/)
})
