// #2863：經 TermPort 問 wezterm 實作，結果與直接呼叫既有方法一模一樣（trait 實作只是轉呼叫，不轉錯目標）。
// 這支檔案由 term/tests.rs 用 include! 放進 mux_mode::port（所以不能有 //! 內層註解）
// 還原驗證：把 port_impl.rs 的 meta 改轉 view_meta、或 term_id_of 改轉 term_id_of_partner → 下面兩支變紅。

use super::*;


#[test]
fn _2863_經trait問wezterm實作_與直接呼叫既有方法同結果() {
    use crate::launch::term_port::{TermPort, ViewMeta};
    let (rig, _) = mux_rig();
    let id = rig.svc.start("grok", &rig.cwd, &rig.config).unwrap();
    let port: &dyn TermPort = &rig.svc;
    *rig.runner.inner.screen.borrow_mut() = "\x1b[31m紅".into();
    assert_eq!(port.text(&id).unwrap(), "\x1b[31m紅");
    *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":3,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
    assert_eq!(port.meta(&id, Duration::ZERO).unwrap(), ViewMeta { cursor_x: 3, cursor_y: 4, cols: 120, rows: 40 });
    // meta 帶快取：兩秒內游標變了也不重問，與 view_meta_cached 一樣
    *rig.runner.inner.list_json.borrow_mut() = r#"[{"pane_id":9,"tab_id":1,"cursor_x":8,"cursor_y":4,"size":{"rows":40,"cols":120}}]"#.into();
    assert_eq!(port.meta(&id, REMOTE_META_MAX_AGE).unwrap().cursor_x, 3);
    assert_eq!(port.meta(&id, Duration::ZERO).unwrap().cursor_x, 8, "不給快取就重問");
    assert_eq!(port.list(), rig.svc.list());
    assert_eq!(port.list().len(), 1);
    assert!(port.term_id_of("沒有這位").is_err());
    assert!(port.text("nope").is_err());
    assert!(port.send("nope", "a", false).is_err());
    port.stop(&id).unwrap();
    assert!(port.list().is_empty(), "經 trait 關掉＝對照表那一列沒了");
}

#[test]
fn _2863_經trait用夥伴名字找編號_與既有方法同一個結果() {
    use crate::launch::term_port::TermPort;
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    let port: &dyn TermPort = &rig.svc;
    assert_eq!(port.term_id_of("小乙").unwrap(), id);
    assert!(port.term_id_of("別人").is_err());
}


// ---- #2863 (4)：TermPort::text／send 實際下給 wezterm cli 的參數與內容 ----

/// 畫面出口之後下的 cli（去掉最前面的 cli --no-auto-start）
fn cli_since(rig: &Rig, from: usize) -> Vec<Vec<String>> {
    rig.runner.args()[from..].iter().filter(|a| a.first().map(String::as_str) == Some("cli")).map(|a| a[1..].iter().filter(|x| *x != "--no-auto-start").cloned().collect()).collect()
}

fn sends(rig: &Rig, from: usize) -> Vec<Vec<String>> {
    cli_since(rig, from).into_iter().filter(|a| a[0] == "send-text").collect()
}

fn v(a: &[&str]) -> Vec<String> {
    a.iter().map(|s| s.to_string()).collect()
}

#[test]
fn _2863_4_經trait讀畫面_下的是帶顏色的_get_text_對準那個窗格() {
    use crate::launch::term_port::TermPort;
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    let from = rig.runner.args().len();
    *rig.runner.inner.screen.borrow_mut() = "\x1b[32m綠".into();
    assert_eq!(TermPort::text(&rig.svc, &id).unwrap(), "\x1b[32m綠");
    let got: Vec<_> = cli_since(&rig, from).into_iter().filter(|a| a[0] == "get-text").collect();
    assert_eq!(got.len(), 1, "{got:?}");
    assert_eq!(got[0], v(&["get-text", "--escapes", "--pane-id", "9"]));
}

