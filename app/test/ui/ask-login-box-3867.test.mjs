import test from 'node:test'
import assert from 'node:assert/strict'
import { STUCK_SCREENS } from '../../ui/lib/launch/stuck-screens.mjs'
import { flush, remoteRow, start, theirs } from '../helpers/desk-ask-rig.mjs'

const loginText = STUCK_SCREENS.find(s => s.code === 'login').label
const idle = { ...theirs, psm: '' }
const stuck = { ...theirs, psm: loginText }
const loginRow = () => remoteRow({ ask_kind: 'login', prompt_text: '需要登入', options: [{ n: 1, label: '登入' }] })

test('#3867 別台名單上的夥伴停在登入：名單一變就問後台，對話裡出只有「登入」的框', async t => {
  const a = start(t, { friend: idle })
  a.world.requests = [loginRow()]
  await flush()
  assert.equal(a.seen.listed, 0, '沒停著就不問')
  await a.show(stuck)
  assert.equal(a.seen.listed, 1, '名單一變成需要登入就問')
  assert.equal(a.ask.askBox.value?.mode, 'choose')
})

test('#3867 停在登入但那台沒有送請求上來：不出框', async t => {
  const a = start(t, { friend: idle })
  a.world.requests = []
  await a.show(stuck)
  assert.equal(a.seen.listed, 1)
  assert.equal(a.ask.askBox.value, null)
})
