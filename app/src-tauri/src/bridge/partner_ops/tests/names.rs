//! 遠端操作找視窗：有夥伴代號的操作照代號找，名字只是指令帶的資料。
//! 視窗現名是「my partner」（不合規），目錄記的顯示名是「T-甲」：兩者不同時，找得到哪一扇、交給下游的現名、
//! 改名與關閉的結果，都跟著代號走，不跟著指令帶的名字走。
use super::*;

const RAW: &str = "my partner";
const ASN: &str = "T-甲";

/// rig 的 220 現名改成 my partner（不合規）
fn name_rig(o: Opt) -> Rig {
    let status = o.status;
    let r = rig(o);
    write_session(&r.sessions, 220, "sid-220", RAW, status, r.work.to_str().unwrap());
    r
}

fn argv_mentions(argv: &[String], s: &str) -> bool {
    argv.iter().any(|a| a.contains(s))
}

/// 指著這一位夥伴的一筆指令；`extra` 是指令的其他欄位
fn ask(id: &PartnerId, extra: Value) -> Op {
    let mut v = extra;
    v["partner_id"] = json!(id.to_string());
    mk_op("info", v)
}

#[test]
fn 找目標_照夥伴代號_指令帶哪個名字都一樣_交給下游的是現名() {
    let r = name_rig(Opt::default());
    let ids = rig_partners(&r, &[(220, ASN), (231, "別人")]);
    for sent in [ASN, RAW, "沒這個名字"] {
        let t = r.ops.find_target(&ask(&ids[0], json!({ "name": sent }))).unwrap_or_else(|e| panic!("{sent} 要找得到：{e}"));
        assert_eq!((t.pid, t.session_id.as_str(), t.name.as_str()), (220, "sid-220", RAW), "{sent}：交給 resolve 與下游的是 sessions 檔裡的現名");
    }
    assert_eq!(r.ops.find_target(&ask(&ids[1], json!({ "name": "別人" }))).unwrap().pid, 231, "另一位照舊");
    assert_eq!(r.run("info", json!({ "name": RAW })).status, "ok", "從手機看詳情");
}

/// 兩位的顯示名對調：指令帶的代號是哪一位，就找到那一位的視窗，不會被對方的名字帶走
#[test]
fn 找目標_兩位的名字對調_各照各的代號() {
    let r = rig(Opt::default());
    write_session(&r.sessions, 220, "sid-220", "T-乙", "idle", r.work.to_str().unwrap());
    // 目錄記的顯示名與視窗現名相反：代號 0 記作 T-甲（視窗現名 T-乙）、代號 1 記作 T-乙（視窗現名 T-甲）
    let ids = rig_partners(&r, &[(220, "T-甲"), (231, "T-乙")]);
    write_session(&r.sessions, 231, "sid-231", "T-甲", "idle", r.work.to_str().unwrap());
    let a = r.ops.find_target(&ask(&ids[0], json!({ "name": "T-乙" }))).unwrap();
    let b = r.ops.find_target(&ask(&ids[1], json!({ "name": "T-甲" }))).unwrap();
    assert_eq!((a.pid, a.name.as_str()), (220, "T-乙"), "代號 0 找到的是自己的視窗，指令帶的名字再像別人也一樣");
    assert_eq!((b.pid, b.name.as_str()), (231, "T-甲"), "代號 1 同理");
}

/// #2479：詳情的終端狀態拿找到的那扇視窗的程序去查，現名合不合規都一樣
#[cfg(desktop)]
#[test]
fn _2479_詳情的終端狀態_拿視窗程序查_現名不合規也是已登記() {
    use crate::launch::term::{set_test_term_pid, set_test_term_state, TermState};
    let r = name_rig(Opt::default());
    set_test_term_state(Some(TermState::Ok));
    set_test_term_pid(Some(220));
    let v = r.run("info", json!({ "name": RAW })).result.unwrap();
    assert_eq!(v["term_state"], "ok", "問的要是這扇視窗的程序：{v}");
    set_test_term_state(None);
    set_test_term_pid(None);
}

#[cfg(desktop)]
#[test]
fn _2479_詳情的終端狀態_認不出這個程序就是確定不在_名字相同也一樣() {
    use crate::launch::term::{set_test_term_pid, set_test_term_state, TermState};
    let r = rig(Opt::default());
    write_session(&r.sessions, 220, "sid-220", ASN, "idle", r.work.to_str().unwrap());
    set_test_term_state(Some(TermState::Ok));
    set_test_term_pid(Some(220));
    let v = r.run("info", json!({ "name": ASN })).result.unwrap();
    assert_eq!(v["term_state"], "ok");
    // 終端對照表認得的是別的程序（在終端服務裡才放終端列）
    put_in_mux(&r, false);
    set_test_term_pid(Some(221));
    let v = r.run("info", json!({ "name": ASN })).result.unwrap();
    assert_eq!(v["term_state"], "gone");
    set_test_term_state(None);
    set_test_term_pid(None);
}