#[test]
fn _2863_4_經trait送字_按鍵原樣_貼上清掉控制字元_特殊字元不被當參數_長的分段() {
    use crate::launch::term_port::TermPort;
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    let from = rig.runner.args().len();
    let port: &dyn TermPort = &rig.svc;
    port.send(&id, "-h \"引號\" $(x) ; 中文", false).unwrap();
    port.send(&id, "\x1b[A", false).unwrap();
    port.send(&id, "\r", false).unwrap();
    port.send(&id, "甲\x1b[201~乙\n丙", true).unwrap();
    assert_eq!(
        sends(&rig, from),
        vec![
            v(&["send-text", "--pane-id", "9", "--no-paste", "--", "-h \"引號\" $(x) ; 中文"]),
            v(&["send-text", "--pane-id", "9", "--no-paste", "--", "\x1b[A"]),
            v(&["send-text", "--pane-id", "9", "--no-paste", "--", "\r"]),
            v(&["send-text", "--pane-id", "9", "--", "甲[201~乙\n丙"]),
        ]
    );
    // 長度上限：一次下給命令列的字不超過上限，分段接回去與原文相同
    let from = rig.runner.args().len();
    let long = "字".repeat(super::super::term_view::INPUT_CHUNK_BYTES);
    port.send(&id, &long, true).unwrap();
    let parts = sends(&rig, from);
    assert!(parts.len() > 1 && parts.iter().all(|a| a.last().unwrap().len() <= super::super::term_view::INPUT_CHUNK_BYTES), "{}", parts.len());
    assert_eq!(parts.iter().map(|a| a.last().unwrap().as_str()).collect::<String>(), long);
    // 不是按鍵的序列、清完沒有字的貼上：一個字都不下
    let from = rig.runner.args().len();
    assert!(port.send(&id, "\x1b]0;x\x07", false).is_err());
    assert!(port.send(&id, "\x1b", true).is_err());
    assert!(sends(&rig, from).is_empty());
}

// ---- #2863 (4)：被看那台的 port（視窗版與無視窗版同一份）：開關每次重讀、紀錄不含打的字 ----

#[derive(Default, Clone)]
struct LogShell(std::rc::Rc<std::cell::RefCell<Vec<String>>>);
impl crate::live_port::PortShell for LogShell {
    fn block_on<F: std::future::Future>(&self, _f: F) -> F::Output {
        unreachable!("這幾支測試不問後台")
    }
    fn set_watching(&self, _on: bool, _id: &str, _entry: crate::live_port::Watch) {}
    fn log(&self, line: &str) {
        self.0.borrow_mut().push(line.to_string());
    }
}

type TestPort = crate::live_port::LiveTPort<LogShell, FakeRunner, FakeFs>;

fn live_port_of(rig: Rig, data: &Path, title: &str, typing: bool, mobile: bool) -> (TestPort, LogShell, FakeRunner, Option<std::sync::Arc<std::sync::Mutex<crate::view_input::TInput>>>, tempfile::TempDir) {
    let input = typing.then(|| std::sync::Arc::new(std::sync::Mutex::new(crate::view_input::TInput::new(crate::view_handshake::test_key(7), "s1", 0))));
    let shell = LogShell::default();
    let runner = rig.runner.clone();
    let relay = std::sync::Arc::new(crate::relay::Relay::new("http://127.0.0.1:9/relay".into(), "k".into(), "t".into(), "w".into()));
    let args = crate::view_poll::PortArgs { id: "s1".into(), who: "誰".into(), window: title.into(), partner_id: None, stop: Default::default(), out: None, input: input.clone(), mobile };
    let (svc, keep) = (rig.svc, rig._dir);
    (crate::live_port::LiveTPort::new(shell.clone(), relay, std::sync::Arc::new(svc), data.to_path_buf(), args), shell, runner, input, keep)
}

fn typed(input: &std::sync::Arc<std::sync::Mutex<crate::view_input::TInput>>, seq: u64, d: &str, p: bool) {
    let w = crate::view_input::seal(&crate::view_handshake::test_key(7), "s1", seq, &crate::view_input::Keys { d: d.into(), p }).unwrap();
    input.lock().unwrap().push(&w, 0);
}

fn set(data: &Path, manage: bool, old_input_off: bool, mobile_off: bool) {
    if old_input_off {
        let body = serde_json::json!({"allow_remote_launch": manage, "mobile_view_off": mobile_off, "remote_input_off": true}).to_string();
        crate::settings::atomic::write(&crate::bridge::settings_path(data), body.as_bytes(), crate::settings::atomic::SETTINGS).unwrap();
    }
    crate::settings::account_security::put(data, "remote_launch", manage).unwrap();
    crate::settings::account_security::put(data, "mobile_view", !mobile_off).unwrap();
}

