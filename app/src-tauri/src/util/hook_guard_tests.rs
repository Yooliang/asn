use super::tests::{block_end, declared_test_mods, rs_files, strip_vis};
use std::path::Path;

#[derive(PartialEq, Debug)]
enum Hook {
    Record,
    Inject,
    Lock,
}

const HOOKS: &[(&str, &str, Hook, &str)] = &[
    ("src/bridge/engines/acp_sensitive/build.rs", "FOLD_FOR_TEST", Hook::Inject, "只取代 fold_case() 回答「這個系統比對路徑時不分大小寫嗎」，讓 Linux 測得到不分大小寫的行為；轉小寫以後的比對照正式版（#2634）"),
    ("src/launch/local/headless_open.rs", "TEST_HOST", Hook::Inject, "只取代 host() 拿到的終端服務（測試沒有全域服務）；開不開得成、走哪條路照正式版（#2863）"),
    ("src/launch/local/headless_open.rs", "TEST_ENV", Hook::Inject, "只給 env_off() 開關環境變數的值（不改程序環境）；點名哪個變數、要不要擋照正式版（#2937 一審）"),
    ("src/launch/term_reclaim.rs", "KICKS", Hook::Record, "只在 kick_retry 裡加一，數「叫了幾次背景重試」；不影響是否要叫（#2424 B）"),
    ("src/bridge/own_windows.rs", "TEST_OWNS", Hook::Inject, "只給 is_own「這個視窗是不是現在登入的人開的」的答案；拿到答案後怎麼篩照正式版（#9043）"),
    ("src/launch/term.rs", "TEST_TERM_STATE", Hook::Inject, "只取代 partner_term_state_of 查到的終端狀態；詳情後面怎麼判斷、怎麼顯示照正式版走（#2424 C）"),
    ("src/launch/term.rs", "TEST_TERM_PID", Hook::Inject, "只決定「拿哪個程序問才查得到」：程序對不上就給 Gone，對上就給 TEST_TERM_STATE 指定的狀態；詳情後面照正式版走（#2479）"),
    ("src/agent_setup/login.rs", "WIPES", Hook::Record, "只在 wipe() 開頭加一，之後照舊清零；沒有任何判斷讀它（#2435）"),
    ("src/launch/term.rs", "TEST_NONCE", Hook::Inject, "只取代 new_nonce() 的亂數；呼叫端照正式版走（#2435）"),
    ("src/launch/term.rs", "TEST_LOG", Hook::Record, "只在 env_log 開頭把那一行存起來給測試看「原文有沒有進 ui.log」；env_log 後面照舊寫 log，沒有任何判斷讀它（#2485）"),
    ("src/elog.rs", "CAPTURED", Hook::Record, "只在測試呼叫 capture 的那個執行緒裡把 elog 的一行存起來給測試看「有沒有寫這行記錄」，那一行就不再印到 stderr；沒有任何判斷讀它，正式版（不是測試）不編進這段（#3870）"),
    ("src/launch/term.rs", "TEST_REGISTRY_NAMES", Hook::Inject, "只取代 registry_env_names() 讀登錄檔的結果；後面的邏輯照正式版（#2435）"),
    ("src/launch/wezterm.rs", "OBSERVE_TICKS", Hook::Inject, "只取代「GUI 通訊檔出現後要再核對幾次」這個次數，迴圈內的判斷照正式版；測試預設 0＝測試裡預設不跑觀察迴圈，要驗觀察的測試自己設次數（#2435）"),
    ("src/settings/migrate.rs", "FAIL_RENAME", Hook::Inject, "只取代 do_rename() 裡 std::fs::rename 的結果；改名失敗後的處理照正式版（#2435）"),
    ("src/settings/migrate.rs", "FAIL_COPY", Hook::Inject, "只取代 do_copy() 裡 std::fs::copy 的結果（#2435）"),
    ("src/settings/mod.rs", "TEST_ROOTS", Hook::Inject, "只取代 roots() 的資料夾根（#2435）"),
    ("src/settings/mod.rs", "FAIL_WRITE", Hook::Inject, "只取代 put_text 裡 atomic::write 的結果，錯誤轉白話照正式版（#2435）"),
    ("src/settings/mod.rs", "PEEK_LOGS", Hook::Record, "在 peek_log 通過節流判斷之後才加一，節流不看它（#2435）"),
    ("src/settings/mod.rs", "PEEK_CLOCK_SKEW", Hook::Inject, "只取代 peek_now() 的「現在」，60 秒節流判斷照正式版（#2435）"),
    ("src/device/secret_file.rs", "HOLD_HOOK", Hook::Record, "只在 drop_stale_plain 放進記憶體之後、放鎖之前呼叫測試掛的檢查，讓測試在這個時間點看記憶體、叫另一條執行緒來搶鎖；沒有回傳值，正式版的條件與順序都不讀它（#2611）"),
    ("src/mailroom/poll_pace.rs", "hasten", Hook::Inject, "struct 欄位：只把 due 與 next 要等的長度除以這個倍數，讓測試幾秒內跑完一小時；要不要等、等哪一種照正式版（#8860）"),
    ("src/mailroom/link_run.rs", "mid_turn", Hook::Record, "struct 欄位：只在改完前景狀態之後、放鎖之前呼叫測試掛的檢查，讓測試把寫的一方停在這個時間點、叫另一條執行緒來讀；沒有回傳值，正式版的條件與順序都不讀它（#8775）"),
    ("src/mailroom/link_run.rs", "mid_read", Hook::Record, "struct 欄位：只在 Front 標掉已看過的通知之後、讀前景狀態之前呼叫測試掛的檢查，讓測試在這個時間點切前景；沒有回傳值，正式版的條件與順序都不讀它（#8775）"),
    ("src/vendors/claude/claude_accounts/store.rs", "TEST_HOME", Hook::Inject, "只取代 claude_home() 的家目錄（只換目前執行緒）；之後讀哪些資料夾、擋不擋照正式版（#3061）"),
    ("src/launch/codex_open.rs", "TEST_ENV", Hook::Inject, "只取代 open_env() 拿到的環境（只換目前執行緒），讓測試把 Codex 的設定目錄指到暫存資料夾；開不開、帶什麼參數照正式版（#3128 跟進）"),
    ("src/vendors/codex/codex_desk.rs", "TEST_MANAGE", Hook::Inject, "只取代 manage_on() 讀到的開關值（只換目前執行緒，不改程序環境）；開了之後能做什麼照正式版（#1917）"),
    ("src/vendors/muse/muse_models.rs", "TEST_MUSE", Hook::Inject, "只取代 offered() 讀到的開關值（只換目前執行緒，不改程序環境）；開了之後問不問、收不收型號照正式版（#9545）"),
    ("src/vendors/minimax/minimax_accounts.rs", "TEST_SHELF", Hook::Inject, "只取代 Shelf::here() 拿到的兩個資料夾（只換目前執行緒），並當作開關已開，讓測試的登入檔放在暫存資料夾；記住、切換、擋不擋照正式版（#9272）"),
    ("src/vendors/codex/codex_library.rs", "TEST_SHELF", Hook::Inject, "只取代 Shelf::here() 拿到的兩個資料夾（只換目前執行緒），讓測試的登入檔放在暫存資料夾；記住、切換、擋不擋照正式版（#1918）"),
    ("src/bridge/engines/acp_worker/test_hooks.rs", "FAIL_SPAWN_IN", Hook::Inject, "只讓 should_fail_spawn() 回「這次開不起驅動」；開不起之後怎麼處理照正式版（#2467）"),
    ("src/bridge/engines/acp_worker/test_hooks.rs", "NET_WAIT", Hook::Inject, "只取代網路重試前要等的毫秒數；要不要重試照正式版（#2467）"),
    ("src/launch/stuck_prompt.rs", "QUEUE_TEST_LOCK", Hook::Lock, "只讓測試彼此排隊，正式版不讀（#2467）"),
    ("src/view/perm_remote.rs", "ASKED_TEST_LOCK", Hook::Lock, "只讓動到 ASKED 全域名單的測試彼此排隊，正式版不讀；名單怎麼加、怎麼查照正式版（#5059）"),
    ("src/launch/term.rs", "test_clock_offset", Hook::Inject, "struct 欄位：只讓 meta_now() 回現在加偏移；逾時判斷照正式版（#2467）"),
    ("src/launch/term.rs", "test_launch_config", Hook::Inject, "struct 欄位：有值時取代讀啟動設定檔的結果；拿到之後怎麼用照正式版（#2467）"),
    ("src/quota/quota_readers.rs", "STORE", Hook::Inject, "只在測試時取代 Windows 憑證管理員的讀、寫、刪；呼叫端照正式版（#2467）"),
    ("src/vendors/claude/claude_accounts/switching.rs", "_q", Hook::Lock, "struct 欄位：測試鎖，正式入口在測試建置拿共用 LOCK 前先排同一把隊、放掉 LOCK 後才放排隊鎖，讓用正式入口的測試與 lock_for_test 互斥；正式版不編進此欄位，拿鎖條件與順序照正式版（#3814）"),
    ("src/vendors/grok/grok_models.rs", "default", Hook::Record, "struct 欄位：只把解析到的預設型號留給測試斷言，正式版不讀它；解析與清單判斷照正式版（#9545）"),
];

