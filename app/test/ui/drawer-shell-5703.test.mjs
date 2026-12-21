import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { reactive, settle, usageRig, rig } from '../helpers/narrow-sheet-rig.mjs'
import { PANEL_HEIGHT, gripOf, pullDown, waitSettle } from '../helpers/sheet-pull.mjs'
import { cases } from '../partner-menu-cases.mjs'
import { AsnDialog } from '../../ui/lib/core/dialog.mjs'
import { UsageSheet } from '../../ui/lib/usage/usage-bar.mjs'
import { usageView } from '../../ui/lib/usage/usage-model.mjs'
import { narrowOpsView } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { AsnPhoneOpsSheet } from '../../ui/parts/phone-frame.mjs'
import { AsnPeerVerify } from '../../ui/parts/known-peers.mjs'
import { useNarrowPeerVerify } from '../../ui/pages/list/use-narrow-peer-verify.mjs'

const read = p => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const bodyFind = (m, sel) => m.document.body.querySelector(sel)
const bodyAll = (m, sel) => m.document.body.querySelectorAll(sel)
const escape = m => m.trigger(m.document.body, 'keydown', { key: 'Escape' })
const html = read('ui/pages/list/list.html')
const fragment = re => { const hit = html.match(re); assert.ok(!!hit, `list.html 找不到 ${re}`); return hit[0] }
const USAGE_FRAGMENT = fragment(/<asn-dialog v-if="narrow\.usageOpen && narrow\.usageView"[\s\S]*?<\/asn-dialog>/)
const OPS_FRAGMENT = fragment(/<asn-phone-ops-sheet v-if="narrow\.opsOpen"[^>]*><\/asn-phone-ops-sheet>/)
const TEXTS = { cancel: '取消選擇', noneOption: '都不一樣' }
const CASE = new Map(cases().map(c => [c.name, c])).get('claude|idle|P|ok')
const OPS_VIEW = narrowOpsView({ friend: { ...CASE.friend, nick: '小花' }, ctx: CASE.ctx, usage: { label: '用量' } })
const USAGE_VIEW = usageView({ id: 'M1/p1', node: 'M1', engine: 'claude', status: 'idle', contextPct: 62, usage: { has: true, account: null, ctxPct: null, compact: 2, compactLimit: 4, tokens: { total: 1680000, here: 410000, before: 1270000, sub: 0, cacheRead: 0 }, ageSec: 60 } }, { account: { vendor: 'claude', email: 'x@example.test' } })
const inPager = child => ({ render: () => globalThis.Vue.h('div', { class: 'nsw-pager' }, [globalThis.Vue.h('div', { class: 'nf-host' }, [child()])]) })
const peerVp = (over = {}) => ({ cur: { node: 'Q' }, busy: false, error: '', sheet: true, ch: { options: ['甲', '乙'] }, ...over })

const DRAWERS = [
  {
    kind: 'ops', title: '小花',
    host: closes => inPager(() => globalThis.Vue.h(AsnPhoneOpsSheet, { view: OPS_VIEW, onClose: () => closes.push('close') })),
  },
  {
    kind: 'usage', title: '用量',
    host: closes => ({
      components: { AsnDialog, UsageSheet },
      setup: () => ({ narrow: reactive({ usageOpen: true, usageView: USAGE_VIEW, text: { sheetTitle: '用量' }, closeUsage: () => closes.push('close'), sinceUsage() {} }) }),
      template: `<div class="nsw-pager"><div class="nf-host">${USAGE_FRAGMENT}</div></div>`,
    }),
  },
  {
    kind: 'known-peers', title: '確認這台',
    host: (closes, vp = peerVp()) => inPager(() => globalThis.Vue.h(AsnPeerVerify, { vp, title: '確認這台', body: '四選一', texts: TEXTS, onSheetClose: () => closes.push('close') })),
  },
]
const mountDrawer = (d, over) => { const closes = []; return { closes, m: mountComponent(d.host(closes, over)) } }

