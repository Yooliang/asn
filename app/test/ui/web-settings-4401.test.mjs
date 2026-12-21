import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { reloadOnly, updateItems, WEB_RELOAD_TEXT } from '../../ui/parts/update-panel.mjs'
import { UPDATE_RELOAD_SUMMARY, catSummary } from '../../ui/lib/settings/settings-cats.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../ui')
const read = rel => fs.readFileSync(path.join(ui, rel), 'utf8')

test('#4401 「更新」只寫重新整理就是最新版：只看能力表，沒有自己更新、也沒有商店更新的殼才寫', () => {
  assert.equal(reloadOnly(capsWeb), true)
  assert.equal(reloadOnly(capsDesktop), false)
  assert.equal(reloadOnly(capsAndroid), false)
  assert.equal(reloadOnly({ ...capsWeb, shellSelfUpdate: true }), false)
  assert.equal(reloadOnly({ ...capsWeb, storeUpdate: true }), false)
  assert.equal(reloadOnly(undefined), false, '沒拿到能力表不寫')
  assert.deepEqual(updateItems(capsWeb), [], '網頁仍然沒有自動檢查與立即檢查')
  assert.ok(WEB_RELOAD_TEXT.includes('重新整理'))
})

test('#4401 設定首頁「更新」那一列的摘要：網頁寫重新整理就是最新版，電腦照舊寫自動檢查，手機照舊用 Play 的字', () => {
  assert.equal(catSummary('update', { reloadOnly: true, autoCheck: true }), UPDATE_RELOAD_SUMMARY)
  assert.equal(catSummary('update', { reloadOnly: false, autoCheck: true }), '自動檢查：開')
  assert.equal(catSummary('update', { autoCheck: false }), '自動檢查：關')
  assert.equal(catSummary('update', { reloadOnly: true, updateText: 'Play 的字' }, { mobile: true }), 'Play 的字')
})

test('#4401 接線：設定頁把能力表算出的 reload 交給更新元件，設定首頁的摘要也帶同一個判斷', () => {
  const panel = read('lib/settings/settings-panel.mjs')
  assert.ok(panel.includes('updateReload = reloadOnly(caps)'))
  assert.ok(panel.includes(':reload="updateReload"'))
  assert.ok(read('pages/list/use-devices-voice.mjs').includes('reloadOnly: reloadOnly(caps)'))
})
