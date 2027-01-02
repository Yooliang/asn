//! ASN 即時通（Tauri 2）：金鑰、anon 金鑰、收發室 HTTP／WebSocket、心跳檔、設定與對話存檔都在 Rust 端；
//! 前端（ui/）只拿得到「信件與名單」，拿不到任何金鑰。
//! 電腦版（desktop）與安卓版共用同一份：電腦端才有的模組都掛 `#[cfg(desktop)]`，手機建置不編譯（設計見 docs/design/ANDROID.md）。
// 手機版沒有電腦端的功能，那些共用程式裡只給電腦用的函式在手機建置會變成「沒人叫」：不當成警告
#![cfg_attr(not(desktop), allow(dead_code, unused_variables, unused_imports))]
// 無視窗版（沒有 gui）不編視窗與指令那一半，留下的共用函式與型別在這裡看起來「沒人叫」：不當成警告
#![cfg_attr(not(feature = "gui"), allow(dead_code, unused_variables, unused_imports))]
// 寫不進去就略過的列印巨集 elog!／olog!（標準的 eprintln／println 寫失敗會 panic，release 是 panic=abort 會閃退，見 elog.rs）
// 要放在所有模組之前，後面的模組才看得到這兩個巨集
#[macro_use]
mod elog;
// 模組私有的全域格子＋設定函式的巨集（log_dir_cell!／user_off_switch!／drop_node_fn!）：同樣要放在用到它們的模組之前
#[macro_use]
mod cell_macros;
mod settings;
// ---- 手機與電腦都有的模組 ----
#[path = "util/err_code.rs"] mod err_code;
#[path = "accounts/account.rs"] #[cfg(feature = "gui")]
mod account;
#[path = "accounts/web_idle.rs"] #[cfg(feature = "gui")] mod web_idle;
#[path = "accounts/account_security.rs"] #[cfg(feature = "gui")] mod account_security;
#[path = "util/one_line.rs"] mod one_line;
#[path = "paths/appdir.rs"] mod appdir;
#[path = "media/attach.rs"] mod attach;
#[path = "media/attach_cache.rs"] #[cfg_attr(not(feature = "gui"), allow(dead_code))]
mod attach_cache;
#[path = "media/download_mark.rs"] mod download_mark; #[path = "media/saved_loc.rs"] #[allow(dead_code)] mod saved_loc;
#[path = "accounts/auth.rs"] mod auth;
#[path = "accounts/auth_notice.rs"] mod auth_notice;
#[path = "media/avatar.rs"] mod avatar;
#[path = "mailroom/bell.rs"] mod bell; #[cfg(test)] #[path = "mailroom/clock_set_back_tests.rs"] mod clock_set_back_tests; #[path = "mailroom/ws_dial.rs"] mod ws_dial; #[path = "mailroom/link_core.rs"] mod link_core; #[path = "mailroom/link_run.rs"] mod link_run; #[path = "mailroom/link_uplink.rs"] mod link_uplink; #[path = "mailroom/link_asks.rs"] mod link_asks; #[path = "mailroom/link_mail.rs"] mod link_mail; #[cfg(test)] #[path = "mailroom/link_asks_tests.rs"] mod link_asks_tests; #[cfg(test)] #[path = "mailroom/link_mail_tests.rs"] mod link_mail_tests; #[path = "mailroom/poll_pace.rs"] mod poll_pace; #[cfg(test)] #[path = "mailroom/poll_pace_tests.rs"] mod poll_pace_tests; #[cfg(test)] #[path = "mailroom/link_core_tests.rs"] mod link_core_tests; #[cfg(test)] #[path = "mailroom/link_run_tests.rs"] mod link_run_tests; #[cfg(test)] #[path = "mailroom/both_paths_8885_tests.rs"] mod both_paths_8885_tests; #[path = "mailroom/room_cursor.rs"] mod room_cursor; #[cfg(test)] #[path = "mailroom/room_cursor_tests.rs"] mod room_cursor_tests;
#[path = "mailroom/inbox_ledger.rs"] mod inbox_ledger; #[cfg(test)] #[path = "mailroom/inbox_ledger_tests.rs"] mod inbox_ledger_tests; #[path = "util/file_lock.rs"] mod file_lock; #[cfg(any(test, desktop))] #[path = "util/handed.rs"] mod handed; #[path = "mailroom/ledger_answer.rs"] mod ledger_answer; #[path = "mailroom/ledger_accounts.rs"] mod ledger_accounts; #[cfg(test)] #[path = "mailroom/ledger_accounts_tests.rs"] mod ledger_accounts_tests; #[path = "mailroom/ledger_files.rs"] mod ledger_files; #[path = "mailroom/ledger_cloud.rs"] mod ledger_cloud; #[path = "mailroom/ledger_desk.rs"] mod ledger_desk; #[path = "mailroom/ledger_hand.rs"] mod ledger_hand; #[cfg(test)] #[path = "mailroom/ledger_hand_tests.rs"] mod ledger_hand_tests; #[path = "mailroom/ledger_upkeep.rs"] mod ledger_upkeep; #[path = "mailroom/ledger_pace.rs"] mod ledger_pace; #[cfg(any(test, feature = "gui"))] #[path = "mailroom/ledger_screen.rs"] mod ledger_screen; #[cfg(test)] #[path = "mailroom/ledger_screen_tests.rs"] mod ledger_screen_tests; #[cfg(test)] #[path = "mailroom/ledger_screen_bridge_tests.rs"] mod ledger_screen_bridge_tests; #[cfg(test)] #[path = "mailroom/ledger_kit_tests.rs"] mod ledger_kit_tests; #[cfg(test)] #[path = "mailroom/ledger_files_tests.rs"] mod ledger_files_tests; #[cfg(test)] #[path = "mailroom/ledger_cloud_tests.rs"] mod ledger_cloud_tests; #[cfg(test)] #[path = "mailroom/ledger_desk_tests.rs"] mod ledger_desk_tests; #[cfg(test)] #[path = "mailroom/ledger_process_tests.rs"] mod ledger_process_tests; #[cfg(test)] #[path = "mailroom/ledger_upkeep_tests.rs"] mod ledger_upkeep_tests; #[cfg(desktop)] #[path = "mailroom/ledger_rooms.rs"] mod ledger_rooms; #[cfg(desktop)] #[path = "mailroom/letter_post.rs"] mod letter_post; #[cfg(test)] #[path = "mailroom/letter_post_tests.rs"] mod letter_post_tests; #[path = "mailroom/ledger_undone.rs"] mod ledger_undone; #[cfg(test)] #[path = "mailroom/ledger_undone_tests.rs"] mod ledger_undone_tests; #[cfg(test)] #[path = "mailroom/ledger_person_tests.rs"] mod ledger_person_tests; #[cfg(test)] #[path = "mailroom/ledger_mailbox_tests.rs"] mod ledger_mailbox_tests; #[path = "mailroom/catch_up.rs"] mod catch_up; #[cfg(test)] #[path = "mailroom/catch_up_tests.rs"] mod catch_up_tests;
#[cfg(desktop)] #[path = "mailroom/presence_conn.rs"] mod presence_conn; #[cfg(desktop)] #[path = "mailroom/presence_wire.rs"] mod presence_wire; #[cfg(desktop)] #[path = "mailroom/presence_pace.rs"] mod presence_pace; #[cfg(desktop)] #[path = "mailroom/presence_view.rs"] mod presence_view; #[cfg(desktop)] #[path = "mailroom/presence_run.rs"] mod presence_run;
#[cfg(test)] #[path = "mailroom/presence_conn_tests.rs"] mod presence_conn_tests; #[cfg(test)] #[path = "mailroom/presence_wire_tests.rs"] mod presence_wire_tests; #[cfg(test)] #[path = "mailroom/presence_pace_tests.rs"] mod presence_pace_tests; #[cfg(test)] #[path = "mailroom/presence_view_tests.rs"] mod presence_view_tests; #[cfg(test)] #[path = "mailroom/presence_run_tests.rs"] mod presence_run_tests;
#[path = "paths/datadir.rs"] mod datadir; #[path = "paths/carry.rs"] mod carry; #[path = "paths/person.rs"] mod person; #[path = "paths/own_data.rs"] mod own_data;
#[cfg(test)] #[path = "util/test_guard.rs"]
mod test_guard;
#[path = "device/device_login.rs"] mod device_login; #[path = "device/cloud_node.rs"] mod cloud_node; #[path = "device/cloud_claim.rs"] mod cloud_claim; #[cfg(all(test, desktop))] #[path = "device/cloud_claim_tests.rs"] mod cloud_claim_tests; #[cfg(all(test, desktop))] #[path = "device/cloud_node_tests.rs"] mod cloud_node_tests;
#[path = "util/envc.rs"] mod envc; #[path = "util/i18n.rs"] mod i18n;
#[path = "util/private_fs.rs"] mod private_fs;
mod flags;
#[path = "shell/first_run.rs"] #[cfg(desktop)]
mod first_run;
#[path = "mailroom/heartbeat.rs"] mod heartbeat;
#[path = "mailroom/self_windows.rs"] #[cfg(desktop)]
mod self_windows;
#[path = "mailroom/open_request.rs"] mod open_request;
#[path = "paths/home.rs"] mod home; #[path = "paths/appimage.rs"] mod appimage; #[path = "paths/bundled.rs"] #[cfg(desktop)] mod bundled;
#[path = "device/identity.rs"] mod identity; #[path = "device/people.rs"] mod people;
#[path = "mailroom/invite_link.rs"] mod invite_link;
#[path = "accounts/lastlogin.rs"] mod lastlogin;
#[path = "mailroom/names.rs"] mod names;
// 系統通知與寄件名保留字的判斷（純函式，電腦與手機都編；橋、改名驗證、relay 都用）
#[path = "mailroom/notice_name.rs"] mod notice_name;
#[path = "util/model_id.rs"] mod model_id;   // 模型代號的統一格式（#2386）：各平台共用，不加 cfg
#[path = "shell/nowin.rs"] mod nowin;
#[path = "util/timeutil.rs"] mod timeutil;
#[path = "util/env_table.rs"] mod env_table;   // 環境變數表的型別名（EnvVars、ChildEnv）：只給型別名字，行為不變
#[path = "util/key_tables.rs"] mod key_tables; // 信件編號／告警類別為鍵的表與集合的型別名：只給型別名字，行為不變
#[path = "media/nowplaying.rs"] mod nowplaying;
mod relay;
mod site_releases;
mod partner;   // 夥伴代號型別與目錄接口（#2479）：各平台都編，還沒接線
#[path = "mailroom/partner_repo.rs"] #[cfg(desktop)]
mod partner_repo;   // 夥伴工作資料夾對應的 GitHub 倉庫（#1776）：只讀 .git 設定檔，不碰網路
pub mod rt;
// ---- 安卓版專屬 ----
#[path = "android/android.rs"] #[cfg(target_os = "android")]
mod android;
// ---- 只有電腦版有的模組（內建收發室橋、開 Claude／Codex 視窗與切換模型、密碼小幫手、Claude 帳號與外掛、用量、聽歌狀態、截圖、語音、系統匣、自動更新、多視窗）。
// 手機建置不編譯它們；守門測試 test/ui/android.test.mjs 會檢查每一個都掛著 cfg(desktop) ----
#[path = "accounts/acct_remote.rs"] #[cfg(desktop)]
mod acct_remote;
#[path = "accounts/headless_acct.rs"] #[cfg(desktop)]
mod headless_acct;   // 無視窗版回報使用中的 Claude 帳號（#2856）；電腦版走 setup.rs 的迴圈
#[cfg(desktop)]
mod statusline_restore;
#[path = "view/term_remote.rs"] #[cfg(desktop)]
mod term_remote;
#[path = "view/perm_remote.rs"] #[cfg(desktop)]
mod perm_remote;
#[path = "view/perm_login_reply.rs"]
mod login_code_reply;
#[path = "view/ask_show_cap.rs"] #[cfg(any(term_host, not(desktop), test))]
mod ask_show_cap;
#[path = "device/fp_show.rs"] #[cfg(all(desktop, feature = "gui"))]
mod fp_show;
#[path = "device/device_id.rs"] mod device_id;
#[path = "shell/boottime.rs"] #[cfg(any(target_os = "android", desktop, feature = "gui", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod boottime;
#[path = "device/key_bind.rs"] mod key_bind;
#[path = "device/known_pick.rs"] #[cfg(any(target_os = "android", feature = "gui", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod known_pick;
#[path = "device/known_ask.rs"] #[cfg(any(target_os = "android", feature = "gui", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod known_ask;
#[path = "device/node_rotate.rs"] #[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod node_rotate;
// 手機「記住這台」「忘記」要本人在這支手機上驗證過的一次性憑證（外殼驗證通過才寫憑證檔）
#[path = "device/consent.rs"] #[cfg(any(target_os = "android", test))]
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
mod consent;
// 位元組轉小寫十六進位（全專案共用：憑證、四選一題目、各處雜湊字串）：各平台都編，不加 cfg
#[path = "util/hex_lower.rs"] mod hex_lower;
// 字串截到最多幾個字元（ACP 引擎、名單、終端提示判讀共用）：各平台都編，不加 cfg
#[path = "util/text_clip.rs"] mod text_clip;
#[path = "util/json_state.rs"] mod json_state;   // 讀「沒有檔就用預設值」的 JSON 狀態檔（認得的電腦、用過的觀看編號共用）：壞了與讀不了都回錯誤，不當成空的
#[path = "util/rand_id.rs"] mod rand_id;   // 隨機 UUID（第 4 版）：寄信編號、群組回覆通知、觀看編號共用
// 用相機掃電腦畫面上的 QR code 核對指紋：QR 內容格式、掃到的字的判斷（兩端共用）；電腦版另外負責排出 QR 的格子
#[path = "device/fp_scan.rs"] #[allow(dead_code)]
mod fp_scan;
// #933 PR-5b：手機替電腦登入裝置碼型 CLI 的請求與回傳格式（電腦、手機共用）
#[path = "device/device_relay.rs"] mod device_relay;
#[path = "android/android_keywrap.rs"] mod android_keywrap;
#[path = "device/secret_file.rs"] mod secret_file;
#[path = "device/keystore.rs"] mod keystore;
#[path = "view/view_handshake.rs"] mod view_handshake;
#[path = "view/view_log.rs"] mod view_log;   // 握手紀錄的一行格式（#1700，兩端共用）
#[path = "view/view_frame.rs"] mod view_frame;
#[path = "view/term_frame.rs"] mod term_frame;
#[path = "view/view_stream.rs"] #[cfg(desktop)]
mod view_stream;
#[path = "view/view_seen.rs"] #[cfg(desktop)]
mod view_seen;
#[path = "view/live_port.rs"] #[cfg(desktop)] mod live_port;   // 被看那台讀畫面、交字、查開關（兩版同一份）
#[path = "view/headless_view.rs"] #[cfg(desktop)] mod headless_view;   // 無視窗版接上看畫面輪詢（#2863）
#[path = "view/view_poll.rs"] #[cfg(desktop)] mod view_poll;   // 被看那台的輪詢主體（#2862）：不掛 gui，桌面與無視窗橋共用
#[path = "view/view_wake.rs"] #[cfg(desktop)] mod view_wake;   // 被看那台的輪詢：門鈴一響就醒（#1762）
#[path = "view/view_remote.rs"] mod view_remote;
#[path = "view/view_d.rs"] #[cfg(feature = "gui")]
mod view_d;   // 看別台畫面（D）的共用核心：電腦與手機的命令都呼叫它
#[path = "device/presence.rs"] #[cfg(all(desktop, feature = "gui"))]
mod presence;
#[path = "view/view_input.rs"] mod view_input;   // 打字的反向通道（判斷與密碼學）：電腦與手機都會打字（#1378）
#[path = "view/view_d_input.rs"] #[cfg(feature = "gui")]
mod view_d_input;   // 打字的那台（D）的共用部分：開著的打字、送字、補送
#[path = "device/input_consent.rs"] #[cfg(desktop)]
mod input_consent;
#[cfg(feature = "gui")]
#[cfg(desktop)]
mod ads;
#[cfg(desktop)]
mod agent_setup;
#[path = "logging/work_log.rs"] #[cfg(desktop)]
mod work_log;
#[cfg(desktop)]
mod agent_tools;
#[cfg(desktop)]
pub mod askpass;
pub mod secret_remote;
#[cfg(desktop)]
mod bridge;
#[cfg(test)] #[path = "util/golden_util.rs"]
mod golden_util;
#[cfg(desktop)]
pub mod headless;
#[path = "shell/headless_remote.rs"] #[cfg(desktop)] mod headless_remote;   // asn-bridge remote on|off|status（#2863）：無視窗橋的遠端管理開關
#[path = "shell/login_phone.rs"] #[cfg(desktop)] mod login_phone; #[path = "shell/self_update.rs"] #[cfg(desktop)] mod self_update;   // 無視窗橋從手機遠端更新自己（#2863）
#[cfg(desktop)]
pub mod inbox_mode;
// 往資料夾裡的記錄檔加一行、超過上限只留後半（安裝記錄與 mux 記錄共用）
#[path = "logging/capped_log.rs"] #[cfg(desktop)]
mod capped_log;
#[cfg(desktop)]
pub mod cli;
#[path = "vendors/claude/claude_accounts.rs"] #[cfg(desktop)]
mod claude_accounts;
#[path = "vendors/claude/claude_dirs.rs"] #[cfg(desktop)]
mod claude_dirs;   // 這台電腦的 Claude 設定資料夾（asn#3061）
#[path = "vendors/claude/claude_json.rs"] #[cfg(desktop)]
mod claude_json;
#[path = "vendors/claude/compact_window.rs"] #[cfg(desktop)]
mod compact_window;
#[path = "vendors/claude/claude_login.rs"] #[cfg(desktop)]
mod claude_login;
#[path = "vendors/claude/claude_mod.rs"] #[cfg(desktop)]
mod claude_mod;
#[path = "vendors/claude/claude_quota.rs"] #[cfg(desktop)]
mod claude_quota; #[path = "vendors/claude/claude_install.rs"] #[cfg(desktop)] pub(crate) mod claude_install;
#[path = "quota/quota_core.rs"] #[cfg(desktop)]
mod quota_core;
#[path = "mailroom/cloud_invite.rs"] #[cfg(feature = "gui")]
mod cloud_invite;
#[path = "vendors/codex/codex_accounts.rs"] #[cfg(desktop)]
mod codex_accounts; #[path = "vendors/codex/codex_library.rs"] #[cfg(desktop)] mod codex_library;
#[path = "vendors/codex/codex_quota.rs"] #[cfg(desktop)]
mod codex_quota; #[path = "vendors/codex/codex_install.rs"] #[cfg(desktop)] pub(crate) mod codex_install;
#[path = "vendors/gemini/gemini_quota.rs"] #[cfg(desktop)]
mod gemini_quota; #[path = "vendors/gemini/agy_install.rs"] #[cfg(desktop)] pub(crate) mod agy_install;
#[path = "vendors/muse/muse_models.rs"] #[cfg(desktop)] mod muse_models; #[path = "vendors/grok/grok_models.rs"] #[cfg(desktop)] mod grok_models; #[path = "vendors/pi/pi_model_parse.rs"] #[cfg(desktop)] mod pi_model_parse;
#[path = "vendors/muse/quota.rs"] #[cfg(desktop)] mod muse_quota;
#[path = "vendors/deepseek/deepseek_balance.rs"] #[cfg(all(desktop, any(feature = "gui", test)))]
mod deepseek_balance;
#[path = "quota/quota_readers.rs"] #[cfg(desktop)]
mod quota_readers;
#[path = "vendors/claude/claude_extra.rs"] #[cfg(desktop)]
mod claude_extra;
#[path = "vendors/adapter.rs"] #[cfg(desktop)] mod vendor_adapter; #[path = "vendors/codex/adapter.rs"] #[cfg(desktop)] mod vendor_codex; #[path = "vendors/gemini/agy.rs"] #[cfg(desktop)] mod vendor_agy; #[path = "vendors/grok/adapter.rs"] #[cfg(desktop)] mod vendor_grok; #[path = "vendors/grok/grok_quota.rs"] #[cfg(desktop)] mod grok_quota; #[path = "vendors/minimax/minimax_quota.rs"] #[cfg(desktop)] mod minimax_quota; #[path = "vendors/minimax/minimax_accounts.rs"] #[cfg(desktop)] mod minimax_accounts; #[path = "vendors/minimax/minimax_report.rs"] #[cfg(desktop)] mod minimax_report; #[path = "vendors/gemini/agy_quota.rs"] #[cfg(desktop)] mod agy_quota; #[path = "vendors/quota_sources.rs"] #[cfg(desktop)] mod vendor_quota; #[path = "vendors/report_rows.rs"] #[cfg(desktop)] mod vendor_rows; #[path = "vendors/claude/claude_report.rs"] #[cfg(desktop)] mod claude_report; #[path = "vendors/codex/codex_report.rs"] #[cfg(desktop)] mod codex_report; #[path = "vendors/grok/grok_report.rs"] #[cfg(desktop)] mod grok_report; #[path = "vendors/gemini/gemini_report.rs"] #[cfg(desktop)] mod gemini_report; #[path = "vendors/minimax/adapter.rs"] #[cfg(desktop)] mod vendor_minimax; #[path = "vendors/minimax/minimax_models.rs"] #[cfg(desktop)] mod minimax_models; #[path = "vendors/adapter_tests.rs"] #[cfg(test)] mod vendor_adapter_tests; #[cfg(test)] #[path = "vendors/gemini/agy_allow.rs"] mod vendor_agy_allow; #[cfg(test)] #[path = "vendors/gemini/agy_allow_tests.rs"] mod vendor_agy_allow_tests;
#[path = "vendors/gemini/gemini_session.rs"] #[cfg(desktop)]
mod gemini_session;
#[path = "vendors/grok/grok_accounts.rs"] #[cfg(desktop)]
mod grok_accounts;
#[cfg(desktop)]
mod launch;
#[path = "media/shot.rs"] #[cfg(feature = "gui")]
#[cfg(desktop)]
mod shot;
#[path = "media/stt.rs"] #[cfg(feature = "gui")]
#[cfg(desktop)]
mod stt;
#[path = "shell/tray.rs"] #[cfg(feature = "gui")]
#[cfg(desktop)]
mod tray;
#[cfg(feature = "gui")]
#[cfg(desktop)]
pub mod guard;   // ASN 意外關閉時自動重開（工作排程每 5 分鐘跑 asn.exe --guard；預設關，todo-next-191 B1）
#[path = "media/tts.rs"] #[cfg(feature = "gui")]
#[cfg(desktop)]
mod tts;
#[path = "logging/log_report.rs"] #[cfg(feature = "gui")]
mod log_report;   // 電腦與手機共用（#2129 ②）：送記錄給開發者的預覽與寄出，遮罩只在這一層
#[path = "shell/relaunch.rs"] #[cfg(feature = "gui")]
#[cfg(desktop)]
mod relaunch;   // 重新啟動 ASN 的共用流程（#2204）：先確認執行檔、收橋、開新程序，開不起來不結束
#[path = "logging/ui_log.rs"] #[cfg(feature = "gui")]
mod ui_log;   // 電腦與手機共用（#2129 ①）：手機的 ui_log 指令與其他記錄都走同一個 append
#[path = "shell/updater.rs"] #[cfg(feature = "gui")]
#[cfg(desktop)]
mod updater;
#[path = "accounts/login_watch.rs"] #[cfg(desktop)]
mod login_watch;
#[path = "vendors/claude/claude_usage.rs"] #[cfg(desktop)]
mod usage;
#[path = "media/voicecfg.rs"] #[cfg(desktop)]
mod voicecfg; #[cfg(target_os = "android")] #[path = "android/widget_jni.rs"] mod widget_jni;
#[path = "shell/wins.rs"] #[cfg(feature = "gui")] #[cfg(desktop)]
mod wins;
#[path = "quota/quota_widget.rs"] #[cfg(any(feature = "gui", test))] mod quota_widget;
#[path = "shell/webview_watch.rs"] #[cfg(any(feature = "gui", test))]
#[cfg(desktop)] mod webview_watch;
#[path = "shell/input_method.rs"] #[cfg(all(target_os = "linux", any(feature = "gui", test)))] mod input_method;

