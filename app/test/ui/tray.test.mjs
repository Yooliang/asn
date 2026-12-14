// 關閉視窗時縮到系統匣／結束程式、系統匣未讀數、登入自動啟動：前端純邏輯，以及設定頁與 Rust 端的接線守門。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { CLOSE_CHOICES, CLOSE_LABEL, normalizeClose, totalUnread } from '../../ui/lib/settings/prefs.mjs'
import { srcModule } from '../helpers/rs-module.mjs'; import { jsSource } from '../helpers/js-module.mjs'

const read = f => fs.readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')

test('關閉視窗時：預設縮到系統匣；沒這欄位的舊存檔與壞值都縮到系統匣，只有 quit 才結束', () => {
  assert.deepEqual(CLOSE_CHOICES, ['tray', 'quit'])
  assert.ok(CLOSE_CHOICES.every(c => CLOSE_LABEL[c]))
  assert.equal(normalizeClose(JSON.parse('{"sound":true}').closeTo), 'tray')
  for (const v of [null, '', 'Quit', true, 1, 'exit']) assert.equal(normalizeClose(v), 'tray', String(v))
  assert.equal(normalizeClose('quit'), 'quit')
  assert.equal(normalizeClose('tray'), 'tray')
})

test('系統匣未讀數：只加正整數', () => {
  assert.equal(totalUnread([]), 0)
  assert.equal(totalUnread(undefined), 0)
  assert.equal(totalUnread([{ unread: 2 }, { unread: 0 }, { unread: 3 }, {}]), 5)
  assert.equal(totalUnread([{ unread: -1 }, { unread: 1.5 }, { unread: '4' }, null]), 0)
})

test('接線：設定頁有兩個控制項，存檔欄位 closeTo，Rust 端註冊了對應指令', () => {
  const js = jsSource('ui/pages/list/list.js'), html = read('ui/lib/settings/settings-panel.mjs'), lib = srcModule('lib.rs'), tray = read('src-tauri/src/shell/tray.rs')
  assert.match(js, /closeTo: closeTo\.value/, '關閉行為存進 asn-me.json')
  for (const cmd of ['set_close_to_tray', 'set_tray_unread', 'autostart_get', 'autostart_set', 'autostart_supported', 'tray_available']) {
    assert.ok((js + read('ui/lib/core/tauri.mjs')).includes(`'${cmd}'`), `前端呼叫 ${cmd}`)
    assert.ok(lib.includes(`tray::${cmd}`), `Rust 註冊 ${cmd}`)
    assert.ok(tray.includes(`pub fn ${cmd}`), `Rust 實作 ${cmd}`)
  }
  assert.match(lib, /prevent_close\(\)/, '縮到系統匣時攔下關閉')
})

test('守門：開發版（target 資料夾底下的執行檔）不能寫開機啟動，設定頁顯示原因並反灰', () => {
  const tray = read('src-tauri/src/shell/tray.rs'), js = jsSource('ui/pages/list/list.js'), panel = read('ui/lib/settings/settings-panel.mjs'), lib = srcModule('lib.rs')
  const fn = tray.slice(tray.indexOf('pub fn autostart_set'), tray.indexOf('/// 開發版（cargo'))
  assert.ok(fn.includes('autostart_check(on, &exe)?;') && fn.indexOf('autostart_check') < fn.indexOf('sys::set'), '寫入前先檢查')
  assert.ok(lib.includes('tray::autostart_blocked'))
  assert.ok(read('ui/lib/core/tauri.mjs').includes("invoke('autostart_blocked')") && js.includes('autostartApi.blocked()') && js.includes('blocked: autostart.blocked'))
})

