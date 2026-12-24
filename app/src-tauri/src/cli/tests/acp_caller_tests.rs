use super::*;
use crate::bridge::directory_snapshot::{self, Bridge, Entry};
use crate::bridge::roster::Window;
use crate::partner::id::PartnerId;

pub(super) const ACP_PID: u32 = 9301;
pub(super) const ACP_PID_2: u32 = 9302;
pub(super) const ACP_ST: u64 = WIN_ST + 11_000;
const ACP_ST_2: u64 = WIN_ST + 22_000;

pub(super) fn pid_of(c: char) -> PartnerId {
    format!("p_{}", c.to_string().repeat(20)).parse().unwrap()
}

fn acp_window(pid: u32, title: &str, who: PartnerId) -> Window {
    let mut w = Window::claude(title, Some("idle".into()), "", pid, 0, None);
    w.engine = "acp".into();
    w.engine_label = Some("gemini".into());
    w.no_fallback = true;
    w.partner_id = Some(who);
    w
}

pub(super) fn acp_env(url: &str, worker_pid: u32, entries: &[Entry]) -> Fx {
    let mut f = fx(url, None);
    let _ = std::fs::remove_file(f.env.sessions_dir.first().join(format!("{CLAUDE_PID}.json")));
    f.env.procs = Arc::new(move || {
        Ok([
            (SELF_PID, (BASH_PID, "asn-cli.exe".to_string())),
            (BASH_PID, (worker_pid, "powershell.exe".to_string())),
            (worker_pid, (BRIDGE_PID, "agy.exe".to_string())),
            (BRIDGE_PID, (1u32, "asn.exe".to_string())),
        ]
        .into_iter()
        .collect())
    });
    f.env.started = Arc::new(|p| match p {
        BRIDGE_PID => Some(BRIDGE_ST),
        ACP_PID => Some(ACP_ST),
        ACP_PID_2 => Some(ACP_ST_2),
        CLAUDE_PID => Some(WIN_ST),
        _ => None,
    });
    directory_snapshot::sync(&f.work(), entries).unwrap();
    f
}

pub(super) fn acp_entry(pid: u32, who: PartnerId, st: u64, sender: Option<&str>) -> Entry {
    Entry {
        pid,
        partner_id: who,
        bridge_pid: BRIDGE_PID,
        bridge_started: BRIDGE_ST,
        window_started: st,
        acp_sender: sender.map(String::from),
        ticks: None,
    }
}