use relay::Relay;
use serde::Serialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
#[cfg(feature = "gui")]
use tauri::{AppHandle, Emitter, Manager, State};

#[path = "lib/relay_cmds.rs"]
mod relay_cmds;
#[path = "lib/quota_cmds.rs"]
mod quota_cmds;
#[path = "lib/remote_setup.rs"]
mod remote_setup;
#[path = "lib/partner_cmds.rs"]
mod partner_cmds;
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[path = "lib/live_partner.rs"]
mod live_partner;
#[path = "lib/doing_watch.rs"] #[cfg(feature = "gui")] mod doing_watch;
#[path = "mailroom/link_doing.rs"] mod link_doing;
#[path = "lib/doing_cmds.rs"] #[cfg(all(desktop, feature = "gui"))] mod doing_cmds;
#[cfg(feature = "gui")]
#[cfg(desktop)]
#[path = "lib/usage_cmds.rs"]
mod usage_cmds;
#[path = "lib/view_backend.rs"]
mod view_backend;
#[path = "lib/view_poller.rs"]
mod view_poller;
#[path = "lib/term_view_cmds.rs"]
mod term_view_cmds;
#[path = "lib/window_front.rs"] mod window_front;
#[path = "lib/term_cmds.rs"]
mod term_cmds;
#[path = "lib/system_cmds.rs"]
mod system_cmds;
#[path = "lib/relay_ui_cmds.rs"]
mod relay_ui_cmds;
#[cfg(feature = "gui")] #[path = "lib/ledger_screen_cmds.rs"] mod ledger_screen_cmds;
#[path = "lib/settings_cmds.rs"]
mod settings_cmds;
#[cfg(feature = "gui")]
#[path = "lib/setup.rs"]
mod setup;
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::partner_cmds::{agent_models, claude_takeover_query, claude_takeover_run, launch_cwd_browse, launch_cwd_candidates, launch_prefs_get, local_windows, model_switch_query, model_switch_run, partner_commands_local, partner_launch_local, partner_repo, pi_models, pi_providers, pi_setup_install, pi_setup_remove, pi_setup_status, subagents_query, task_manager_list, task_manager_restart_asn, task_manager_restart_mux, tasks_query, term_read, term_send};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::quota_cmds::{acct_remote_allow_get, acct_remote_apply, acct_remote_decline, acct_remote_list, acct_remote_pending, acct_remote_request, acct_remote_status, acct_roster, agent_setup_cancel, agent_setup_plan, agent_setup_remote_allow_get, agent_setup_remote_allow_set, agent_setup_token_fn, quota_minimax_add, quota_minimax_remove, quota_readers_get, quota_readers_set, quota_share_create, quota_share_revoke, start_acct_incoming};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::relay_cmds::{InviteInbox, deliver_invite, invite_pending, relay_ack, relay_group, relay_inbox, relay_list, relay_room_post, relay_room_read, relay_rooms};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::relay_cmds::{acct_remote_report, login_turned, relay_launch, relay_launchers, report_accounts};
#[allow(unused_imports)]
pub(crate) use self::relay_cmds::{relay_of};
#[allow(unused_imports)]
#[cfg(desktop)]
use self::relay_ui_cmds::{SaveDir};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::relay_ui_cmds::{relay_attachment_fetch, relay_avatar, relay_chat_history, relay_device_replace, relay_device_replace_candidates, relay_device_replace_dismiss, relay_partner_avatar, relay_partner_list, relay_partner_note, relay_partner_succeed, relay_read_sync, relay_send, relay_send_attachment, relay_sent_status, relay_set_avatar};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::relay_ui_cmds::{relay_attachment_open, relay_attachment_reveal, relay_attachment_save, relay_attachment_saved_state, relay_partner_archive, relay_partner_op, relay_partner_ops, relay_partner_usage_since};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub(crate) use self::relay_ui_cmds::{ATTACH_CACHE_CLEARED, attach_cache_of, clear_attach_cache};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::remote_setup::{agent_setup_start, claude_login_failed, claude_relogin_evidence, remote_setup_log, report_relogin, run_remote_device_login, run_remote_relogin, run_remote_setup};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::settings_cmds::{device_name_align, quit_app, set_foreground, set_presence, settings_patch, store_load, store_save};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::settings_cmds::{bridge_fill_keyless, bridge_remove_keyless, bridge_retry_partner_sync, bridge_retry_roster, bridge_retry_sys_alert, bridge_retry_term_fetch, bridge_set_auto_resume, bridge_set_compact_handoff, bridge_set_enabled, bridge_set_screen_watch, bridge_set_status_nudge, bridge_set_term_server, bridge_set_unaddressed_to, bridge_status, bridge_takeover, cli_info, compact_handoff_request, set_now_playing, voice_cfg_get, voice_cfg_set};
#[allow(unused_imports)]
pub(crate) use self::settings_cmds::{follow_self_rename};
#[allow(unused_imports)]
#[cfg(desktop)]
use self::system_cmds::{RelayLogPaths, open_in_file_manager, open_with_system};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::system_cmds::{capture_ui_ready, log_report_preview, log_report_send, open_link, shot_frontend_log, ui_log};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::system_cmds::{launch_prefs_set, open_machine_log_dir, open_ui_log, open_url, relay_log_paths};
#[allow(unused_imports)]
#[cfg(desktop)]
pub use self::system_cmds::{machine_log_dir, machine_log_dir_for};
#[allow(unused_imports)]
pub(crate) use self::system_cmds::{link_allowed};
#[allow(unused_imports)]
#[cfg(all(not(windows), desktop))]
pub(crate) use self::system_cmds::{spawn_browser};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub(crate) use self::system_cmds::{open_in_browser};
#[allow(unused_imports)]
#[cfg(windows)]
pub(crate) use self::system_cmds::{spawn_browser};
#[allow(unused_imports)]
#[cfg(all(desktop, feature = "gui"))]
use self::term_cmds::{start_perm_remote_poller, start_term_remote_poller};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::term_cmds::{auto_resume_status, launch_cwd_add, launch_cwd_remove, missed_models, partner_notices, partner_notices_active, term_adopt, term_adopt_candidates, term_adopt_unlock, term_answer, term_env_notice, term_list, term_remote_offer_answer, term_remote_offer_send, term_remote_pending, term_remote_withdraw, term_rename, term_status, term_stop};
#[allow(unused_imports)]
#[cfg(all(desktop, feature = "gui"))]
use self::term_view_cmds::{start_remote_view};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::term_view_cmds::{TermViews, WindowViewPort, term_view_available, term_view_close, term_view_history, term_view_input, term_view_open, term_view_set, term_view_state};
#[allow(unused_imports)]
#[cfg(all(not(desktop), feature = "gui"))]
use self::view_backend::{LiveSink};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::view_backend::{LiveBackend, pair_token, start_device_key_publish, view_backend_see};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::view_backend::{BeingViewed, device_known_forget, device_known_list, device_known_login_ok, device_own_fingerprint, device_own_fingerprint_qr, device_known_restore, device_rename};
#[allow(unused_imports)]
#[cfg(all(desktop, feature = "gui"))]
use self::view_poller::{RemoteInputs, RemoteTarget, spawn_input_resend, start_view_poller};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::view_poller::{ViewNet};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
#[cfg(desktop)]
use self::view_poller::{term_view_remote_available, term_view_remote_input, term_view_remote_set, term_view_remote_start, term_view_remote_stop, term_viewed_stop};

