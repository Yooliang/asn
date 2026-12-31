// 沒登入時說清楚（todo-next-188）：登入畫面講收發信照常、名單上方提醒一次、主動登出時本人選要不要一併停止
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { LOGOUT_CANCEL_LABEL, LOGOUT_DONE_TEXT, LOGOUT_PHONE_NOTE, RELOGIN_BAR_ACTION, RELOGIN_BAR_DISMISS, RELOGIN_BAR_HINT, RELOGIN_BAR_TEXT, STILL_RUNNING_NOTE, showReloginBar } from '../../ui/lib/account/login.mjs'
import { t } from '../../ui/lib/i18n/t.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const TEXTS = { STILL_RUNNING_NOTE, RELOGIN_BAR_TEXT, RELOGIN_BAR_HINT, RELOGIN_BAR_ACTION, RELOGIN_BAR_DISMISS, LOGOUT_PHONE_NOTE, LOGOUT_CANCEL_LABEL, LOGOUT_DONE_TEXT }

test('文字：說發生什麼、怎麼辦；沒有內部名稱', () => {
  for (const [k, s] of Object.entries(TEXTS)) assert.doesNotMatch(s, /bridge|agent|token|refresh|auth|api|node|bin|https?:|[A-Za-z]{4,}/i, `${k}：${s}`)
  assert.match(STILL_RUNNING_NOTE, /還在收發信/)
  assert.match(STILL_RUNNING_NOTE, /登入後/)
  assert.match(RELOGIN_BAR_TEXT, /收發信照常/)
  assert.ok([...RELOGIN_BAR_TEXT].length <= 20, '提醒條只有一行，名單視窗很窄，字不能太長')
  assert.match(RELOGIN_BAR_HINT, /切換帳號暫停/)
  assert.doesNotMatch(RELOGIN_BAR_HINT, /回報/)
  assert.match(t('logout.keep_note'), /照常收發信/)
  assert.match(t('logout.close_note'), /信會留著/)
  assert.match(t('logout.close_note'), /下次登入，會接回同一段對話/)
})

test('提醒條：這台有金鑰、沒登入、還沒按「知道了」才出現；取不到狀態不吵人', () => {
  assert.equal(showReloginBar(true, false, false), true)
  assert.equal(showReloginBar(true, false, true), false, '按了「知道了」就先不顯示')
  assert.equal(showReloginBar(true, true, false), false, '已登入')
  assert.equal(showReloginBar(true, null, false), false, '取不到狀態不顯示')
  assert.equal(showReloginBar(false, false, false), false, '新電腦直接走登入畫面，不用提醒條')
  assert.equal(showReloginBar(undefined, false, false), false)
})

test('接線守門：登入畫面只在這台有金鑰時講收發信照常；提醒條與按鈕接上；登出預設不停收發', () => {
  const html = read('ui/pages/login/login.html'), js = read('ui/pages/login/login.js')
  const list = read('ui/pages/list/list.html'), lj = jsSource('ui/pages/list/list.js')
  assert.match(lj, /createReloginWatch\(\{ status: \(\) => authApi\.status\(\), hasNode: \(\) => info\.has_node === true/)
  assert.match(lj, /setInterval\(\(\) => void reloginWatch\.refresh\(\), 60_000\)/)
  assert.match(read('ui/lib/account/relogin-bar.mjs'), /if \(nowIn && !troubled\) dismissed = false/, '登入後又掉才會再提醒')
  assert.match(read('ui/lib/core/tauri.mjs'), /logout: \(closePartners = false\) => \{ shownPhotos\.clear\(\); return invoke\('auth_logout', \{ closePartners: closePartners === true \}\) \}/)
})