// 同時裝兩份正式版時，開機啟動項指向另一份還在的 ASN（#3191，領隊拍板）：設定頁在開關旁多提示一句，
// 不反灰、不擋——打勾照舊接手（寫成這一份，蓋掉另一份的）。判斷本身（autostart_other_copy_note、entry_mine 與 asn.desktop 的讀寫）
// 的單元測試在 tray.rs（含「另一份在就提示、打勾照樣接手」的真檔案走完整條線），這裡守接線
test('守門：開機啟動項指向另一份還在的 ASN 時，設定頁只多提示一句，不反灰、不擋打勾（#3191）', () => {
  const tray = read('src-tauri/src/shell/tray.rs'), panel = read('ui/lib/settings/settings-panel.mjs'), lib = srcModule('lib.rs')
  const js = jsSource('ui/pages/list/list.js'), between = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b))
  // 擋與反灰仍只管開發版：autostart_blocked 不讀系統啟動項
  const blocked = between(tray, 'pub fn autostart_blocked', 'pub fn autostart_other_copy_note')
  assert.ok(blocked.includes('is_dev_build_path') && !/sys::entry|note/.test(blocked), 'autostart_blocked 只管開發版')
  // 提示另走一個指令，開發版不提示也不讀啟動項（單元測試）；指令有註冊、前端接得到
  assert.ok(tray.includes('autostart_other_copy_note(&exe, sys::entry, std::path::Path::exists).map(str::to_string)'), 'autostart_note 走同一個判斷')
  assert.ok(lib.includes('tray::autostart_note'), 'Rust 註冊 autostart_note')
  assert.ok(read('ui/lib/core/tauri.mjs').includes("invoke('autostart_note')") && js.includes('autostartApi.note()') && js.includes('note: autostart.note'), '前端讀得到提示、傳給設定頁')
  // 打勾（on）不被提示擋住：autostart_set 裡完全沒有讀啟動項或提示的東西
  const set = between(tray, 'pub fn autostart_set', '/// 開發版（cargo')
  assert.ok(set.includes('autostart_check(on, &exe)?;') && set.includes('sys::set(on, &exe)'), '寫入前只有原本的檢查')
  assert.ok(!/sys::entry|autostart_note|autostart_other_copy_note|OTHER_COPY/.test(set), '另一份還在也照樣能打勾接手：autostart_set 不看提示')
  // 設定頁：提示寫在原因同一行（同一個 small、同一個 class，沒有新元件）；反灰條件只看原因、不看提示
  assert.ok(panel.includes(':disabled="st.autostart.busy || (!!st.autostart.blocked && !st.autostart.on)"'), '反灰只看 blocked，不看 note')
  assert.ok(panel.includes('(st.autostart.blocked || st.autostart.note)') && panel.includes('{{ st.autostart.blocked || st.autostart.note }}'), '提示顯示在開關旁')
  // 紅字（autostart-blocked）只留給真被擋的開發版原因；提示是一句普通說明，不帶紅字 class
  const small = panel.slice(panel.lastIndexOf('<small', panel.indexOf('{{ st.autostart.blocked || st.autostart.note }}')), panel.indexOf('{{ st.autostart.blocked || st.autostart.note }}'))
  assert.ok(small.includes(`:class="{ 'autostart-blocked': !!st.autostart.blocked }"`), '只有 blocked 有值時才加紅字 class')
  assert.ok(!/\sclass="[^"]*autostart-blocked/.test(small), '提示那一行不能固定帶紅字 class（note 顯示時要是一般小字）')
  // 接手後啟動項變成這一份，提示要跟著消失
  assert.ok(between(js, 'const setAutostart', 'const runBridge').includes('autostart.note = (await autostartApi.note()'), '打勾或取消後重讀提示')
  assert.match(tray, /fn autostart_mine\(exe: &std::path::Path\) -> bool \{\s*entry_mine\(sys::entry\(\), exe, std::path::Path::exists\)\s*\}/, '是不是這份的走 entry_mine（單元測試吃假的啟動項）')
  assert.ok(tray.includes('desktop_file::entry(&config_base())') && tray.includes('desktop_file::set(&config_base(), on, exe)'), 'Linux 的啟動項讀寫都走 desktop_file（單元測試用暫存資料夾）')
  assert.ok(tray.includes('super::config_base_from(std::env::var_os("XDG_CONFIG_HOME"), &crate::identity::home_dir())'), 'Linux 的設定資料夾只在這一行讀環境變數，選哪個資料夾走 config_base_from（單元測試帶暫存資料夾）')
  // 畫面上那句話登記在文案規則表（app/test/text-rules/rules/rust.mjs 的 tray.rs），不在這裡重複斷言
})

// 判斷本身的單元測試在 tray.rs（CI 編譯後跑）；這裡守接線：讀狀態與刪除前都要先問是不是這份 ASN 的
test('守門：開發版按「關」不能刪到正式版的開機啟動項與工作排程（#2411）', () => {
  const tray = read('src-tauri/src/shell/tray.rs'), guard = read('src-tauri/src/guard.rs')
  const between = (src, a, b) => src.slice(src.indexOf(a), src.indexOf(b))
  assert.ok(between(tray, 'pub fn autostart_get', 'pub fn autostart_set').includes('autostart_mine('), '不是自己的啟動項要當沒開')
  const set = between(tray, 'pub fn autostart_set', '/// 開發版（cargo')
  assert.match(set, /if !on && !autostart_mine\(&exe\) \{[\s\S]*return Ok\(\(\)\);[\s\S]*sys::set\(on, &exe\)/)
  assert.ok(between(guard, 'pub async fn guard_get', 'pub async fn guard_set').includes('task_is_ours('), '不是自己的排程要當沒開')
  assert.match(between(guard, 'pub async fn guard_set', 'pub async fn guard_resume'), /if !on && !task_is_ours\([\s\S]*return Ok\(view\(false[\s\S]*sys::set\(on, &exe\)\?/)
})
