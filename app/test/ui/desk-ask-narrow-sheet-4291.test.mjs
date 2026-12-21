import test from 'node:test'
import assert from 'node:assert/strict'
import { flush, start } from '../helpers/desk-ask-rig.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { scopeToBody } from '../helpers/sheet-pull.mjs'
import { LOCAL_ASK_MS } from '../../ui/lib/notice/desk-ask.mjs'
import { ARM_MS } from '../../ui/lib/notice/perm-ask.mjs'
import { createAskSheets } from '../../ui/lib/notice/ask-sheets.mjs'
import { AsnSecretSheet } from '../../ui/parts/secret-sheet.mjs'
import { AsnTermReqSheet } from '../../ui/parts/term-req-sheet.mjs'
import { pageScreen } from '../../ui/shells/page-screen.mjs'

const HASH = 'a'.repeat(64)
const secretRow = () => ({ id: 'req-1', node_name: '工作機', program: 'git', purpose: 'push', fingerprint: 'ab12-cd34', seconds_left: 90 })
const termRow = () => ({ id: '11111111-2222-3333-4444-555555555555', node: 'N1', kind: 'send', term_id: '4', folder_label: 'proj', preview: '請只回覆 OK', enter: true, options: null, body_hash: HASH, expires_at: new Date(Date.now() + 90_000).toISOString() })

function narrowSheets({ secrets = [], terms = [] }) {
  const V = globalThis.Vue
  const nav = V.reactive({ sheet: '' })
  const asks = V.reactive(createAskSheets({
    reactive: V.reactive,
    askApi: { secretPending: async () => ({ requests: secrets }), termReqList: async () => ({ requests: terms }) },
    signedIn: () => true, visible: () => true, deviceName: node => (node === 'N1' ? '工作機' : ''), openPage: async () => '',
    sheetOpen: () => nav.sheet !== '', openSheet: record => { nav.sheet = record; return true },
    setIntervalFn: () => 0, clearIntervalFn: () => {},
  }))
  return { asks, nav }
}

for (const [label, Sheet, rows, check, later] of [
  ['密碼抽屜', AsnSecretSheet, { secrets: [secretRow()] }, a => a.checkSecrets(), a => a.laterSecret()],
  ['終端要求抽屜', AsnTermReqSheet, { terms: [termRow()] }, a => a.checkTermReqs(), a => a.laterTermReq()],
]) {
  test(`#4291 第 23 項 窄版${label}開著時選項框先不放，收掉才放`, async t => {
    const a = start(t, { covered: pageScreen.covered })
    const { asks, nav } = narrowSheets(rows)
    await check(asks)
    await flush()
    const sheet = scopeToBody(mountComponent(Sheet, { flow: asks }))
    t.after(() => sheet.unmount())
    await flush()
    assert.ok(sheet.find('.m-ops > section.m-ops-panel'), `${label}真的畫出來`)
    assert.equal(pageScreen.covered(), true, `${label}算蓋著畫面`)
    await a.tick(LOCAL_ASK_MS)
    await a.tick(ARM_MS)
    assert.equal(a.ask.askBody.value, null, `${label}開著時不放選項框`)
    later(asks)
    nav.sheet = ''
    await flush()
    await sheet.Vue.nextTick()
    assertNoEl(sheet, '.m-ops', `${label}收掉了`)
    assert.equal(pageScreen.covered(), false)
    await a.tick(LOCAL_ASK_MS)
    assert.ok(a.ask.askBody.value, `${label}收掉之後選項框出來`)
  })
}
