use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};
use super::super::{MailFrom, SubmitOutcome};

const SID: &str = "sid-220";
const TEXT: &str = "嗨";
const FROM: &str = "u:3cda66252c34";
const MAIL: &str = "00000000-0000-0000-0000-000000000001";

fn with_plugin(o: Opt) -> (Rig, PartnerId) {
    let r = rig(o);
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW - 10, "state": "idle", "plugin": "asn@0.3.20", "turnId": "t1" }));
    let me = rig_partners(&r, &[(220, "目標")]).remove(0);
    (r, me)
}

fn plugin_answers(r: &Rig, ok: bool, detail: &'static str) {
    let (control, status) = (r.control.join("sid-220.json"), r.status.join("sid-220.json"));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let c: Value = serde_json::from_str(&std::fs::read_to_string(&control).unwrap()).unwrap();
        std::fs::write(&status, json!({ "sessionId": SID, "at": NOW, "state": "idle", "control": { "id": c["id"], "ok": ok, "detail": detail } }).to_string()).unwrap();
    }));
}

fn marked() -> (Arc<AtomicUsize>, impl Fn() -> Result<(), String>) {
    let n = Arc::new(AtomicUsize::new(0));
    let into = n.clone();
    (n, move || {
        into.fetch_add(1, Ordering::SeqCst);
        Ok(())
    })
}

#[test]
fn 外掛回報送出了_記已送出_控制檔只帶內文和認信資訊_做完收掉() {
    let (r, me) = with_plugin(Opt { mod_wait: 5000, mod_probe: PROBE_NEVER, ..Opt::default() });
    let seen = Arc::new(Mutex::new(None::<Value>));
    let (control, status, seen2) = (r.control.join("sid-220.json"), r.status.join("sid-220.json"), seen.clone());
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let c: Value = serde_json::from_str(&std::fs::read_to_string(&control).unwrap()).unwrap();
        *seen2.lock().unwrap() = Some(c.clone());
        std::fs::write(&status, json!({ "sessionId": SID, "at": NOW, "state": "busy", "control": { "id": c["id"], "ok": true, "detail": "submit ms=112 wait=false asUser=true next=resolved" } }).to_string()).unwrap();
    }));
    let (n, mark) = marked();
    assert_eq!(r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark), SubmitOutcome::Resolved);
    let c = seen.lock().unwrap().clone().unwrap();
    assert_eq!((c["id"].as_str(), c["op"].as_str(), c["text"].as_str(), c["at"].as_u64()), (Some(MAIL), Some("submit"), Some(TEXT), Some(NOW)));
    assert_eq!((c["mail"]["from"].as_str(), c["mail"]["id"].as_str(), c["mail"]["reply"].as_bool()), (Some(FROM), Some(MAIL), Some(true)), "認信資訊另外帶，不靠抬頭：{c}");
    assert!(c.get("wait").is_none() && c.get("asUser").is_none(), "wait 與 asUser 不由橋決定：{c}");
    assert_eq!(n.load(Ordering::SeqCst), 1);
    assert!(!r.control.join("sid-220.json").exists());
    assert!(r.ops.claim(&[me.to_string()]), "做完放掉操作位");
}

#[test]
fn 外掛回報含不重送_當待確認() {
    let (r, me) = with_plugin(Opt { mod_wait: 5000, mod_probe: PROBE_NEVER, ..Opt::default() });
    plugin_answers(&r, false, "submit ms=0 wait=false asUser=true next=error 外掛在這封信寫入之後重新載入過，無法確認有沒有已經送出，不重送");
    let (_, mark) = marked();
    let got = r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark);
    assert!(matches!(&got, SubmitOutcome::Unsure(d) if d.contains("不重送")), "{got:?}");
}

