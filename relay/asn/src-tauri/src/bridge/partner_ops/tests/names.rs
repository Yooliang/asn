//! #2498 PR-3b-3：遠端操作找得到「ASN 用的名字」。名單顯示開關打開之後，手機傳來的是名單上的名字（ASN 用的名字）；
//! 這裡用 `set_names` 注入對照表模擬：視窗現名是「my partner」（不合規），ASN 用的名字是「T-甲」。
//! 驗：找目標兩個名字都試、交給下游的是現名、改名的目標不受命名規則擋、撞名檢查看得到別人的 ASN 用的名字、目標名字不進指令。
use super::*;
use crate::bridge::name_map::NameMap;

const RAW: &str = "my partner";
const ASN: &str = "T-甲";

fn map_of(pairs: &[(&str, &str)]) -> NameMap {
    let mut m = NameMap::default();
    m.replace(pairs.iter().map(|(e, r)| (e.to_string(), r.to_string())).collect());
    m
}

/// rig 的 220 現名改成 my partner（不合規），對照表把它對到 T-甲
fn name_rig(o: Opt) -> Rig {
    let status = o.status;
    let r = rig(o);
    write_session(&r.sessions, 220, "sid-220", RAW, status, r.work.to_str().unwrap());
    r.ops.set_names(map_of(&[(ASN, RAW)]));
    r
}

fn argv_mentions(argv: &[String], s: &str) -> bool {
    argv.iter().any(|a| a.contains(s))
}

#[test]
fn 找目標_現名與_asn_用的名字都找得到_交給下游的是現名_沒有對照表就找不到() {
    let r = name_rig(Opt::default());
    for name in [ASN, RAW] {
        let t = r.ops.find_target(name).unwrap_or_else(|e| panic!("{name} 要找得到：{e}"));
        assert_eq!((t.pid, t.session_id.as_str(), t.name.as_str()), (220, "sid-220", RAW), "{name}：交給 resolve 與下游的是 sessions 檔裡的現名");
    }
    assert_eq!(r.ops.find_target("別人").unwrap().pid, 231, "沒有對照的視窗照舊");
    assert_eq!(r.run("info", json!({ "name": ASN })).status, "ok", "從手機用 ASN 用的名字看詳情");
    // 拿掉對照（開關關著＝空表）：ASN 用的名字找不到，行為與以前相同
    r.ops.set_names(NameMap::default());
    assert!(r.ops.find_target(ASN).is_err());
    assert!(r.ops.find_target(RAW).is_ok());
}

/// H4a：詳情的終端狀態拿 ASN 用的名字去查（終端對照表標題記的是它）。現名「my partner」不合規，拿現名查一定是「確定不在」
#[cfg(desktop)]
#[test]
fn h4a_詳情的終端狀態_用_asn_名查_現名不合規也是已登記() {
    use crate::launch::term::{set_test_term_state, set_test_term_title, TermState};
    let r = name_rig(Opt::default());
    set_test_term_state(Some(TermState::Ok));
    set_test_term_title(Some(ASN));
    let v = r.run("info", json!({ "name": ASN })).result.unwrap();
    assert_eq!(v["term_state"], "ok", "拿現名查會回 gone：{v}");
    set_test_term_state(None);
    set_test_term_title(None);
}

#[cfg(desktop)]
#[test]
fn h4a_開關關著_詳情的終端狀態照現名查_行為不變() {
    use crate::launch::term::{set_test_term_state, set_test_term_title, TermState};
    // 對照表是空的、視窗現名本來就是 T-甲：照現名查
    let r = rig(Opt::default());
    write_session(&r.sessions, 220, "sid-220", ASN, "idle", r.work.to_str().unwrap());
    set_test_term_state(Some(TermState::Ok));
    set_test_term_title(Some(ASN));
    let v = r.run("info", json!({ "name": ASN })).result.unwrap();
    assert_eq!(v["term_state"], "ok");
    // 標題不是這個名字就查不到（照舊；在終端服務裡才放終端列）
    put_in_mux(&r, false);
    set_test_term_title(Some("別的標題"));
    let v = r.run("info", json!({ "name": ASN })).result.unwrap();
    assert_eq!(v["term_state"], "gone");
    set_test_term_state(None);
    set_test_term_title(None);
}

