import test from 'node:test'
import assert from 'node:assert/strict'
import { answerOf, fakeJwt } from '../../../site_webapp/measure-hour.mjs'
import { createResume } from '../../ui/lib/web/web-resume.mjs'
import { accountOfToken, emailOfToken } from '../../ui/lib/web/web-session.mjs'

test('#8823 量測工具的假後台：補漏回應過得了網頁版自己的格式檢查，跑一輪就停', async () => {
  const calls = []
  const backend = { call: async (action, opts) => { calls.push(action); return answerOf(action, opts?.body) } }
  const saved = []
  const resume = createResume({ backend, store: { load: () => null, save: r => saved.push(r), raise: r => saved.push(r) }, deliver: () => {} })
  await resume(() => true)
  assert.deepEqual(calls, ['room_list', 'resume'])
  assert.deepEqual(saved.at(-1), {})
})

test('#8823 量測工具的假登入憑證：網頁版讀得出帳號與信箱，有效期超過快轉的一小時', () => {
  const now = Date.UTC(2026, 11, 29)
  const token = fakeJwt(now)
  assert.equal(accountOfToken(token), '11111111-1111-4111-8111-111111111111')
  assert.equal(emailOfToken(token), 'measure@example.com')
  const exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp * 1000
  assert.ok(exp - now > 60 * 60_000)
})

test('#8823 量測工具的假後台：多久沒用要鎖住回真的格式（帶分鐘數），網頁版才會一小時只問一次', () => {
  assert.equal(answerOf('account_settings').web_idle_minutes, 240)
  assert.deepEqual(answerOf('/rest/v1/asn_site_releases'), [])
  assert.deepEqual(answerOf('沒有這個動作'), {})
})
