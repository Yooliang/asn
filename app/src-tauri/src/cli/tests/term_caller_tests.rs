use super::*;
use crate::bridge::directory_snapshot::{self, Bridge};
use crate::bridge::roster::Window;
use crate::partner::id::PartnerId;

const AGY_PID: u32 = 9401;
const BETWEEN_PID: u32 = 9402;
const ME: &str = "p_dddddddddddddddddddd";

fn agy_window() -> Window {
    let mut w = Window::claude("小明", Some("idle".into()), "", AGY_PID, 0, None);
    w.engine = "agy-term".into();
    w.partner_id = Some(ME.parse::<PartnerId>().unwrap());
    w
}

fn under_agy(url: &str, chain: &[(u32, &str)]) -> Fx {
    let mut f = fx(url, Some("上層"));
    let session = f.env.sessions_dir.first().join(format!("{CLAUDE_PID}.json"));
    std::fs::write(session, json!({"pid": CLAUDE_PID, "name": "上層", "kind": "interactive", "entrypoint": "cli", "messagingSocketPath": r"\\.\pipe\claude-mine"}).to_string()).unwrap();
    let mut table = ProcTable::new();
    let mut child = (SELF_PID, "asn-cli.exe".to_string());
    for (parent, name) in chain {
        table.insert(child.0, (*parent, child.1));
        child = (*parent, name.to_string());
    }
    table.insert(child.0, (1, child.1));
    f.env.procs = Arc::new(move || Ok(table.clone()));
    f.env.started = Arc::new(|p| match p {
        BRIDGE_PID => Some(BRIDGE_ST),
        CLAUDE_PID => Some(WIN_ST),
        AGY_PID => Some(WIN_ST + 1_000),
        BETWEEN_PID => Some(WIN_ST + 2_000),
        BASH_PID => Some(WIN_ST + 3_000),
        _ => None,
    });
    let entries = directory_snapshot::entries_for(&[agy_window()], Bridge { pid: BRIDGE_PID, started: BRIDGE_ST }, &|_| Some(WIN_ST + 1_000));
    directory_snapshot::sync(&f.work(), &entries).unwrap();
    f.env.socket = Some(r"\\.\pipe\claude-mine".into());
    f
}

fn backend() -> Fake {
    Fake::start(|_, _| Resp::ok(json!({"id": NEW_ID})))
}

fn send(f: &Fx) -> (i32, String, String) {
    go(&f.env, &["send", "--to", "w02/asn真", "--body", "好了", "--no-reply"], "")
}

const DIRECT: &[(u32, &str)] = &[(BASH_PID, "powershell.exe"), (AGY_PID, "agy.exe"), (CLAUDE_PID, "claude.exe")];

#[test]
fn _8955_agy_終端裡經殼層寄信_寄件人是那一位() {
    let b = backend();
    for chain in [DIRECT, &[(BASH_PID, "cmd.exe"), (BETWEEN_PID, "pwsh.exe"), (AGY_PID, "agy.exe")]] {
        let f = under_agy(&b.url(), chain);
        let (code, out, err) = send(&f);
        assert_eq!(code, 0, "{err}");
        assert!(out.contains("from=T/小明"), "{out}");
    }
    assert_eq!(b.of("send")[0].json()["from_agent"], "小明");
}

#[test]
fn _8955_agy_終端的夥伴不能自己收信() {
    let b = backend();
    let f = under_agy(&b.url(), DIRECT);
    let (code, _, err) = go(&f.env, &["recv", "--once"], "");
    assert_eq!(code, 2, "{err}");
    assert!(err.contains("不能用 asn-cli recv"), "{err}");
}

fn refused(f: &Fx, why: &str) {
    let (code, out, err) = send(f);
    assert_eq!(code, 2, "{out}{err}");
    assert!(err.contains("認不出這是哪一位夥伴") && err.contains(why), "{err}");
}

