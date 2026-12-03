// #2479：夥伴列還沒認到代號時結束或當掉，不能無聲掉件：要留一行 log 說「沒接回」。測試用假的 cli 執行器（term.rs 的 FakeRunner），不碰真的 WezTerm。
// 這支檔案由 term.rs 用 include! 放進 mux_mode::keyless_end（所以不能有 //! 內層註解）

use super::*;
use crate::launch::mux_watch::keyless_end_line;

/// 0xC0000409 在結束標記裡的寫法（有號十進位）
const CRASH: i32 = -1_073_740_791;

fn dead_screen(code: i32) -> String {
    format!("畫面\n[asn-exit {NONCE} {code}]\n")
}

/// 開一個夥伴視窗，但不替這一列記代號（`open_partner` 會記）：就是收發橋還沒認到的列
fn open_keyless(rig: &Rig) -> String {
    let (id, pid) = rig.svc.start_window(Path::new(&rig.cwd), &claude_spec(Some("sid-1"))).unwrap();
    assert_eq!(pid, MUX_PID);
    assert!(rig.svc.inner.lock().unwrap().sessions.iter().all(|s| s.partner_id.is_none()), "前提：這一列沒有代號");
    id
}

fn log_text() -> String {
    TEST_LOG.with(|l| l.borrow().join("\n"))
}

#[test]
fn _2479_沒代號的夥伴列結束_寫一行說沒接回_不進當掉也不進已結束() {
    for code in [CRASH, 0] {
        fix_nonce();
        let (rig, _) = mux_rig();
        let id = open_keyless(&rig);
        *rig.runner.inner.screen.borrow_mut() = dead_screen(code);
        TEST_LOG.with(|l| l.borrow_mut().clear());
        snap(&rig.svc);
        assert_eq!(kill_panes(&rig.runner), 1, "結束碼 {code}：窗格照舊收掉");
        assert!(rig.svc.take_crashed().is_empty(), "結束碼 {code}：沒代號的列不進當掉名單（不接回）");
        assert!(rig.svc.take_exited().is_empty(), "結束碼 {code}：沒代號的列不進已結束名單（不退信）");
        let log = log_text();
        assert!(log.contains(&keyless_end_line(&id, code)), "結束碼 {code}：要留一行說沒接回：{log}");
    }
}

#[test]
fn _2479_有代號的夥伴列結束_不寫沒接回那一行() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let id = open_partner(&rig);
    *rig.runner.inner.screen.borrow_mut() = dead_screen(CRASH);
    TEST_LOG.with(|l| l.borrow_mut().clear());
    snap(&rig.svc);
    assert_eq!(rig.svc.take_crashed().len(), 1, "對照：有代號的當掉列照舊進當掉名單");
    assert!(!log_text().contains(&keyless_end_line(&id, CRASH)), "有代號的列不該寫沒接回：{}", log_text());
}

#[test]
fn _2479_啟動認領遇到沒代號的列當掉_寫一行說沒接回_不進當掉名單() {
    fix_nonce();
    let (rig, _) = mux_rig();
    let id = open_keyless(&rig);
    rig.svc.persist().unwrap();
    *rig.runner.inner.screen.borrow_mut() = dead_screen(CRASH);
    let mut svc2 = restarted(&rig, true);
    svc2.set_hold_config(true);
    TEST_LOG.with(|l| l.borrow_mut().clear());
    svc2.reclaim().unwrap();
    assert!(!svc2.has_crashed());
    assert!(svc2.take_crashed().is_empty(), "沒代號的列不進當掉名單");
    assert!(svc2.take_exited().is_empty(), "沒代號的列不進已結束名單");
    let log = log_text();
    assert!(log.contains(&keyless_end_line(&id, CRASH)), "要留一行說沒接回：{log}");
}

#[test]
fn _2479_沒接回那一行只有窗格編號與結束碼_沒有名字() {
    let line = keyless_end_line("12", CRASH);
    assert_eq!(line, "終端：第 12 號窗格結束（結束碼 -1073740791），因為還沒認到是哪位夥伴，不接回、不退信");
    assert!(!line.contains("小乙") && !line.contains("ASN:"), "{line}");
}

#[test]
fn _2479_監看快照數出還沒認到代號的夥伴列_認到之後就不算() {
    fix_nonce();
    let (rig, _) = mux_rig();
    open_keyless(&rig);
    let o = snap(&rig.svc).unwrap();
    assert_eq!((o.partners.len(), o.keyless), (0, 1), "沒代號的列不在名單內，另外數一列");
    rig.svc.test_tag_rows();
    let o = snap(&rig.svc).unwrap();
    assert_eq!((o.partners.len(), o.keyless), (1, 0), "認到代號之後進名單，不再算沒認到的");
}
