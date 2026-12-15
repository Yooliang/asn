import test from 'node:test'
import assert from 'node:assert/strict'
import { LOGIN_LOST_TEXT } from '../../ui/lib/account/account-roster.mjs'
import { ENTRY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { reloginrowProbeSource } from '../smoke/probes/reloginrow.mjs'
import { dreloginProbeSource } from '../smoke/probes/drelogin.mjs'

test('_2863_手機探測找授權鈕用的字_跟畫面上的字一致', () => {
  assert.equal(LOGIN_LOST_TEXT.authButton, ENTRY_TEXT.rowButton)
  const row = reloginrowProbeSource({ reloginrow: 'mobile' })
  assert.ok(row.includes(`mobile ? '${LOGIN_LOST_TEXT.authButton}' : '${LOGIN_LOST_TEXT.button}'`), '共用探測：手機要「重新授權」、電腦要「重新登入」')
  const desk = dreloginProbeSource('remote')
  assert.ok(desk.includes(`trim() !== '${LOGIN_LOST_TEXT.button}'`), '電腦版沒有改字，仍是「' + LOGIN_LOST_TEXT.button + '」')
})