#[test]
fn _2863_4_allowed每次重讀設定_同一個觀看關掉就不再允許() {
    use crate::view_stream::TPort;
    let (rig, _) = mux_rig();
    open_partner(&rig);
    let data = tempfile::tempdir().unwrap();
    set(data.path(), true, false, false);
    let (mut port, ..) = live_port_of(rig, data.path(), "小乙", false, true);
    assert!(port.allowed());
    set(data.path(), false, false, false);
    assert!(!port.allowed(), "remote off");
    set(data.path(), true, false, true);
    assert!(!port.allowed(), "mobile off（看的是手機）");
    set(data.path(), true, true, false);
    assert!(port.allowed(), "舊存檔的打字關閉值忽略");
    let (rig, _) = mux_rig();
    open_partner(&rig);
    set(data.path(), true, false, false);
    let (mut typing, ..) = live_port_of(rig, data.path(), "小乙", true, false);
    assert!(typing.allowed());
    set(data.path(), true, true, false);
    assert!(typing.allowed(), "舊存檔的打字關閉值不結束打字");
}

#[test]
fn _3888_打字每批重讀遠端管理_舊打字欄位忽略_紀錄只有次數不含打的字() {
    use crate::view_stream::{End, TPort};
    let (rig, _) = mux_rig();
    open_partner(&rig);
    *rig.runner.inner.screen.borrow_mut() = "畫面上的秘密".into();
    let data = tempfile::tempdir().unwrap();
    set(data.path(), true, false, false);
    let from = rig.runner.args().len();
    let (mut port, shell, runner, input, _keep) = live_port_of(rig, data.path(), "小乙", true, false);
    let input = input.unwrap();
    let after = |r: &FakeRunner| r.args()[from..].iter().filter(|a| a.iter().any(|x| x == "send-text")).count();
    typed(&input, 1, "密碼HUNTER2", false);
    assert_eq!(port.input(1), Ok(Some(1)));
    assert_eq!(after(&runner), 1);
    set(data.path(), true, true, false);
    typed(&input, 2, "SECOND9", false);
    assert_eq!(port.input(2), Ok(Some(2)), "舊存檔的打字關閉值忽略");
    assert_eq!(after(&runner), 2);
    // 遠端管理整個關掉：這批一個字都不交
    set(data.path(), false, false, false);
    typed(&input, 3, "THIRD8", false);
    assert_eq!(port.input(3), Err(End::NotAllowed));
    assert_eq!(after(&runner), 2);
    // 終端收不下（假失敗，錯誤句裡帶著字）：紀錄仍然只有次數
    set(data.path(), true, false, false);
    *runner.inner.fail_substr.borrow_mut() = Some("FOURTH7".into());
    typed(&input, 4, "FOURTH7", false);
    assert_eq!(port.input(4), Err(End::InputStopped));
    let log = shell.0.borrow().join("\n");
    assert!(log.contains("typed=16"), "{log}");
    for secret in ["HUNTER2", "密碼", "SECOND9", "THIRD8", "FOURTH7", "秘密"] {
        assert!(!log.contains(secret), "紀錄帶出了打的字或畫面：{log}");
    }
}

#[test]
fn _3857_資料夾沒有授權_結束原因是沒授權_不是網路不穩_一個字都不交() {
    use crate::view_stream::{End, TPort};
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    rig.svc.inner.lock().unwrap().sessions.iter_mut().find(|s| s.id == id).unwrap().send_granted = false;
    let data = tempfile::tempdir().unwrap();
    set(data.path(), true, false, false);
    let from = rig.runner.args().len();
    let (mut port, shell, runner, input, _keep) = live_port_of(rig, data.path(), "小乙", true, false);
    typed(&input.unwrap(), 1, "HUNTER2", false);
    assert_eq!(port.input(1), Err(End::InputUntrusted));
    assert!(!runner.args()[from..].iter().any(|a| a.iter().any(|x| x == "send-text")), "一個字都不交");
    let log = shell.0.borrow().join("\n");
    assert!(log.contains("input refused untrusted=true typed=0") && !log.contains("HUNTER2"), "{log}");
    assert_eq!(End::InputUntrusted.reason(), Some("failed"), "後台只認舊原因");
}

#[test]
fn _2863_4_不是ASN內建終端裡的夥伴_看不到也打不進() {
    use crate::view_stream::{End, TPort};
    let (rig, _) = mux_rig();
    open_partner(&rig);
    let data = tempfile::tempdir().unwrap();
    set(data.path(), true, false, false);
    let from = rig.runner.args().len();
    let (mut port, _shell, runner, input, _keep) = live_port_of(rig, data.path(), "自己在tmux開的", true, false);
    assert!(!port.window_ok());
    assert!(port.frame().is_err());
    typed(&input.unwrap(), 1, "a", false);
    assert_eq!(port.input(1), Err(End::Failed));
    assert!(!runner.args()[from..].iter().any(|a| a.iter().any(|x| x == "send-text" || x == "get-text")));
}

