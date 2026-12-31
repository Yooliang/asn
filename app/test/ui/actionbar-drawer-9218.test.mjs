import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { TakeoverDialog } from '../../ui/lib/partner/takeover.mjs'

const PID = 'p_0123456789abcdef0123'
const read = p => readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8')
const drawer = m => m.document.body.querySelector('.m-ops.sheet > .m-ops-panel')
const popup = m => m.document.body.querySelector('.dlg-back > .dlg')
const settle = async m => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
const api = run => ({
  claudeTakeoverQuery: async () => ({ external: true, ok: true, reason: '', pid: 220, sessionId: 'sid-220' }),
  claudeTakeoverRun: run ?? (async () => ({ ok: true })),
})

test('#9218 接手框：窄版是抽屜、電腦是跳出框，標題各只有一個，點外面收得掉', async () => {
  for (const layout of ['stack', 'split', undefined]) {
    const m = mountComponent(TakeoverDialog, { api: api(), partnerId: PID, name: '小牧', ...(layout ? { layout } : {}) })
    const at = layout ?? '沒給'
    try {
      await settle(m)
      const stack = layout === 'stack', box = stack ? drawer(m) : popup(m)
      assert.ok(box, `${at}：框的樣子不對`)
      assertNoEl(m.document.body, stack ? '.dlg-back' : '.m-ops', at)
      assert.deepEqual([...box.querySelectorAll('h2, h3')].map(e => e.textContent), ['接手「小牧」'], at)
      assert.match(box.textContent, /會關掉原本的 Claude 視窗/, at)
      await m.trigger(m.document.body.querySelector(stack ? '.m-ops.sheet' : '.dlg-back'), stack ? 'click' : 'mousedown')
      assert.equal(m.emitted('close').length, 1, `${at}：點外面收得掉`)
    } finally { m.unmount() }
  }
})

test('#9218 接手進行中：抽屜點外面收不掉，完成後才收', async () => {
  let release
  const m = mountComponent(TakeoverDialog, { api: api(() => new Promise(done => { release = done })), partnerId: PID, name: '小牧', layout: 'stack' })
  try {
    await settle(m)
    await m.trigger([...drawer(m).querySelectorAll('button')].find(b => b.textContent.trim() === '關掉並接手'), 'click')
    await settle(m)
    assert.match(drawer(m).textContent, /正在接手/)
    await m.trigger(m.document.body.querySelector('.m-ops.sheet'), 'click')
    assert.deepEqual(m.emitted('close'), [], '進行中點外面不收')
    release({ ok: true })
    await settle(m)
    assert.match(drawer(m).textContent, /已接手/)
    await m.trigger(m.document.body.querySelector('.m-ops.sheet'), 'click')
    assert.equal(m.emitted('close').length, 1)
  } finally { m.unmount() }
})

test('#9218 接線：對話標頭三個框照窄版判定、設定頁兩個框照 panelLayout 給版面', () => {
  const bar = read('lib/chat/actionbar.mjs')
  for (const tag of ['takeover-dialog', 'partner-op-dialog', 'asn-model-picker']) {
    const found = bar.split('\n').filter(l => l.includes(`<${tag} `))
    assert.equal(found.length, 1, tag)
    assert.ok(found[0].includes(':layout="layout"'), `${tag} 要照標頭收到的版面`)
  }
  assert.match(read('lib/chat/chatpane/template.mjs'), /<action-bar [^>]*:layout="dialogLayout"/)
  const html = read('pages/list/list.html')
  assert.match(html, /:dialog-layout="paneOnly !== '' \? 'stack' : 'split'"/, '窄版判定跟名單頁其他框同一份 paneOnly，不是裝置判定')
  assert.match(html, /<action-bar v-if="termPaneFriend" :layout="paneOnly !== '' \? 'stack' : 'split'"/)
  assert.match(read('lib/liff/liff-app.mjs'), /dialog-layout="stack"/)
  const settings = read('lib/settings/settings-panel.mjs')
  assert.match(settings, /<asn-dialog v-if="st\.taskMgr\.confirm" :layout="panelLayout" show-title :busy="st\.taskMgr\.confirm\.busy"/)
  assert.match(settings, /<takeover-dialog v-if="st\.taskMgr && st\.taskMgr\.takeover"[^>]*:layout="panelLayout"/)
  const list = read('pages/list/list.js')
  assert.match(list, /bindTaskMgrBack\(\{ taskMgr,/, '名單頁要把工作管理兩個抽屜的返回登記接上')
  const taskMgrBack = read('pages/list/narrow-claim-back.mjs')
  assert.match(taskMgrBack, /bindNarrowBoxBack\('takeover'/, '接手抽屜的系統返回鍵要接 bindSheetBack')
  assert.match(taskMgrBack, /bindNarrowBoxBack\('tm-confirm'/, '工作管理確認抽屜的系統返回鍵要接 bindSheetBack')
  assert.equal(html.split(':takeover-hold="takeoverHold"').length - 1, 3, '設定頁、對話區、終端標頭三入口都要傳接手返回登記')
  assert.match(bar, /watch\(\(\) => takeoverDlg\.open, on => \{ if \(on\) takeoverHeld = props\.takeoverHold/, '對話標頭開的接手框也要登記返回記錄')
  assert.match(bar, /if \(takeoverDlg\.busy\) return false/, '接手進行中返回鍵不收')
  assert.match(bar, /@busy="takeoverDlg\.busy = \$event"/)
  assert.match(bar, /onBeforeUnmount\(\(\) => takeoverHeld\?\.\(\)\)/, '標頭卸載要釋放返回記錄')
  assert.match(settings, /watch\(\(\) => Boolean\(props\.st\.taskMgr\?\.takeover\), on => \{ if \(on\) takeoverHeld = props\.takeoverHold/, '設定頁開的接手框也要登記返回記錄')
  assert.match(settings, /if \(takeoverBusy\) return false/, '設定頁接手進行中返回鍵不收')
  assert.match(settings, /@busy="setTakeoverBusy"/)
  assert.match(settings, /onBeforeUnmount\(\(\) => takeoverHeld\?\.\(\)\)/, '設定面板卸載要釋放返回記錄')
})

test('#9218 接手進行中會往外講忙碌，返回鍵那邊才知道不能收', async () => {
  let release
  const m = mountComponent(TakeoverDialog, { api: api(() => new Promise(done => { release = done })), partnerId: PID, name: '小牧', layout: 'stack' })
  try {
    await settle(m)
    await m.trigger([...drawer(m).querySelectorAll('button')].find(b => b.textContent.trim() === '關掉並接手'), 'click')
    await settle(m)
    assert.deepEqual(m.emitted('busy'), [[true]])
    release({ ok: true })
    await settle(m)
    assert.deepEqual(m.emitted('busy'), [[true], [false]])
  } finally { m.unmount() }
})
