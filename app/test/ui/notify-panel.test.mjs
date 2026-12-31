import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnNotifyPanel, notifyItems } from '../../ui/parts/notify-panel.mjs'
import { NOTIFY_ITEMS } from '../../ui/lib/settings/prefs.mjs'
import { PUSH_TEXT, pushSettingView } from '../../ui/lib/mobile/mobile-push.mjs'
import { BROWSER_NOTIFY_TEXT } from '../../ui/lib/notice/browser-notify.mjs'
import { settingNeeds } from '../../ui/lib/settings/setting-needs.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { ATTRS_DESKTOP, ATTRS_ANDROID, ATTRS_WEB } from '../../ui/shells/platform-attrs.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { COLS, colOf, parsePlatform, parseList } from '../settings-list-check.mjs'
const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const PLATFORMS = [['desktop', capsDesktop, ATTRS_DESKTOP, COLS.desktop], ['android', capsAndroid, ATTRS_ANDROID, COLS.mobile], ['web', capsWeb, ATTRS_WEB, COLS.web]]
const SKINS = ['aero', 'modern', 'line']
const TOKENS = ['notify', 'browser-notify', 'prefs.vibrateNudge', 'prefs.vibrateMsg', 'prefs.push']
const pushOn = pushSettingView('granted', true)
const browserOn = Object.freeze({ checked: true, note: '' })
const VALUES = { toast: true, msg: false, nudge: true, file: false, vibrateNudge: true, vibrateMsg: false }

for (const [pname, caps, attrs] of PLATFORMS) {
  for (const skin of SKINS) {
    test(`AsnNotifyPanel 在 ${pname} × ${skin} 都能渲染，項目照 notifyItems 的順序、字與開關狀態都對`, () => {
      const items = notifyItems(caps)
      const m = mountComponent(AsnNotifyPanel, { items, values: VALUES, push: pushOn, browser: browserOn, layout: attrs.layout })
      try {
        m.document.documentElement.setAttribute('data-skin', skin)
        const switches = m.findAll('[role="switch"]')
        assert.deepEqual(m.findAll('.asn-row-label > span').map(l => l.textContent.trim()), items.map(i => i.label), '每一項一列，標題照 notifyItems 的順序')
        assert.equal(switches.length, items.length, '每一列一個開關')
        assert.equal(m.findAll('input[type="checkbox"]').length, 0, '不再用勾選框')
        items.forEach((it, i) => { const want = it.kind === 'toggle' ? VALUES[it.key] : it.kind === 'browser' ? browserOn.checked : pushOn.checked; assert.equal(switches[i].getAttribute('aria-checked'), String(want), it.label); assert.equal(switches[i].getAttribute('aria-label'), it.label) })
        if (items.length) assert.ok(m.find(attrs.layout === 'stack' ? '.is-stack' : '.is-split'), '版面類別跟著 layout')
      } finally { m.unmount() }
    })
  }
}

test('文字照搬家前：電腦四項、手機推播加兩個震動（字不變，推播排最前）；網頁三個提示音加瀏覽器通知（#4401）', () => {
  assert.deepEqual(notifyItems(capsDesktop).map(i => i.label), ['右下角通知', '通知聲音', '震動聲音', '收到檔案聲音'])
  assert.deepEqual(notifyItems(capsDesktop).map(i => i.label), NOTIFY_ITEMS.map(i => i.label))
  assert.deepEqual(notifyItems(capsAndroid).map(i => i.label), [PUSH_TEXT.label, '對方傳來「震動」時，手機跟著震動', '收到新訊息時輕輕震一下'])
  assert.deepEqual(notifyItems(capsWeb).map(i => i.label), ['通知聲音', '震動聲音', '收到檔案聲音', BROWSER_NOTIFY_TEXT.label])
  assert.deepEqual(notifyItems(capsWeb).map(i => i.token), ['notify', 'notify', 'notify', 'browser-notify'])
  assert.deepEqual(notifyItems(undefined), [])
})