fn test_cfg_rest(line: &str) -> Option<&str> {
    let s = line.trim();
    if !s.starts_with("#[cfg(") {
        return None;
    }
    let mut depth = 0;
    let (end, _) = s.char_indices().find(|&(_, c)| {
        match c {
            '[' => depth += 1,
            ']' => depth -= 1,
            _ => {}
        }
        c == ']' && depth == 0
    })?;
    let inner = s[..=end].strip_prefix("#[cfg(")?.strip_suffix(")]")?.trim();
    let all_with_test = inner.strip_prefix("all(").and_then(|r| r.strip_suffix(')')).is_some_and(|r| r.split(',').any(|p| p.trim() == "test"));
    (inner == "test" || all_with_test).then(|| s[end + 1..].trim())
}

fn test_items<'a>(lines: &[&'a str]) -> Vec<(usize, &'a str)> {
    let mut out = Vec::new();
    for (i, &l) in lines.iter().enumerate() {
        let Some(mut item) = test_cfg_rest(l) else { continue };
        let mut j = i;
        while item.is_empty() || item.starts_with("//") || item.starts_with("#[") {
            j += 1;
            let Some(&next) = lines.get(j) else { break };
            item = next.trim();
        }
        if j < lines.len() {
            out.push((j, strip_vis(item)));
        }
    }
    out
}