test('#5703 掛載點：ops、用量、確認指紋三個抽屜放進帶 .nsw-pager 祖先的容器，仍掛在 body 底下，只有一條橫線，面板名稱對、舊的手寫橫線不在', () => {
  for (const d of DRAWERS) {
    const { m } = mountDrawer(d)
    try {
      const shell = bodyFind(m, '.m-ops.sheet')
      assert.ok(!!m.find('.nsw-pager'), `${d.kind}：前提：軌道祖先真的在`)
      assert.ok(!!shell, `${d.kind}：有共用外殼`)
      assert.ok(shell.parentElement === m.document.body, `${d.kind}：直接掛在 body 底下`)
      assert.ok(shell.closest('.nsw-pager') === null, `${d.kind}：不在軌道裡`)
      assert.ok(m.find('.m-ops') === null, `${d.kind}：軌道裡沒留手寫外殼`)
      assert.equal(bodyAll(m, '.m-ops-grip').length, 1, `${d.kind}：外殼只有一條橫線`)
      assert.equal(bodyAll(m, '.usage-sheet-grip').length, 0, `${d.kind}：用量自畫的橫線已拿掉`)
      assert.equal(bodyFind(m, '.m-ops-panel').getAttribute('aria-label'), d.title, `${d.kind}：面板名稱`)
      assert.equal(bodyFind(m, '.m-ops-panel').getAttribute('role'), 'dialog')
    } finally { m.unmount() }
  }
})

test('#5703 Esc 關閉：三個抽屜各送一次 close，抽屜裡有輸入焦點時照樣關', async () => {
  for (const d of DRAWERS) {
    const { m, closes } = mountDrawer(d)
    try {
      assert.ok(!!bodyFind(m, '.m-ops-panel'), `${d.kind}：前提：抽屜開著`)
      await escape(m)
      assert.deepEqual(closes, ['close'], `${d.kind}：Esc 關一次`)
    } finally { m.unmount() }
  }
})

test('#5703 點遮罩關閉、點面板裡面不關', async () => {
  for (const d of DRAWERS) {
    const { m, closes } = mountDrawer(d)
    try {
      await m.trigger(bodyFind(m, '.m-ops-panel'), 'click')
      assert.deepEqual(closes, [], `${d.kind}：點面板裡面不關`)
      await m.trigger(bodyFind(m, '.m-ops'), 'click')
      assert.deepEqual(closes, ['close'], `${d.kind}：點遮罩關`)
    } finally { m.unmount() }
  }
})

test('#5703 下拉關閉：沒過門檻彈回不送、過門檻播完動畫送一次；在面板內容上拖不動', async () => {
  for (const d of DRAWERS) {
    const { m, closes } = mountDrawer(d)
    try {
      assert.ok(!!gripOf(m), `${d.kind}：前提：有手把`)
      await pullDown(m, { by: 40 })
      await waitSettle()
      assert.deepEqual(closes, [], `${d.kind}：短拖彈回`)
      assert.match(bodyFind(m, '.m-ops').getAttribute('style') ?? '', /--sheet-dy:\s*0px/)
      await pullDown(m, { by: 250, target: bodyFind(m, '.m-ops-panel') })
      await waitSettle()
      assert.deepEqual(closes, [], `${d.kind}：手把以外不處理下拉`)
      await pullDown(m, { by: 250, height: PANEL_HEIGHT })
      assert.deepEqual(closes, [], `${d.kind}：動畫播完前不送`)
      await waitSettle()
      assert.deepEqual(closes, ['close'], `${d.kind}：播完送一次`)
    } finally { m.unmount() }
  }
})

