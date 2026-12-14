//! #3065：重開時開窗格逾時、而且確認新視窗沒開成，用同一份啟動計畫再開一次（只一次）。
//! 假環境的 `dropped`＝終端對照表是不是已經沒有這段對話的列（沒設＝一直還在）。
//! 還原驗證：拿掉 `reopen` 的重開 → 前四支、「多等的那段裡列被拿掉」「自動交接」紅；拿掉多等的那段 → 兩支「多等的那段」紅；
//! 拿掉重開前的任一項確認 → 對應的「不重開」那支紅。
use super::super::reopen_retry::NOT_OPENED_TWICE;
use super::*;

const PARKED_MSG: &str = "終端服務回應得比較慢，這位夥伴的終端稍後會自己接回來，不用重開";

/// 換班接手的底：開窗一律「暫時接不回」、新視窗一直沒出現
fn parked_rig() -> Rig {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    *r.env.launch_err.lock().unwrap() = Some((PARKED_MSG.into(), true));
    *r.env.appear.lock().unwrap() = None;
    r
}

fn dropped(r: &Rig, f: impl Fn(&str) -> bool + Send + 'static) {
    *r.env.dropped.lock().unwrap() = Some(Box::new(f));
}

/// 第二次開窗當下改假環境（那一刻 `launched` 只有第一次那筆）
fn on_second_launch(r: &Rig, f: impl Fn(&FakeEnv) + Send + 'static) {
    let env = r.env.clone();
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || {
        if env.launched.lock().unwrap().len() == 1 {
            f(&env);
        }
    }));
}

/// 多一個活著的 claude，命令列帶 `--resume <編號>`
fn window_on(os: &FakeOs, session: &str) {
    os.cmd.lock().unwrap().insert(600, format!("claude.exe --resume {session}"));
    os.alive.lock().unwrap().insert(600);
    os.table.lock().unwrap().push(p(600, 1, "claude.exe"));
}

fn handover(r: &Rig) -> OpResult {
    r.run("handover", json!({ "note": "先看 PR 12。" }))
}

fn assert_not_retried(r: &Rig, res: &OpResult) {
    assert_eq!(res.status, "unconfirmed", "{}", res.detail);
    assert_eq!(r.launched().len(), 1, "不重開");
}

#[test]
fn _3065_兩次都確認沒開成_開兩次後回失敗_兩次是同一份啟動計畫() {
    let r = parked_rig();
    dropped(&r, |_| true);
    let res = handover(&r);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(res.detail, NOT_OPENED_TWICE);
    let launched = r.launched();
    assert_eq!(launched.len(), 2, "只重開一次");
    assert_eq!(launched[0], launched[1], "同一個對話編號、同一句交接提示");
    assert!(launched[0].2.iter().any(|a| a == "--session-id"), "{:?}", launched[0].2);
}

#[test]
fn _3065_第二次開起來_算成功() {
    let r = parked_rig();
    dropped(&r, |_| true);
    on_second_launch(&r, |env| *env.appear.lock().unwrap() = Some((501, "sid-new".into())));
    let res = handover(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 2);
}

#[test]
fn _3065_第二次直接開不起來_照舊回重開失敗() {
    let r = parked_rig();
    dropped(&r, |_| true);
    on_second_launch(&r, |env| *env.launch_err.lock().unwrap() = Some(("開不起來".into(), false)));
    let res = handover(&r);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("原視窗已關閉，但重開失敗"), "{}", res.detail);
    assert_eq!(r.launched().len(), 2);
}

#[test]
fn _3065_第二次確認不了_回未確認() {
    let r = parked_rig();
    let env = r.env.clone();
    dropped(&r, move |_| env.launched.lock().unwrap().len() < 2);
    let res = handover(&r);
    assert_eq!(res.status, "unconfirmed", "{}", res.detail);
    assert_eq!(r.launched().len(), 2);
}