fn static_names(chunk: &str) -> Vec<String> {
    chunk
        .match_indices("static ")
        .filter(|&(j, _)| !chunk[..j].ends_with('\''))
        .filter(|&(j, _)| !chunk[chunk[..j].rfind('\n').map_or(0, |n| n + 1)..j].trim_start().starts_with("//"))
        .map(|(j, _)| {
            let r = &chunk[j + 7..];
            let r = r.strip_prefix("mut ").unwrap_or(r);
            r.chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect::<String>()
        })
        .filter(|n| !n.is_empty())
        .collect()
}

fn has_test(text: &str) -> bool {
    text.lines().map(str::trim_start).any(|l| l.starts_with("#[test]") || l.starts_with("#[tokio::test"))
}

fn line_offsets(lines: &[&str]) -> Vec<usize> {
    lines.iter().scan(0, |off, l| { let at = *off; *off += l.len() + 1; Some(at) }).collect()
}

fn block_at(t: &str, at: usize) -> &str {
    &t[at..block_end(t, at).unwrap_or(t.len())]
}

fn test_fields(t: &str) -> Vec<String> {
    let lines: Vec<&str> = t.split('\n').collect();
    let offs = line_offsets(&lines);
    let mut out = Vec::new();
    for (i, l) in lines.iter().enumerate() {
        if !(strip_vis(l.trim()).starts_with("struct ") && l.trim_end().ends_with('{')) {
            continue;
        }
        let body: Vec<&str> = block_at(t, offs[i]).split('\n').collect();
        for (_, item) in test_items(&body) {
            if let Some((name, _)) = item.split_once(':') {
                if !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                    out.push(name.to_string());
                }
            }
        }
    }
    out
}

fn thread_local_statics(text: &str) -> Vec<String> {
    let t = text.replace("\r\n", "\n");
    let lines: Vec<&str> = t.split('\n').collect();
    let offs = line_offsets(&lines);
    test_items(&lines)
        .into_iter()
        .filter(|(_, item)| item.starts_with("thread_local!"))
        .flat_map(|(j, _)| static_names(block_at(&t, offs[j])))
        .collect()
}

fn hook_statics(text: &str) -> Vec<String> {
    let t = text.replace("\r\n", "\n");
    let lines: Vec<&str> = t.split('\n').collect();
    let offs = line_offsets(&lines);
    let mut out = Vec::new();
    for (j, item) in test_items(&lines) {
        if item.starts_with("thread_local!") {
            out.extend(static_names(block_at(&t, offs[j])));
        } else if item.starts_with("static ") {
            out.extend(static_names(item));
        } else if item.starts_with("mod ") && item.ends_with('{') && !item.starts_with("mod tests ") {
            let body = block_at(&t, offs[j]);
            if !has_test(body) {
                out.extend(static_names(body));
            }
        }
    }
    out.extend(test_fields(&t));
    out
}

