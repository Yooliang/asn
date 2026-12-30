import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { catSummary } from '../../ui/lib/settings/settings-cats.mjs'
import { WEB_LOCK_TEXT } from '../../ui/lib/settings/web-lock.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = rel => fs.readFileSync(path.join(ui, rel), 'utf8')

test('#4401 設定首頁「通知設定」那一列的摘要：網頁寫點進去看到的那句，電腦與手機照舊', () => {
  assert.equal(catSummary('notices', {}, { noticesLocked: true }), WEB_LOCK_TEXT.notice)
  assert.equal(catSummary('notices', {}, { noticesLocked: false }), '系統通知要不要跳鎖屏')
  assert.equal(catSummary('notices'), '系統通知要不要跳鎖屏', '沒帶判斷時照舊')
  assert.equal(catSummary('notices', {}, { mobile: true }), '系統通知要不要跳鎖屏', '手機照舊')
})

test('#4401 接線：設定首頁摘要與通知設定頁的 locked 用同一個網頁判斷', () => {
  assert.ok(read('pages/list/use-devices-voice.mjs').includes('}, { narrow: isNarrow({ mode: ui.mode, width: win.width }), mobile: isPhone, caps, noticesLocked: isWeb })'))
  assert.ok(read('lib/settings/settings-panel.mjs').includes(`<notice-prefs-panel v-if="cat === 'notices'" :layout="panelLayout" :locked="webLock"></notice-prefs-panel>`))
  assert.ok(read('lib/settings/settings-panel.mjs').includes('webLock: { type: Boolean, default: isWeb }'))
})
