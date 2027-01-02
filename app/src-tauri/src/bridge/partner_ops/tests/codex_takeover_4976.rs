use super::codex_manage_1917::{opened, Case, T};
use super::takeover::{Site, TakeoverReq};
use super::*;
use crate::bridge::engines::codex_ops::OpenTalk;

fn ready() -> Case {
    let c = opened();
    c.set_look("idle");
    c.desk.lets_go.store(true, Ordering::SeqCst);
    let bin = c.r.tmp.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join("codex.exe"), "").unwrap();
    let mut held = c.r.env.cfg.lock().unwrap();
    let cfg = held.as_mut().unwrap();
    cfg.profiles.get_mut("codex").unwrap().command = bin.join("codex.exe").to_string_lossy().into();
    cfg.cwd_allow.push(canonical_launch_cwd(&c.r.work.to_string_lossy()).unwrap());
    drop(held);
    c
}

fn site(os: &'static str) -> Site {
    Site { os, config_root: None, home_root: PathBuf::new(), path: None }
}

fn take(c: &Case, pid: u32) -> Value {
    c.ops.takeover_at(&TakeoverReq { partner_id: c.who.clone(), pid, session_id: T.into() }, &site("linux"))
}

#[track_caller]
fn kept(c: &Case, want: &str) {
    let look = c.ops.takeover_look_at(&c.who, &site("linux"));
    assert!(look["ok"] == false && look["reason"].as_str().unwrap().contains(want), "{look}");
    let v = take(c, 610);
    assert!(v["ok"] == false && v["closed"] == false && v["reason"].as_str().unwrap().contains(want), "{v}");
    assert_eq!(v["manual"], "", "舊的還開著，不給會開出第二扇的指令");
    assert!(c.r.terminated().is_empty() && c.desk.resumed.lock().unwrap().is_empty() && c.desk.released.lock().unwrap().is_empty());
}

#[test]
fn _4976_接手_codex_關掉原本的_請背景服務放開_在_asn_終端接回同一段() {
    let c = ready();
    let look = c.ops.takeover_look_at(&c.who, &site("linux"));
    assert_eq!((&look["external"], &look["ok"], &look["pid"], &look["sessionId"], &look["engine"]), (&json!(true), &json!(true), &json!(610), &json!(T), &json!("codex")), "{look}");
    let v = take(&c, 610);
    assert_eq!((&v["ok"], &v["newPid"], &v["sessionId"]), (&json!(true), &json!(4321), &json!(T)), "{v}");
    assert!(v["note"].as_str().unwrap().contains("沒有帶過來"));
    let mut dead = c.r.terminated();
    dead.sort_unstable();
    assert_eq!(dead, [610, 611], "終端機 600 和別人的 620 不碰");
    assert_eq!(*c.desk.released.lock().unwrap(), [T], "視窗關了，背景服務還佔著就請它放開");
    let resumed = c.desk.resumed.lock().unwrap().clone();
    assert_eq!((resumed.len(), resumed[0].0.as_str(), resumed[0].2.as_str()), (1, "小寇", T));
}

#[test]
fn _4976_背景服務不放_新的開不起來_都照實講_給得出接回的指令() {
    let c = ready();
    c.desk.lets_go.store(false, Ordering::SeqCst);
    let v = take(&c, 610);
    assert_eq!((&v["stage"], &v["closed"]), (&json!("release"), &json!(true)), "{v}");
    assert!(v["reason"].as_str().unwrap().contains("還佔著這段對話") && v["manual"].as_str().unwrap().contains(T), "{v}");
    assert!(c.desk.resumed.lock().unwrap().is_empty(), "還被佔著就開，新視窗只會停在錯誤畫面");
    assert!(c.r.env.claim_opening(T, &c.who), "沒開成要把登記放掉");

    let c = ready();
    *c.desk.fails.lock().unwrap() = Some("終端開不起來".into());
    let v = take(&c, 610);
    assert!(v["stage"] == "launch" && v["closed"] == true && v["reason"].as_str().unwrap().contains("終端開不起來"), "{v}");

    let c = ready();
    c.desk.never_shows.store(true, Ordering::SeqCst);
    let v = take(&c, 610);
    assert!(v["stage"] == "verify" && v["reason"].as_str().unwrap().contains("一直沒看到它接上"), "{v}");
}

#[test]
fn _4976_不能接手的_查的時候就講原因_真的按下去也什麼都不動() {
    for busy in ["busy", "unknown"] {
        let c = ready();
        c.set_look(busy);
        kept(&c, "還在忙");
    }
    let c = ready();
    c.r.env.cfg.lock().unwrap().as_mut().unwrap().cwd_allow.clear();
    kept(&c, "不在這台電腦允許的清單內");
    let c = ready();
    c.r.env.cfg.lock().unwrap().as_mut().unwrap().profiles.remove("codex");
    kept(&c, "還沒有可用的 Codex");
    let c = ready();
    c.r.env.cfg.lock().unwrap().as_mut().unwrap().profiles.get_mut("codex").unwrap().command = "/沒有這支/codex".into();
    kept(&c, "找不到啟動 Codex 要用的程式");
    let c = ready();
    c.desk.names.lock().unwrap().push(("other".into(), "小寇".into()));
    c.desk.open.lock().unwrap().push("other".into());
    kept(&c, "已經有同名的視窗");
    let c = ready();
    for pid in [610, 611] {
        c.r.os().cmd.lock().unwrap().remove(&pid);
    }
    kept(&c, "認不出它是哪一個視窗");
}

