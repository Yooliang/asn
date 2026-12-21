import test from 'node:test'
import assert from 'node:assert/strict'
import * as Vue from 'vue'
import { renderToString } from 'vue/server-renderer'
import { AsnReloginDrawer } from '../../ui/parts/relogin-drawer.mjs'
import { DRAWER_TEXT } from '../../ui/lib/account/relogin-drawer.mjs'
import { KEY_TEXT, NEED_PAIR_TEXT } from '../../ui/lib/account/auth-words.mjs'

test('抽屜元件：配對、核對、配對碼三種畫面與進度格', async () => {
  globalThis.Vue = Vue
  const draw = async state => {
    const ctx = {}
    const html = await renderToString(Vue.createSSRApp({ render: () => Vue.h(AsnReloginDrawer, { flow: { state, press: () => {}, choose: () => {}, openLink: () => {}, paste: () => {} } }) }), ctx)
    return html + (ctx.teleports?.body ?? '')
  }
  const base = { active: true, node: 'H', label: '工作機', account: '', step: 'pair', req: null, left: 0, code: '', error: '', openErr: '', note: '', reason: '', needsPair: true, options: ['aaaa bbbb cccc dddd'], picking: false, pairCode: '', pairError: '' }
  const pair = await draw(base)
  for (const t of [DRAWER_TEXT.pairTitle('工作機'), DRAWER_TEXT.pairNote]) assert.ok(pair.includes(t), t)
  assert.equal((pair.match(/<i class/g) ?? []).length, 7)
  const re = await draw({ ...base, note: NEED_PAIR_TEXT })
  for (const t of [DRAWER_TEXT.rePairTitle, DRAWER_TEXT.rePairNote, NEED_PAIR_TEXT]) assert.ok(re.includes(t), t)
  const verify = await draw({ ...base, step: 'verify' })
  for (const t of [DRAWER_TEXT.verifyTitle('工作機'), DRAWER_TEXT.verifyNote, 'aaaa bbbb cccc dddd', KEY_TEXT.none]) assert.ok(verify.includes(t), t)
  const code = await draw({ ...base, step: 'pairCode' })
  for (const t of [DRAWER_TEXT.pairCodeTitle, DRAWER_TEXT.pairCodeNote]) assert.ok(code.includes(t), t)
  const four = await draw({ ...base, step: 'prepare', needsPair: false })
  assert.equal((four.match(/<i class/g) ?? []).length, 4)
})