// 停在外來訊息的確認框（#1254）：整個打字工作階段結束，不是只把這一批丟掉。
// 還原驗證：把 live_port.rs input() 裡 RemoteGuard::HeldPrompt 那段拿掉（或條件改成永遠不成立）→ 回 Ok、這支變紅
#[test]
fn _1254_遠端打字停在外來訊息的確認框_整個結束_一個字都不交() {
    use crate::view_stream::{End, TPort};
    let (rig, _) = mux_rig();
    open_partner(&rig);
    *rig.runner.inner.screen.borrow_mut() = include_str!("../../tests/fixtures/held-message/claude-held-message.txt").into();
    let data = tempfile::tempdir().unwrap();
    set(data.path(), true, false, false);
    let from = rig.runner.args().len();
    let (mut port, shell, runner, input, _keep) = live_port_of(rig, data.path(), "小乙", true, false);
    let input = input.unwrap();
    typed(&input, 1, "HUNTER2", false);
    typed(&input, 2, "\r", false);
    assert_eq!(port.input(1), Err(End::HeldPrompt));
    assert!(!runner.args()[from..].iter().any(|a| a.iter().any(|x| x == "send-text")), "一個字都不交");
    let log = shell.0.borrow().join("\n");
    assert!(log.contains("input end held_prompt typed=0") && !log.contains("HUNTER2"), "{log}");
}

#[test]
fn _4215_遠端打字停在切換模型框_enter_與數字鍵不交_其他鍵照常() {
    use crate::view_stream::TPort;
    let (rig, _) = mux_rig();
    open_partner(&rig);
    *rig.runner.inner.screen.borrow_mut() = "──────────────────────────────\n Switch model?\n Your next response will be slower and use more tokens\n\n This conversation is cached for the current model. Switching to Sonnet means the full history gets re-read.\n\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n".into();
    let data = tempfile::tempdir().unwrap();
    set(data.path(), true, false, false);
    let from = rig.runner.args().len();
    let (mut port, shell, runner, input, _keep) = live_port_of(rig, data.path(), "小乙", true, false);
    let input = input.unwrap();
    typed(&input, 1, "1", false);
    typed(&input, 2, "\r", false);
    typed(&input, 3, "a", false);
    assert!(port.input(1).is_ok(), "擋下會選到選項的鍵，不結束遠端打字");
    let sent: Vec<String> = runner.args()[from..].iter().filter(|a| a.iter().any(|x| x == "send-text")).filter_map(|a| a.last().cloned()).collect();
    assert_eq!(sent, vec!["a".to_string()], "Enter 與數字鍵不交，其他鍵照常");
    let log = shell.0.borrow().join("\n");
    assert!(log.contains("input refused switch_model"), "{log}");
}

#[test]
fn 遠端打字停在切換模型框_被擋下的批數跟著畫面幀告訴看的那一台() {
    use crate::view_stream::TPort;
    let (rig, _) = mux_rig();
    open_partner(&rig);
    let data = tempfile::tempdir().unwrap();
    set(data.path(), true, false, false);
    let (mut port, _shell, runner, input, _keep) = live_port_of(rig, data.path(), "小乙", true, false);
    let input = input.unwrap();
    *runner.inner.screen.borrow_mut() = "一般畫面".into();
    typed(&input, 1, "a", false);
    assert!(port.input(1).is_ok());
    assert_eq!(port.keys_dropped(), None, "沒擋過：幀裡沒有這一欄");
    *runner.inner.screen.borrow_mut() = "──────────────────────────────\n Switch model?\n Your next response will be slower and use more tokens\n\n This conversation is cached for the current model. Switching to Sonnet means the full history gets re-read.\n\n ❯ 1. Yes, switch to Sonnet\n   2. No, go back\n".into();
    typed(&input, 2, "1", false);
    typed(&input, 3, "b", false);
    assert!(port.input(2).is_ok());
    assert_eq!(port.keys_dropped(), Some(1), "擋下一批就記一批");
    typed(&input, 4, "\r", false);
    assert!(port.input(3).is_ok());
    assert_eq!(port.keys_dropped(), Some(2), "數字一直往上加，看的那一台看到變大就提示");
}