#[test]
fn _3065_終端對照表的列還在_不重開() {
    let r = parked_rig();
    let res = handover(&r);
    assert_not_retried(&r, &res);
}

#[test]
fn _3065_列沒了但有視窗在用新對話_不重開() {
    let r = parked_rig();
    let os = r.env.os.clone();
    dropped(&r, move |session| {
        window_on(&os, session);
        true
    });
    let res = handover(&r);
    assert_not_retried(&r, &res);
}

#[test]
fn _3061_開窗之後記錄資料夾讀不開_不重開() {
    let r = parked_rig();
    dropped(&r, |_| true);
    let sessions = r.sessions.clone();
    // 開窗當下搬開、原地放同名的檔＝存在卻讀不開：新視窗有沒有開成看不到
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || {
        if sessions.is_dir() {
            std::fs::rename(&sessions, sessions.with_extension("away")).unwrap();
            std::fs::write(&sessions, "x").unwrap();
        }
    }));
    let res = handover(&r);
    assert_not_retried(&r, &res);
}

#[test]
fn _3065_舊對話又有視窗開著_不重開() {
    let r = parked_rig();
    let os = r.env.os.clone();
    dropped(&r, move |_| {
        window_on(&os, "sid-220");
        true
    });
    let res = handover(&r);
    assert_not_retried(&r, &res);
}

#[test]
fn _3065_開窗之後本機開關被關掉_不重開() {
    let r = parked_rig();
    dropped(&r, |_| true);
    let env = r.env.clone();
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || env.allow_first.store(0, Ordering::SeqCst)));
    let res = handover(&r);
    assert_not_retried(&r, &res);
}

#[test]
fn _3065_開窗之後變成開不了新視窗_不重開() {
    let r = parked_rig();
    dropped(&r, |_| true);
    let env = r.env.clone();
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || *env.blocked.lock().unwrap() = Some("現在開不了".into())));
    let res = handover(&r);
    assert_not_retried(&r, &res);
}

#[test]
fn _3065_命令列沒帶對話編號_不重開() {
    let r = parked_rig();
    dropped(&r, |_| true);
    let t = switch::resolve(&*r.env.os, &r.sessions, 220, None).unwrap();
    let res = r.ops.reopen(None, None, &t, "目標", vec!["claude".into(), "-n".into(), "目標".into()], false, None);
    assert_not_retried(&r, &res);
}

#[test]
fn _3065_多等的那段裡新視窗出現_算成功_不重開() {
    let r = parked_rig();
    let (sessions, work, os) = (r.sessions.clone(), r.work.to_string_lossy().into_owned(), r.env.os.clone());
    dropped(&r, move |_| {
        write_session(&sessions, 501, "sid-new", "目標", "idle", &work);
        os.alive.lock().unwrap().insert(501);
        false
    });
    let res = handover(&r);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

#[test]
fn _3065_多等的那段裡列被拿掉_會重開() {
    let r = parked_rig();
    let asked = AtomicUsize::new(0);
    dropped(&r, move |_| asked.fetch_add(1, Ordering::SeqCst) > 0);
    let res = handover(&r);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(r.launched().len(), 2);
}

#[test]
fn _3065_自動交接走本機副本_也會重開() {
    let r = parked_rig();
    dropped(&r, |_| true);
    let op = r.with_partner(mk_op("handover", json!({})));
    let res = r.ops.local_twin().execute(&op);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(r.launched().len(), 2);
}

#[test]
fn _3065_正式環境接上終端對照表的查詢() {
    let src = include_str!("../../partner_ops.rs").replace("\r\n", "\n");
    let system = src.split("impl OpsEnv for SystemOpsEnv").nth(1).expect("找得到正式環境");
    let body = system.split("fn parked_spawn_dropped").nth(1).expect("正式環境要覆寫，不能用預設的 false");
    assert!(body.split("\n    fn ").next().unwrap().contains("session_row_gone"));
}