#[test]
fn 外掛回報被引擎丟掉或出錯_是確定沒送_不算待確認() {
    for detail in ["submit ms=3 wait=false asUser=true next=drop reason=別的指令", "submit ms=3 wait=false asUser=true next=error boom", "要送的文字清理後是空的"] {
        let (r, me) = with_plugin(Opt { mod_wait: 5000, mod_probe: PROBE_NEVER, ..Opt::default() });
        plugin_answers(&r, false, detail);
        let (_, mark) = marked();
        let got = r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark);
        assert!(matches!(&got, SubmitOutcome::Refused(d) if d.contains(detail)), "{got:?}");
    }
}

#[test]
fn 一直沒回報_先記成待核對_不當失敗_控制檔留著讓外掛稍後還能讀() {
    let (r, me) = with_plugin(Opt { mod_wait: 0, mod_probe: PROBE_NEVER, ..Opt::default() });
    let (_, mark) = marked();
    let got = r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark);
    assert!(matches!(&got, SubmitOutcome::Pending(d) if d.contains("外掛還沒回報送出")), "{got:?}");
    assert!(r.control.join("sid-220.json").exists(), "還沒結案，控制檔不能收掉：外掛可能還沒讀到");
}

#[test]
fn _5162_同一封再給一次_交辦編號不同_信件編號照舊_不認上一次留下的回報() {
    let (r, me) = with_plugin(Opt { mod_wait: 0, mod_probe: PROBE_NEVER, ..Opt::default() });
    let (first, again) = (ask_id(MAIL, NOW - 9), ask_id(MAIL, NOW));
    r.status_file(SID, json!({ "sessionId": SID, "at": NOW - 5, "state": "idle", "plugin": "asn@0.3.20", "turnId": "t1", "control": { "id": first, "ok": true, "detail": "" } }));
    let (_, mark) = marked();
    let got = r.ops.submit_owner_mail(&me, SID, &again, (FROM, true), TEXT, &mark);
    assert!(matches!(got, SubmitOutcome::Pending(_)), "{got:?}");
    let c: Value = serde_json::from_str(&std::fs::read_to_string(r.control.join("sid-220.json")).unwrap()).unwrap();
    assert_eq!((c["id"].as_str(), c["mail"]["id"].as_str()), (Some(again.as_str()), Some(MAIL)));
}

#[test]
fn 等多久_閒置十秒_忙碌三秒_不超過橋的等待上限() {
    assert_eq!(PartnerOps::submit_wait_for(true, 600_000), 10_000);
    assert_eq!(PartnerOps::submit_wait_for(false, 600_000), 3_000);
    assert_eq!(PartnerOps::submit_wait_for(true, 500), 500);
}

#[test]
fn 外掛回報排隊的信被叫回輸入框_當待確認_不退回代送() {
    let (r, me) = with_plugin(Opt { mod_wait: 5000, mod_probe: PROBE_NEVER, ..Opt::default() });
    plugin_answers(&r, false, "submit ms=9 wait=false asUser=true next=drop reason=the prompt was removed from the queue before it ran");
    let (_, mark) = marked();
    let got = r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark);
    assert!(matches!(&got, SubmitOutcome::Unsure(d) if d.contains("removed from the queue")), "{got:?}");
}

#[test]
fn 外掛中途沒了_記待確認_不重送() {
    let (r, me) = with_plugin(Opt { mod_wait: 5000, mod_probe: PROBE_NEVER, ..Opt::default() });
    let status = r.status.join("sid-220.json");
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        std::fs::write(&status, json!({ "sessionId": SID, "at": NOW, "state": "idle", "detail": "已結束" }).to_string()).unwrap();
    }));
    let (_, mark) = marked();
    assert!(matches!(r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark), SubmitOutcome::Unsure(_)));
}

#[test]
fn 沒有外掛或視窗換了_不寫控制檔_不記已嘗試() {
    let (r, me) = with_plugin(Opt { mod_wait: 5000, mod_probe: PROBE_NEVER, ..Opt::default() });
    let (n, mark) = marked();
    assert!(matches!(r.ops.submit_owner_mail(&me, "sid-231", MAIL, (FROM, true), TEXT, &mark), SubmitOutcome::Skipped(_)));
    std::fs::remove_file(r.status.join("sid-220.json")).unwrap();
    assert!(matches!(r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark), SubmitOutcome::Skipped(_)));
    assert_eq!(n.load(Ordering::SeqCst), 0);
    assert!(!r.control.exists() || !r.control.join("sid-220.json").exists());
}