/// H4a：工作管理員的「關閉」是靠名字的：前端拿名單上的名字（ASN 用的名字）找到那一位、寄 close 給收發室，
/// 到 PartnerOps 入口才換回現名（find_target）；關的時候共用終端裡的窗格要靠「現名→ASN 名」才找得到（終端標題記 ASN 名）。
/// 現名「my partner」不合規：名字沒換算就會關不掉、或程式結束了窗格還留著
#[test]
fn h4a_關閉_現名不合規_用_asn_名也關得掉_終端窗格一併收掉() {
    let r = name_rig(Opt::default());
    r.os().mux_titled.lock().unwrap().insert(220, (RAW.into(), "7".into(), ASN.into()));
    *r.os().mux_names.lock().unwrap() = map_of(&[(ASN, RAW)]);
    let res = r.run("close", json!({ "name": ASN }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.detail, "已關閉視窗", "認得是 ASN 開的窗格，不說終端機分頁會留下");
    assert!(r.terminated().contains(&220), "{:?}", r.terminated());
    assert_eq!(*r.os().mux_stopped.lock().unwrap(), vec!["7".to_string()], "終端裡的窗格也收掉了");
}

#[test]
fn h4a_開關關著_關閉照現名_行為不變() {
    // 對照表是空的、現名本來就是 T-甲、標題也是 T-甲：照舊關得掉、窗格收掉
    let r = rig(Opt::default());
    write_session(&r.sessions, 220, "sid-220", ASN, "idle", r.work.to_str().unwrap());
    r.os().mux_titled.lock().unwrap().insert(220, (ASN.into(), "7".into(), ASN.into()));
    let res = r.run("close", json!({ "name": ASN }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(r.terminated().contains(&220));
    assert_eq!(*r.os().mux_stopped.lock().unwrap(), vec!["7".to_string()]);
}

#[test]
fn 換模型_用_asn_用的名字_找得到_重開的參數沒有手機傳來的名字() {
    // 現名合規、但 ASN 用的名字不同（對照表是這樣給的）：用 ASN 用的名字換模型，找得到，重開用 sessions 檔裡的現名
    let r = rig(Opt::default());
    r.ops.set_names(map_of(&[(ASN, "目標")]));
    let res = r.run("model", json!({ "name": ASN, "model": "sonnet" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let argv = r.launched().remove(0).2;
    assert!(argv_has(&argv, &["--model", "sonnet"]) && argv_has(&argv, &["--resume", "sid-220"]) && argv_has(&argv, &["-n", "目標"]), "{argv:?}");
    assert!(!argv_mentions(&argv, ASN), "手機傳來的名字只拿來比對，不進參數：{argv:?}");
    // 現名不合規：照現在的規則（換模型入口驗視窗現名）白話拒絕——是「找到了、被命名規則擋」，不是「找不到」；不放寬
    let r = name_rig(Opt::default());
    for who in [ASN, RAW] {
        let res = r.run("model", json!({ "name": who, "model": "sonnet" }));
        assert_eq!(res.status, "failed", "{who}");
        assert!(res.detail.contains("命名規則") && !res.detail.contains("找不到"), "{who}：{}", res.detail);
    }
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn 斜線指令_用_asn_用的名字_找得到_回的是對話編號() {
    let r = name_rig(Opt::default());
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle" }));
    assert_eq!(r.ops.command_target(ASN).as_deref(), Some("sid-220"));
    assert_eq!(r.ops.command_target(RAW).as_deref(), Some("sid-220"));
    r.ops.set_names(NameMap::default());
    assert_eq!(r.ops.command_target(ASN), None, "沒有對照表就找不到");
}

#[test]
fn 保護名單比的是視窗現名_手機給的名字也一併擋() {
    let r = name_rig(Opt::default());
    // 現名是收發室的視窗，被對到另一個名字 T-丁：用 T-丁 找也要被擋（保護名單認的是現名）
    write_session(&r.sessions, 240, "sid-240", "T-收發室", "idle", r.work.to_str().unwrap());
    r.os().alive.lock().unwrap().insert(240);
    r.os().table.lock().unwrap().push(p(240, 100, "claude.exe"));
    r.status_file("sid-240", json!({ "sessionId": "sid-240", "at": NOW, "state": "idle" }));
    r.ops.set_names(map_of(&[(ASN, RAW), ("T-丁", "T-收發室")]));
    assert_eq!(r.ops.find_target("T-丁").unwrap_err(), PROTECTED);
    assert_eq!(r.ops.command_target("T-丁"), None);
    assert_eq!(r.ops.find_target(ASN).unwrap().pid, 220, "別的視窗不受影響");
}

#[test]
fn 遠端改名_目標現名不合規也找得到_外掛路_控制檔只有新名字() {
    let r = name_rig(Opt { mod_wait: 5000, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW - 10, "state": "idle" }));
    let (control, status) = (r.control.join("sid-220.json"), r.status.join("sid-220.json"));
    let seen = Arc::new(Mutex::new(String::new()));
    let seen2 = seen.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let text = std::fs::read_to_string(&control).unwrap();
        let c: Value = serde_json::from_str(&text).unwrap();
        *seen2.lock().unwrap() = text;
        std::fs::write(&status, json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": c["id"], "ok": true, "detail": "已改名" } }).to_string()).unwrap();
    }));
    let res = r.run("rename", json!({ "name": ASN, "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "目標現名不合規，改名照樣找得到：{}", res.detail);
    let text = seen.lock().unwrap().clone();
    let c: Value = serde_json::from_str(&text).unwrap();
    assert_eq!((c["op"].as_str(), c["arg"].as_str()), (Some("rename"), Some("新名字")));
    assert!(!text.contains(ASN) && !text.contains(RAW), "目標名字不進指令：{text}");
    assert_eq!(*r.env.relabeled.lock().unwrap(), vec![(ASN.to_string(), "新名字".to_string())], "#2498 H4：終端標題記的是 ASN 用的名字，要用它去對，不是視窗現名、也不是手機傳來的名字");
}

#[test]
fn h4_遠端改名_對照表是空的_終端對照表照舊用現名() {
    let r = name_rig(Opt { mod_wait: 5000, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW - 10, "state": "idle" }));
    let (control, status) = (r.control.join("sid-220.json"), r.status.join("sid-220.json"));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let c: Value = serde_json::from_str(&std::fs::read_to_string(&control).unwrap()).unwrap();
        std::fs::write(&status, json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": c["id"], "ok": true, "detail": "已改名" } }).to_string()).unwrap();
    }));
    r.ops.set_names(NameMap::default());
    let res = r.run("rename", json!({ "name": RAW, "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(*r.env.relabeled.lock().unwrap(), vec![(RAW.to_string(), "新名字".to_string())], "開關關著＝空表：行為與以前相同");
}

#[test]
fn 遠端改名_目標現名不合規_重開路_新名字照規則驗_目標名字不進參數() {
    // 手機用 ASN 用的名字、用現名，都改得成
    for who in [ASN, RAW] {
        let r = name_rig(Opt::default());
        let res = r.run("rename", json!({ "name": who, "new_name": "新名字" }));
        assert_eq!(res.status, "ok", "{who}：{}", res.detail);
        let (name, _, argv) = r.launched().remove(0);
        assert_eq!(name, "新名字");
        assert!(argv_has(&argv, &["-n", "新名字"]) && argv_has(&argv, &["--resume", "sid-220"]), "{argv:?}");
        assert!(!argv_mentions(&argv, ASN) && !argv_mentions(&argv, RAW), "目標名字不進參數：{argv:?}");
    }
    // 新名字不合規照擋：什麼都不動
    let r = name_rig(Opt::default());
    for bad in ["-壞 名字", "a b", ""] {
        let res = r.run("rename", json!({ "name": ASN, "new_name": bad }));
        assert_eq!(res.status, "failed", "{bad:?}");
    }
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn 撞名_新名字撞到別人的_asn_用的名字_擋_改成自己的_asn_用的名字_可以() {
    let r = name_rig(Opt::default());
    // 把「別人」(231) 改成 220 的 ASN 用的名字：會讓名單上出現兩個 T-甲，擋
    let res = r.run("rename", json!({ "name": "別人", "new_name": ASN }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("已經有叫"), "{}", res.detail);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    // 220 自己改成自己的 ASN 用的名字：這正是離開「名字待改」的做法，不能被自己擋住
    let res = r.run("rename", json!({ "name": ASN, "new_name": ASN }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().remove(0).0, ASN);
}

#[test]
fn 撞名_各個入口都看得到別人的_asn_用的名字() {
    let r = name_rig(Opt::default());
    assert!(r.ops.name_taken_ci("t-甲"), "不分大小寫那條路");
    assert!(r.ops.name_taken_here(ASN), "接手 pi 的撞名檢查");
    // pi 視窗改名成 T-甲
    put_pi_window_ext(&r, "小丙", 4001, "idle");
    let res = r.run("rename", json!({ "name": "小丙", "new_name": ASN }));
    assert!(res.status == "failed" && res.detail.contains("同名"), "{}", res.detail);
    // 內建通道工作者：叫 Gemini 的工作者，同名的 Claude 視窗（對照到 Gemini）還活著時不猜；改名成 T-甲 也擋
    let a = with_acp(&r, &["Gemini"]);
    let res = r.run("rename", json!({ "name": "Gemini", "new_name": ASN }));
    assert!(res.status == "failed" && res.detail.contains("同名"), "{}", res.detail);
    r.ops.set_names(map_of(&[(ASN, RAW), ("Gemini", "別人")]));
    let res = r.run("info", json!({ "name": "Gemini" }));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "有同名的 Claude 視窗，無法確定是哪一個，請先在電腦上處理"));
    assert!(a.calls.lock().unwrap().is_empty());
    // 沒有對照表：全都看不到
    let r2 = rig(Opt::default());
    write_session(&r2.sessions, 220, "sid-220", RAW, "idle", r2.work.to_str().unwrap());
    assert!(!r2.ops.name_taken_ci("t-甲") && !r2.ops.name_taken_here(ASN));
}

#[test]
fn 同名視窗_dup_windows_與關掉其中一個_認得_asn_用的名字() {
    let r = name_rig(Opt::default());
    let cwd = r.work.to_string_lossy().to_string();
    // 240 現名剛好就是 T-甲（真實對照表不會同時出現這種情況，這裡只為驗兩種名字都算同名）
    write_session(&r.sessions, 240, "sid-220", ASN, "idle", &cwd);
    r.os().alive.lock().unwrap().extend([240, 241]);
    r.os().table.lock().unwrap().extend([p(240, 100, "claude.exe"), p(241, 240, "node.exe")]);
    r.os().cmd.lock().unwrap().insert(240, "claude.exe --resume sid-220".into());
    let w = r.ops.dup_windows(ASN);
    assert_eq!(w.iter().map(|w| w.pid).collect::<Vec<_>>(), vec![220, 240], "{w:?}");
    // 關掉現名不合規的那一個：交給 resolve 的是它的現名
    let (good, text) = r.ops.close_dup(ASN, 220);
    assert!(good, "{text}");
    assert!(r.terminated().contains(&220) && !r.terminated().contains(&240), "{:?}", r.terminated());
    // 沒有對照表：只算現名
    r.ops.set_names(NameMap::default());
    assert_eq!(r.ops.dup_windows(ASN).len(), 1);
}
