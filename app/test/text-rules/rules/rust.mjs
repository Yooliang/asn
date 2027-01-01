// 文字規則表（rust）：被搜的字原樣搬自原測試檔，from＝原測試檔:行號；欄位與判斷方式見 ../../text-rules.test.mjs、../engine.mjs
export default {
  'app/src-tauri/Cargo.lock': [
    { op: 'match', pat: /name = "qrcode"\nversion = "0\.14\.1"\nsource = "registry\+https:\/\/github\.com\/rust-lang\/crates\.io-index"\nchecksum = "[0-9a-f]{64}"\n/, why: '掃 QR code（電腦版）：QR 的格子只有電腦版有（cfg(desktop)、手機不編 qrcode）；套件不開圖片功能', from: 'android.test.mjs:789', lf: true },
  ],
  'app/src-tauri/Cargo.toml': [
    { op: 'match', pat: /jni = "=0\.21\.1"/, why: '手機設備金鑰：包裝金鑰在系統金鑰庫、備份規則整個排除、手機啟動時上傳公鑰、不碰 Kotlin 與權限', from: 'android.test.mjs:531', msg: "鎖死版本", lf: true },
    { op: 'match', pat: /ndk-context = "=0\.1\.1"/, why: '手機設備金鑰：包裝金鑰在系統金鑰庫、備份規則整個排除、手機啟動時上傳公鑰、不碰 Kotlin 與權限', from: 'android.test.mjs:531', msg: "鎖死版本", lf: true },
    { op: 'notMatch', pat: /tauri-plugin-fs/, why: '憑證：專案沒有檔案外掛、權限沒開檔案存取，網頁自己造不出憑證檔；新命令只登記在手機清單', from: 'android.test.mjs:650', lf: true },
    { op: 'match', pat: /\[target\.'cfg\(not\(any\(target_os = "android", target_os = "ios"\)\)\)'\.dependencies\]\nqrcode = \{ version = "0\.14\.1", default-features = false \}/, why: '掃 QR code（電腦版）：QR 的格子只有電腦版有（cfg(desktop)、手機不編 qrcode）；套件不開圖片功能', from: 'android.test.mjs:787', lf: true },
    { op: 'match', pat: /tauri-plugin-updater = [^\n]*"=\d+\.\d+\.\d+"/, why: '設定：公鑰在設定檔、來源固定 https、產 .sig；私鑰不在 repo、前端沒有外掛權限', from: 'update.test.mjs:145', msg: '版本固定' },
  ],
  'app/src-tauri/capabilities/default.json': [
    { op: 'notMatch', pat: /"(fs|dialog|shell|opener)[:\w-]*"/, why: '守門：另存走 Rust 的系統對話框——前端沒有 fs／dialog 權限、reveal 不帶路徑、save 只多帶一個建議檔名', from: 'photo.test.mjs:423', msg: '前端不開放 fs／dialog／shell 權限' },
    { op: 'notMatch', pat: /updater:/, why: '設定：公鑰在設定檔、來源固定 https、產 .sig；私鑰不在 repo、前端沒有外掛權限', from: 'update.test.mjs:143', msg: '前端不直接用外掛指令，只走自訂命令' },
  ],
  'app/src-tauri/installer-hooks.nsh': [
    { op: 'notMatch', pat: /tw\.(irori|yooliang)|CurrentVersion\\Run|Software\\irori/, why: '安裝程式掛勾不寫死識別名（登錄機碼、資料夾都不寫死；數據資料夾走範本的 ${BUNDLEID} 變數，#6154）', from: 'identifier-migration.test.mjs:61', lf: true },
    { op: 'notMatch', pat: /(taskkill|nsExec|KillProcess)/i, why: '安裝掛鉤：WEZTERM_FILES 每個檔更新前都改名（清單一致）；.old 刪不掉就輪替到 .old1～.old9；裝完與解除安裝清 .old*', from: 'wezterm-bundle.test.mjs:156', msg: '掛鉤不殺任何程序', lf: true },
  ],
  'app/src-tauri/src/accounts/account.rs': [
    { op: 'match', pat: /let bound = bind_this\(&app, &auth\)\.await;[\s\S]*?switch::settle\([\s\S]*?\n    logout::signed_in\(&app, &auth, &handle, out\.state\);\n    if out\.state != "created"/, why: '#9045 登出時關了夥伴：登入前不領信、不接回；登入（或開起來就已登入）才照名單接回並收發信', from: 'logout-panel.test.mjs' },
    { op: 'match', pat: /"account_settings"/, why: '電腦版、手機版設定頁與外殼指令都接上同一個設定', from: 'ai-wake-limit.test.mjs:35', lf: true },
    { op: 'match', pat: /owner_name: owner_name_of\(&v\)/, why: '名字兩層、頭像圓角方形：我的名字（帳號層、唯讀）與這台設備的名稱分開；對話與「我」頂端用帳號名；.m-pic 不是圓形', from: 'android.test.mjs:363', msg: '帳號名字來自 account_bootstrap 的 tenant.owner_name', lf: true },
    { op: 'match', pat: /handle: AppHandle, close_partners: Option<bool>\) -> Result<\(\), String> \{\n    let closed = logout::before\(&app, &auth, &handle, close_partners == Some\(true\)\)\.await\?;/, why: '接線守門：登入畫面只在這台有金鑰時講收發信照常；提醒條與按鈕接上；登出預設不停收發', from: 'login-notice.test.mjs:56', lf: true },
    { op: 'match', pat: /logout::undo_if\(closed, &app, &handle, auth\.sign_out\(\)\)\?;[\s\S]*?restart_now\(&app, handle\)\.await\n\}/, why: '接線守門：登入畫面只在這台有金鑰時講收發信照常；提醒條與按鈕接上；登出預設不停收發', from: 'login-notice.test.mjs:57', msg: '先關夥伴才登出，登出後一律重開到登入畫面', lf: true },
    { op: 'match', pat: /pub async fn setup_remote_request[\s\S]*?"node_setup_request"/, why: '接線守門：先確認才送出、送出只在「確認安裝」、離開頁面就停止輪詢、手機註冊了兩個指令、文字是人話', from: 'mobile-setup.test.mjs:180', lf: true },
    { op: 'match', pat: /pub async fn setup_remote_status[\s\S]*?"node_setup_status"/, why: '接線守門：先確認才送出、送出只在「確認安裝」、離開頁面就停止輪詢、手機註冊了兩個指令、文字是人話', from: 'mobile-setup.test.mjs:181', lf: true },
    { op: 'match', pat: /pub async fn signing_token_checked/, why: 'Rust 守門：手機也設清掉登入的記錄與事件；群組列表回 signed；簽章失敗有原因', from: 'relogin-bar.test.mjs:156', lf: true },
    { op: 'match', pat: /pub async fn setup_remote_request[\s\S]*?"node_setup_request"/, why: '接線：電腦版指令清單補了兩個註冊（指令本身沒改）；畫面只在 Claude 區、有入口時出現；文字是人話', from: 'relogin-flow.test.mjs:136', lf: true },
    { op: 'match', pat: /"node_update_request", None, json!\(\{ "node": node \}\)/, why: 'Rust 端：命令登錄、回報迴圈取走旗標後走內建更新器、結果回報；不經 AI', from: 'remote-update.test.mjs:78', msg: '只帶節點，身分由登入憑證決定', lf: true },
  ],
  'app/src-tauri/src/agent_setup/net.rs': [
    { op: 'match', pat: /LATEST_TIMEOUT: Duration = Duration::from_secs\(10\)/, why: '#1548 後端：命令已登記、只在電腦端；最新版只連三個官方網址、有逾時；登入不讀憑證檔', from: 'tool-status.test.mjs:67', lf: true },
  ],
  'app/src-tauri/src/agent_tools/catalog.rs': [
    { op: 'has', pat: 'agent-tools.catalog.json', why: 'Rust 端載入同一份 catalog.json', from: 'agent-tools.test.mjs:16' },
  ],
  'app/src-tauri/src/agent_tools/status.rs': [
    { op: 'match', pat: /"codex" => codex_login\([^\n]*codex_needs_no_login\(force\)\)/, why: '#9174 Codex 說沒登入時要再問它需不需要登入，接自己供應商的才選得到' },
    { op: 'match', pat: /LATEST_TTL: Duration = Duration::from_secs\(6 \* 3600\)/, why: '#1548 後端：命令已登記、只在電腦端；最新版只連三個官方網址、有逾時；登入不讀憑證檔', from: 'tool-status.test.mjs:69', lf: true },
    { op: 'match', pat: /status_snapshot\(force, &TimedFetch, &CACHE\)/, why: '#1548 後端：命令已登記、只在電腦端；最新版只連三個官方網址、有逾時；登入不讀憑證檔', from: 'tool-status.test.mjs:70', msg: '真的環境走短逾時的連線', lf: true },
  ],
  'app/src-tauri/src/agent_tools/types.rs': [
    { op: 'match', pat: /pub version: String,/, why: '版本：後端偵測帶 version，畫面照原樣顯示；沒有就是空字串（畫面寫「已安裝」）', from: 'launch-settings-fix.test.mjs:14', msg: 'Rust 的偵測結果有 version 欄位', lf: true },
  ],
  'app/src-tauri/src/android/android.rs': [
    { op: 'match', pat: /pub async fn android_push_register[\s\S]*?push_register\(&token\)/, why: 'Rust：註冊要先有在線回報；手機指令清單有、電腦清單沒有；後台動作名一致', from: 'android-push.test.mjs:131', lf: true },
    { op: 'match', pat: /pub async fn android_push_unregister[\s\S]*?push_unregister\(\)/, why: 'Rust：註冊要先有在線回報；手機指令清單有、電腦清單沒有；後台動作名一致', from: 'android-push.test.mjs:132', lf: true },
    { op: 'match', pat: /let dir = crate::own_data::shared\(&app\.data_dir\)\.join\("received"\);/, why: '外殼橋：匯出只收「收到的檔案」資料夾（白名單），和 Rust 存檔的位置一致', from: 'android.test.mjs:157', lf: true },
    { op: 'match', pat: /signing_token\(&auth\)\.await[\s\S]*?launch_signed\(&body, token\.as_deref\(\)\)/, why: '手機開新夥伴：只走要本人簽章的指令；不用電腦版不簽章的 relay_launch；不在線／未開放／沒登入不送出', from: 'android.test.mjs:279', msg: 'android_launch 取本人憑證交給 launch_signed', lf: true },
    { op: 'match', pat: /signing_token\(&auth\)\.await[\s\S]*?launchers_signed\(ids\.as_deref\(\), token\.as_deref\(\)\)/, why: '手機開新夥伴：只走要本人簽章的指令；不用電腦版不簽章的 relay_launch；不在線／未開放／沒登入不送出', from: 'android.test.mjs:280', lf: true },
    { op: 'match', pat: /const NOT_SHOWN: &str = "畫面不在前景，這段沒有送出，請回到終端畫面再打";/, why: '手機看電腦終端：五個指令手機也有（#1378 起手機也能在下方輸入框打字）', from: 'android.test.mjs:559', lf: true },
    { op: 'match', pat: /pub async fn android_partner_archive\b[\s\S]*?signing_token\(&auth\)\.await[\s\S]*?partner_archive_signed\(&body, token\.as_deref\(\)\)/, why: '守門：Rust 指令——電腦版只在電腦清單、手機只在手機清單；都走本人簽章，沒憑證在打後台之前就回錯；後台只對簽章動作讀簽章', from: 'archive.test.mjs:120', lf: true },
    { op: 'match', pat: /crate::follow_self_rename\(&app, r\.as_ref\(\), &node, v\)/, why: '#1803 守門（Rust 原始碼）：沒有 set_window_name 命令；兩個改名命令都讓本機視窗名跟上；啟動對齊命令兩邊都登記', from: 'device-name-one.test.mjs:113', msg: '手機的 android_known_rename 要讓本機視窗名跟上', lf: true },
    { op: 'match', pat: /r\.launch_signed\(&body, token\.as_deref\(\)\)/, why: '#380 #1753 開新夥伴與各電腦啟動設定都走共用簽章函式，而且 lib.rs 的命令真的把簽章交進去', from: 'guard-1808-g8-owner-sign.test.mjs:84', lf: true },
    { op: 'match', pat: /if sc == crate::view_handshake::Scope::Input && !crate::consent::label_ok\(window\.label\(\)\) \{/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:367', lf: true },
    { op: 'match', pat: /pub async fn android_partner_op\b[\s\S]*?signing_token\(&auth\)\.await[\s\S]*?partner_op_signed\(&body, token\.as_deref\(\)\)/, why: '守門：手機指令清單有兩個簽章指令；沒有電腦端指令；Rust 沒簽章在打後台之前就回錯；後台只對 partner_op／partner_ops 讀簽章', from: 'partner-ops.test.mjs:277', lf: true },
    { op: 'match', pat: /pub async fn android_partner_ops\b[\s\S]*?signing_token\(&auth\)\.await[\s\S]*?partner_ops_signed\(&ids, token\.as_deref\(\)\)/, why: '守門：手機指令清單有兩個簽章指令；沒有電腦端指令；Rust 沒簽章在打後台之前就回錯；後台只對 partner_op／partner_ops 讀簽章', from: 'partner-ops.test.mjs:278', lf: true },
    { op: 'match', pat: /api_signed_by_owner\(&app, &auth, "不能確認終端請求", "term_req_list"/, why: '守門：只呼叫兩個指令、只在本人按鈕時決定；預覽與雜湊不進儲存／網址／console；沒登入不打；Rust 端有註冊且是手機專用', from: 'term-ask.test.mjs:97', lf: true },
    { op: 'match', pat: /api_signed_by_owner\(&app, &auth, "不能確認終端請求", "term_req_decide"/, why: '守門：只呼叫兩個指令、只在本人按鈕時決定；預覽與雜湊不進儲存／網址／console；沒登入不打；Rust 端有註冊且是手機專用', from: 'term-ask.test.mjs:97', lf: true },
    { op: 'match', pat: /build_term_decide_body\(&id, &decision, choice_n, &hash\)\?/, why: '守門：只呼叫兩個指令、只在本人按鈕時決定；預覽與雜湊不進儲存／網址／console；沒登入不打；Rust 端有註冊且是手機專用', from: 'term-ask.test.mjs:98', msg: '決定前先檢查欄位', lf: true },
  ],
  'app/src-tauri/src/launch/auto_resume.rs': [
    { op: 'match', pat: /fn launch\(&self, e: &KnownEntry\) -> Result<\(\), String> \{\s*if super::logout_list::stopped\(&self\.work_dir\) \{/, why: '#9045 登出時關了夥伴：登入前不領信、不接回；正在一位一位接回時按登出，後面的也不再開', from: 'logout-panel.test.mjs' },
  ],
  'app/src-tauri/src/lib.rs': [
    { op: 'match', pat: /account::logout::at_startup\(is_shot, &work_dir, &term_data_dir, &auth_state\);[\s\S]*?setup::before_window\(&bridge_mgr, is_shot\)/, why: '#9045 登出時關了夥伴：登入前不領信、不接回；登入（或開起來就已登入）才照名單接回並收發信', from: 'logout-panel.test.mjs' },
    { op: 'match', pat: /partners_closed: account::logout::partners_closed\(&app\)/, why: '#9045 登出時關了夥伴：登入前不領信、不接回；登入（或開起來就已登入）才照名單接回並收發信', from: 'logout-panel.test.mjs' },
  ],
  'app/src-tauri/src/lib/relay_cmds.rs': [
    { op: 'match', pat: /build_perm_decide_body\(&id, choice_n, &hash\)\?/, why: '守門：權限框的兩支指令手機與電腦共用、簽章、欄位先檢查；舊表不動', from: 'perm-ask.test.mjs:94', lf: true },
    { op: 'match', pat: /api_signed_by_owner\(&app, &auth, "不能回答權限提示", "perm_req_list"/, why: '守門：權限框的兩支指令手機與電腦共用、簽章、欄位先檢查；舊表不動', from: 'perm-ask.test.mjs:95', lf: true },
    { op: 'match', pat: /api_signed_by_owner\(&app, &auth, "不能回答權限提示", "perm_req_decide"/, why: '守門：權限框的兩支指令手機與電腦共用、簽章、欄位先檢查；舊表不動', from: 'perm-ask.test.mjs:95', lf: true },
    { op: 'match', pat: /r\.signed_required\(action, body, token\.as_deref\(\), crate::err_code::signed_out\(doing\)\)/, why: '守門：只呼叫兩個指令、只在本人按鈕時決定；預覽與雜湊不進儲存／網址／console；沒登入不打；Rust 端有註冊且是手機專用', from: 'term-ask.test.mjs:97', msg: '沒簽章憑證不打後台、有憑證才帶著它打', lf: true },
  ],
  'app/src-tauri/src/lib/setup.rs': [
    { op: 'match', pat: /if launch::logout_list::stopped\(&dir\) \{\s*continue;\s*\}\s*let Some\(r\) = h\.state::<App>\(\)\.relay\.clone\(\) else \{ return \};\s*match r\.fallback_tick/, why: '#9045 登出時關了夥伴：登入前不領信、不接回；登入（或開起來就已登入）才照名單接回並收發信', from: 'logout-panel.test.mjs' },
  ],
  'app/src-tauri/src/android/android_keywrap.rs': [
    { op: 'match', pat: /AndroidKeyStore/, why: '手機設備金鑰：包裝金鑰在系統金鑰庫、備份規則整個排除、手機啟動時上傳公鑰、不碰 Kotlin 與權限', from: 'android.test.mjs:524', lf: true },
    { op: 'match', pat: /AES\/GCM\/NoPadding/, why: '手機設備金鑰：包裝金鑰在系統金鑰庫、備份規則整個排除、手機啟動時上傳公鑰、不碰 Kotlin 與權限', from: 'android.test.mjs:524', lf: true },
    { op: 'match', pat: /asn_device_key_wrap/, why: '手機設備金鑰：包裝金鑰在系統金鑰庫、備份規則整個排除、手機啟動時上傳公鑰、不碰 Kotlin 與權限', from: 'android.test.mjs:524', lf: true },
  ],
  'app/src-tauri/src/paths/appdir.rs': [
    { op: 'match', pat: /pub const PACKAGE: &str = "tw\.yooliang\.asn";/, why: '設定：電腦版識別與視窗不變；安卓套件名固定 tw.yooliang.asn、首頁是 m.html、不帶電腦端的打包資源與更新器', from: 'android.test.mjs:89', lf: true },
  ],
  'app/src-tauri/src/bridge/compact.rs': [
    { op: 'match', pat: /N_MIN: u32 = 2;/, why: '次數夾在 2～10，缺值或不是數字用 3（和 Rust 同一個範圍）', from: 'compact-handoff.test.mjs:33', lf: true },
    { op: 'match', pat: /N_MAX: u32 = 10;/, why: '次數夾在 2～10，缺值或不是數字用 3（和 Rust 同一個範圍）', from: 'compact-handoff.test.mjs:34', lf: true },
    { op: 'match', pat: /N_DEFAULT: u32 = 3;/, why: '次數夾在 2～10，缺值或不是數字用 3（和 Rust 同一個範圍）', from: 'compact-handoff.test.mjs:35', lf: true },
  ],
  'app/src-tauri/src/bridge/core/identity/stall.rs': [
    { op: 'match', pat: /const STALL_TELL_MS: u64 = 300_000/, why: '接線：Rust 端 Status 帶這個欄位、橋有設旗標與恢復；門檻 5 分鐘；log 只寫原因類別與持續多久', from: 'partner-directory-bar-2479.test.mjs:85' },
    { op: 'match', pat: /self\.identity\.health\.set_failing\(true\)/, why: '接線：Rust 端 Status 帶這個欄位、橋有設旗標與恢復；門檻 5 分鐘；log 只寫原因類別與持續多久', from: 'partner-directory-bar-2479.test.mjs:86' },
    { op: 'match', pat: /self\.identity\.health\.set_failing\(false\)/, why: '接線：Rust 端 Status 帶這個欄位、橋有設旗標與恢復；門檻 5 分鐘；log 只寫原因類別與持續多久', from: 'partner-directory-bar-2479.test.mjs:87' },
  ],
  'app/src-tauri/src/bridge/core/partner_notice.rs': [
    { op: 'match', pat: /PARTNER_FAIL_TELL_MS: u64 = 1_800_000/, why: '接線：Rust 端有指令、已註冊（既有那段連續字串沒被切斷）、Status 帶兩個欄位、橋有設旗標；門檻 30 分鐘', from: 'partner-sync-bar-2559.test.mjs:100' },
    { op: 'match', pat: /self\.partner_health\.set_failing\(true\)/, why: '接線：Rust 端有指令、已註冊（既有那段連續字串沒被切斷）、Status 帶兩個欄位、橋有設旗標；門檻 30 分鐘', from: 'partner-sync-bar-2559.test.mjs:101' },
    { op: 'match', pat: /self\.partner_health\.set_failing\(false\)/, why: '接線：Rust 端有指令、已註冊（既有那段連續字串沒被切斷）、Status 帶兩個欄位、橋有設旗標；門檻 30 分鐘', from: 'partner-sync-bar-2559.test.mjs:102' },
  ],
  'app/src-tauri/src/bridge/core/roster_notice.rs': [
    { op: 'match', pat: /self\.roster_health\.set_failing\(true\)/, why: '接線：Rust 端有指令、已註冊，Status 帶 roster_fail／roster_retrying', from: 'roster-fail-bar-2504.test.mjs:116' },
    { op: 'match', pat: /self\.roster_health\.set_failing\(false\)/, why: '接線：Rust 端有指令、已註冊，Status 帶 roster_fail／roster_retrying', from: 'roster-fail-bar-2504.test.mjs:117' },
  ],
  'app/src-tauri/src/bridge/core/sys_alert.rs': [
    { op: 'match', pat: /self\.sys_alert\.health\.set_failing\(failing\)/, why: '接線：Rust 端有指令、已註冊（既有那段連續字串沒被切斷）、Status 帶兩個欄位、橋有送系統告警狀態', from: 'sys-alert-bar-2440.test.mjs:107' },
    { op: 'match', pat: /self\.sys_alert\.health\.set_failing\(false\)/, why: '接線：Rust 端有指令、已註冊（既有那段連續字串沒被切斷）、Status 帶兩個欄位、橋有送系統告警狀態', from: 'sys-alert-bar-2440.test.mjs:108' },
  ],
  'app/src-tauri/src/bridge/engines/acp_admin.rs': [
    { op: 'match', pat: /fn info\(/, why: '現況：電腦端（partner_ops.rs）——非 Claude 的關閉與切換模型根本找不到對象；ACP 工作者做七件事（含停止、切換模型、移除、改名），喚醒不支援。七件事逐支釘 trait 方法，不靠檔頭註釋', from: 'engine-ops-matrix.test.mjs:55' },
    { op: 'match', pat: /fn restart\(/, why: '現況：電腦端（partner_ops.rs）——非 Claude 的關閉與切換模型根本找不到對象；ACP 工作者做七件事（含停止、切換模型、移除、改名），喚醒不支援。七件事逐支釘 trait 方法，不靠檔頭註釋', from: 'engine-ops-matrix.test.mjs:55' },
    { op: 'match', pat: /fn write_handoff\(/, why: '現況：電腦端（partner_ops.rs）——非 Claude 的關閉與切換模型根本找不到對象；ACP 工作者做七件事（含停止、切換模型、移除、改名），喚醒不支援。七件事逐支釘 trait 方法，不靠檔頭註釋', from: 'engine-ops-matrix.test.mjs:55' },
    { op: 'match', pat: /fn stop\(/, why: '現況：電腦端（partner_ops.rs）——非 Claude 的關閉與切換模型根本找不到對象；ACP 工作者做七件事（含停止、切換模型、移除、改名），喚醒不支援。七件事逐支釘 trait 方法，不靠檔頭註釋', from: 'engine-ops-matrix.test.mjs:55' },
    { op: 'match', pat: /fn set_model\(/, why: '現況：電腦端（partner_ops.rs）——非 Claude 的關閉與切換模型根本找不到對象；ACP 工作者做七件事（含停止、切換模型、移除、改名），喚醒不支援。七件事逐支釘 trait 方法，不靠檔頭註釋', from: 'engine-ops-matrix.test.mjs:55' },
    { op: 'match', pat: /fn remove\(/, why: '現況：電腦端（partner_ops.rs）——非 Claude 的關閉與切換模型根本找不到對象；ACP 工作者做七件事（含停止、切換模型、移除、改名），喚醒不支援。七件事逐支釘 trait 方法，不靠檔頭註釋', from: 'engine-ops-matrix.test.mjs:55' },
    { op: 'match', pat: /fn rename\(/, why: '現況：電腦端（partner_ops.rs）——非 Claude 的關閉與切換模型根本找不到對象；ACP 工作者做七件事（含停止、切換模型、移除、改名），喚醒不支援。七件事逐支釘 trait 方法，不靠檔頭註釋', from: 'engine-ops-matrix.test.mjs:55' },
  ],
  'app/src-tauri/src/bridge/mod.rs': [
    { op: 'match', pat: /pub partner_directory_fail: bool/, why: '接線：Rust 端 Status 帶這個欄位、橋有設旗標與恢復；門檻 5 分鐘；log 只寫原因類別與持續多久', from: 'partner-directory-bar-2479.test.mjs:82' },
    { op: 'match', pat: /partner_directory_fail: g\.running\.as_ref\(\)\.is_some_and\(\|r\| r\.directory_health\.failing\(\)\)/, why: '接線：Rust 端 Status 帶這個欄位、橋有設旗標與恢復；門檻 5 分鐘；log 只寫原因類別與持續多久', from: 'partner-directory-bar-2479.test.mjs:83' },
  ],
  'app/src-tauri/src/vendors/claude/claude_mod.rs': [
    { op: 'notMatch', pat: /claude_mod_auto_|claude-mod-auto|fn auto_on|fn set_auto/, why: '設定頁：Claude 外掛區塊沒有打勾框、打勾框的指令與設定都拿掉了', from: 'mod-line.test.mjs:54' },
  ],
  'app/src-tauri/src/cli/confirm.rs': [
    { op: 'match', pat: /room_confirm_request/, why: 'asn-cli：room 子命令認得 confirm-request／confirm-status，頂層說明有列；確認請求只在後台的人簽章動作之外走節點金鑰', from: 'groups-skill.test.mjs:32', lf: true },
    { op: 'match', pat: /room_confirm_status/, why: 'asn-cli：room 子命令認得 confirm-request／confirm-status，頂層說明有列；確認請求只在後台的人簽章動作之外走節點金鑰', from: 'groups-skill.test.mjs:32', lf: true },
    { op: 'notMatch', pat: /group_confirm_decide/, why: 'asn-cli：room 子命令認得 confirm-request／confirm-status，頂層說明有列；確認請求只在後台的人簽章動作之外走節點金鑰', from: 'groups-skill.test.mjs:33', msg: 'AI 絕不能自己按同意：同意只能由主持人本人簽章走 group_confirm_decide', lf: true },
    { op: 'notMatch', pat: /x-asn-user|api_signed/, why: 'asn-cli：room 子命令認得 confirm-request／confirm-status，頂層說明有列；確認請求只在後台的人簽章動作之外走節點金鑰', from: 'groups-skill.test.mjs:34', msg: 'asn-cli 沒有本人簽章', lf: true },
  ],
  'app/src-tauri/src/cli/mod.rs': [
    { op: 'match', pat: /asn room\s+confirm-request/, why: 'asn-cli：room 子命令認得 confirm-request／confirm-status，頂層說明有列；確認請求只在後台的人簽章動作之外走節點金鑰', from: 'groups-skill.test.mjs:31', lf: true },
    { op: 'match', pat: /asn room\s+confirm-status/, why: 'asn-cli：room 子命令認得 confirm-request／confirm-status，頂層說明有列；確認請求只在後台的人簽章動作之外走節點金鑰', from: 'groups-skill.test.mjs:31', lf: true },
  ],
  'app/src-tauri/src/cli/room.rs': [
    { op: 'match', pat: /"confirm-request" \| "confirm-status"/, why: 'asn-cli：room 子命令認得 confirm-request／confirm-status，頂層說明有列；確認請求只在後台的人簽章動作之外走節點金鑰', from: 'groups-skill.test.mjs:31', lf: true },
  ],
  'app/src-tauri/src/cli/send.rs': [
    { op: 'has', pat: '"--whoami"', why: '契約：send.rs 仍有 --whoami 進入點並呼叫 caller.rs 的 whoami（另見 #2372）', from: 'post-pending-whoami-contract.test.mjs:23' },
    { op: 'match', pat: /if a\.whoami \{\s*whoami\(env, io\)/, why: '契約：send.rs 仍有 --whoami 進入點並呼叫 caller.rs 的 whoami（另見 #2372）', from: 'post-pending-whoami-contract.test.mjs:24' },
  ],
  'app/src-tauri/src/mailroom/cloud_invite.rs': [
    { op: 'match', pat: /pub async fn cloud_agent_approve\(/, why: '核准無畫面主機：前端指令有登錄、走登入憑證、畫面有入口、金鑰不經過這裡', from: 'cloud-invite.test.mjs:113', lf: true },
    { op: 'has', pat: '"device_code_approve"', why: '核准無畫面主機：前端指令有登錄、走登入憑證、畫面有入口、金鑰不經過這裡', from: 'cloud-invite.test.mjs:114', lf: true },
    { op: 'match', pat: /auth\.access_token\(/, why: '接線守門：手機的指令清單有這四個指令、頁面接上、離開會清、說明不再寫手機不能做、文字是人話', from: 'mobile-cloud.test.mjs:312', msg: '一律用登入憑證（沒登入就不能用），手機沒有多拿權限', lf: true },
  ],
  'app/src-tauri/src/device/consent.rs': [
    { op: 'match', pat: /MARKER_DIR: &str = "consent"/, why: '憑證檔：檔名是憑證的 SHA-256 小寫十六進位、由外殼自己算；憑證格式先驗；位置在 filesDir/.irori-asn/consent', from: 'android.test.mjs:646', lf: true },
  ],
  'app/src-tauri/src/paths/datadir.rs': [
    { op: 'match', pat: /pub const FALLBACK_NAME: &str = "\.irori-asn";/, why: '外殼橋：匯出只收「收到的檔案」資料夾（白名單），和 Rust 存檔的位置一致', from: 'android.test.mjs:155', lf: true },
    { op: 'match', pat: /FALLBACK_NAME: &str = "\.irori-asn"/, why: '憑證檔：檔名是憑證的 SHA-256 小寫十六進位、由外殼自己算；憑證格式先驗；位置在 filesDir/.irori-asn/consent', from: 'android.test.mjs:644', lf: true },
    { op: 'match', pat: /if no_migrate \{\s*return new;/, why: '啟動：資料夾經 datadir::startup 決定，且在「同一個視窗名只留一個」檢查之前；截圖模式不遷移', from: 'identifier-migration.test.mjs:84', lf: true },
    { op: 'match', pat: /pub const OLD_ID: &str = "tw\.irori\.asn";/, why: '啟動：資料夾經 datadir::startup 決定，且在「同一個視窗名只留一個」檢查之前；截圖模式不遷移', from: 'identifier-migration.test.mjs:85', lf: true },
    { op: 'match', pat: /pub const NEW_ID: &str = "tw\.yooliang\.asn";/, why: '啟動：資料夾經 datadir::startup 決定，且在「同一個視窗名只留一個」檢查之前；截圖模式不遷移', from: 'identifier-migration.test.mjs:86', lf: true },
  ],
  'app/src-tauri/src/device/device_id.rs': [
    { op: 'match', pat: /!cfg!\(target_os = "android"\) && /, why: '手機設備金鑰：包裝金鑰在系統金鑰庫、備份規則整個排除、手機啟動時上傳公鑰、不碰 Kotlin 與權限', from: 'android.test.mjs:530', msg: '手機的設備金鑰不能讓別台看', lf: true },
    { op: 'match', pat: /publish_body\(&k\.public_b64\(\), platform\(\)\)/, why: '上傳設備公鑰帶平台', from: 'android.test.mjs:600', lf: true },
    { op: 'match', pat: /"sign_pub": sign_pub, "platform": platform/, why: '上傳設備公鑰帶平台', from: 'android.test.mjs:601', lf: true },
  ],
  'app/src-tauri/src/flags/test_var.rs': [
    { op: 'has', pat: `#[cfg(feature = "test-hooks")]\n#[used]\npub static TEST_HOOKS_MARKER`, why: '標記字串：只出現在標記掃描腳本、測試與 test_var.rs，不在其他會編進 exe 的原始碼', from: 'hooks-proof.test.mjs:57', msg: '標記只在 test-hooks feature 開時才編進去', lf: true },
  ],
  'app/src-tauri/src/guard.rs': [
    { op: 'has', pat: 'pub const REMOVE_FLAG: &str = "--guard-remove";', why: '解除安裝時刪掉自動重新開啟的排程；更新（/UPDATE 跑舊版解除安裝）時不刪（todo-next-191 B1）', from: 'settings-dialog.test.mjs:378' },
  ],
  'app/src-tauri/src/device/input_consent.rs': [
    { op: 'has', pat: '（指紋 {', why: '指紋寫法和電腦版一樣：名字後面接「（指紋 xxxxxxxx）」', from: 'mobile-known-peers.test.mjs:43', msg: '電腦版確認框的寫法', lf: true },
  ],
  'app/src-tauri/src/mailroom/invite_link.rs': [
    { op: 'match', pat: /asn:\/\/invite\//, why: 'Android App Links：manifest 有 autoVerify 的 https 邀請網址；assetlinks 是這個 App 的套件名；tauri 設定的外掛與電腦的 asn:// 一致', from: 'groups-invite-site.test.mjs:63', lf: true },
    { op: 'match', pat: /https:\/\/asnmessenger\.web\.app\/i\//, why: 'Android App Links：manifest 有 autoVerify 的 https 邀請網址；assetlinks 是這個 App 的套件名；tauri 設定的外掛與電腦的 asn:// 一致', from: 'groups-invite-site.test.mjs:63', lf: true },
  ],
  'app/src-tauri/src/launch/config.rs': [
    { op: 'match', pat: /Err\(ERR_CWD_ALLOW_EMPTY\.into\(\)\)/, why: '跨語言一致：launcher.rs 的原因句常數與前端常數表逐字相同', from: 'closed-reason-1611.test.mjs:77' },
    { op: 'match', pat: /unwrap_or_else\(\|\| ERR_NO_SETUP\.into\(\)\)/, why: '跨語言一致：launcher.rs 的原因句常數與前端常數表逐字相同', from: 'closed-reason-1611.test.mjs:78' },
  ],
  'app/src-tauri/src/launch/mod.rs': [
    { op: 'match', pat: /relay\.signed_optional\("launch", Some\(body\), token\)/, why: '#380 #1753 開新夥伴與各電腦啟動設定都走共用簽章函式，而且 lib.rs 的命令真的把簽章交進去', from: 'guard-1808-g8-owner-sign.test.mjs:71', lf: true },
    { op: 'match', pat: /relay\.signed_optional\("launchers", body, token\)/, why: '#380 #1753 開新夥伴與各電腦啟動設定都走共用簽章函式，而且 lib.rs 的命令真的把簽章交進去', from: 'guard-1808-g8-owner-sign.test.mjs:72', lf: true },
    { op: 'match', pat: /cwds::add_validated\(&data_dir, &cwd, root_consented\)/, why: 'Rust 接線：加入與整份存檔都經過驗證函式；使用時的三道檢查沒被拿掉', from: 'launch-cwd-list-1548.test.mjs:92', lf: true },
    { op: 'match', pat: /cwds::check_prefs_write\(current, &prefs\)/, why: 'Rust 接線：加入與整份存檔都經過驗證函式；使用時的三道檢查沒被拿掉', from: 'launch-cwd-list-1548.test.mjs:93', lf: true },
  ],
  'app/src-tauri/src/launch/pi.rs': [
    { op: 'match', pat: /find_pi_extension/, why: '啟動端：先找安裝資料夾旁的 pi-extension，開發環境退回 repo；找不到有明確說明', from: 'pi-extension-bundle.test.mjs:38' },
    { op: 'match', pat: /找不到 pi 擴充/, why: '啟動端：先找安裝資料夾旁的 pi-extension，開發環境退回 repo；找不到有明確說明', from: 'pi-extension-bundle.test.mjs:39' },
    { op: 'match', pat: /pi install/, why: '啟動端：先找安裝資料夾旁的 pi-extension，開發環境退回 repo；找不到有明確說明', from: 'pi-extension-bundle.test.mjs:40' },
  ],
  'app/src-tauri/src/launch/term_view.rs': [
    { op: 'match', pat: /pub paused: AtomicBool,/, why: 'Rust：暫停旗標、指令、註冊、迴圈裡的判斷都在（本機不能編譯，靠這個守門與 CI）', from: 'term-view-pause.test.mjs:46' },
    { op: 'match', pat: /if state\.paused\.load\(Ordering::SeqCst\) \{\s*\r?\n\s*last = None;\s*\r?\n\s*port\.sleep\(Duration::from_millis\(HIDDEN_MS\)\);\s*\n\s*continue;/, why: 'Rust：暫停旗標、指令、註冊、迴圈裡的判斷都在（本機不能編譯，靠這個守門與 CI）', from: 'term-view-pause.test.mjs:47', msg: '暫停：不讀、清掉上一幅、睡一下' },
  ],
  'app/src-tauri/src/logging/log_report.rs': [
    { op: 'match', pat: /pub const RECIPIENT_ROOM: &str = "";/, why: '收件處設定值留空，而且設定值清單有登記', from: 'log-report-api.test.mjs:40', msg: '群組建好前收件處要留空（填了要同時更新這個測試與設定值清單）' },
  ],
  'app/src-tauri/src/mailroom/names.rs': [
    { op: 'match', pat: /pub fn follow_device_rename/, why: '#1803 守門（Rust 原始碼）：沒有 set_window_name 命令；兩個改名命令都讓本機視窗名跟上；啟動對齊命令兩邊都登記', from: 'device-name-one.test.mjs:115', lf: true },
    { op: 'match', pat: /pub fn align_with_backend/, why: '#1803 守門（Rust 原始碼）：沒有 set_window_name 命令；兩個改名命令都讓本機視窗名跟上；啟動對齊命令兩邊都登記', from: 'device-name-one.test.mjs:116', lf: true },
  ],
  'app/src-tauri/src/media/nowplaying.rs': [
    { op: 'match', pat: /pub fn poll_once\(enabled: bool, src: &dyn MediaSource\)[\s\S]*?if !enabled \{\s*return None;\s*\}/, why: 'Rust 接線：開關預設關、關著不讀、只送歌名與歌手、已登記指令與事件', from: 'now-playing.test.mjs:58' },
    { op: 'match', pat: /#\[cfg\(not\(windows\)\)\]/, why: 'Rust 接線：開關預設關、關著不讀、只送歌名與歌手、已登記指令與事件', from: 'now-playing.test.mjs:69' },
  ],
  'app/src-tauri/src/secret_remote/confirm.rs': [
    { op: 'notMatch', pat: /1u64 << 62/, why: '#2075 遠端請求的確認窗編號：Rust 的標記位元產生的網址 id，前端 parseId 認得、Number 不失真', from: 'askpass-ui.test.mjs:110', msg: '不再用會超過 2^53 的標記位元' },
  ],
  'app/src-tauri/src/settings/raw.rs': [
    { op: 'match', pat: /text\.len\(\) > MAX_BYTES/, why: '#2043 守門：預算與 Rust 上限的關係（改 Rust 上限時要一起看）', from: 'chat-save-budget-2043.test.mjs:50' },
  ],
  'app/src-tauri/src/shell/tray.rs': [
    { op: 'has', pat: '開發版不能設定開機自動啟動，請用正式安裝的 ASN', why: '守門：開發版（target 資料夾底下的執行檔）不能寫開機啟動，設定頁顯示原因並反灰', from: 'tray.test.mjs:44' },
    { op: 'has', pat: '開機啟動目前指向另一份 ASN，打勾後會改成這一份', why: '守門：開機啟動項指向另一份還在的 ASN 時，設定頁只多提示一句，不反灰、不擋打勾（#3191）', from: 'tray.test.mjs:48' },
  ],
  'app/src-tauri/src/logging/ui_log.rs': [
    { op: 'has', pat: 'info [elog] ', why: '#2104 Rust 端：[elog] 前綴、輪替檔、寫檔出口遮 email 都在原始碼裡', from: 'log-guard-2104.test.mjs:68', msg: 'elog 那一行少了 [elog] 前綴' },
    { op: 'has', pat: '"ui.log.1"', why: '#2104 Rust 端：[elog] 前綴、輪替檔、寫檔出口遮 email 都在原始碼裡', from: 'log-guard-2104.test.mjs:69', msg: '少了輪替檔 ui.log.1' },
    { op: 'match', pat: /pub fn existing\(dir: &Path\)[^{]*\{\s*let p = path\(dir\);\s*if p\.is_file\(\)/, why: '路徑由後端決定：前端不帶參數；Rust 指令沒有路徑參數、只開機器資料夾的 ui.log', from: 'view-log.test.mjs:90', lf: true },
  ],
  'app/src-tauri/src/shell/updater.rs': [
    { op: 'match', pat: /pub async fn update_install\([^)]*\)[^{]*\{\s*install_from\(app, st, pending, Trigger::Local\)/, why: 'Rust 端：命令登錄、回報迴圈取走旗標後走內建更新器、結果回報；不經 AI', from: 'remote-update.test.mjs:74', msg: '本機按鈕也走 install_from', lf: true },
    { op: 'match', pat: /st\.shot\.is_some\(\)/, why: '接線：設定頁開關與立即檢查、存檔欄位、--shot 不檢查、Rust 指令註冊', from: 'update.test.mjs:132', msg: 'Rust 端也擋 --shot' },
  ],
  'app/src-tauri/src/view/view_d.rs': [
    { op: 'match', pat: /pub async fn start_view[\s\S]*?parse_scope\(scope\)\?/, why: 'view_d 的核心：手機要打字先確認過那台的指紋、電腦版 start 走同一個核心', from: 'android.test.mjs:567', lf: true },
    { op: 'notMatch', pat: /INPUT_NOT_ON_MOBILE/, why: 'view_d 的核心：手機要打字先確認過那台的指紋、電腦版 start 走同一個核心', from: 'android.test.mjs:568', lf: true },
    { op: 'match', pat: /let old_fp = was_confirmed\.then\(\|\| crate::device_id::fp_grouped\(&old_pub\)\);/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:354', msg: '原本那把沒確認過就不給它的指紋', lf: true },
    { op: 'match', pat: /phone_key_changed_text\(&clean_machine\(Some\(local_name\)\), old_fp\.as_deref\(\), &crate::device_id::fp_grouped\(&to_pub\)\)/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:355', lf: true },
    { op: 'notMatch', pat: /phone_key_changed_text\(&machine/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:356', msg: '不用後台這次給的名字', lf: true },
    { op: 'match', pat: /v\["confirmed"\]/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:357', lf: true },
    { op: 'match', pat: /if phone && scope == Scope::Input && !crate::device_id::phone_input_allowed\(/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:368', lf: true },
  ],
  'app/src-tauri/src/view/view_remote.rs': [
    { op: 'match', pat: /\{who\}的金鑰和這支手機記住的不一樣（\{fps\}），已經擋下。/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:350', lf: true },
    { op: 'match', pat: /Some\(old\) => format!\("原本的指紋 \{old\}，現在是 \{new_fp\}"\)/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:351', lf: true },
    { op: 'match', pat: /None => format!\("現在的指紋是 \{new_fp\}"\)/, why: 'Rust：金鑰變了的說法帶原本與新的完整指紋、名字用本機記住的；手機的開始資料只帶 confirmed 與節點、不帶指紋；五個命令登記在手機清單', from: 'mobile-known-peers.test.mjs:352', lf: true },
  ],
  'app/src-tauri/src/shell/wins.rs': [
    { op: 'has', pat: 'const PANEL_KINDS: [&str; 3] = ["guide", "setting", "fpshow"]', why: '守門（Rust）：open_panel／close_panels 有註冊、只認兩種視窗、外框設定與截圖涵蓋', from: 'panels.test.mjs:144', lf: true },
    { op: 'has', pat: 'const DOCKABLE_PANELS: [&str; 2] = ["guide", "setting"]', why: '守門（Rust）：open_panel／close_panels 有註冊、只認兩種視窗、外框設定與截圖涵蓋', from: 'panels.test.mjs:145', lf: true },
    { op: 'match', pat: /pub fn decorations_for\(label: &str, native: bool\) -> bool \{\s*native && \(label == "list" \|\| label\.starts_with\("chat-"\) \|\| is_panel_label\(label\)\)\s*\}[\s\S]*?pub fn set_frame\([\s\S]*?if decorations_for\(&label, true\) \{/, why: '守門（Rust）：open_panel／close_panels 有註冊、只認兩種視窗、外框設定與截圖涵蓋', from: 'panels.test.mjs:146', msg: '切換外框時指引、設定視窗也跟著改（條件在 decorations_for、set_frame 要用它）', lf: true },
    { op: 'has', pat: '.disable_drag_drop_handler()', why: '守門（Rust）：open_panel／close_panels 有註冊、只認兩種視窗、外框設定與截圖涵蓋', from: 'panels.test.mjs:148', lf: true },
    { op: 'match', pat: /if !is_current_round\(round\)/, why: '接線守門：小窗頁聽兩種事件、先要快照、取消走既有指令；Rust 端不搶焦點不進工作列、結束會關', from: 'setup-progress.test.mjs:74', lf: true },
    { op: 'notMatch', pat: /ShowWindow/, why: '不自己呼叫 Win32 顯示視窗', from: 'toast-no-activate.test.mjs:29', lf: true },
    { op: 'match', pat: /WindowEvent::Destroyed[\s\S]{0,80}forget\(/, why: '#1953 toast_painted 登記成指令、Painted 狀態有註冊，且只在電腦端', from: 'toast-painted.test.mjs:23', msg: '關窗要清掉記錄', lf: true },
  ],
}
