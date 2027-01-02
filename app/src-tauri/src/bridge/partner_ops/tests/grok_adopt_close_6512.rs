use super::*;
#[path = "../../../vendors/grok/grok_adopt_args_6523_tests.rs"]
mod grok_adopt_args_6523;
#[cfg(test)] #[path = "../../../vendors/grok/grok_adopt_busy_6515_tests.rs"]
mod grok_adopt_busy_6515;

type Ready = Box<dyn Fn() -> Result<(), String> + Send>;
type Open = Box<dyn Fn() -> Result<(), String> + Send>;
type Staged = Box<dyn Fn() + Send>;

#[derive(Default)]
pub(super) struct FakeTerm {
    on_ready: Mutex<Option<Ready>>,
    on_open: Mutex<Option<Open>>,
    before_open: Mutex<Option<Staged>>,
    pub(super) opened: Mutex<Vec<(String, String, Vec<String>)>>,
    pub(super) modes: Mutex<Vec<Option<&'static str>>>,
}

impl FakeTerm {
    pub(super) fn staged(&self, detail: &str) {
        if let Some(f) = self.before_open.lock().unwrap().as_ref().filter(|_| detail == "stage:opening") {
            f();
        }
    }
    fn open_nothing(&self) {
        *self.on_open.lock().unwrap() = None;
    }
    pub(super) fn fail_open(&self) {
        *self.on_open.lock().unwrap() = Some(Box::new(|| Err("開不起來".into())));
    }
    pub(super) fn when_ready(&self, f: impl Fn() + Send + 'static) {
        *self.on_ready.lock().unwrap() = Some(Box::new(move || {
            f();
            Ok(())
        }));
    }
    pub(super) fn ready(&self) -> Result<(), String> {
        self.on_ready.lock().unwrap().as_ref().map_or(Ok(()), |f| f())
    }
    pub(super) fn open(&self, cwd: &str, session_id: &str, titles: &[String]) -> Result<String, String> {
        self.opened.lock().unwrap().push((cwd.into(), session_id.into(), titles.to_vec()));
        self.on_open.lock().unwrap().as_ref().map_or(Ok(()), |f| f())?;
        Ok(titles[0].clone())
    }
}

const GROK_STARTED: u64 = 1_792_820_460_000;
pub(super) const GROK_SID: &str = "01a16c6d-6842-71c0-a78d-911586798d88";

pub(super) fn grok_rig(r: &Rig, active: Value, with_dir: bool) {
    let home = r.tmp.path().join("grokhome");
    std::fs::create_dir_all(home.join("sessions").join("D%3A%5C專案")).unwrap();
    if with_dir {
        std::fs::create_dir_all(home.join("sessions").join("D%3A%5C專案").join(GROK_SID)).unwrap();
    }
    std::fs::write(home.join("active_sessions.json"), active.to_string()).unwrap();
    let (registry, after, os) = (home.join("active_sessions.json"), active, r.env.os.clone());
    *r.env.grok_term.on_open.lock().unwrap() = Some(Box::new(move || {
        let mut rows = after.as_array().cloned().unwrap_or_default();
        rows.push(json!({ "session_id": GROK_SID, "pid": 7200, "cwd": "", "opened_at": "" }));
        std::fs::write(&registry, Value::from(rows).to_string()).unwrap();
        os.table.lock().unwrap().push(p(7200, 100, "grok.exe"));
        os.alive.lock().unwrap().insert(7200);
        Ok(())
    }));
    r.ops.set_grok_home(home);
    let os = r.os();
    os.table.lock().unwrap().extend([p(7000, 100, "pwsh.exe"), p(7001, 7000, "grok.exe"), p(7002, 7001, "node.exe"), p(7101, 7000, "grok.exe")]);
    os.alive.lock().unwrap().extend([7000, 7001, 7002, 7101]);
    os.started.lock().unwrap().extend([(7000, GROK_STARTED - 60_000), (7001, GROK_STARTED), (7002, GROK_STARTED + 60_000), (7101, GROK_STARTED + 1_000)]);
    os.cmd.lock().unwrap().extend([(7001, "grok".to_string()), (7101, "grok".to_string())]);
}
pub(super) fn grok_active(r: &Rig) -> Value {
    json!([{ "session_id": GROK_SID, "pid": 7001, "cwd": r.work.to_str().unwrap(), "opened_at": "2026-10-24T05:41:12.4Z" }])
}
pub(super) fn adopt_run(r: &Rig, entry: &str) -> OpResult {
    r.run("handover", json!({ "name": entry }))
}

