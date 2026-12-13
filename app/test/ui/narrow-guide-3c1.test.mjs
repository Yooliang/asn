import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { useNarrowSettings } from '../../ui/lib/roster/narrow-settings-view.mjs'
import { createNarrowFourth, narrowFourthState } from '../../ui/lib/roster/narrow-fourth.mjs'
import { AsnGuidePage } from '../../ui/parts/guide-page.mjs'
import { GUIDES } from '../../ui/lib/settings/guides.mjs'
import { phoneGuideList } from '../../ui/lib/mobile/mobile-guides.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const settle = async (m, n = 4) => { for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }

const fakeHistory = () => {
  const entries = [{ state: null }]
  let index = 0
  const queue = []
  const h = {
    onpop: () => {},
    get state() { return entries[index].state },
    pushState(state) { entries.splice(index + 1); entries.push({ state }); index++ },
    replaceState(state) { entries[index] = { state } },
    go(d) { queue.push(() => { index += d; h.onpop(entries[index].state) }) },
    flush() { while (queue.length) queue.shift()() },
  }
  return h
}

const view = (settleWait = null) => {
  const env = mountComponent({ template: '<i></i>' })
  const Vue = globalThis.Vue
  const history = fakeHistory()
  const st = Vue.reactive(narrowFourthState())
  const ctl = createNarrowFourth({ history, st, isNarrow: () => true, column: () => 'list', showList: () => {} })
  history.onpop = state => ctl.onPop(state)
  const calls = []
  const v = useNarrowSettings({
    fourth: ctl, st, setSt: Vue.reactive({ acctTab: 'devices' }), summary: key => key,
    apply: (op, value) => calls.push([op, value]), wakeDevices: () => {}, updateWaiting: () => false,
    settle: () => settleWait,
  })
  return { env, v, st, history, calls }
}

test('窄版使用指引：進篇目、進單篇，返回一層一層退，退完回到入口', () => {
  const t = view()
  const key = GUIDES[0].key
  try {
    t.v.openGuides()
    assert.deepEqual([t.st.viewing, t.st.fourth.page, t.v.guideOpen.value], [true, { kind: 'guide', guide: '' }, null])
    t.v.pickGuide(key)
    assert.deepEqual([t.st.fourth.page, t.v.guideOpen.value.guide.key], [{ kind: 'guide', guide: key }, key])
    t.history.go(-1); t.history.flush()
    assert.deepEqual([t.st.viewing, t.st.fourth.page, t.v.guideOpen.value], [true, { kind: 'guide', guide: '' }, null])
    t.history.go(-1); t.history.flush()
    assert.deepEqual([t.st.viewing, t.st.fourth], [false, null])
  } finally { t.env.unmount() }
})

test('真的有返回在等時才晚開：等結算前不開，結算後才開', async () => {
  let release
  const t = view(new Promise(r => { release = r }))
  try {
    t.v.openGuides()
    assert.deepEqual([t.st.viewing, t.st.fourth], [false, null], '返回還沒結算，指引不能先開')
    release()
    await new Promise(r => setTimeout(r, 0))
    assert.deepEqual([t.st.viewing, t.st.fourth.page], [true, { kind: 'guide', guide: '' }])
  } finally { t.env.unmount() }
})

test('窄版「關於」的使用指引在名單欄第 4 格開，不叫外面的設定指令', () => {
  const t = view()
  try {
    t.v.act('open-guide')
    assert.deepEqual([t.st.viewing, t.st.fourth.page.kind], [true, 'guide'])
    assert.equal(t.calls.length, 0)
  } finally { t.env.unmount() }
})

test('指引頁元件：篇目列出全部、點一篇發 pick；單篇畫標示與內文', async () => {
  const guides = phoneGuideList()
  const m = mountComponent(AsnGuidePage, { guides, open: null })
  try {
    assert.equal(m.container.querySelectorAll('.m-guide-list li').length, GUIDES.length)
    await m.trigger(m.find('.m-guide-list .m-row-btn'), 'click')
    assert.deepEqual(m.emitted('pick'), [[GUIDES[0].key]])
  } finally { m.unmount() }
  const withNote = guides.find(g => g.note)
  const open = { guide: GUIDES.find(g => g.key === withNote.key), note: withNote.note }
  const d = mountComponent(AsnGuidePage, { guides, open })
  try {
    await settle(d)
    assert.equal(d.find('.m-guide-note').textContent.trim(), withNote.note)
    assert.ok(!d.find('.m-guide-list'))
    assert.ok(d.find('.guide-article'))
  } finally { d.unmount() }
})

test('電腦窄版的指引：篇目沒有手機專用標籤、單篇沒有手機專用附註', async () => {
  const t = view()
  const noted = phoneGuideList().filter(g => g.badge || g.note).map(g => g.key)
  assert.ok(noted.length >= 3, '手機那邊確實有帶標籤與附註的篇目')
  try {
    assert.ok(t.v.guides.every(g => g.badge === undefined && g.note === undefined))
    const list = mountComponent(AsnGuidePage, { guides: t.v.guides, open: null })
    try { assert.equal(list.container.querySelectorAll('.m-guide-badge').length, 0) } finally { list.unmount() }
    t.v.openGuides()
    for (const key of noted) {
      t.v.pickGuide(key)
      assert.equal(t.v.guideOpen.value.guide.key, key)
      const doc = mountComponent(AsnGuidePage, { guides: t.v.guides, open: t.v.guideOpen.value })
      try { await settle(doc); assert.equal(doc.container.querySelectorAll('.m-guide-note').length, 0, key) } finally { doc.unmount() }
    }
  } finally { t.env.unmount() }
})

test('接線：窄版入口走第 4 格，寬版仍開右邊窗格；手機與窄版共用同一個指引頁元件', () => {
  const html = read('../../ui/pages/list/list.html')
  const body = html.slice(html.indexOf('<div class="nf-body'), html.indexOf('</section>', html.indexOf('<div class="nf-body')))
  assert.match(body, /<asn-guide-page v-if="fourthPage && fourthPage\.kind === 'guide'" :guides="narrowSet\.guides" :open="narrowSet\.guideOpen" @pick="narrowSet\.pickGuide">/)
  assert.match(html, /<asn-setting-home [^>]*@guides="narrowSet\.openGuides">/)
  assert.match(html, /@click="openPanel\('guide', g\.key\)"/)
  assert.match(read('../../ui/pages/list/list.js'), /case 'open-guide': await narrowGoto\.panel\('guide'/)
  const phone = read('../../ui/pages/m/m.html')
  assert.equal(phone.split('<asn-guide-page ').length - 1, 1)
  assert.ok(!phone.includes('m-guide-list'), '手機頁不再自己畫篇目')
})