#[test]
fn 先記已嘗試才寫控制檔_記不下就不寫() {
    let (r, me) = with_plugin(Opt { mod_wait: 0, mod_probe: PROBE_NEVER, ..Opt::default() });
    let control = r.control.join("sid-220.json");
    let order = Arc::new(Mutex::new(None::<bool>));
    let into = order.clone();
    let mark = move || {
        *into.lock().unwrap() = Some(control.exists());
        Ok(())
    };
    let _ = r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark);
    assert_eq!(*order.lock().unwrap(), Some(false), "標記要在控制檔寫出之前");
    let (r2, me2) = with_plugin(Opt { mod_wait: 0, mod_probe: PROBE_NEVER, ..Opt::default() });
    let refuse = || Err("磁碟滿了".to_string());
    assert!(matches!(r2.ops.submit_owner_mail(&me2, SID, MAIL, (FROM, true), TEXT, &refuse), SubmitOutcome::Skipped(d) if d.contains("磁碟滿了")));
    assert!(!r2.control.join("sid-220.json").exists());
}

#[test]
fn 同一位還有別的外掛操作在做_不等_立刻退回_不寫控制檔() {
    let (r, me) = with_plugin(Opt { mod_wait: 5000, mod_probe: PROBE_NEVER, ..Opt::default() });
    assert!(r.ops.claim(&[me.to_string()]));
    let (n, mark) = marked();
    let t0 = std::time::Instant::now();
    assert!(matches!(r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, true), TEXT, &mark), SubmitOutcome::Skipped(_)));
    assert!(t0.elapsed() < std::time::Duration::from_secs(1), "搶不到就立刻退回，不在收信路徑上等");
    assert_eq!(n.load(Ordering::SeqCst), 0);
    assert!(!r.control.join("sid-220.json").exists());
    r.ops.release(&[me.to_string()]);
    assert!(r.ops.claim(&[me.to_string()]));
}

#[test]
fn 不要求回覆的本人信_控制檔照樣帶位址和編號_回覆欄是否() {
    let (r, me) = with_plugin(Opt { mod_wait: 0, mod_probe: PROBE_NEVER, ..Opt::default() });
    let (_, mark) = marked();
    let _ = r.ops.submit_owner_mail(&me, SID, MAIL, (FROM, false), TEXT, &mark);
    let c: Value = serde_json::from_str(&std::fs::read_to_string(r.control.join("sid-220.json")).unwrap()).unwrap();
    assert_eq!((c["mail"]["from"].as_str(), c["mail"]["id"].as_str(), c["mail"]["reply"].as_bool()), (Some(FROM), Some(MAIL), Some(false)), "不要求回覆也要帶位址與編號：{c}");
}

#[test]
fn _5162_要不要逐封回報_只在帳本的信多一個欄位_其他和以前逐字相同() {
    let vector: Value = serde_json::from_str(include_str!("../../../../../../shared/test-vectors/letter-report.json")).unwrap();
    for (track, name) in [(true, "followed"), (false, "plain")] {
        let (r, me) = with_plugin(Opt { mod_wait: 50, mod_probe: PROBE_NEVER, ..Opt::default() });
        let seen = Arc::new(Mutex::new(None::<Value>));
        let (control, into) = (r.control.join("sid-220.json"), seen.clone());
        *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
            into.lock().unwrap().get_or_insert_with(|| serde_json::from_str(&std::fs::read_to_string(&control).unwrap()).unwrap());
        }));
        let (_, mark) = marked();
        let _ = r.ops.submit_owner_mail(&me, SID, MAIL, MailFrom { from: FROM, reply: true, track }, TEXT, &mark);
        let mut got = seen.lock().unwrap().clone().unwrap();
        got["at"] = vector["claude"]["submit"][name]["at"].clone();
        assert_eq!(got, vector["claude"]["submit"][name], "{name}");
    }
}