/// 所有視窗共用的瀏覽器啟動參數（必須一致，否則第二扇視窗建不起來）。WebView2 才支援這些參數（自動播放，以及關掉隱藏／被遮住時的計時器節流與背景降權，讓縮在系統匣的名單畫面照常收信）；Linux WebKitGTK 略過。必須與 tauri.conf.json 名單視窗的 additionalBrowserArgs 一字不差（test/rust/window-throttling.test.mjs 守著）。
#[cfg(windows)]
pub const BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion";
#[cfg(all(not(windows), desktop))]
pub const BROWSER_ARGS: &str = "";

pub struct App {
    pub relay: Option<Arc<Relay>>,
    pub init_error: Option<String>,
    pub node: String,
    pub work_dir: PathBuf,
    pub data_dir: PathBuf,
    pub shot: Option<PathBuf>,
    /// 叫醒「正在聽的歌」輪詢（開關切換時立刻讀一次）
    pub now_wake: std::sync::mpsc::Sender<()>,
}

#[derive(Serialize)]
struct StartupInfo {
    node: String,
    window_name: String,
    window_name_custom: bool,
    old_names: Vec<String>,
    error: Option<String>,
    platform: Option<&'static str>,
    needs_login: bool,
    has_node: bool,
    partners_closed: bool,
    last_login: Option<lastlogin::LastLoginView>,
    shot: bool,
    poll_ms: u64,
    roster_ms: u64,
    version: String,
}