pub(super) fn untouched(r: &Rig, why: &str) {
    assert!(r.terminated().is_empty() && r.os().closed.lock().unwrap().is_empty(), "{why}：原本的程序不能動");
    assert!(r.env.grok_term.opened.lock().unwrap().is_empty(), "{why}：不能開終端");
}

#[test]
fn _6519_接手先關掉原本那個_grok_只結束它與子孫_再到_asn_終端接回同一段對話() {
    for name in ["grok #7001（前景）", "grok #7001"] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        let os = r.env.os.clone();
        *r.env.grok_term.on_ready.lock().unwrap() = Some(Box::new(move || {
            assert!(os.terminated.lock().unwrap().is_empty(), "先查完才關");
            Ok(())
        }));
        let res = adopt_run(&r, name);
        assert_eq!(res.status, "ok", "{name}：{}", res.detail);
        assert_eq!(r.terminated(), vec![7002, 7001], "{name}：外殼 7000 與另一個 grok 7101 不能動");
        let work = r.work.to_str().unwrap().to_string();
        let title = "grok-接手-工作-資料夾".to_string();
        let opened = r.env.grok_term.opened.lock().unwrap().clone();
        assert_eq!(opened, vec![(work, GROK_SID.to_string(), vec![title.clone(), format!("{title}-01a1")])], "帶著原對話編號與原資料夾");
        assert!(res.detail.contains("原本的 grok 已關閉") && res.detail.contains(&format!("ASN 終端「{title}」")), "{}", res.detail);
        assert!(!res.detail.contains(GROK_SID), "結果不顯示對話編號");
        assert_eq!(res.result.unwrap(), json!({ "kind": "grok_term", "name": title, "old_pid": 7001, "kept_terminal": true, "dropped_args": [], "args_read": true }));
        assert_eq!(*r.env.progress.lock().unwrap(), vec!["stage:closing", "stage:opening"]);
    }
}

#[test]
fn _6519_終端開不了_或對話已有背景夥伴在用_關之前就擋() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    *r.env.grok_term.on_ready.lock().unwrap() = Some(Box::new(|| Err("終端服務沒有在使用".into())));
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("終端服務沒有在使用") && res.detail.contains("原本的 grok 沒有動"), "{}", res.detail);
    untouched(&r, "終端開不了");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let a = with_acp(&r, &["Grok"]);
    *a.holds.lock().unwrap() = Some((GROK_SID.into(), "grok-接手-專案".into()));
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("夥伴「grok-接手-專案」在用，要先移除") && res.detail.contains("沒有動"), "{}", res.detail);
    untouched(&r, "背景夥伴在用");
}

#[test]
fn _6519_已經開在_asn_終端裡的不用接手() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().table.lock().unwrap().iter_mut().filter(|x| x.pid == 7000).for_each(|x| x.name = "wezterm-mux-server.exe".into());
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("已經開在 ASN 終端裡"), "{}", res.detail);
    untouched(&r, "已在 ASN 終端");
}

#[test]
fn _6519_別的帳號開的_grok_不關也不接手() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    crate::bridge::own_windows::set_for_test(Some(Box::new(|pid, _| pid != 7001)));
    let res = adopt_run(&r, "grok #7001（前景）");
    crate::bridge::own_windows::set_for_test(None);
    assert_eq!(res.status, "failed", "{}", res.detail);
    untouched(&r, "別的帳號開的");
}

fn two_on_one_talk(r: &Rig) -> Value {
    let mut rows = grok_active(r).as_array().unwrap().clone();
    rows.push(json!({ "session_id": GROK_SID, "pid": 7101, "cwd": r.work.to_str().unwrap(), "opened_at": "2026-10-24T05:41:13.4Z" }));
    Value::from(rows)
}