#[test]
fn _8955_中間隔著別的程式就拒絕_也不往上冒認別的視窗() {
    let b = backend();
    for between in ["node.exe", "python.exe", "agy.exe", "asn-cli.exe"] {
        let f = under_agy(&b.url(), &[(BASH_PID, "powershell.exe"), (BETWEEN_PID, between), (AGY_PID, "agy.exe"), (CLAUDE_PID, "claude.exe")]);
        refused(&f, "隔著別的程式");
    }
    assert_eq!(b.of("send").len(), 0);
}

#[test]
fn _8955_拒絕後_環境變數指向別的夥伴也不認_寄信和_whoami_都是() {
    let b = backend();
    let f = under_agy(&b.url(), &[(BASH_PID, "powershell.exe"), (BETWEEN_PID, "node.exe"), (AGY_PID, "agy.exe"), (CLAUDE_PID, "claude.exe")]);
    assert_eq!(f.env.socket.as_deref(), Some(r"\\.\pipe\claude-mine"));
    refused(&f, "隔著別的程式");
    let (_, out, _) = go(&f.env, &["send", "--whoami"], "");
    assert!(out.contains("判定（行程鏈）：無") && out.contains("判定（環境變數備援）：無"), "{out}");
    assert_eq!(b.of("send").len(), 0);
}

#[test]
fn _8955_名字不合規_快照不寫終端寄件人() {
    let mut w = agy_window();
    let bridge = || Bridge { pid: BRIDGE_PID, started: BRIDGE_ST };
    let written = |w: &Window| directory_snapshot::entries_for(std::slice::from_ref(w), bridge(), &|_| Some(WIN_ST))[0].term_sender.clone();
    assert_eq!(written(&w).as_deref(), Some("小明"));
    w.name = "bad/name".into();
    assert_eq!(written(&w), None);
}

#[test]
fn _8955_快照裡的終端寄件人名字不合規_讀進來不算() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().join(directory_snapshot::DIR);
    std::fs::create_dir_all(&dir).unwrap();
    let read_with = |sender: &str| {
        let row = json!({"pid": AGY_PID, "partnerId": ME, "bridgePid": BRIDGE_PID, "bridgeStarted": BRIDGE_ST, "windowStarted": WIN_ST, "termSender": sender});
        std::fs::write(dir.join(format!("{AGY_PID}.json")), row.to_string()).unwrap();
        directory_snapshot::read(d.path(), AGY_PID).unwrap().term_sender
    };
    assert_eq!(read_with("小明").as_deref(), Some("小明"));
    assert_eq!(read_with("bad/name"), None);
}

#[test]
fn _8955_父程序比子程序晚開就拒絕() {
    let b = backend();
    let mut f = under_agy(&b.url(), DIRECT);
    let started = f.env.started.clone();
    f.env.started = Arc::new(move |p| if p == BASH_PID { Some(WIN_ST) } else { started(p) });
    refused(&f, "先後對不上");
}

#[test]
fn _8955_收發橋不在了就拒絕() {
    let b = backend();
    let mut f = under_agy(&b.url(), DIRECT);
    f.env.alive = Arc::new(|p| p != BRIDGE_PID);
    refused(&f, "對不上");
    assert_eq!(b.of("send").len(), 0);
}

#[test]
fn _8955_程序編號被別的程式重用_那一筆不算數_照舊認上層的_claude() {
    let b = backend();
    let mut f = under_agy(&b.url(), DIRECT);
    let started = f.env.started.clone();
    f.env.started = Arc::new(move |p| if p == AGY_PID { Some(WIN_ST + 9_000) } else { started(p) });
    let (code, out, err) = send(&f);
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("from=T/上層"), "{out}");
}

#[test]
fn _8955_whoami_說得出是終端視窗() {
    let b = backend();
    let f = under_agy(&b.url(), DIRECT);
    let (_, out, _) = go(&f.env, &["send", "--whoami"], "");
    assert!(out.contains("小明（終端視窗）") && out.contains(ME), "{out}");
}