fn env_ms(k: &str, d: u64) -> u64 {
    crate::envc::get(k).and_then(|v| v.parse().ok()).unwrap_or(d)
}

#[cfg(feature = "gui")]
#[tauri::command]
fn startup_info(app: State<'_, App>, auth: State<'_, auth::AuthState>) -> StartupInfo {
    StartupInfo {
        node: app.node.clone(),
        window_name: app.relay.as_ref().map(|r| r.window_name()).unwrap_or_default(),
        window_name_custom: read_settings_name(&app.data_dir).is_some(),
        old_names: app.relay.as_ref().map(|r| r.active_names().into_iter().skip(1).collect()).unwrap_or_default(),
        error: app.init_error.clone(),
        platform: crate::relay::platform_name(),
        needs_login: account::needs_login(app.relay.is_some(), auth.status().signed_in || account::shot_without_login(&app.data_dir, app.shot.is_some())) || account::switch::held(&app.data_dir, &auth),
        has_node: app.relay.is_some(),
        partners_closed: account::logout::partners_closed(&app),
        last_login: lastlogin::view(&app.data_dir),
        shot: app.shot.is_some(),
        poll_ms: env_ms("ASN_POLL_MS", 120_000),
        roster_ms: env_ms("ASN_APP_ROSTER_MS", 60_000),
        version: env!("CARGO_PKG_VERSION").into(),
    }
}