test('split（電腦）與 stack（手機）同一套段落與列；推播的說明收進「？」，點開才出現', async () => {
  const d = mountComponent(AsnNotifyPanel, { items: notifyItems(capsDesktop), values: VALUES, layout: 'split' })
  try { assert.equal(d.findAll('[role="switch"].asn-notify-item').length, 4); assert.equal(d.findAll('.m-card').length, 0); assert.equal(d.findAll('.asn-sec').length, 1) } finally { d.unmount() }
  const s = mountComponent(AsnNotifyPanel, { items: notifyItems(capsAndroid), values: VALUES, push: pushSettingView('granted', true), layout: 'stack' })
  try {
    assert.equal(s.findAll('.asn-notify-card.is-stack .asn-sec').length, 1)
    assert.equal(s.findAll('[role="switch"]').length, 3)
    assert.equal(s.findAll('.asn-help').length, 1, '只有推播那一列有說明')
    assertNoEl(s, '.asn-note')
    await s.trigger(s.find('.asn-help'), 'click')
    assert.equal(s.find('.asn-note').textContent.trim(), PUSH_TEXT.note)
    assertNoEl(s, '.asn-status.k-fail')
    assert.equal(s.findAll('.chk').length, 0)
  } finally { s.unmount() }
})

test('手機推播開關三種狀態：可用（開著）、被拒（開著但提示去系統設定）、不可用（整組不顯示，只剩兩個震動）', () => {
  const mk = view => { const m = mountComponent(AsnNotifyPanel, { items: notifyItems(capsAndroid), values: VALUES, push: view, layout: 'stack' }); return m }
  const ok = mk(pushSettingView('granted', true))
  try { assert.equal(ok.findAll('[role="switch"]').length, 3); assert.equal(ok.findAll('[role="switch"]')[0].getAttribute('aria-checked'), 'true'); assertNoEl(ok, '.asn-status.k-fail') } finally { ok.unmount() }
  const denied = mk(pushSettingView('denied', true))
  try { assert.equal(denied.findAll('[role="switch"]').length, 3); assert.equal(denied.find('.asn-status.k-fail').textContent, PUSH_TEXT.denied); assert.equal(denied.find('.asn-status.k-fail').getAttribute('role'), 'status') } finally { denied.unmount() }
  const none = mk(pushSettingView('unavailable', true))
  try { assert.equal(none.findAll('[role="switch"]').length, 2); assertNoEl(none, '.m-fine'); assertNoEl(none, '.asn-status.k-fail') } finally { none.unmount() }
})

test('按開關送對的事件：toggle 帶 { key, on }（兩種版面一樣）、推播送 push(on)', async () => {
  for (const [caps, layout] of [[capsDesktop, 'split'], [capsAndroid, 'stack']]) {
    const items = notifyItems(caps)
    const m = mountComponent(AsnNotifyPanel, { items, values: VALUES, push: pushOn, layout })
    try {
      const switches = m.findAll('[role="switch"]')
      for (let i = 0; i < items.length; i++) await m.trigger(switches[i], 'click')
      const flipped = it => !(it.kind === 'toggle' ? VALUES[it.key] : pushOn.checked)
      const want = items.filter(it => it.kind === 'toggle').map(it => [{ key: it.key, on: flipped(it) }])
      assert.deepEqual(m.emitted('toggle'), want)
      if (caps === capsAndroid) assert.deepEqual(m.emitted('push'), [[flipped(items[0])]], '推播是第一項，送它切換後的值')
      else assert.equal(m.emitted('push').length, 0)
    } finally { m.unmount() }
  }
})

test('notifyItems 的每一項，在三張能力表下有沒有，跟 setting-needs 的 needs 一致（沒登記的項目不准出現）', () => {
  for (const [pname, caps] of PLATFORMS) {
    const got = new Set(notifyItems(caps).map(i => i.token))
    for (const t of TOKENS) {
      const needs = settingNeeds(t)
      assert.ok(needs.length > 0, `${t} 要有明確的能力需求`)
      assert.equal(got.has(t), needs.every(n => caps[n] === true), `${pname}：${t} 該有嗎（needs ${needs.join('、')}）`)
    }
    for (const t of got) assert.ok(TOKENS.includes(t), `${pname}：多出沒對照的項目 ${t}`)
  }
})