/// 工作管理員的「關閉」：現名「my partner」不合規也關得掉；關的時候共用終端裡的窗格照那個程序認（#2479），跟名字無關。
/// 窗格沒認到就是程式結束了窗格還留著
#[test]
fn 關閉_現名不合規_也關得掉_終端窗格一併收掉() {
    let r = name_rig(Opt::default());
    r.os().mux_sess.lock().unwrap().insert(220, "7".into());
    let res = r.run("close", json!({ "name": RAW }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.detail, "已關閉視窗", "認得是 ASN 開的窗格，不說終端機分頁會留下");
    assert!(r.terminated().contains(&220), "{:?}", r.terminated());
    assert_eq!(*r.os().mux_stopped.lock().unwrap(), vec!["7".to_string()], "終端裡的窗格也收掉了");
}

#[test]
fn 關閉_現名合規_窗格收掉() {
    let r = rig(Opt::default());
    write_session(&r.sessions, 220, "sid-220", ASN, "idle", r.work.to_str().unwrap());
    r.os().mux_sess.lock().unwrap().insert(220, "7".into());
    let res = r.run("close", json!({ "name": ASN }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(r.terminated().contains(&220));
    assert_eq!(*r.os().mux_stopped.lock().unwrap(), vec!["7".to_string()]);
}

#[test]
fn 換模型_現名不合規_白話拒絕_是被命名規則擋_不是找不到() {
    let r = name_rig(Opt::default());
    let res = r.run("model", json!({ "name": RAW, "model": "sonnet" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("命名規則") && !res.detail.contains("找不到"), "{}", res.detail);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn 斜線指令_照代號找視窗_回的是對話編號() {
    let r = name_rig(Opt::default());
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle" }));
    let me = rig_partners(&r, &[(220, ASN)]).remove(0);
    assert_eq!(r.ops.command_target(&me).as_deref(), Some("sid-220"), "目錄記的顯示名與視窗現名不同，照代號仍找得到");
}

#[test]
fn 保護名單比的是視窗現名_指令帶受保護的名字也一併擋() {
    let r = name_rig(Opt::default());
    // 現名是收發室的視窗，目錄記作 T-丁：用 T-丁 找也要被擋（保護名單認的是現名）
    write_session(&r.sessions, 240, "sid-240", "T-收發室", "idle", r.work.to_str().unwrap());
    r.os().alive.lock().unwrap().insert(240);
    r.os().table.lock().unwrap().push(p(240, 100, "claude.exe"));
    r.status_file("sid-240", json!({ "sessionId": "sid-240", "at": NOW, "state": "idle" }));
    let ids = rig_partners(&r, &[(220, ASN), (240, "T-丁")]);
    assert_eq!(r.ops.find_target(&ask(&ids[1], json!({ "name": "T-丁" }))).unwrap_err(), PROTECTED);
    assert_eq!(r.ops.find_target(&ask(&ids[0], json!({ "name": "T-收發室" }))).unwrap_err(), PROTECTED, "指令帶受保護的名字，一樣擋");
    assert_eq!(r.ops.command_target(&ids[1]), None);
    assert_eq!(r.ops.find_target(&ask(&ids[0], json!({ "name": ASN }))).unwrap().pid, 220, "別的視窗不受影響");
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
    let res = r.run("rename", json!({ "name": RAW, "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "目標現名不合規，改名照樣找得到：{}", res.detail);
    let text = seen.lock().unwrap().clone();
    let c: Value = serde_json::from_str(&text).unwrap();
    assert_eq!((c["op"].as_str(), c["arg"].as_str()), (Some("rename"), Some("新名字")));
    assert!(!text.contains(ASN) && !text.contains(RAW), "目標名字不進指令：{text}");
    assert_eq!(*r.env.relabeled.lock().unwrap(), vec![(RAW.to_string(), "新名字".to_string())], "終端對照表要用視窗現名去對，不是手機傳來的名字");
}

#[test]
fn 遠端改名_目標現名不合規_重開路_新名字照規則驗_目標名字不進參數() {
    let r = name_rig(Opt::default());
    let res = r.run("rename", json!({ "name": RAW, "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let (name, _, argv) = r.launched().remove(0);
    assert_eq!(name, "新名字");
    assert!(argv_has(&argv, &["-n", "新名字"]) && argv_has(&argv, &["--resume", "sid-220"]), "{argv:?}");
    assert!(!argv_mentions(&argv, ASN) && !argv_mentions(&argv, RAW), "目標名字不進參數：{argv:?}");
    // 新名字不合規照擋：什麼都不動
    let r = name_rig(Opt::default());
    for bad in ["-壞 名字", "a b", ""] {
        let res = r.run("rename", json!({ "name": RAW, "new_name": bad }));
        assert_eq!(res.status, "failed", "{bad:?}");
    }
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

/// 打字入口的撞名檢查：改名時目標自己的名字不算撞名；別扇活著的視窗用了才擋；程序已經不在的殘檔不算
#[test]
fn 撞名檢查_目標自己不擋自己_別扇活視窗用了才擋() {
    let r = rig(Opt::default());
    write_session(&r.sessions, 232, "sid-232", "別名", "idle", r.work.to_str().unwrap());
    r.os().alive.lock().unwrap().insert(232);
    let me = NameScope::Claude { except_pid: Some(220) };
    assert!(!r.ops.typed_name_in_use("目標", me), "目標自己的名字，改名時不算撞名");
    assert!(r.ops.typed_name_in_use("目標", NameScope::Claude { except_pid: None }), "沒指定自己時，同名就是撞名");
    assert!(r.ops.typed_name_in_use("別名", me), "別扇活視窗用著的名字要擋");
    assert!(!r.ops.typed_name_in_use("沒人用", NameScope::Windows { awaiting: false }));
    r.os().alive.lock().unwrap().remove(&232);
    assert!(!r.ops.typed_name_in_use("別名", me), "程序已經不在的殘檔不算");
}

/// 換班接手的交接資料夾用夥伴代號：指令沒有可用的代號就不做，不退回拿視窗名當資料夾、也不送交接請求
#[test]
fn 換班接手_指令沒有可用的代號_不退回拿視窗名_什麼都不做() {
    let r = rig(Opt::default());
    let ids = rig_partners(&r, &[(220, "目標")]);
    let t = r.ops.find_target(&ask(&ids[0], json!({}))).unwrap();
    let res = r.ops.handover(&mk_op("handover", json!({})), t);
    assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_ID));
    assert!(r.env.told.lock().unwrap().is_empty(), "不送交接請求");
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    assert!(!r.handoff.join(HANDOFF_SUBDIR).exists(), "不建以視窗名命名的交接資料夾");
}

#[test]
fn 同名視窗_現名不同的兩位_dup_windows_列得出_關得掉現名不合規的那一個() {
    let r = name_rig(Opt::default());
    let cwd = r.work.to_string_lossy().to_string();
    // 240 現名剛好就是 T-甲（這裡只為驗兩扇現名不同的視窗都列得出）
    write_session(&r.sessions, 240, "sid-220", ASN, "idle", &cwd);
    r.os().alive.lock().unwrap().extend([240, 241]);
    r.os().table.lock().unwrap().extend([p(240, 100, "claude.exe"), p(241, 240, "node.exe")]);
    r.os().cmd.lock().unwrap().insert(240, "claude.exe --resume sid-220".into());
    let ids = rig_partners(&r, &[(220, ASN), (240, ASN)]);
    let w = r.ops.dup_windows(&ids);
    assert_eq!(w.iter().map(|w| w.pid).collect::<Vec<_>>(), vec![220, 240], "{w:?}");
    // 關掉現名不合規的那一個：交給 resolve 的是它的現名
    let (good, text) = r.ops.close_dup(&ids, &DisplayName::new(ASN), 220);
    assert!(good, "{text}");
    assert!(r.terminated().contains(&220) && !r.terminated().contains(&240), "{:?}", r.terminated());
    assert_eq!(r.ops.dup_windows(&ids).len(), 1, "關掉之後只剩一扇");
}

/// 內建通道工作者改名的保留名判斷走本體 `is_reserved_name`（#2813）：共用案例檔（和後台、畫面同一份）裡
/// 該保留的名字（全形、簡體、零寬夾字、「ASN 通知」變形）都要擋；一般名字（環境沒有同名視窗）不被這條擋
#[test]
fn acp_改名_保留名走本體_共用案例的變形也擋() {
    let r = rig(Opt::default());
    let cases: Value = serde_json::from_str(include_str!("../../../../../../supabase/functions/_shared/reserved_sender_cases.json")).expect("共用案例檔是合法 JSON");
    let (reserved, ordinary) = (cases["reserved"].as_array().unwrap(), cases["ordinary"].as_array().unwrap());
    assert!(reserved.len() > 20 && ordinary.len() > 5);
    for n in reserved {
        assert!(r.ops.typed_name_in_use(n.as_str().unwrap(), NameScope::AcpRename), "該擋沒擋：{n}");
    }
    // 點名的變形（共用案例檔日後被改動時，這幾個不能掉）
    for n in ["Ｘ－收發室", "登入通知收发室", "登入通知收\u{200b}發室", "ＡＳＮ 通知", "ASN 通知"] {
        assert!(r.ops.typed_name_in_use(n, NameScope::AcpRename), "該擋沒擋：{n}");
    }
    for n in ordinary {
        assert!(!r.ops.typed_name_in_use(n.as_str().unwrap(), NameScope::AcpRename), "不該擋卻擋了：{n}");
    }
}