#[cfg(feature = "gui")]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(all(not(windows), desktop))]
    {
        // WebKitGTK 在 Xvfb 下用 scrot 擷圖時，不關合成／DMABUF 常拍到空白。
        std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    let args: Vec<String> = std::env::args().collect();
    #[cfg(desktop)]
    let background = args.iter().any(|a| a == tray::BACKGROUND_FLAG);
    let shot = args.iter().position(|a| a == "--shot").and_then(|i| args.get(i + 1)).map(PathBuf::from);
    #[cfg(desktop)]
    let is_shot = shot.is_some();

    // 使用者資料夾合併式遷移（#14 R2）：只做一次、失敗就照舊用舊位置；截圖模式（假家目錄）不做
    if shot.is_none() {
        home::migrate_at_startup();
    }
    let (relay, node, init_error, work_dir, anon, base) = match identity::resolve() {
        Ok(id) => {
            let wd = identity::work_dir(&id.relay_home, &id.node);
            (Some(id.node.clone()), id.node, None, wd, id.anon, Some((id.base_url, id.key)))
        }
        Err(e) => (None, String::new(), Some(e), PathBuf::new(), None, None),
    };
    let _ = relay;
    // panic 先寫進 ui.log 再結束（#1749：panic = "abort"，以前閃退什麼都沒留下）；截圖模式不寫
    #[cfg(desktop)]
    if !is_shot {
        ui_log::install_panic_hook(work_dir.clone());
        ui_log::set_elog_dir(work_dir.clone());   // elog! 也寫進 ui.log（#2104）
    }
    // 工作資料夾不在家目錄底下就記一行 log（只記 log）；截圖模式與沒有節點設定時不記
    #[cfg(desktop)]
    if shot.is_none() && !work_dir.as_os_str().is_empty() {
        bridge::directory_snapshot::log_if_work_dir_outside_home(&work_dir);
    }
    // 自己結束時寫原因用的資料夾（截圖模式不寫）
    #[cfg(desktop)]
    let exit_log_dir = if is_shot { PathBuf::new() } else { work_dir.clone() };

    // --shot 只准連本機假後端（紅線：測試不碰真實 relay）
    if shot.is_some() {
        // 看環境變數指的後台網址（沒有金鑰、模擬新電腦的截圖也要擋住真實後台）
        let u = identity::base_url(crate::envc::get("ASN_RELAY_URL"));
        let ok = u.starts_with("http://127.0.0.1") || u.starts_with("http://localhost");
        if !ok {
            elog!("--shot 只能搭配指向本機假後端的 ASN_RELAY_URL（http://127.0.0.1…）");
            std::process::exit(5);
        }
    }

    let desktop_dir = crate::envc::get_os("ASN_DATA").map(PathBuf::from).unwrap_or_else(|| datadir::startup(&work_dir, shot.is_some()));
    #[cfg(desktop)]
    if let Some(old) = ui_log::after_pid(&args) {
        ui_log::settle_after_pid(old, ui_log::AFTER_PID_WAIT, ui_log::AFTER_PID_EXTRA_WAIT, heartbeat::pid_alive, heartbeat::is_asn_process, |l| ui_log::log_info(&exit_log_dir, l));
    }
    account::drop_old_skip(&desktop_dir, shot.is_some());
    let (data_dir, own_note) = if shot.is_some() || !own_data::in_use(&work_dir) { (desktop_dir.clone(), None) } else { own_data::at_startup(&desktop_dir, &work_dir, &node) };
    settings::init(settings::Roots { data: data_dir.clone(), home: identity::relay_home(), work: (!work_dir.as_os_str().is_empty()).then(|| work_dir.clone()) });
    settings::atomic::sweep_stale_in_background([Some(data_dir.clone()), Some(desktop_dir.clone()), Some(identity::relay_home()), (!work_dir.as_os_str().is_empty()).then(|| work_dir.clone())].into_iter().flatten().collect());
    #[cfg(all(desktop, feature = "gui"))]
    if !is_shot && crate::envc::get_os("ASN_DATA").is_none() {
        let wd = (!work_dir.as_os_str().is_empty()).then_some(work_dir.as_path());
        let now = heartbeat::now_ms() as i64;
        // 家目錄的 ASN 資料夾也要看：沒有節點（wd 是 None）時，舊電腦的 ~/.asn 仍有東西
        let home = identity::relay_home();
        let others: Vec<&std::path::Path> = wd.into_iter().chain(std::iter::once(home.as_path())).collect();
        let o = first_run::run_at_startup(&data_dir, &others, first_run::documents_dir(), now);
        // 記錄要在決定之後才寫（ui.log 會讓 work_dir 變成非空）；以前就決定過的不再記
        if let Some(line) = first_run::log_line(&o) {
            match wd {
                Some(w) => {
                    let _ = ui_log::append(w, &[format!("{} info [ASN] {line}", quota_core::iso_secs(now))]);
                }
                None => elog!("[ASN] {line}"),
            }
        }
    }
    own_note.iter().for_each(|line| elog!("[ASN] {line}"));
    if shot.is_none() {
        person::Person::of(&identity::relay_home(), &node).move_in(heartbeat::now_ms()).iter().for_each(|line| elog!("[ASN] {line}"));
    }
    #[cfg(target_os = "android")]
    {
        let n = secret_file::cleanup_leftover_tmp(&[&identity::relay_home(), &data_dir, &desktop_dir]);
        if n > 0 {
            elog!("[ASN] 清掉 {n} 個上次沒寫完的暫存檔");
        }
    }

    let relay_obj = base.map(|(url, key)| {
        let (name, old) = self::window_name::start_names(&data_dir, &node, |k| std::env::var(k).ok(), heartbeat::now_ms());
        let r = Relay::new(url, key, node.clone(), name);
        r.set_old_names(old);
        Arc::new(r)
    });

    if let Some(r) = &relay_obj {
        if let Some(h) = heartbeat::other_instance(&work_dir, &r.window_name(), std::process::id()) {
            open_request::hand_over(&work_dir, &std::env::args().skip(1).collect::<Vec<_>>(), h.pid);
            elog!("視窗「{}」已經有一個 ASN 在跑（pid {}）", r.window_name(), h.pid);
            #[cfg(desktop)]
            ui_log::log_exit(&exit_log_dir, &format!("同一個視窗名已經有 ASN 在跑（pid {}），這個不開", h.pid));
            std::process::exit(3);
        }
    }

    // 意外關閉自動重開（todo-next-191 B1）：開起來就清掉「正常結束」記號、每分鐘更新心跳給守護看。
    // 放在「同一個視窗名只留一個」之後：被擋下的那個不能蓋掉正在跑的那個的心跳。截圖模式不碰
    #[cfg(desktop)]
    if !is_shot {
        if let Some(gd) = guard::guard_dir() {
            if std::fs::create_dir_all(&gd).is_ok() {
                guard::crash_notice::on_start(&gd, std::process::id(), ui_log::after_pid(&args).is_some(), |l| ui_log::log_info(&exit_log_dir, l));
                let spawned = std::thread::Builder::new().name("asn-guard-alive".into()).spawn(move || {
                    // 有勾、排程卻不在（手動覆蓋安裝時被舊版的解除安裝刪掉）：照設定重建（呼叫 schtasks，所以放在背景執行緒）
                    guard::restore_from_intent();
                    loop {
                        std::thread::sleep(std::time::Duration::from_millis(guard::ALIVE_EVERY_MS));
                        guard::touch_alive(&gd, std::process::id(), heartbeat::now_ms());
                    }
                });
                if let Err(e) = spawned {
                    elog!("自動重開的心跳開不了（不影響啟動）：{e}");
                }
            }
        }
    }

    #[cfg(desktop)]
    let term_data_dir = data_dir.clone();
    #[cfg(desktop)]
    launch::term::set_known_file(work_dir.join(bridge::known::KNOWN_FILE));
    #[cfg(desktop)]
    launch::term::set_login_node(&node, people::same_person(&identity::relay_home(), &node));
    #[cfg(desktop)]
    let terms = Arc::new(launch::term::live(&term_data_dir));
    #[cfg(desktop)]
    launch::term::set_global(terms.clone());
    #[cfg(desktop)]
    launch::term::start_background_partner_watch(terms.clone());
    #[cfg(desktop)]
    self_windows::prune(&self_windows::dir_in(&identity::relay_home()), &heartbeat::process_started_ms);
    #[cfg(desktop)]
    launch::term::screen_watch_set_user_off(bridge::read_settings(&data_dir).screen_watch_off);
    #[cfg(desktop)]
    bridge::refresh_perm_phone(&data_dir);
    #[cfg(desktop)]
    launch::term::start_screen_watch(terms.clone(), &work_dir);
    #[cfg(desktop)]
    launch::term::set_ui_log_dir(&work_dir);
    #[cfg(desktop)]
    launch::pretrust::set_log_dir(&work_dir);
    #[cfg(desktop)]
    claude_login::set_log_dir(&work_dir);
    #[cfg(windows)]
    auth::set_dpapi_log_dir(&exit_log_dir);
    #[cfg(desktop)]
    launch::mux_watch::start(terms.clone(), &work_dir, &term_data_dir, launch::mux_watch::ui_log_fn(&work_dir));
    #[cfg(desktop)]
    launch::term::start_reclaim_retry(terms.clone());
    #[cfg(desktop)]
    if !is_shot && relay_obj.is_some() {
        launch::auto_resume::start(&work_dir, &term_data_dir, launch::mux_watch::ui_log_fn(&work_dir));
    }
    let frame_data_dir = data_dir.clone();
    let bridge_data_dir = data_dir.clone();
    let auto_acct_dir = data_dir.clone();
    #[cfg_attr(not(desktop), allow(unused_mut))]
    let mut auth_state = auth::AuthState::new(auth::default_store(&data_dir));
    // 清掉登入時記一行並發事件（電腦與手機同一個組合；以前只有電腦記，手機清掉登入一個字都不留，#1764）
    {
        let emit: Box<dyn Fn() + Send + Sync> = Box::new(emit_auth_lost);
        #[cfg(desktop)]
        let log = ui_log::signout_logger(exit_log_dir.clone());
        #[cfg(not(desktop))]
        let log = auth_notice::file_signout_logger(if shot.is_some() { PathBuf::new() } else { work_dir.clone() });
        auth_state.on_signout = Some(auth_notice::signout_hook(log, emit));
        auth_state.on_login_change = shot.is_none().then(|| ledger_upkeep::forget_on_login_change(person::home_here("ledger")));
        #[cfg(target_os = "android")]
        {
            auth_state.on_login_change = auth_notice::drop_grant_too(auth_state.on_login_change.take(), data_dir.clone());
        }
        auth_state.on_note = Some(auth_notice::note_logger(if shot.is_some() { PathBuf::new() } else { work_dir.clone() }));
        auth_state.on_trouble = Some(Box::new(emit_auth_lost));
        auth_notice::set_log_dir(&if shot.is_some() { PathBuf::new() } else { work_dir.clone() });
    }
    if shot.is_some() {
        if let Some(email) = crate::flags::test_var("ASN_SHOT_LOGIN") {
            if !email.trim().is_empty() {
                auth_state.seed_shot_session(email.trim());
            }
        }
    }
    #[cfg(desktop)]
    account::logout::at_startup(is_shot, &work_dir, &term_data_dir, &auth_state);
    let (now_wake, now_wake_rx) = std::sync::mpsc::channel::<()>();
    #[cfg(desktop)]
    let now_wake_rx = std::sync::Mutex::new(Some(now_wake_rx));
    #[cfg(not(desktop))]
    drop(now_wake_rx);   // 手機版不讀系統媒體，沒有聽歌輪詢
    let state = App { relay: relay_obj.clone(), init_error, node: node.clone(), work_dir: work_dir.clone(), data_dir, shot, now_wake };
    let anon_url = relay_obj.as_ref().zip(anon).and_then(|(r, a)| bell::ws_url(r.base(), &a));
    if let Some(r) = &relay_obj {
        r.set_owner_dir(work_dir.clone());
        r.set_log_sink(ui_log::relay_logger(work_dir.clone()));
    }
    #[cfg(desktop)]
    let bridge_mgr = bridge::Manager::new(relay_obj.clone(), anon_url.clone(), node.clone(), work_dir.clone(), bridge_data_dir);
    #[cfg(not(desktop))]
    drop(bridge_data_dir);
    #[cfg(desktop)]
    setup::before_window(&bridge_mgr, is_shot);   // 收發橋要在建主視窗之前（#3080，理由寫在函式上）

    let builder = tauri::Builder::default().manage(state).manage(auth_state).manage(InviteInbox::default()).plugin(tauri_plugin_dialog::init()).plugin(tauri_plugin_deep_link::init());
    // 電腦版專屬的狀態與外掛（多視窗、系統匣、截圖、自動更新、內建橋、密碼小幫手）
    #[cfg(desktop)]
    let builder = builder
        .manage(wins::Slots::default())
        .manage(wins::Painted::default()).manage(wins::quota_desk::QuotaDesk::default()).manage(quota_widget::kept::Kept::default())
        .manage(Arc::new(TermViews::default()))
        .manage(Arc::new(BeingViewed::default()))
        .manage(Arc::new(view_remote::RemoteViews::default()))
        .manage(Arc::new(RemoteInputs::default()))
        .manage(ViewNet(anon_url.clone()))
        .manage(wins::Frame::default())
        .manage(tray::CloseToTray::default())
        .manage(tray::TrayFailed::default())
        .manage(shot::ShotState::default())
        .manage(updater::Pending::default())
        .manage(SaveDir::default())
        .manage(bridge_mgr)
        .manage(terms)
        .manage(Arc::new(askpass::dialog::DialogState::default()))
        .plugin(webview_watch::plugin())
        .plugin(tauri_plugin_updater::Builder::new().build());
    // 手機看電腦的終端（看、打字）：進行中的觀看、開著的打字與即時頻道網址
    #[cfg(all(not(desktop), feature = "gui"))]
    let builder = builder.manage(Arc::new(view_remote::RemoteViews::default())).manage(Arc::new(view_d_input::RemoteInputs::default())).manage(ViewNet(anon_url.clone()));
    // 安卓版專屬：開系統瀏覽器（登入、點連結）
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_opener::init());
    #[cfg(desktop)]
    let builder = builder
        .invoke_handler(tauri::generate_handler![
            term_view_cmds::term_view_open, term_view_cmds::term_view_close, term_view_cmds::term_view_input, term_view_cmds::term_view_available, term_view_cmds::term_view_state, term_view_cmds::term_view_pane, term_view_cmds::term_view_history, term_view_cmds::term_view_set, view_backend::device_known_list, view_backend::device_known_challenge, view_backend::device_known_answer, view_backend::device_known_forget, view_backend::device_known_restore, view_backend::device_rename, settings_cmds::device_name_align, view_backend::device_known_login_ok, view_backend::device_own_fingerprint, view_backend::device_own_fingerprint_qr, fp_show::fp_show_cancel, view_poller::term_viewed_stop, view_poller::term_view_remote_available, view_poller::term_view_remote_start, view_poller::term_view_remote_input, view_poller::term_view_remote_set, view_poller::term_view_remote_stop, self_windows::self_window_default, self_windows::self_window_register, settings_cmds::bridge_set_term_server, settings_cmds::bridge_retry_term_fetch, startup_info, settings_cmds::bridge_retry_roster, settings_cmds::bridge_retry_sys_alert, settings_cmds::bridge_retry_partner_sync, settings_cmds::bridge_remove_keyless, settings_cmds::bridge_fill_keyless, relay_cmds::relay_list, relay_cmds::relay_inbox, relay_cmds::relay_ack, relay_ui_cmds::relay_send, relay_ui_cmds::relay_chat_history, relay_ui_cmds::relay_read_sync, relay_ui_cmds::relay_partner_list, relay_ui_cmds::relay_device_replace_candidates, relay_ui_cmds::relay_device_replace, relay_ui_cmds::relay_device_replace_dismiss, relay_ui_cmds::relay_device_web_sessions, relay_ui_cmds::relay_device_web_logout, relay_ui_cmds::relay_device_web_logout_all, relay_ui_cmds::relay_device_web_pin_set, relay_ui_cmds::relay_partner_succeed, relay_ui_cmds::relay_partner_op, relay_ui_cmds::relay_partner_ops, relay_ui_cmds::relay_partner_archive, relay_ui_cmds::relay_partner_usage_since, relay_ui_cmds::relay_sent_status, relay_ui_cmds::relay_send_attachment, relay_ui_cmds::relay_attachment_fetch, relay_ui_cmds::relay_attachment_save, relay_ui_cmds::relay_attachment_open, relay_ui_cmds::relay_attachment_reveal, relay_ui_cmds::relay_attachment_saved_state, relay_ui_cmds::relay_avatar, relay_ui_cmds::relay_partner_avatar, relay_ui_cmds::relay_partner_note, relay_ui_cmds::relay_set_avatar, relay_cmds::relay_rooms, relay_cmds::relay_group, relay_cmds::relay_pair, relay_cmds::relay_room_read, ledger_screen_cmds::ledger_screen_read, ledger_screen_cmds::ledger_screen_take, ledger_screen_cmds::ledger_screen_land, ledger_screen_cmds::ledger_screen_leave, relay_cmds::relay_room_post, relay_cmds::invite_pending, relay_cmds::relay_launch, relay_cmds::relay_launchers, relay_cmds::relay_launch_cancel, partner_cmds::partner_launch_local, partner_cmds::local_windows, partner_cmds::task_manager_list, partner_cmds::launch_cwd_candidates, partner_cmds::launch_cwd_browse, term_cmds::launch_cwd_remove, term_cmds::launch_cwd_add, partner_cmds::model_switch_query, partner_cmds::model_switch_run, partner_cmds::subagents_query, partner_cmds::tasks_query, doing_cmds::partner_doing, partner_cmds::claude_takeover_query, partner_cmds::claude_takeover_run, partner_cmds::launch_prefs_get, system_cmds::launch_prefs_set, partner_cmds::pi_setup_status, partner_cmds::pi_setup_install, partner_cmds::pi_setup_remove, partner_cmds::pi_models, partner_cmds::agent_models, partner_cmds::pi_providers, partner_cmds::term_send, partner_cmds::term_read, term_cmds::term_list, term_cmds::auto_resume_status, term_cmds::partner_notices, term_cmds::missed_models, term_cmds::partner_notices_active, term_cmds::term_env_notice, term_cmds::term_stop, term_cmds::term_status, term_cmds::term_rename, term_cmds::term_answer, term_cmds::term_remote_offer_send, term_cmds::term_remote_withdraw, term_cmds::term_remote_offer_answer, term_cmds::term_remote_pending, term_cmds::term_adopt_candidates, term_cmds::term_adopt, term_cmds::term_adopt_unlock, system_cmds::relay_log_paths, system_cmds::ui_log, system_cmds::open_machine_log_dir, system_cmds::open_ui_log, system_cmds::log_report_preview, system_cmds::log_report_send, system_cmds::shot_frontend_log, system_cmds::open_url, system_cmds::open_link, ads::ads_fetch, settings_cmds::set_presence, settings_cmds::set_foreground, settings_cmds::link_replaced, settings_cmds::link_retry, settings_cmds::set_now_playing, settings_cmds::bridge_status, settings_cmds::bridge_set_enabled, settings_cmds::bridge_set_auto_resume, settings_cmds::bridge_set_screen_watch, bridge_set_status_nudge, settings_cmds::bridge_set_unaddressed_to, settings_cmds::bridge_set_compact_handoff, settings_cmds::compact_handoff_request, settings_cmds::bridge_takeover, settings_cmds::cli_info, askpass::dialog::askpass_info, askpass::dialog::askpass_answer, settings_cmds::store_load, settings_cmds::store_save, settings_cmds::settings_patch, settings_cmds::quit_app, partner_cmds::partner_repo, partner_cmds::partner_commands_local, partner_cmds::task_manager_restart_asn, partner_cmds::task_manager_restart_mux, usage_cmds::usage_recalc, usage_cmds::usage_get,
            doing_watch::partner_doing_watch, shot::shot_begin, shot::shot_image, shot::shot_ready, shot::shot_focus, shot::shot_pick, shot::shot_cancel, shot::shot_supported,
            claude_accounts::claude_accounts_list, claude_accounts::claude_account_current, claude_accounts::claude_account_save, claude_accounts::claude_account_switch, claude_accounts::claude_account_delete, claude_accounts::claude_account_undo, claude_mod::claude_mod_report, claude_mod::claude_mod_check, claude_quota::claude_quota_state,
            codex_accounts::codex_account_current, codex_library::codex_accounts_list, codex_library::codex_account_switch, grok_accounts::grok_accounts_list, grok_accounts::grok_account_current, grok_accounts::grok_account_switch, minimax_accounts::minimax_accounts_list, minimax_accounts::minimax_account_name, minimax_accounts::minimax_account_switch, usage::usage_summary,
            quota_cmds::quota_readers_get, quota_cmds::quota_readers_set, quota_cmds::quota_minimax_add, quota_cmds::quota_minimax_remove, quota_cmds::quota_share_create, quota_cmds::quota_share_revoke, deepseek_balance::cmds::deepseek_balance_get, deepseek_balance::cmds::deepseek_balance_read, deepseek_balance::cmds::deepseek_key_save, deepseek_balance::cmds::deepseek_key_remove,
            relay_cmds::acct_remote_report, quota_cmds::acct_remote_list, quota_cmds::acct_roster, quota_cmds::quota_widget_view, wins::quota_desk::quota_widget_prefs, wins::quota_desk::quota_widget_pin, wins::quota_desk::quota_widget_fold, wins::quota_desk::quota_widget_fit, wins::quota_desk::quota_widget_drag, quota_cmds::accounts_ledger_read, quota_cmds::accounts_ledger_save, quota_cmds::acct_remote_request, quota_cmds::acct_remote_status, quota_cmds::acct_remote_pending, quota_cmds::acct_remote_apply, quota_cmds::acct_remote_decline, quota_cmds::acct_remote_allow_get, quota_cmds::agent_setup_remote_allow_get, remote_setup::claude_login_failed, quota_cmds::agent_setup_remote_allow_set, remote_setup::agent_setup_start, quota_cmds::agent_setup_plan, quota_cmds::agent_setup_cancel,
            settings_cmds::voice_cfg_get, settings_cmds::voice_cfg_set, tts::tts_voices, tts::tts_speak, stt::stt_status, stt::stt_install, stt::stt_transcribe,
            agent_tools::ai_cli_detect, agent_tools::ai_cli_status, agent_tools::ai_cli_install, agent_tools::ai_cli_login, stt::stt_cancel,
            wins::open_chat, wins::open_panel, wins::ui_scale_cmds::ui_scale_apply, wins::ui_scale_cmds::ui_scale_set, wins::ui_scale_cmds::ui_scale_step, wins::close_panels, wins::chat_visible, wins::window_watched, wins::close_chats, wins::open_windows, wins::main_visible, wins::show_main, wins::main_layout, wins::shake, wins::show_toast, wins::toast_painted, wins::toast_click, wins::setup_progress_snapshot, wins::win_ctl, wins::frame_native, wins::set_frame, wins::take_shot, system_cmds::capture_ui_ready,
            account::auth_status, account::last_login_set_avatar, account::auth_login, account::auth_cancel, account::auth_locked, account::auth_unlock, account::auth_logout, account::logout::desktop::logout_partners, account::auth_account_info, account::auth_account_name_set, account::auth_other_account_auto_get, account::auth_other_account_auto_set, web_idle::auth_web_idle_get, web_idle::auth_web_idle_set, account_security::auth_account_security_get, account_security::auth_account_security_set,account::auth_device_prefs_get, account::auth_device_prefs_set, account::auth_chat_pins_get, account::auth_chat_pins_set, account::projects::auth_projects_get, account::projects::auth_projects_set, account::auth_notice_prefs_get, account::auth_notice_prefs_set, account::auth_bind, account::update_remote_request, account::update_remote_status, account::setup_remote_request, account::setup_remote_status, account::setup_device_request, account::setup_device_fetch, account::setup_device_cancel, account::claude_auth::setup_node_state, account::claude_auth::setup_node_key_fetch, account::claude_auth::setup_node_pair_clear,
            cloud_invite::cloud_agent_create, cloud_invite::cloud_agent_list, cloud_invite::cloud_agent_revoke, cloud_invite::cloud_agent_rename, cloud_invite::cloud_agent_approve, cloud_invite::cloud_agent_peek, cloud_invite::cloud_agent_claim, cloud_invite::cloud_channel_list, cloud_invite::cloud_channel_invite,
            site_releases::site_releases, site_releases::update_feed::update_feed, tray::set_close_to_tray, tray::set_tray_unread, tray::tray_available, tray::autostart_supported, tray::autostart_get, tray::autostart_blocked, tray::autostart_note, guard::guard_get, guard::guard_set, guard::guard_resume, tray::autostart_set, updater::update_check, updater::update_install, perm_remote::ask_local::partner_ask_offer, perm_remote::ask_local::partner_ask_choose, relay_cmds::perm_req_list, relay_cmds::perm_req_decide, relay_cmds::perm_req_reply, relay_cmds::secret_req_pending, relay_cmds::secret_req_reply,
        ]);
    #[cfg(not(desktop))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        startup_info, relay_cmds::relay_list, doing_watch::partner_doing_watch, relay_cmds::relay_inbox, relay_cmds::relay_ack, relay_cmds::relay_rooms, relay_cmds::relay_group, relay_cmds::relay_pair, relay_cmds::invite_pending, relay_cmds::invite_peek, relay_ui_cmds::relay_send, relay_ui_cmds::relay_chat_history, relay_ui_cmds::relay_read_sync, relay_ui_cmds::relay_sent_status, relay_ui_cmds::relay_send_attachment, relay_ui_cmds::relay_attachment_fetch, relay_ui_cmds::relay_avatar, relay_ui_cmds::relay_partner_avatar, relay_ui_cmds::relay_set_avatar,
        settings_cmds::set_presence, settings_cmds::set_foreground, settings_cmds::link_replaced, settings_cmds::link_retry, settings_cmds::device_name_align, settings_cmds::store_load, settings_cmds::store_save, settings_cmds::settings_patch, settings_cmds::quit_app, system_cmds::capture_ui_ready, system_cmds::shot_frontend_log, system_cmds::ui_log, system_cmds::log_report_preview, system_cmds::log_report_send, system_cmds::open_link,
        account::auth_status, account::last_login_set_avatar, account::auth_login, account::auth_cancel, account::auth_locked, account::auth_unlock, account::auth_logout, account::auth_account_info, account::auth_account_name_set, account::auth_other_account_auto_get, account::auth_other_account_auto_set, web_idle::auth_web_idle_get, web_idle::auth_web_idle_set, account_security::auth_account_security_get, account_security::auth_account_security_set, account::auth_device_prefs_get, account::auth_device_prefs_set, account::auth_chat_pins_get, account::auth_chat_pins_set, account::projects::auth_projects_get, account::projects::auth_projects_set, account::auth_notice_prefs_get, account::auth_notice_prefs_set, account::auth_bind,
        account::update_remote_request, account::update_remote_status, account::setup_remote_request, account::setup_remote_status, account::setup_device_request, account::setup_device_fetch, account::setup_device_cancel, account::claude_auth::setup_node_state, account::claude_auth::setup_node_key_fetch, account::claude_auth::setup_node_pair_clear,
        cloud_invite::cloud_agent_create, cloud_invite::cloud_agent_list, cloud_invite::cloud_agent_revoke, cloud_invite::cloud_agent_rename, cloud_invite::cloud_agent_approve, cloud_invite::cloud_agent_peek, cloud_invite::cloud_agent_claim, cloud_invite::cloud_channel_list, cloud_invite::cloud_channel_invite,
        site_releases::site_releases, site_releases::update_feed::update_feed, android::relay_attachment_save, android::relay_attachment_saved_state, android::relay_attachment_saved_record, android::android_launchers, android::android_launch_cancel, android::android_push_register, android::android_push_unregister, android::android_launch, android::android_partner_op, android::android_partner_ops, android::android_partner_archive, android::android_partner_usage_since, android::android_partner_note, android::android_acct_list, android::android_acct_roster, android::android_acct_switch, android::android_acct_status, android::android_acct_cancel, android::term_view_remote_available, android::term_view_remote_start, android::term_view_remote_input, android::term_view_remote_set, android::term_view_remote_stop, android::term_view_remote_granted, android::android_known_list, android::android_known_challenge, android::android_known_answer, android::android_known_token, android::android_known_confirm, android::android_known_forget, android::android_known_restore, android::android_known_rename, android::android_term_req_list, android::android_term_req_decide, relay_cmds::perm_req_list, relay_cmds::perm_req_decide, relay_cmds::perm_req_reply, relay_cmds::secret_req_pending, relay_cmds::secret_req_reply, android::android_room_read, ledger_screen_cmds::ledger_screen_read, ledger_screen_cmds::ledger_screen_take, ledger_screen_cmds::ledger_screen_land, ledger_screen_cmds::ledger_screen_leave, android::android_room_post, relay_ui_cmds::relay_partner_list, relay_ui_cmds::relay_device_replace_candidates, relay_ui_cmds::relay_device_replace, relay_ui_cmds::relay_device_replace_dismiss, relay_ui_cmds::relay_device_web_sessions, relay_ui_cmds::relay_device_web_logout, relay_ui_cmds::relay_device_web_logout_all, relay_ui_cmds::relay_device_web_pin_set, relay_ui_cmds::relay_partner_succeed,
    ]);
    let builder = builder
        .setup(move |app| {
            setup::setup(
                app,
                setup::SetupCtx {
                    #[cfg(desktop)]
                    frame_data_dir,
                    #[cfg(desktop)]
                    background,
                    #[cfg(any(windows, target_os = "linux"))]
                    is_shot,
                    #[cfg(desktop)]
                    auto_acct_dir,
                    #[cfg(desktop)]
                    now_wake_rx,
                    relay_obj,
                    work_dir,
                    anon_url,
                },
            )
        });
    #[cfg(desktop)]
    let builder = builder
        .on_window_event(|w, ev| {
            wins::quota_desk::on_event(w, ev);
            if wins::is_fp_show_label(w.label()) {
                if let tauri::WindowEvent::Destroyed = ev {
                    wins::fp_show_destroyed(w.label());
                    fp_show::on_window_closed(&w.app_handle(), w.label());
                }
            }
            // 關掉名單視窗：設定「縮到系統匣」（預設）就只藏起來，程序與收信照常；設「結束程式」才真的結束
            if w.label() == "list" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = ev {
                    let h = w.app_handle();
                    if tray::should_hide_on_close(&h.state::<tray::CloseToTray>(), &h.state::<tray::TrayFailed>()) {
                        api.prevent_close();
                        let _ = w.hide();
                    } else {
                        cleanup(h);
                        h.exit(0);
                    }
                }
            }
        });
    let app = builder
        .build(tauri::generate_context!())
        .expect("ASN 啟動失敗");
    #[cfg(target_os = "linux")] input_method::keep_off_xim();
    app.run(move |h, ev| {
        if let tauri::RunEvent::Exit = ev {
            #[cfg(desktop)]
            ui_log::log_exit(&exit_log_dir, "正常結束");
            cleanup(h);
        }
    });
}

#[cfg(all(test, feature = "gui"))]
#[path = "lib/tests.rs"]
mod tests;

#[path = "lib/window_name.rs"]
mod window_name;
#[path = "lib/app_exit.rs"]
mod app_exit;
#[allow(unused_imports)]
#[cfg(feature = "gui")]
use self::app_exit::{AUTH_APP, emit_auth_lost};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub(crate) use self::app_exit::{ExitKind, cleanup, cleanup_with};
#[allow(unused_imports)]
pub use self::window_name::{default_window_name, is_auto_node_id, read_settings_name, valid_window_name};
#[allow(unused_imports)]
#[cfg(feature = "gui")]
pub use self::window_name::{default_window_name_for};