#[test]
fn _3372_背景工作者可主動寄信與查群組_寄件人與夥伴代號皆正確() {
    let b = Fake::start(|r, _| match r.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": [{"id": "g1", "name": "Asn", "last_seq": 1, "mine": [{"member": "T~Gemini", "read_seq": 0}]}]})),
        "room_post" => Resp::ok(json!({"seq": 7})),
        _ => Resp::ok(json!({"id": NEW_ID})),
    });
    let w = acp_window(ACP_PID, "Gemini", pid_of('c'));
    let bridge = Bridge { pid: BRIDGE_PID, started: BRIDGE_ST };
    let entries = directory_snapshot::entries_for(&[w], bridge, &|p| (p == ACP_PID).then_some(ACP_ST));
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].acp_sender.as_deref(), Some("Gemini"));

    let f = acp_env(&b.url(), ACP_PID, &entries);
    let (c, out, err) = go(&f.env, &["send", "--to", "w02/asn真", "--body", "額度已重置", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("from=T/Gemini"), "{out}");
    assert_eq!(b.of("send")[0].json()["from_agent"], "Gemini");

    let (c, out, err) = go(&f.env, &["send", "--room", "g1", "--body", "大家好"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("from=T/Gemini"), "{out}");
    assert_eq!(b.of("room_post")[0].json()["from_agent"], "Gemini");

    let (c, out, err) = go(&f.env, &["room", "--rooms"], "");
    assert_eq!(c, 0, "{err}");
    assert!(out.contains("g1"), "{out}");

    let (c, _, err) = go(&f.env, &["send", "--to", "T/Gemini", "--body", "x", "--no-reply"], "");
    assert_eq!(c, 1, "{err}");
    assert!(err.contains("不能寄給自己"), "{err}");

    let (c, _, err) = go(&f.env, &["send", "--to", &format!("T/{}", pid_of('c')), "--body", "x", "--no-reply"], "");
    assert_eq!(c, 1, "{err}");
    assert!(err.contains("不能寄給自己"), "{err}");

    let (c, out, _) = go(&f.env, &["send", "--whoami"], "");
    assert_eq!(c, 0);
    assert!(out.contains(&format!("判定（行程鏈）：pid={ACP_PID} name=Gemini")), "{out}");
    assert!(out.contains(&format!("（夥伴代號：{}）", pid_of('c'))), "{out}");
    assert!(out.contains("Gemini（背景工作者）"), "{out}");
}

#[test]
fn _3372_多位背景工作者各自認出自己_外層有claude視窗也不借名() {
    let b = backend(200);
    let entries = vec![
        acp_entry(ACP_PID, pid_of('a'), ACP_ST, Some("Gemini")),
        acp_entry(ACP_PID_2, pid_of('b'), ACP_ST_2, Some("Codex")),
    ];
    let f1 = acp_env(&b.url(), ACP_PID, &entries);
    let f2 = acp_env(&b.url(), ACP_PID_2, &entries);

    let (c, _, err) = go(&f1.env, &["send", "--to", "PC1", "--body", "from1", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    let (c, _, err) = go(&f2.env, &["send", "--to", "PC1", "--body", "from2", "--no-reply"], "");
    assert_eq!(c, 0, "{err}");
    let sent = b.of("send");
    assert_eq!(sent[0].json()["from_agent"], "Gemini");
    assert_eq!(sent[1].json()["from_agent"], "Codex");

    let mut f_nested = acp_env(&b.url(), ACP_PID, &entries);
    let s = json!({"pid": CLAUDE_PID, "kind": "interactive", "entrypoint": "cli", "name": "外層Claude"});
    std::fs::write(f_nested.env.sessions_dir.first().join(format!("{CLAUDE_PID}.json")), s.to_string()).unwrap();
    f_nested.env.procs = Arc::new(|| {
        Ok([
            (SELF_PID, (BASH_PID, "asn-cli.exe".to_string())),
            (BASH_PID, (ACP_PID, "powershell.exe".to_string())),
            (ACP_PID, (BRIDGE_PID, "agy.exe".to_string())),
            (BRIDGE_PID, (CLAUDE_PID, "asn.exe".to_string())),
            (CLAUDE_PID, (1u32, "claude.exe".to_string())),
        ]
        .into_iter()
        .collect())
    });
    let caller = crate::cli::caller::find_caller(&f_nested.env, "寄信").unwrap();
    assert_eq!(caller.name, "Gemini");
    assert_eq!(caller.partner_id, Some(pid_of('a')));
    assert!(caller.is_background);
}

#[test]
fn _3372_背景工作者禁止收信_避免與橋搶信() {
    let b = backend(200);
    let f = acp_env(&b.url(), ACP_PID, &[acp_entry(ACP_PID, pid_of('a'), ACP_ST, Some("Gemini"))]);
    for args in [&["recv", "--once"][..], &["recv", "--peek"][..]] {
        let (c, _, err) = go(&f.env, args, "");
        assert_eq!(c, 2, "{err}");
        assert!(err.contains("不能用 asn-cli recv 收信"), "{err}");
    }
    assert_eq!(b.count(), 0);
}

#[test]
fn _3372_來源或快照不合格一律拒絕_不打後端() {
    let cases: Vec<(&str, Box<dyn Fn(&mut Fx)>)> = vec![
        ("橋已結束", Box::new(|f| f.env.alive = Arc::new(|p| p != BRIDGE_PID))),
        ("橋不是asn", Box::new(|f| f.env.is_asn = Arc::new(|_| Some(false)))),
        ("橋啟動時間不符", Box::new(|f| {
            f.env.started = Arc::new(|p| match p {
                BRIDGE_PID => Some(BRIDGE_ST + 999),
                ACP_PID => Some(ACP_ST),
                _ => None,
            });
        })),
        ("工作者PID被重用", Box::new(|f| {
            f.env.started = Arc::new(|p| match p {
                BRIDGE_PID => Some(BRIDGE_ST),
                ACP_PID => Some(ACP_ST + 999),
                _ => None,
            });
        })),
        ("平台無法確認建立時間", Box::new(|f| f.env.started_confirm = false)),
        ("缺少acpSender欄位", Box::new(|f| {
            directory_snapshot::sync(&f.work(), &[acp_entry(ACP_PID, pid_of('a'), ACP_ST, None)]).unwrap();
        })),
        ("非法acpSender字元", Box::new(|f| {
            let p = f.work().join(directory_snapshot::DIR).join(format!("{ACP_PID}.json"));
            let bad = json!({
                "pid": ACP_PID,
                "partnerId": pid_of('a').to_string(),
                "bridgePid": BRIDGE_PID,
                "bridgeStarted": BRIDGE_ST,
                "windowStarted": ACP_ST,
                "acpSender": "bad/name"
            });
            std::fs::write(p, bad.to_string()).unwrap();
        })),
    ];
    for (label, mutate) in cases {
        let b = backend(200);
        let mut f = acp_env(&b.url(), ACP_PID, &[acp_entry(ACP_PID, pid_of('a'), ACP_ST, Some("Gemini"))]);
        mutate(&mut f);
        let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply"], "");
        assert_eq!(c, 2, "{label}: {err}");
        assert_eq!(b.count(), 0, "{label}");
    }
}
