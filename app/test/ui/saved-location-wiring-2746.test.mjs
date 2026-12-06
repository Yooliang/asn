// #2746 存檔位置表：前端與 Rust 指令的接線守門（指令登記在哪一邊、簽章只收附件編號）。
// 前端行為在 save-reveal-in-att-actions.test.mjs、saved-state-2746.test.mjs；指令名與參數形狀在 invoke-exit.test.mjs。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { srcModule } from '../helpers/rs-module.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const lib = srcModule('lib.rs')
// 電腦版的指令清單在前、手機的在後（手機的區塊以 cfg(not(desktop)) 開頭，和 android.test.mjs 用同一個切法）
const mi = lib.search(/#\[cfg\(not\(desktop\)\)\]\n\s*let builder = builder\.invoke_handler/)
const desk = lib.slice(lib.indexOf('generate_handler!['), mi)
const mobile = lib.slice(mi)

test('#2746 存檔位置的指令：電腦與手機都有查詢，只有手機有「記位置」（外殼匯出之後才記），只有電腦有 reveal', () => {
  assert.ok(mi > 0, '找得到手機的 invoke_handler 區塊')
  assert.match(desk, /relay_attachment_saved_state/, '電腦要有 relay_attachment_saved_state')
  assert.match(desk, /relay_attachment_reveal/, '電腦要有 relay_attachment_reveal')
  assert.doesNotMatch(desk, /relay_attachment_saved_record/, '記位置只有手機要；電腦的位置在存檔當下由 Rust 自己記')
  assert.match(mobile, /relay_attachment_saved_state/, '手機也查（有記錄一律 here）')
  assert.match(mobile, /relay_attachment_saved_record/, '手機在外殼匯出成功之後記下給人看的位置')
  assert.doesNotMatch(mobile, /relay_attachment_reveal/, '手機的開啟資料夾走外殼的 openDownloads，沒有 relay_attachment_reveal')
})

test('#2746 第二版：開啟檔案 relay_attachment_open 只登記在電腦的指令清單；手機沒有，手機的 photoApi 也沒有 open', () => {
  assert.match(desk, /relay_attachment_open\b/, '電腦要有 relay_attachment_open')
  assert.doesNotMatch(mobile, /relay_attachment_open\b/, '手機不登記開啟檔案（手機沒有「檔案還在不在」的資訊，也不開檔案）')
  const boot = jsSource('ui/pages/m/boot.mjs')
  const phoneApi = boot.slice(boot.indexOf('export const photoApi = {'), boot.indexOf('}', boot.indexOf('export const photoApi = {')))
  assert.ok(phoneApi.length > 60, '找得到手機的 photoApi')
  assert.doesNotMatch(phoneApi, /^\s*open\s*[:(]/m, '手機的 photoApi 沒有 open：畫面靠「沒有 photoApi.open」自然區分電腦與手機')
  const api = jsSource('ui/lib/core/tauri.mjs')
  const mobileApi = api.slice(api.indexOf('export const makeMobilePhotoApi'), api.indexOf('export const mobilePhotoApi'))
  assert.ok(mobileApi.includes('relay_attachment_saved_state') && !mobileApi.includes('relay_attachment_open'), '手機出口沒有開啟檔案')
})

test('#2746 第二版：relay_attachment_open 的簽章只收附件編號（路徑由 Rust 查存檔位置表）', () => {
  const sig = /fn relay_attachment_open\(([^)]*)\)/.exec(lib)   // lib 已含 lib/ 資料夾裡的子模組（relay_ui_cmds.rs）
  assert.ok(sig, '找得到 relay_attachment_open 的簽章')
  assert.match(sig[1], /\bid: String\b/)
  assert.ok(!/\bpath\b|\bname\b|SaveDir|dir_state/.test(sig[1]), `簽章裡不能有路徑或檔名：${sig[1]}`)
})

test('#2746 reveal 的簽章只收附件編號：沒有路徑、也不再靠「最近存的資料夾」（SaveDir 只剩另存對話框的預設資料夾）', () => {
  const sig = /fn relay_attachment_reveal\(([^)]*)\)/.exec(lib)
  assert.ok(sig, '找得到 relay_attachment_reveal 的簽章')
  assert.match(sig[1], /\bid: String\b/)
  assert.ok(!/\bpath\b|SaveDir|dir_state/.test(sig[1]), `簽章裡不能有路徑或最近存的資料夾：${sig[1]}`)
})
