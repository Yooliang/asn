use super::tests::{count_cmd, default_profiles, make};
use super::*;
const HELD: &str = include_str!("../../../tests/fixtures/held-message/claude-held-message.txt");

#[test]
fn 遠端打字_只有停在外來訊息的確認框才停手_其他畫面按什麼送什麼() {
    assert_eq!(remote_guard_of(HELD), RemoteGuard::HeldPrompt);
    for screen in [
        include_str!("../../../tests/fixtures/term-screens/claude-firstrun-theme.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-permission-bash.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-permission-tab-footer.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-idle-manual-mode.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-limit-menu.real.txt"),
        include_str!("../../../tests/fixtures/term-screens/claude-plan-approval.txt"),
        include_str!("../../../tests/fixtures/other-account/claude-other-account-menu.synthetic.txt"),
        include_str!("../../../tests/fixtures/other-account/claude-other-account-confirm.synthetic.txt"),
    ] {
        assert_eq!(remote_guard_of(&screen.replace("\r\n", "\n")), RemoteGuard::Normal, "{screen}");
    }
}

#[test]
fn 守門_所有代答與送鍵入口都碰不到外來訊息的確認框() {
    let src = crate::settings::src_scan::module_source("launch/term.rs");
    // 本機提示框的代答：讀完畫面先擋，再分類
    let ans = src.split("pub fn answer(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    let held = ans.find("is_held_message(&text)").expect("代答前擋外來訊息框");
    assert!(held < ans.find("classify_prompt_for(").unwrap());
    // 手機代答、本機權限框：只收 classify 判成權限框或提問的，而外來訊息框一律判成 Attention（claude_screen 測試）
    for f in ["fn phone_view(", "fn permission_checked("] {
        let body = src.split(f).nth(1).unwrap().split("\n    }\n").next().unwrap();
        assert!(body.contains("claude_screen::classify("), "{f} 依分類結果決定");
    }
    // 遠端打字：交給窗格之前先看 remote_input_guard，停在框上就結束
    let lib = include_str!("../../view/live_port.rs");
    let port = lib.split("let pane = self.terms.partner_term_id(&self.window)").nth(1).unwrap();
    let g = port.find("remote_input_guard(&pane)").expect("遠端打字先查畫面");
    assert!(g < port.find("self.terms.view_input(").unwrap(), "查完才交");
    assert!(port[g..].contains("End::HeldPrompt"));
}

#[test]
fn 守門_本機看畫面打字_停在外來訊息框時這批字不交_也不結束打字() {
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    let th = lib.split(".name(\"asn-term-input\".into())").nth(1).expect("本機送字的執行緒").split(".name(\"asn-term-view\"").next().unwrap();
    let g = th.find("terms.remote_input_guard(&id)").expect("交之前先查畫面");
    assert!(g < th.find("terms.view_input(&id, &text, paste)").unwrap(), "查完才交");
    let refuse = &th[g..th.find("terms.view_input(&id, &text, paste)").unwrap()];
    assert!(refuse.contains("HELD_LOCAL_REFUSED") && refuse.contains("continue;") && !refuse.contains("break"), "字不交、提示一句、打字不結束");
}

fn rs_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            rs_files(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

#[test]
fn 守門_外來訊息的送鍵只有兩個本人按下的入口會呼叫_白名單以外的檔案都不准出現() {
    let src = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
    let prod = crate::settings::src_scan::prod_source(&src);
    // held_send：各在 permission_answer_with 與 phone_answer_with 裡呼叫一次；held_send_with 只有 held_send 呼叫
    assert_eq!(prod.matches("self.held_send(").count(), 2, "兩個入口");
    assert_eq!(prod.matches("self.held_send_with(").count(), 1, "只有 held_send");
    for f in ["fn permission_answer_with(", "fn phone_answer_with("] {
        let body = prod.split(f).nth(1).unwrap().split("\n    }\n").next().unwrap();
        assert_eq!(body.matches("self.held_send(").count(), 1, "{f}");
        assert!(body.contains("HeldMessage"), "{f} 先確認還是外來訊息框");
    }
    // 放行分兩步：向下之後重讀，游標到了「放行」才送 Enter
    let with = prod.split("fn held_send_with(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    let (down, re, enter) = (with.find("send(AnswerKey::Down)?").unwrap(), with.find("recheck()").unwrap(), with.rfind("send(AnswerKey::Enter)").unwrap());
    assert!(down < re && re < enter, "先向下、重讀、再 Enter");
    assert!(with[enter..].contains("recheck()") && with[enter..].contains("HELD_STILL"), "送完再讀一次，框還在不算成功");
    assert!(!with.contains("AnswerKey::Down, AnswerKey::Enter"), "不一次送向下加 Enter");
    assert!(with.contains("1 => send(AnswerKey::Esc)?"), "不放行送 Esc，不盲送 Enter");
    // 終端面板的代答：先擋外來訊息框
    let ans = prod.split("pub fn answer(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    assert!(ans.contains("is_held_message(&text)") && ans.contains("HELD_ANSWER_REFUSED"));
    assert!(!ans.contains("held_send"));
    // 整個 src：這些入口只准出現在白名單的檔案（定義在 launch/term.rs；命令在 lib.rs；手機在 perm_remote.rs）
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    rs_files(&root, &mut files);
    assert!(files.len() > 20, "掃得到 src");
    // launch/ 底下這幾支是 term/tests.rs 用 include! 放進去的測試（同名兩位的權限答覆、選項框、認不出的選單），跟 term/ 底下的測試檔一樣放行
    let tests = ["term_same_name_tests.rs", "term_sensitive_box_tests.rs", "term_unknown_menu_tests.rs", "term_countdown_prompt_tests.rs", "term_window_ask_tests.rs", "term_multi_question_tests.rs"].map(|f| root.join("launch").join(f));
    let allowed = [root.join("launch").join("term.rs"), root.join("lib.rs"), root.join("view/perm_remote.rs")];
    // launch/term/ 底下是 term.rs 切出來的子模組（含它的測試檔），一併算白名單
    let term_dir = root.join("launch").join("term");
    // lib/ 底下是 lib.rs 切出來的子模組（命令在那裡），跟 lib.rs 一樣放行
    let lib_dir = root.join("lib");
    for f in files.iter().filter(|f| !allowed.contains(f) && !tests.contains(f) && !f.starts_with(&term_dir) && !f.starts_with(&lib_dir)) {
        let text = std::fs::read_to_string(f).unwrap();
        for call in ["held_send", "permission_answer_with", "phone_answer_with", "partner_permission_answer", "partner_phone_answer"] {
            // 本機畫面的入口只准走手機那一支，其他送鍵的路照樣不能碰
            if call == "partner_phone_answer" && *f == root.join("view/ask_local.rs") {
                continue;
            }
            assert!(!text.contains(call), "{} 不能碰 {call}", f.display());
        }
    }
}

#[test]
fn 守門_手機那支取框與送鍵只有兩個入口_本機入口只給本機畫面() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    rs_files(&root, &mut files);
    let (term_rs, term_dir) = (root.join("launch").join("term.rs"), root.join("launch").join("term"));
    let (perm, local, lib) = (root.join("view").join("perm_remote.rs"), root.join("view").join("ask_local.rs"), root.join("lib.rs"));
    assert!(files.contains(&perm) && files.contains(&local), "兩個入口都掃得到");
    for f in files.iter().filter(|f| !f.starts_with(&term_dir)) {
        let text = std::fs::read_to_string(f).unwrap();
        // 手機那支：除了定義（launch/term），只有手機的請求與本機畫面叫得到；一般命令（lib/）也不行
        if *f != term_rs && *f != perm && *f != local {
            for name in ["partner_phone_offer", "partner_phone_answer"] {
                assert!(!text.contains(name), "{} 不能叫 {name}", f.display());
            }
        }
        // 本機的兩支命令：外掛、命令列、後台那些程式都不能叫，只有 lib.rs 登記
        if *f != local && *f != lib {
            for name in ["partner_ask_offer", "partner_ask_choose", "ask_local::"] {
                assert!(!text.contains(name), "{} 不能叫本機入口 {name}", f.display());
            }
        }
    }
    let src = std::fs::read_to_string(&lib).unwrap().replace("\r\n", "\n");
    assert_eq!(src.matches("ask_local::").count(), 2, "兩支命令各登記一次");
    let phone = src.split("#[cfg(not(desktop))]\n    let builder = builder.invoke_handler(").nth(1).expect("找得到手機版清單").split("]);").next().unwrap();
    assert!(!phone.contains("ask_local"), "手機版不登記");
    // 只編進電腦的視窗版：掛在 perm_remote（只有電腦）底下，而且要有畫面
    assert!(src.contains("#[path = \"view/perm_remote.rs\"] #[cfg(desktop)]"), "perm_remote 只在電腦");
    let parent = std::fs::read_to_string(&perm).unwrap().replace("\r\n", "\n");
    assert!(parent.contains("#[cfg(feature = \"gui\")] #[path = \"ask_local.rs\"]\npub(crate) mod ask_local;"), "只在有畫面的版本");
    // 本機入口自己不送鍵、不對後台說話：取框、送鍵都走手機那一支（送前重核畫面在裡面）
    let own = std::fs::read_to_string(&local).unwrap();
    assert!(own.contains("launch::term::partner_phone_offer(&terms, &partner_id)"));
    assert!(own.contains("launch::term::partner_phone_answer(&terms, &partner_id, &hash, n)"));
    for bad in ["send_bytes", "send_text", ".api("] {
        assert!(!own.contains(bad), "{bad}");
    }
}

#[test]
fn 切換模型框開著_打字守衛擋_enter_與數字鍵_其他鍵照常() {
    let screen = "──────────────────────────────\n Switch model?\n Your next response will be slower and use more tokens\n\n This conversation is cached for the current model. Switching to Sonnet means the full history gets re-read.\n\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n";
    assert_eq!(remote_guard_of(screen), RemoteGuard::SwitchModelPrompt);
    for data in ["\r", "\n", "1", "2", "a1", "貼上的字\n第二行", "編號 3"] {
        assert!(input_would_answer_switch_model(data), "{data:?} 會替本人選");
    }
    for data in ["a", "\u{1b}[B", "\u{1b}", "\u{7f}", "你好"] {
        assert!(!input_would_answer_switch_model(data), "{data:?} 不會選到選項");
    }
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    let th = lib.split(".name(\"asn-term-input\".into())").nth(1).expect("本機送字的執行緒").split(".name(\"asn-term-view\"").next().unwrap();
    let g = th.find("RemoteGuard::SwitchModelPrompt").expect("本機打字先查切換模型框");
    assert!(g < th.find("terms.view_input(&id, &text, paste)").unwrap(), "查完才交");
    let refuse = &th[g..th.find("terms.view_input(&id, &text, paste)").unwrap()];
    assert!(refuse.contains("input_would_answer_switch_model(&text)") && refuse.contains("SWITCH_LOCAL_REFUSED") && refuse.contains("continue;") && !refuse.contains("break"), "Enter 與數字鍵不交、提示一句、打字不結束");
    let port = include_str!("../../view/live_port.rs");
    let g = port.find("RemoteGuard::SwitchModelPrompt").expect("遠端打字先查切換模型框");
    assert!(g < port.find("self.terms.view_input(").unwrap(), "查完才交");
    assert!(port[g..].contains("input_would_answer_switch_model(&k.d)"), "遠端打字逐批擋 Enter 與數字鍵");
}

#[test]
fn 切換模型框開著_訊息送出與自動代答都拒絕_一個鍵都不送() {
    let rig = make(default_profiles(), vec![]);
    let id = rig.svc.start("agy", &rig.cwd, &rig.config).unwrap();
    *rig.runner.inner.screen.borrow_mut() = "──────────────────────────────\n Switch model?\n Your next response will be slower and use more tokens\n\n This conversation is cached for the current model. Switching to Sonnet means the full history gets re-read.\n\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n".into();
    let before = count_cmd(&rig.runner, "send-text");
    let send = rig.svc.confirm_send(&id, "1", true).unwrap_err();
    assert!(send.contains("切換模型"), "{send}");
    let send = rig.svc.confirm_send(&id, "你好", true).unwrap_err();
    assert!(send.contains("切換模型"), "帶 Enter 的訊息送出也擋：{send}");
    let answer = rig.svc.answer(&id, "menu", 1).unwrap_err();
    assert!(answer.contains("切換模型"), "{answer}");
    assert_eq!(count_cmd(&rig.runner, "send-text"), before, "拒絕時一個鍵都不送");
}


#[test]
fn _4215_自動送鍵入口盤點_切換模型框開著不會被自動送的_enter_替本人確認() {
    let term = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/term.rs")).replace("\r\n", "\n");
    let body = |needle: &str| term.split(needle).nth(1).unwrap_or_else(|| panic!("找得到 {needle}")).split("\n    }\n").next().unwrap().to_string();
    let confirm = body("pub fn confirm_send(");
    let confirm_guard = "        if remote_guard_of(&screen) == RemoteGuard::SwitchModelPrompt {\n            return Err(SWITCH_ANSWER_REFUSED.into());\n        }";
    assert!(confirm.find(confirm_guard).unwrap() < confirm.find("send_line_and_enter").unwrap(), "訊息送出先擋切換模型框、擋下就回錯，才送字加 Enter");
    let answer = body("pub fn answer(");
    let answer_guard = "        if remote_guard_of(&text) == RemoteGuard::SwitchModelPrompt {\n            return Err(SWITCH_ANSWER_REFUSED.into());\n        }";
    assert!(answer.find(answer_guard).unwrap() < answer.find("send_bytes").unwrap(), "通用代答先擋切換模型框、擋下就回錯，才送鍵");
    let login = body("fn login_command_send(");
    let login_guard = "        if !login_needs_command(&screen) || phone_offer(&DisplayName::new(\"\"), &screen, prompt, Some(&now_snap.cwd)).hash != want {\n            return Err(LOGIN_CHANGED.into());\n        }";
    assert!(login.find(login_guard).unwrap() < login.find("send_input").unwrap(), "登入送出先確認還是登入畫面且內容沒變，才打指令");
    let typed_guard = "        if !typed {\n            return Err(LOGIN_NOT_TYPED.into());\n        }";
    assert!(login.find("login_typed(&s)").unwrap() < login.find(typed_guard).unwrap() && login.find(typed_guard).unwrap() < login.find("send_enter").unwrap(), "輸入框內容對上才按 Enter，框開著打不進去就不按");
    let choice = body("fn phone_send_choice(");
    assert!(choice.contains("        if matches!(kind, K::UsageMenu | K::TrustFolder | K::BypassWarning | K::OtherAccount | K::PlanApproval | K::Login) {"), "方向鍵加 Enter 只給這幾種選單");
    assert!(choice.contains("Ok((s2, sc, p2)) if sc.kind == kind =>"), "每格重讀還是同一種選單才繼續");
    assert!(!choice.contains("K::SwitchModel"), "切換模型框不走方向鍵加 Enter，只送本人按的數字鍵");
    let usage = body("fn usage_send_with(");
    for guard in ["Ok(Some((c, hash))) if hash == want => {", "Ok(Some(_)) => return Err(USAGE_CHANGED.into()),", "Ok(None) | Err(_) => return Err(USAGE_HALF.into()),", "        now = moved.ok_or(USAGE_HALF)?;"] {
        assert!(usage.find(guard).unwrap() < usage.rfind("send(AnswerKey::Enter)").unwrap(), "選單內容沒變、游標真的動了才按 Enter：{guard}");
    }
    let held = body("fn held_send_with(");
    assert!(held.contains("        if cursor != 0 {\n            return Err(HELD_CHANGED.into());\n        }"), "外來訊息框游標不在預設位置就不送");
    assert!(held.find("send(AnswerKey::Down)?").unwrap() < held.find("recheck()").unwrap() && held.find("recheck()").unwrap() < held.rfind("send(AnswerKey::Enter)").unwrap(), "外來訊息框先向下、重讀確認才按 Enter");
    assert!(held.contains("                    if hash != want {\n                        return Err(HELD_HALF.into());\n                    }"), "重讀內容變了就不按 Enter");
    assert!(held.contains("                if !at_deliver {\n                    return Err(HELD_HALF.into());\n                }"), "游標沒到放行就不按 Enter");
    let other = body("fn other_account_continue_with(");
    assert!(other.contains("        let Some(Menu::First { cursor: 0, started, current }) = other_account_menu(&screen) else { return Err(OTHER_ACCOUNT_HALF.into()) };"), "換帳號自動繼續第一層只認逐字畫面且游標在預設位置");
    assert!(other.contains("Some(Menu::Continue { cursor, started: s, current: c }) if second && s == started && c == current => Some((cursor, \"second\".into())),"), "第二層重讀要還是同一組帳號的 Continue 畫面");
    assert!(other.contains("                Some(Menu::Continue { cursor: 1, started: s, current: c }) if s == started && c == current => {"), "第二層只在游標還在預設位置、兩個帳號和第一層相同時才接手");
    let typed = crate::settings::src_scan::prod_source(include_str!("../../bridge/core/typed_mail.rs"));
    let mod_ops = crate::settings::src_scan::prod_source(include_str!("../../bridge/partner_ops/mod_ops.rs"));
    for (rel, text) in [("bridge/core/typed_mail.rs", &typed), ("bridge/partner_ops/mod_ops.rs", &mod_ops)] {
        for f in ["send_file_pointer_and_enter", "send_line_and_enter", "send_enter", "send_line", "send_input", "send_bytes", "send_raw", "\"send-text\"", "confirm_send"] {
            assert!(!text.contains(f), "{rel} 本人信送進視窗不打字、不送 Enter：{f}");
        }
    }
    assert!(typed.contains("        let Some(send) = self.owner_submit.submitter.clone().filter(|_| roster::mod_takes_submit(&self.cfg.status_dir, &sid, self.now)) else {\n            return Typed::Skipped("), "等本人回應時不送進視窗");
    let submit = mod_ops.split("fn submit_turn(").nth(1).unwrap().split("\n    }\n").next().unwrap();
    let submit_guard = "        if self.command_target(partner).as_deref() != Some(sid) {\n            return SubmitOutcome::Skipped(";
    assert!(submit.find(submit_guard).unwrap() < submit.find("self.write_control(sid, &body)").unwrap(), "交給外掛前先確認還是同一個視窗");
    let gate = crate::settings::src_scan::prod_source(include_str!("../../bridge/roster/mod_gate.rs"));
    assert!(gate.contains("    if v.get(\"state\").and_then(Value::as_str) == Some(\"waiting_user\") || v.get(\"waitingTool\").is_some() {\n        return false;\n    }"), "外掛回報等本人回應就不送");
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let allowed: &[(&str, &[&str])] = &[
        ("send_file_pointer_and_enter", &["launch/wezterm/cli_ops.rs"]),
        ("send_line_and_enter", &["launch/term/read.rs", "launch/wezterm/cli_ops.rs"]),
        ("send_enter", &["launch/term/login_send.rs", "launch/wezterm/cli_ops.rs"]),
        ("send_line", &["launch/term/read.rs", "launch/wezterm/cli_ops.rs"]),
        ("send_input", &["launch/term/login_send.rs", "launch/term/read.rs", "launch/wezterm/cli_ops.rs"]),
        ("send_bytes", &["launch/term/screen_actions.rs", "launch/term/status.rs", "launch/wezterm/cli_ops.rs"]),
        ("send_raw", &["launch/wezterm/cli_ops.rs"]),
        ("\"send-text\"", &["launch/wezterm/cli_ops.rs"]),
        ("confirm_send", &["launch/term/read.rs", "lib/partner_cmds.rs", "view/term_remote.rs"]),
    ];
    for (rel, text) in crate::settings::src_scan::prod_files(&root) {
        let text = crate::settings::src_scan::strip_comments(&text);
        for &(prim, files) in allowed {
            assert!(!text.contains(prim) || files.contains(&rel.as_str()), "{rel} 不在送鍵原語 {prim} 的盤點白名單裡；新增自動送鍵入口要先盤點切換模型框開著時會不會替本人確認，再把檔案加進白名單");
        }
    }
}
