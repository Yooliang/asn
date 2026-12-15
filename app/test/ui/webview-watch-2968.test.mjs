// asn#2968：畫面程序掛掉要在 ui.log 留一行。系統事件要畫面程序真的死掉才會觸發（本機與 PR 的 CI 跑不到那一步），
// 這支守接線：每個視窗都掛監看、兩個平台都接到系統事件、寫成同一種記錄。那一行的內容與去重由 webview_watch.rs 的測試守。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { srcModule } from '../helpers/rs-module.mjs'

const watch = fs.readFileSync(new URL('../../src-tauri/src/shell/webview_watch.rs', import.meta.url), 'utf8')

test('畫面程序監看有接上：電腦版註冊外掛，Windows 與 Linux 各接系統事件、寫同一種記錄、結束就重載', () => {
  assert.match(srcModule('lib.rs'), /\.plugin\(webview_watch::plugin\(\)\)/, '外掛要註冊，名單、對話、面板每個視窗才掛得到')
  assert.match(watch, /\.on_webview_ready\(/, '每個畫面一建好就掛')
  assert.match(watch, /add_ProcessFailed\(&handler/, 'Windows：WebView2 的 ProcessFailed')
  assert.match(watch, /connect_web_process_terminated\(/, 'Linux：WebKitGTK 的 web-process-terminated')
  assert.equal(watch.match(/elog!\("\{\}", failed_line\(/g)?.length, 3, '兩個平台的事件、加 Windows 整個引擎結束那一路，都寫進記錄（elog! 在電腦版寫進 ui.log）')
  assert.match(watch, /gate\.decide\(kind\.0 == RENDER_EXITED/, 'Windows 只有畫面程序結束才進重載判斷')
  assert.match(watch, /Mutex::new\(ReloadGate::default\(\)\)/, 'Linux 事件閉包只能借用，判斷狀態要放鎖裡')
  assert.match(watch, /gate\.lock\(\)\.unwrap_or_else\(\|e\| e\.into_inner\(\)\)\.decide\(true/, 'Linux 畫面程序結束進重載判斷')
  assert.match(watch, /webview\.reload\(\)/, '第一次結束自動重新載入')
  assert.match(watch, /Action::StaticPage\(_\) => \{[\s\S]*?static_retry\(label[\s\S]*?set_decorations\(true\)[\s\S]*?static_page_url\(retry\.as_deref\(\)\)/, '60 秒內第二次停靜態提示頁：重試指記住的原網址，並開原生外框能拖能關')
  assert.match(watch, /Action::Reload\(_\) => \{[\s\S]*?note_reload\(label\)[\s\S]*?webview\.reload\(\)/, '重載前先記下待提示，載回來才跳那一句')
  assert.match(watch, /note_loaded\(&label, payload\.url\(\)\.as_str\(\)\)[\s\S]*?loaded\.restore_frame[\s\S]*?set_decorations\(crate::wins::decorations_for\(&label, native\)\)/, '回原頁才收外框，而且照目前設定值（停在提示頁期間切成原生外框，重試後不能沒標題列）')
  assert.match(watch, /asn-webview-reloaded/, '載回來後通知前端跳那一句')
  const kit = fs.readFileSync(new URL('../../ui/lib/core/ui-kit.mjs', import.meta.url), 'utf8')
  assert.match(kit, /addEventListener\('asn-webview-reloaded'.*showResult\('ok', '畫面剛剛停了，已重新載入'\)/, '前端走既有結果提示，不另刻一條')
})

test('整個引擎結束有接上重建：關掉舊視窗、照原本的路徑建回來，重建中不讓程式結束', () => {
  const rebuild = fs.readFileSync(new URL('../../src-tauri/src/shell/webview_rebuild.rs', import.meta.url), 'utf8')
  assert.match(watch, /if kind\.0 == rebuild::BROWSER_EXITED \{[\s\S]*?rebuild::claim\([\s\S]*?rebuild::start\(webview\.app_handle\(\)\.clone\(\), action/, '整個引擎結束走重建，不走重新載入')
  assert.match(watch, /RunEvent::ExitRequested \{ code, api, \.\. \}[\s\S]*?rebuild::keeps_app_alive\(\*code\)[\s\S]*?api\.prevent_exit\(\)/, '最後一扇視窗關掉時程式不能跟著結束')
  assert.match(rebuild, /crate::shot::end_shot\(app[\s\S]*?snapshot\(label, &w\)/, '正在截圖時先結束截圖，視窗叫回來才記位置與顯示狀態，免得重建出一扇藏著的視窗')
  assert.match(rebuild, /w\.destroy\(\)[\s\S]*?note_reload\(&s\.label\)[\s\S]*?build\(app, s, kind\)[\s\S]*?restore\(&w, s\)/, '先關掉舊的、記下待提示，再建回來並還原位置大小')
  assert.match(rebuild, /from_config\(app, conf\)/, '名單視窗照設定檔建，瀏覽器參數與拖放設定才一致')
  assert.match(rebuild, /crate::wins::open_chat\([\s\S]*?crate::wins::open_panel\(/, '對話與指引、設定視窗走原本的建窗路徑')
})

test('每一頁都掛結果提示：登入、首次設定、askpass、安裝進度重載後也看得到那一句', () => {
  for (const page of ['list', 'chat', 'panel', 'm', 'login', 'onboard', 'askpass', 'setup-progress']) {
    const html = fs.readFileSync(new URL(`../../ui/pages/${page}/${page}.html`, import.meta.url), 'utf8')
    const js = fs.readFileSync(new URL(`../../ui/pages/${page}/${page}.js`, import.meta.url), 'utf8')
    assert.match(html, /<asn-toast><\/asn-toast>/, `${page} 頁面根部要掛 <asn-toast>`)
    assert.match(html, /themes\/base\/kit\.css/, `${page} 要載 kit.css，提示才有樣式`)
    assert.match(js, /AsnToast|UI_KIT/, `${page} 要註冊 AsnToast 元件（直接或走 UI_KIT）`)
  }
})
