import test from 'node:test'
import assert from 'node:assert/strict'
import { LOGIN_LOST_TEXT } from '../../ui/lib/account/account-roster.mjs'
import { ENTRY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { reloginrowProbeSource } from '../smoke/probes/reloginrow.mjs'
import { dreloginProbeSource } from '../smoke/probes/drelogin.mjs'

test('_2863_探測找重新登入鈕用的字_跟畫面上的字一致', () => {
  assert.equal(LOGIN_LOST_TEXT.authButton, ENTRY_TEXT.rowButton)
  const row = reloginrowProbeSource()
  assert.ok(row.includes(`const word = '${LOGIN_LOST_TEXT.button}';`), '帳號卡探測：電腦要「' + LOGIN_LOST_TEXT.button + '」')
  const desk = dreloginProbeSource('remote')
  assert.ok(desk.includes(`trim() !== '${LOGIN_LOST_TEXT.button}'`), '電腦版沒有改字，仍是「' + LOGIN_LOST_TEXT.button + '」')
})