#[test]
fn _4976_查過之後視窗換了_系統還不支援_已經關了_都不動() {
    let c = ready();
    let v = take(&c, 620);
    assert!(v["ok"] == false && v["reason"].as_str().unwrap().contains("視窗已經換了"), "{v}");
    let look = c.ops.takeover_look_at(&c.who, &site("macos"));
    assert!(look["ok"] == false && look["reason"].as_str().unwrap().contains("還不能接手"), "{look}");
    c.desk.open.lock().unwrap().clear();
    assert_eq!(c.ops.takeover_look_at(&c.who, &site("linux")), json!({ "external": false }));
    assert!(c.r.terminated().is_empty());
}

#[test]
fn _4976_命令列看不出是哪段對話_同資料夾只有一個視窗一段對話才認() {
    let c = ready();
    let cwd = c.r.work.to_string_lossy().into_owned();
    let os = c.r.os();
    os.cmd.lock().unwrap().insert(610, r#"node "C:\npm\codex.js""#.into());
    os.cmd.lock().unwrap().insert(611, r"C:\npm\codex.exe".into());
    os.cwds.lock().unwrap().extend([(610, cwd.clone()), (611, cwd.clone())]);
    os.started.lock().unwrap().insert(610, 1_000);
    let talk = |id: &str, touched_ms: u64| OpenTalk { id: id.into(), cwd: cwd.clone(), touched_ms };
    let found = || c.ops.codex_target(&c.who, T).ok().map(|t| t.pid);

    *c.desk.talks.lock().unwrap() = vec![talk(T, 2_000)];
    assert_eq!(found(), Some(610));
    *c.desk.talks.lock().unwrap() = vec![talk(T, 999)];
    assert_eq!(found(), None, "視窗比這段對話最後一次動還晚開，是別的視窗");
    *c.desk.talks.lock().unwrap() = vec![talk(T, 2_000), talk("01a2b5d4-3333-7192-893f-f8e5443265ff", 2_000)];
    assert_eq!(found(), None, "同資料夾有兩段開著，分不出是哪一段");
    *c.desk.talks.lock().unwrap() = vec![talk(T, 2_000)];
    os.cwds.lock().unwrap().insert(620, cwd.clone());
    assert_eq!(found(), None, "同資料夾有兩個視窗，分不出是哪一個");
}

fn called(shown: &str) -> Case {
    let mut c = ready();
    c.who = rig_engine(&c.r, "codex", shown, Some(T), None);
    c.ops.set_directory(c.r.ops.directory.lock().unwrap().clone().unwrap());
    c
}

#[track_caller]
fn untouched(c: &Case, want: &str) {
    let v = take(c, 610);
    assert!(v["ok"] == false && v["closed"] == false && v["reason"].as_str().unwrap().contains(want), "{v}");
    assert!(c.r.terminated().is_empty() && c.desk.resumed.lock().unwrap().is_empty() && c.desk.released.lock().unwrap().is_empty());
}

#[test]
fn _4976_收發室自己的視窗_不關() {
    kept(&called("T-收發室"), PROTECTED);
}

#[test]
fn _4976_名字不合規則_不關() {
    kept(&called("小 寇!"), "命名規則");
}

#[test]
fn _4976_asn_自己開的_不用接手() {
    let c = ready();
    c.r.os().table.lock().unwrap().iter_mut().filter(|x| x.pid == 600).for_each(|x| x.name = "powershell.exe".into());
    c.r.os().cmd.lock().unwrap().insert(600, asn_host_cmdline());
    assert_eq!(c.ops.takeover_look_at(&c.who, &site("linux")), json!({ "external": false }));
    untouched(&c, "本來就是 ASN 開的");
}

#[test]
fn _4976_終端服務開不了新視窗_不關() {
    let c = ready();
    *c.r.env.blocked.lock().unwrap() = Some("缺元件".into());
    kept(&c, "缺元件");
}

#[test]
fn _4976_工作資料夾不在了_不關() {
    let c = ready();
    std::fs::remove_dir_all(&c.r.work).unwrap();
    kept(&c, "不存在了");
}

#[test]
fn _4976_和開著的_claude_同名_不關() {
    let c = ready();
    write_session(&c.r.sessions, 231, "sid-231", "小寇", "idle", &c.r.work.to_string_lossy());
    kept(&c, "已經有同名的視窗");
}

#[test]
fn _4976_別條路正在開同一段_不關() {
    let c = ready();
    assert!(c.r.env.claim_opening(T, &c.who));
    untouched(&c, crate::launch::opening::BUSY);
}

#[test]
fn _4976_查完才開始忙_不關() {
    let c = ready();
    c.desk.busy_later.store(true, Ordering::SeqCst);
    untouched(&c, "還在忙");
}