#[test]
fn 鉤子清單_抓得到宣告的變數名() {
    let src = "#[cfg(test)]\nthread_local! {\n    pub(crate) static A_1: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };\n    static B: u8 = 0;\n}\nthread_local! {\n    static NOT_TEST: u8 = 0;\n}\n";
    assert_eq!(hook_statics(src), vec!["A_1".to_string(), "B".to_string()]);
}

#[test]
fn 鉤子清單_抓得到模組_欄位_單獨的_static() {
    let m = "#[cfg(test)]\nmod fake {\n    static STORE: u8 = 0;\n}\n#[cfg(test)]\nmod t {\n    #[test]\n    fn a() {}\n    static IN_TEST_MOD: u8 = 0;\n}\n#[cfg(test)]\nmod tests {\n    static IN_TESTS: u8 = 0;\n}\n";
    assert_eq!(hook_statics(m), vec!["STORE".to_string()]);
    let f = "struct A {\n    #[cfg(test)]\n    test_x: u8,\n    y: u8,\n}\nfn mk() -> A {\n    A {\n        #[cfg(test)]\n        init_only: 0,\n        y: 0,\n    }\n}\n";
    assert_eq!(hook_statics(f), vec!["test_x".to_string()]);
    let s = "#[cfg(test)]\npub(crate) static LOCK: u8 = 0;\nfn f() {\n    #[cfg(test)]\n    static IN_FN: u8 = 0;\n}\n";
    assert_eq!(hook_statics(s), vec!["LOCK".to_string(), "IN_FN".to_string()]);
}

#[test]
fn 鉤子清單_夾屬性_夾註解_all_寫法也算() {
    let src = "#[cfg(test)]\n#[allow(dead_code)]\nthread_local! {\n    static A: u8 = 0;\n}\n#[cfg(test)]\n/// x\nthread_local! {\n    static B: u8 = 0;\n}\n#[cfg(all(test, windows))]\nthread_local! {\n    static C: u8 = 0;\n}\n#[cfg(not(test))]\nstatic D: u8 = 0;\n#[cfg(all(not(test), windows))]\nstatic E: u8 = 0;\n";
    assert_eq!(hook_statics(src), vec!["A".to_string(), "B".to_string(), "C".to_string()]);
}

#[test]
fn 測試模組宣告帶括號可見性也認得() {
    let m = declared_test_mods(&[("src/a.rs".to_string(), "#[cfg(test)]\npub(crate) mod b;\n".to_string())]);
    assert!(m.contains("src/a/b.rs"), "{m:?}");
}

#[test]
fn 測試鉤子要登記_只准記錄或注入值() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"));
    let mut files = Vec::new();
    rs_files(&root.join("src"), &mut files);
    let texts: Vec<(String, String)> = files
        .iter()
        .filter_map(|f| Some((f.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/"), std::fs::read_to_string(f).ok()?)))
        .collect();
    let (mut bad, mut used) = (Vec::new(), std::collections::BTreeSet::new());
    let test_mods = declared_test_mods(&texts);
    for (rel, text) in &texts {
        let name = rel.rsplit('/').next().unwrap_or(rel);
        let declared = test_mods.contains(rel);
        let test_file = declared || rel.contains("/tests/") || name.ends_with("tests.rs") || ["testsupport.rs", "term_live_mux.rs"].contains(&name);
        let mut found = if test_file { thread_local_statics(text) } else { hook_statics(text) };
        if declared && !rel.contains("/tests/") && !has_test(text) {
            found.extend(static_names(&text.replace("\r\n", "\n")));
        }
        for var in found {
            match HOOKS.iter().position(|(p, v, _, _)| rel.ends_with(p) && *v == var) {
                Some(i) => {
                    used.insert(i);
                }
                None => bad.push(format!("{rel}：測試鉤子 {var} 沒登記")),
            }
        }
    }
    assert!(bad.is_empty(), "正式版原始碼裡的 #[cfg(test)] 鉤子要到 HOOKS 登記，寫明是記錄、注入還是測試鎖，為什麼不改正式版的分支條件：\n{}", bad.join("\n"));
    let stale: Vec<_> = (0..HOOKS.len()).filter(|i| !used.contains(i)).map(|i| (HOOKS[i].0, HOOKS[i].1)).collect();
    assert!(stale.is_empty(), "鉤子清單有用不到的項目，請刪掉：{stale:?}");
    assert!(HOOKS.iter().all(|(_, _, k, why)| !why.is_empty() && matches!(k, Hook::Record | Hook::Inject | Hook::Lock)));
}
