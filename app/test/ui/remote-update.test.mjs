// 遠端更新（名單上對自己帳號下別台設備按「更新」）：介面邏輯與接線、Rust 端命令與回報迴圈的守門。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { behindSiteLatest, mineFromStatus, remoteUpdateButton, remoteUpdateView } from '../../ui/lib/update/remote-update.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('mineFromStatus：有出現的節點＝本人帳號下；請求狀態只認 pending／taken／failed；格式不對丟掉', () => {
  const m = mineFromStatus({ nodes: [
    { id: 'H', update: null },
    { id: 'W', update: { state: 'pending', detail: null, at: 'x' } },
    { id: 'A', update: { state: 'failed', detail: '下載失敗' } },
    { id: 'B', update: { state: 'weird' } },
    { id: '', update: null }, null, { update: null },
  ] })
  assert.deepEqual(Object.keys(m).sort(), ['A', 'B', 'H', 'W'])
  assert.equal(m.H, null)
  assert.deepEqual(m.W, { state: 'pending', detail: '' })
  assert.deepEqual(m.A, { state: 'failed', detail: '下載失敗' })
  assert.equal(m.B, null)
  assert.deepEqual(mineFromStatus(null), {})
  assert.deepEqual(mineFromStatus({ nodes: 'x' }), {})
})

test('remoteUpdateView：要「有新版」且在本人帳號下才有鈕；別人帳號的設備、沒登入都沒有', () => {
  const mine = { W: null }
  assert.equal(remoteUpdateView(mine, 'W', true).label, '更新')
  assert.equal(remoteUpdateView(mine, 'W', false), null, '沒有新版不顯示')
  assert.equal(remoteUpdateView(mine, 'X', true), null, '不在本人帳號下（別人的設備）不顯示')
  assert.equal(remoteUpdateView({}, 'W', true), null, '沒登入（清單空）不顯示')
  assert.equal(remoteUpdateView(null, 'W', true), null)
  assert.equal(remoteUpdateView(Object.create({ W: null }), 'W', true), null, '原型上的鍵不算')
})

test('remoteUpdateView：進度文字（已送出→更新中→失敗可重試），忙碌中不可再按', () => {
  const v = u => remoteUpdateView({ W: u }, 'W', true)
  assert.deepEqual([v({ state: 'pending' }).label, v({ state: 'pending' }).busy], ['已送出更新要求', true])
  assert.deepEqual([v({ state: 'taken' }).label, v({ state: 'taken' }).busy], ['更新中…', true])
  const f = v({ state: 'failed', detail: '下載或驗簽失敗' })
  assert.deepEqual([f.label, f.busy, f.title], ['更新失敗，重試', false, '下載或驗簽失敗'])
  assert.equal(remoteUpdateView({ W: null }, 'W', true, '電腦上的 ASN 目前沒有開著').title, '電腦上的 ASN 目前沒有開著')
  for (const s of ['更新', '已送出更新要求', '更新中…', '更新失敗，重試']) assert.doesNotMatch(s, /[A-Za-z]/, '介面文字純中文')
})

test('接線：「更新」鈕在「有新版」旁、點擊不展開分組、只呼叫 Rust 命令（不碰金鑰與憑證）', () => {
  const html = read('ui/pages/list/list.html')
  const i = html.indexOf('class="asn-new"')
  assert.ok(i > 0 && html.indexOf('asn-upd', i) > i)
  const js = jsSource('ui/pages/list/list.js')
  assert.match(js, /updateApi\.remoteRequest\(node\)/)
  assert.match(js, /updateApi\.remoteStatus\(\)/)
  assert.match(js, /if \(!info\.shot\) \{\s*void refreshRemoteUpd\(\)/, '--shot 模式不輪詢')
  assert.doesNotMatch(js + html, /access_token|Bearer|x-relay-key/i)
})

test('Rust 端：命令登錄、回報迴圈取走旗標後走內建更新器、結果回報；不經 AI', () => {
  const lib = srcModule('lib.rs')
  assert.match(lib, /account::update_remote_request, account::update_remote_status/)
  assert.match(lib, /r4\.take_update_request\(\)/)
  assert.match(lib, /updater::run_remote\(&h\)/)
  assert.match(lib, /report_update_result\(true, "已是最新版"\)/)
  const up = read('src-tauri/src/shell/updater.rs')
  const fn = up.slice(up.indexOf('pub async fn run_remote'), up.indexOf('async fn run_install'))
  assert.match(fn, /busy\.load/, '正在更新中不重複啟動')
  assert.match(fn, /update_check\(/)
  // 同一條路：檢查→下載→驗簽→安裝。本機的 update_install 與遠端都經 install_from（帶觸發來源記 ui.log），再進 run_install
  assert.match(fn, /install_from\([^;]*Trigger::Remote\)/, '遠端走 install_from（觸發來源：遠端）')
  const inst = up.slice(up.indexOf('async fn install_from'), up.indexOf('/// 遠端更新'))
  assert.match(inst, /run_install\(&app, &update\)/, 'install_from 內含下載→驗簽→安裝')
})

test('#3492 名單的「有新版」與「更新」鈕：官網最新版沒發 Linux 時 Linux 的設備一律不算落後，有發才照官網比；平台不明照官網', () => {
  const late = { entries: [{ version: '0.3.19', platforms: ['官網', 'Play'] }, { version: '0.3.18', platforms: ['官網', 'Linux', 'Play'] }] }
  const onTime = { entries: [{ version: '0.3.19', platforms: ['官網', 'Linux', 'Play'] }, { version: '0.3.18', platforms: ['官網', 'Linux', 'Play'] }] }
  assert.equal(behindSiteLatest('0.3.18', late, 'linux'), false)
  assert.equal(behindSiteLatest('0.3.17', late, 'linux'), false, '無視窗版只抓得到 latest.json 那一版，0.3.18 抓不到，按了只會回「已是最新版」')
  assert.equal(behindSiteLatest('0.3.18', late, 'windows'), true)
  assert.equal(behindSiteLatest('0.3.18', late), true, '舊版設備沒回報平台：照原本的官網比')
  assert.equal(behindSiteLatest('0.3.17', onTime, 'linux'), true)
  assert.equal(behindSiteLatest('0.3.19', onTime, 'linux'), false)
  const btn = (version, releases, platform) => remoteUpdateButton({ mine: { L: null }, node: 'L', version, releases, platform })
  assert.equal(btn('0.3.18', late, 'linux'), null)
  assert.equal(btn('0.3.17', late, 'linux'), null)
  assert.equal(btn('0.3.18', late, 'windows').label, '更新')
  assert.equal(btn('0.3.17', onTime, 'linux').label, '更新')
})