test('#5703 確認指紋忙碌中不可關：Esc、點遮罩、下拉都不關，鈕仍是停用', async () => {
  const d = DRAWERS.find(x => x.kind === 'known-peers')
  const { m, closes } = mountDrawer(d, peerVp({ busy: true }))
  try {
    assert.ok(!!bodyFind(m, '.m-ops-panel'), '前提：抽屜開著')
    assert.equal(bodyFind(m, '.m-peer-opt').disabled, true, '前提：處理中選項是停用的')
    await escape(m)
    await m.trigger(bodyFind(m, '.m-ops'), 'click')
    await pullDown(m, { by: 250 })
    await waitSettle()
    assert.deepEqual(closes, [])
    assert.match(bodyFind(m, '.m-ops').getAttribute('style') ?? '', /--sheet-dy:\s*0px/, '彈回原位')
  } finally { m.unmount() }
})

const host = (t, template, extra = {}) => mountComponent({
  components: { AsnDialog, UsageSheet, AsnPhoneOpsSheet, AsnPeerVerify },
  setup: () => ({ narrow: reactive(t.api), ...extra }),
  template: `<div class="nsw-pager">${template}</div>`,
})

test('#5703 ops 返回鍵：只退一筆記錄、人還在對話；下拉關閉也只退一筆、不雙退', async () => {
  for (const how of ['返回鍵', '下拉']) {
    const t = usageRig()
    const m = host(t, OPS_FRAGMENT)
    try {
      const base = t.depth()
      t.api.openOps()
      await settle()
      assert.deepEqual([t.api.opsOpen.value, t.nav.sheet, t.depth(), t.records('ops')], [true, 'ops', base + 1, 1], `${how}：前提：開抽屜多一筆記錄`)
      assert.ok(!!bodyFind(m, '.m-ops.sheet'), `${how}：前提：真的畫出抽屜`)
      if (how === '返回鍵') t.press()
      else { await pullDown(m, { by: 260 }); await waitSettle() }
      for (let i = 0; i < 3; i++) { t.flush(); await settle() }
      assert.equal(bodyAll(m, '.m-ops').length, 0, `${how}：抽屜收掉`)
      assert.deepEqual([t.api.opsOpen.value, t.nav.sheet, t.depth(), t.records('ops'), t.pending(), t.env.column], [false, '', base, 0, 0, 'chat'], `${how}：記錄剛好退一筆`)
    } finally { m.unmount(); t.end() }
  }
})

test('#5703 用量返回鍵：只退一筆記錄、人還在對話；下拉關閉也只退一筆、不雙退', async () => {
  for (const how of ['返回鍵', '下拉']) {
    const t = usageRig()
    t.paneState.usageV = USAGE_VIEW
    t.paneState.usageSinceReset = () => {}
    const m = host(t, USAGE_FRAGMENT)
    try {
      await settle()
      const base = t.depth()
      t.api.openUsage()
      await settle()
      assert.deepEqual([t.api.usageOpen.value, t.nav.sheet, t.depth(), t.records('usage')], [true, 'usage', base + 1, 1], `${how}：前提：開抽屜多一筆記錄`)
      assert.ok(!!bodyFind(m, '.m-ops.sheet'), `${how}：前提：真的畫出抽屜`)
      if (how === '返回鍵') t.press()
      else { await pullDown(m, { by: 260 }); await waitSettle() }
      for (let i = 0; i < 3; i++) { t.flush(); await settle() }
      assert.equal(bodyAll(m, '.m-ops').length, 0, `${how}：抽屜收掉`)
      assert.deepEqual([t.api.usageOpen.value, t.nav.sheet, t.depth(), t.records('usage'), t.pending(), t.env.column], [false, '', base, 0, 0, 'chat'], `${how}：記錄剛好退一筆`)
    } finally { m.unmount(); t.end() }
  }
})