#[test]
fn _6519_同一段對話另外還開在別的_grok_就不接手_那一個結束了才可以() {
    let r = rig(Opt::default());
    grok_rig(&r, two_on_one_talk(&r), true);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("同時開在另一個 grok") && res.detail.contains("沒有動"), "{}", res.detail);
    untouched(&r, "開了兩個");
    let r = rig(Opt::default());
    grok_rig(&r, two_on_one_talk(&r), true);
    r.os().alive.lock().unwrap().remove(&7101);
    assert_eq!(adopt_run(&r, "grok #7001（前景）").status, "ok", "登記檔裡留下的舊紀錄不算");
}

#[test]
fn _6519_關的途中才在別處開起來的_不當成新終端接回了() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.env.grok_term.open_nothing();
    let (file, both) = (r.tmp.path().join("grokhome").join("active_sessions.json"), two_on_one_talk(&r));
    *r.env.grok_term.before_open.lock().unwrap() = Some(Box::new(move || std::fs::write(&file, both.to_string()).unwrap()));
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!((res.status, r.env.grok_term.opened.lock().unwrap().len()), ("unconfirmed", 1), "{}", res.detail);
}

#[test]
fn _6519_開終端前登記檔不在_當作沒有人在用_接回了就算成功_讀不到的不算() {
    for (gone, status) in [(true, "ok"), (false, "unconfirmed")] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        let file = r.tmp.path().join("grokhome").join("active_sessions.json");
        let (at_open, reopen) = (file.clone(), r.env.grok_term.on_open.lock().unwrap().take().unwrap());
        *r.env.grok_term.before_open.lock().unwrap() = Some(Box::new(move || {
            std::fs::remove_file(&file).unwrap();
            if !gone {
                std::fs::create_dir(&file).unwrap();
            }
        }));
        *r.env.grok_term.on_open.lock().unwrap() = Some(Box::new(move || {
            if !gone {
                std::fs::remove_dir(&at_open).unwrap();
            }
            reopen()
        }));
        let res = adopt_run(&r, "grok #7001（前景）");
        assert_eq!(res.status, status, "登記檔不在={gone}：{}", res.detail);
    }
}

#[test]
fn _6519_新終端開不起來_說原本的已關閉並附手動接回的指令() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.env.grok_term.fail_open();
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("原本的 grok 已關閉") && res.detail.contains("--resume") && res.detail.contains(GROK_SID) && res.detail.contains("開不起來"), "{}", res.detail);
    assert_eq!(r.terminated(), vec![7002, 7001]);
}

#[test]
fn _6519_終端開了但沒看到它接回那段對話_不當成功() {
    for (what, live) in [("一直沒登記", None), ("登記的程序已經結束", Some(false)), ("登記的不是 grok", Some(true))] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        let (file, os) = (r.tmp.path().join("grokhome").join("active_sessions.json"), r.env.os.clone());
        *r.env.grok_term.on_open.lock().unwrap() = Some(Box::new(move || {
            if let Some(alive) = live {
                std::fs::write(&file, json!([{ "session_id": GROK_SID, "pid": 7300, "cwd": "", "opened_at": "" }]).to_string()).unwrap();
                os.table.lock().unwrap().push(p(7300, 100, if alive { "node.exe" } else { "grok.exe" }));
                if alive {
                    os.alive.lock().unwrap().insert(7300);
                }
            }
            Ok(())
        }));
        let res = adopt_run(&r, "grok #7001（前景）");
        assert_eq!(res.status, "unconfirmed", "{what}：{}", res.detail);
        assert!(res.detail.contains("還沒看到 ASN 終端「grok-接手-工作-資料夾」接回那段對話") && res.detail.contains("--resume"), "{}", res.detail);
    }
}

#[test]
fn _6512_關不掉就不接手() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().immortal.lock().unwrap().insert(7001);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("原本的 grok 沒能關掉，沒有接手"), "{}", res.detail);
    assert!(r.env.grok_term.opened.lock().unwrap().is_empty(), "舊的還活著：不開終端");
}

