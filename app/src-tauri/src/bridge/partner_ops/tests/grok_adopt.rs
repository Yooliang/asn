use super::*;

type Ready = Box<dyn Fn() -> Result<(), String> + Send>;
type Open = Box<dyn Fn() -> Result<(), String> + Send>;

#[derive(Default)]
pub(super) struct FakeTerm {
    on_ready: Mutex<Option<Ready>>,
    on_open: Mutex<Option<Open>>,
    pub(super) opened: Mutex<Vec<(String, String, Vec<String>)>>,
    modes: Mutex<Vec<Option<String>>>,
}

impl FakeTerm {
    pub(super) fn ready(&self) -> Result<(), String> {
        self.on_ready.lock().unwrap().as_ref().map_or(Ok(()), |f| f())
    }
    pub(super) fn open(&self, cwd: &str, session_id: &str, mode: Option<&str>, titles: &[String]) -> Result<String, String> {
        self.opened.lock().unwrap().push((cwd.into(), session_id.into(), titles.to_vec()));
        self.modes.lock().unwrap().push(mode.map(String::from));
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

fn untouched(r: &Rig, why: &str) {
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
        assert!(res.detail.contains("原本的 grok 已關閉（終端機留著）") && res.detail.contains(&format!("ASN 終端「{title}」")), "{}", res.detail);
        assert!(!res.detail.contains(GROK_SID), "結果不顯示對話編號");
        assert_eq!(res.result.unwrap(), json!({ "kind": "grok_term", "name": title, "old_pid": 7001, "dropped_args": [], "args_read": true }));
        assert_eq!(*r.env.progress.lock().unwrap(), vec!["stage:closing", "stage:opening"]);
    }
}

#[test]
fn _6523_每次都問的權限帶到新終端與手動指令_帶不過去的列名字不列值_讀不到就照講() {
    let run = |cmd: Option<&str>, fail: bool| {
        let r = rig(Opt::default());
        grok_rig(&r, grok_active(&r), true);
        match cmd {
            Some(c) => r.os().cmd.lock().unwrap().insert(7001, c.into()),
            None => r.os().cmd.lock().unwrap().remove(&7001),
        };
        if fail {
            *r.env.grok_term.on_open.lock().unwrap() = Some(Box::new(|| Err("開不起來".into())));
        }
        let res = adopt_run(&r, "grok #7001");
        let mode = r.env.grok_term.modes.lock().unwrap()[0].clone();
        (res, mode, r.log.recent().join("\n"))
    };
    let line = "\"C:\\Program Files\\grok\\grok.exe\" -m grok-4.7 --permission-mode default --rules=sk-secret --always-approve 幫我看這個";
    let (res, mode, log) = run(Some(line), false);
    assert_eq!((res.status, mode.as_deref()), ("ok", Some("default")), "{}", res.detail);
    assert!(res.detail.contains("2 個參數沒帶過來") && log.contains("--rules --always-approve"), "{} {log}", res.detail);
    let v = res.result.unwrap();
    assert_eq!((v["dropped_args"].clone(), v["args_read"].clone()), (json!(["--rules", "--always-approve"]), json!(true)));
    assert!(!format!("{v} {} {log}", res.detail).contains("sk-secret"), "值不進結果與記錄");
    let (res, mode, _) = run(Some(line), true);
    assert_eq!((res.status, mode.as_deref()), ("failed", Some("default")));
    assert!(res.detail.contains("--permission-mode default") && !res.detail.contains("grok-4.7"), "手動指令也帶權限模式：{}", res.detail);
    let (res, mode, _) = run(None, false);
    assert_eq!((res.status, mode), ("ok", None));
    assert!(res.detail.contains("讀不到原本的啟動參數，用預設開") && res.result.unwrap()["args_read"] == json!(false), "{}", res.detail);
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
    assert!(res.status == "failed" && res.detail.contains("背景夥伴「grok-接手-專案」在用") && res.detail.contains("沒有動"), "{}", res.detail);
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
fn _6519_新終端開不起來_說原本的已關閉並附手動接回的指令() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    *r.env.grok_term.on_open.lock().unwrap() = Some(Box::new(|| Err("開不起來".into())));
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
    assert!(res.status == "failed" && res.detail.contains("剛剛已經結束了"), "{}", res.detail);
    untouched(&r, "換人");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(&r), true);
    r.os().started.lock().unwrap().remove(&7001);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert!(res.status == "failed" && res.detail.contains("讀不到這個 grok 是什麼時候開的") && res.detail.contains("沒有動"), "{}", res.detail);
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
fn 接手_做不到就不接手_回中文原因_工作者入口完全沒被呼叫() {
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