test('notifyItems 的每一項，在三張能力表下有沒有，跟設定值清單「提醒與聲音」那幾列的平台欄一致', () => {
  const rows = parseList(read('../../../docs/設定值清單.md'))
  for (const t of TOKENS) {
    const row = rows.find(r => r.tokens.includes(t))
    assert.ok(row, `清單裡找不到 ${t}`)
    for (const [pname, caps, , col] of PLATFORMS) {
      const p = parsePlatform(colOf(row, col))
      assert.ok(p.ok, `${t} ${pname} 欄看不懂`)
      assert.equal(notifyItems(caps).some(i => i.token === t), p.has, `${pname}：${t} 清單寫${p.has ? '有' : '無'}`)
    }
  }
})

test('「聲音」的設定項：通知聲音、震動聲音、收到檔案聲音跟右下角通知同一個標記（notify），整列看 notifySound；右下角那一項另看 desktopToast（#4401）', () => {
  assert.deepEqual(settingNeeds('notify'), ['notifySound'])
  assert.deepEqual(settingNeeds('browser-notify'), ['browserNotify'])
  const sounds = notifyItems(capsDesktop).filter(i => i.label.includes('聲音'))
  assert.equal(sounds.length, 3)
  assert.ok(sounds.every(i => i.token === 'notify'))
  for (const [pname, caps] of PLATFORMS) assert.deepEqual(Object.keys(caps), Object.keys(capsDesktop), `${pname} 的能力名稱要跟電腦那張完全一樣`)
  assert.ok(Object.keys(capsDesktop).length >= 25, `能力只剩 ${Object.keys(capsDesktop).length} 個`)
  assert.deepEqual(Object.keys(capsDesktop).filter(k => /sound|聲音/i.test(k)), ['notifySound'], '提示音只有一個獨立能力（母單 2.6）')
})

test('只關掉 desktopToast：右下角通知那一項消失、三個聲音留著；只關掉 notifySound：三個聲音消失、右下角通知留著；震動與推播都不受影響', () => {
  const on = { ...capsAndroid, desktopToast: true, notifySound: true }
  assert.deepEqual(notifyItems(on).filter(i => i.token === 'notify').map(i => i.label), NOTIFY_ITEMS.map(i => i.label), '兩個能力都開時四項都在')
  assert.equal(NOTIFY_ITEMS.length, 4)
  assert.equal(on.vibrate, true); assert.equal(on.push, true)
  const noToast = notifyItems({ ...on, desktopToast: false })
  assert.deepEqual(noToast.filter(i => i.token === 'notify').map(i => i.key), ['msg', 'nudge', 'file'])
  const noSound = notifyItems({ ...on, notifySound: false })
  assert.deepEqual(noSound.filter(i => i.token === 'notify').map(i => i.key), ['toast'])
  for (const left of [noToast, noSound]) assert.deepEqual(left.filter(i => i.token !== 'notify').map(i => i.token), ['prefs.push', 'prefs.vibrateNudge', 'prefs.vibrateMsg'], '震動與推播還在')
  assert.deepEqual(notifyItems({ ...on, desktopToast: false, notifySound: false }).filter(i => i.token === 'notify'), [])
  assert.deepEqual(notifyItems({ ...capsWeb, browserNotify: false }).map(i => i.token), ['notify', 'notify', 'notify'], '網頁關掉瀏覽器通知能力，那一列就不出現')
})

test('版面接線：電腦殼真的掛載，「提醒與聲音」畫成 split（is-split）', async () => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const m = mountComponent(SettingsPanel, { st: { notify: { toast: true, msg: true, nudge: true, file: true } }, catKey: 'notify' })
  try {
    assert.equal(m.findAll('[role="switch"].asn-notify-item.is-split').length, 4, '電腦的提醒四項都要帶 is-split')
    assertNoEl(m, '.is-stack')
    assert.equal(m.findAll('.m-check').length, 0)
  } finally { m.unmount() }
})