#[test]
fn _6512_查的途中程序編號換成別的程式_或查不到啟動時間_都不關() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let os = r.env.os.clone();
    *r.env.grok_term.on_ready.lock().unwrap() = Some(Box::new(move || {
        os.started.lock().unwrap().insert(7001, GROK_STARTED + 5_000);
        Ok(())
    }));
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("守門：這個程序不允許結束"), "{}", res.detail);
    untouched(&r, "換人");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let os = r.env.os.clone();
    *r.env.grok_term.on_ready.lock().unwrap() = Some(Box::new(move || {
        os.table.lock().unwrap().retain(|p| p.pid != 7001);
        Ok(())
    }));
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("守門：這個程序不允許結束"), "{}", res.detail);
    untouched(&r, "程序消失");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().started.lock().unwrap().remove(&7001);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("不允許結束"), "{}", res.detail);
    untouched(&r, "查不到啟動時間");
}

#[test]
fn _6512_是_asn_自己的祖先就不關() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let own = r.os().own;
    let mut table = r.os().table.lock().unwrap();
    table.retain(|x| x.pid != own);
    table.push(p(own, 7001, "asn.exe"));
    drop(table);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("不允許結束"), "{}", res.detail);
    untouched(&r, "ASN 的祖先");
}

#[test]
fn _6515_背景跑的_grok_不能接手_包括_asn_自己的工作者() {
    for (cmd, tty, blocked) in [
        ("grok agent stdio", None, true),
        ("\"C:\\Program Files\\grok\\grok.exe\" agent stdio", None, true),
        ("grok agent headless", None, true),
        ("grok -p 整理這個資料夾", None, true),
        ("grok --single 整理這個資料夾", None, true),
        ("grok --single=整理這個資料夾", None, true),
        ("grok --prompt-file todo.txt", None, true),
        ("grok --prompt-json=[]", None, true),
        ("grok", Some(false), true),
        ("grok", Some(true), false),
        ("grok", None, false),
    ] {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        r.os().cmd.lock().unwrap().insert(7001, cmd.into());
        if let Some(t) = tty {
            r.os().on_tty.lock().unwrap().insert(7001, t);
        }
        let res = adopt_run(&r, "grok #7001");
        assert_eq!(res.status == "failed", blocked, "{cmd} {tty:?}：{}", res.detail);
        if blocked {
            assert!(res.detail.contains("在背景跑的") && res.detail.contains("沒有動"), "{}", res.detail);
            untouched(&r, cmd);
        }
    }
}

#[test]
fn 接手_做不到就不接手_回中文原因_原本的不關也不開終端() {
    let none = |r: &Rig, entry: &str, want: &str| {
        let res = adopt_run(r, entry);
        assert_eq!(res.status, "failed", "{entry}");
        assert!(res.detail.contains(want), "{entry}：{}", res.detail);
        untouched(r, entry);
    };
    let r = rig(Opt::default());
    grok_rig(&r, json!([{ "session_id": GROK_SID, "pid": 1, "cwd": "D:\\x", "opened_at": "" }]), true);
    none(&r, "grok #7001（前景）", "找不到這個 grok 正在用的對話");
    let r = rig(Opt::default());
    grok_rig(&r, json!([{ "session_id": GROK_SID, "pid": 7001, "cwd": "D:\\x", "opened_at": "" }, { "session_id": "01a16c71-c809-7650-898d-fde24188667f", "pid": 7001, "cwd": "D:\\x", "opened_at": "" }]), true);
    none(&r, "grok #7001（前景）", "同時對得上 2 段");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), false);
    none(&r, "grok #7001（前景）", "找不到這段對話的紀錄資料夾");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    none(&r, "grok #231（前景）", "已經不在執行");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    *r.ops.grok_home.lock().unwrap() = None;
    none(&r, "grok #7001（前景）", "找不到 grok 的資料夾位置");
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    grok_rig(&r, grok_active(&r), true);
    none(&r, "grok #7001（前景）", CONSENT_OFF);
}

#[test]
fn 名字不是_grok_程序條目的換班接手不受影響() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    let res = adopt_run(&r, "pi #7001（前景）");
    assert!(res.status == "failed" && !res.detail.contains("grok"), "{}", res.detail);
    untouched(&r, "別的名字");
}