test('#5703 確認指紋返回鍵：接了 peer-verify 記錄，返回鍵只收抽屜、下拉關閉也只退一筆', async () => {
  for (const how of ['返回鍵', '下拉', '點遮罩']) {
    const t = rig()
    const api = { list: async () => ({ list: [], error: '' }), challenge: async () => ({ state: 'ok', id: 'CH1', options: ['aaaa', 'bbbb'], localName: null }), pick: async () => 'done' }
    const pv = useNarrowPeerVerify({ isPhone: true, reactive, watch: globalThis.Vue.watch, panel: () => null, sheetNav: t.sheetNav, api })
    const m = mountComponent({
      components: { AsnPeerVerify },
      setup: () => ({ pv }),
      template: '<div class="nsw-pager"><asn-peer-verify v-if="pv" :vp="pv.vp" :title="pv.title()" :body="pv.body" :texts="pv.texts" @choose="pv.choosePeer" @sheet-close="pv.closePeerSheet"></asn-peer-verify></div>',
    })
    try {
      t.back.enter()
      const base = t.depth()
      pv.onRemoteStarted({ node: 'W', confirmed: false, machine: '工作機' })
      await pv.openSheet()
      await settle()
      assert.deepEqual([pv.vp.sheet, t.nav.sheet, t.depth(), t.records('peer-verify')], [true, 'peer-verify', base + 1, 1], `${how}：前提：開抽屜多一筆記錄`)
      assert.ok(!!bodyFind(m, '.m-ops.sheet'), `${how}：前提：真的畫出抽屜`)
      if (how === '返回鍵') t.press()
      else if (how === '下拉') { await pullDown(m, { by: 260 }); await waitSettle() }
      else await m.trigger(bodyFind(m, '.m-ops'), 'click')
      for (let i = 0; i < 3; i++) { t.flush(); await settle() }
      assert.equal(bodyAll(m, '.m-ops').length, 0, `${how}：抽屜收掉`)
      assert.deepEqual([pv.vp.sheet, t.nav.sheet, t.depth(), t.records('peer-verify'), t.pending(), t.env.column], [false, '', base, 0, 0, 'chat'], `${how}：記錄剛好退一筆`)
    } finally { m.unmount(); t.end() }
  }
})

test('#5703 三個抽屜的呼叫處都接了 close，用量與 ops 沒有可傳的忙碌狀態所以不傳 busy', () => {
  assert.match(read('ui/parts/phone-frame.mjs'), /<asn-dialog layout="stack" class="m-body" :title="view\.title" @close="\$emit\('close'\)">/)
  assert.match(read('ui/parts/known-peers.mjs'), /<asn-dialog v-if="vp\.sheet && vp\.cur && vp\.ch" layout="stack" :title="title" :busy="vp\.busy" @close="\$emit\('sheet-close'\)">/)
  assert.match(USAGE_FRAGMENT, /layout="stack" class="m-body" :title="narrow\.text\.sheetTitle" @close="narrow\.closeUsage"/)
  assert.doesNotMatch(USAGE_FRAGMENT, /:busy=/)
  assert.doesNotMatch(read('ui/parts/phone-frame.mjs'), /:busy=/)
})

test('#5703 抽屜搬到 body 後保留手機字級範圍：ops 與用量面板帶 m-body，樣式把面板裡的按鈕字級拉回 16 像素，與搬家前一致', () => {
  assert.match(read('ui/parts/phone-frame.mjs'), /<asn-dialog layout="stack" class="m-body"/)
  assert.match(USAGE_FRAGMENT, /layout="stack" class="m-body"/)
  assert.match(read('ui/themes/base/mobile.css'), /,\.m-ops-panel\.m-body button\{font-size:16px\}/)
  assert.doesNotMatch(read('ui/parts/known-peers.mjs'), /class="m-body"/, '確認指紋本來就在 m-body 之外，字級不變')
  for (const d of DRAWERS.filter(x => x.kind !== 'known-peers')) {
    const { m } = mountDrawer(d)
    try { assert.ok(bodyFind(m, '.m-ops-panel').classList.contains('m-body'), `${d.kind}：面板帶 m-body`) } finally { m.unmount() }
  }
})
