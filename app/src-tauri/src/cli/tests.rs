//! 命令列測試（本機假後端 127.0.0.1，不碰真實後端與真實金鑰）。
//! 涵蓋 send／send-attach／recv／room／attach。
use super::env::{Env, ProcTable};
use super::testsupport::{Fake, Req, Resp};
use super::{run, Io};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

mod acp_caller_tests;
mod attach_tests;
mod avatar_tests;
mod report_tests;
mod card_tests;
mod ledger_tests; mod recv_ledger_tests;
mod card_request_tests;
#[cfg(test)]
#[path = "../vendors/codex/codex_mail_tests.rs"]
mod codex_mail_tests;
mod confirm_tests;
mod confirm_again_8512_tests;
mod has_metadata_4399_tests;
mod image_hint_tests;
#[cfg(test)] #[path = "../vendors/pi/pi_same_name_8735_tests.rs"]
mod pi_same_name_8735_tests;
mod inbox_host_tests;
mod inbox_tests;
#[cfg(target_os = "linux")]
mod linux_partner_tests;
mod not_json_8148_tests;
mod photo_tests;
mod recv_print_8735_tests;
mod recv_tests;
mod replied_tests;
mod room_ledger_l13_tests;
mod pair_rooms_tests;
mod room_missing_tests;
mod room_tests;
mod secret_blip_tests;
mod secret_tests;
mod send_name_tests;
mod send_quota_tests;
mod mention_over_tests;
mod send_pair_tests;
mod send_room_tests;
mod send_tests;
mod send_text_tests;
mod site_tests;
mod quota_chain_tests;
mod quota_tests;
mod who_tests; mod whoami_json_2372_tests;
mod unattended_tests;
mod unsure_tests;
mod unit_tests;
mod usage_tests;
mod plain_words_tests;
mod owner_9044_tests;
mod note_tests;
mod status_tests;
mod term_caller_tests;

pub const SELF_PID: u32 = 9001;
pub const BASH_PID: u32 = 9002;
pub const CLAUDE_PID: u32 = 9003;
/// 測試用的「寫目錄快照檔的橋」：程序編號與啟動時間；視窗（CLAUDE_PID）的啟動時間
pub const BRIDGE_PID: u32 = 9100;
pub const BRIDGE_ST: u64 = 1_700_000_000_000;
pub const WIN_ST: u64 = 1_700_000_100_000;
pub const KEY: &str = "fake-machine-key";
pub const NEW_ID: &str = "aaaaaaaa-0000-0000-0000-000000000009";

pub fn uid(n: u32) -> String {
    format!("00000000-0000-0000-0000-{n:012}")
}

pub struct Fx {
    pub _d: tempfile::TempDir,
    pub home: PathBuf,
    pub env: Env,
    /// 視窗（claude）是否還活著
    pub window_alive: Arc<AtomicBool>,
}
impl Fx {
    pub fn rh(&self) -> PathBuf {
        self.home.join(".asn")
    }
    pub fn work(&self) -> PathBuf {
        self.rh().join("machine-T")
    }
}

/// 假的執行環境：asn-cli → bash → claude（視窗名 window）；節點 T，金鑰 KEY
pub fn fx(url: &str, window: Option<&str>) -> Fx {
    let d = tempfile::tempdir().unwrap();
    let home = d.path().to_path_buf();
    std::fs::create_dir_all(home.join(".asn")).unwrap();
    std::fs::write(home.join(".asn").join("T.key"), KEY).unwrap();
    let sessions = home.join(".claude").join("sessions");
    std::fs::create_dir_all(&sessions).unwrap();
    let mut s = json!({"pid": CLAUDE_PID, "kind": "interactive", "entrypoint": "cli"});
    if let Some(w) = window {
        s["name"] = json!(w);
    }
    std::fs::write(sessions.join(format!("{CLAUDE_PID}.json")), s.to_string()).unwrap();
    let flag = Arc::new(AtomicBool::new(true));
    let f2 = flag.clone();
    let table: ProcTable = [(SELF_PID, (BASH_PID, "asn-cli.exe".to_string())), (BASH_PID, (CLAUDE_PID, "bash.exe".to_string())), (CLAUDE_PID, (1, "claude.exe".to_string()))].into_iter().collect();
    let env = Env {
        relay_home: home.join(".asn"),
        relay_home_fallback: None,
        pi_windows: crate::bridge::engines::pi::windows_dir(&home),
        sessions_dir: sessions.into(),
        self_pid: SELF_PID,
        relay_id: Some("T".into()),
        relay_key: None,
        relay_url: Some(url.to_string()),
        anon_key: None,
        socket: None,
        procs: Arc::new(move || Ok(table.clone())),
        alive: Arc::new(move |p| if p == CLAUDE_PID { f2.load(Ordering::SeqCst) } else { p != 999_999 }),
        is_claude: Arc::new(|_| true),
        // 只有橋與視窗查得到啟動時間（其他程序＝None），目錄快照檔的來源確認用得到
        started: Arc::new(|p| match p {
            BRIDGE_PID => Some(BRIDGE_ST),
            CLAUDE_PID => Some(WIN_ST),
            _ => None,
        }),
        started_confirm: true,
        // 只有橋是 asn 的程序（其他程序＝不是）
        is_asn: Arc::new(|p| Some(p == BRIDGE_PID)),
        poll_ms: 120_000,
        secret_poll_ms: 20,
        heartbeat_ms: 30_000,
        stale_ms: 90_000,
        window_check_ms: 10_000,
        backoff_ms: vec![20, 40],
        unattended: false,
        inbox_name: None,
        cmd_prefix: Some("/x/asn-cli".into()),
        owner: Default::default(),
    };
    Fx { _d: d, home, env, window_alive: flag }
}

pub fn go(env: &Env, args: &[&str], stdin: &str) -> (i32, String, String) {
    go_bytes(env, args, stdin.as_bytes())
}

pub fn go_bytes(env: &Env, args: &[&str], stdin: &[u8]) -> (i32, String, String) {
    let a: Vec<String> = args.iter().map(|s| s.to_string()).collect();
    let (mut out, mut err, mut inp) = (Vec::new(), Vec::new(), std::io::Cursor::new(stdin.to_vec()));
    let code = {
        let mut io = Io { out: &mut out, err: &mut err, stdin: &mut inp };
        run(&a, env, &mut io)
    };
    (code, String::from_utf8_lossy(&out).to_string(), String::from_utf8_lossy(&err).to_string())
}

/// 標準假後端：send／room_post／附件三步／inbox／ack／room_list／room_read／attach_url。status≠200 時所有動作回該狀態
pub fn backend(status: u16) -> Fake {
    let n = Arc::new(AtomicUsize::new(0));
    Fake::start(move |req: &Req, port: u16| {
        if status != 200 {
            return Resp::json(status, json!({"error": "not_found"}));
        }
        if req.method == "PUT" && req.path.starts_with("/upload/") {
            return Resp::bytes(200, vec![]);
        }
        match req.action().as_str() {
            "room_post" => Resp::ok(json!({"seq": 12})),
            "attach_init" => {
                let id = format!("11111111-0000-0000-0000-{:012}", n.fetch_add(1, Ordering::SeqCst) + 1);
                Resp::ok(json!({"id": id, "upload_url": format!("http://127.0.0.1:{port}/upload/{id}?token=SECRET-SIGNED"), "expires_in": 7200}))
            }
            "attach_commit" => Resp::ok(json!({"ok": true})),
            "whoami" => Resp::ok(json!({"node": "T", "bell_topic": "bell-test"})),
            _ => Resp::ok(json!({"id": NEW_ID})),
        }
    })
}

pub fn no_cid(mut j: Value) -> Value {
    let id = j.as_object_mut().and_then(|m| m.remove("client_id")).expect("寄信要帶 client_id");
    assert!(id.as_str().is_some_and(|s| s.len() == 36), "client_id 要是 UUID：{id}");
    j
}

pub fn read_dir_names(p: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(p).map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect()).unwrap_or_default();
    v.sort();
    v
}

pub fn body_of(r: &Req) -> Value {
    r.json()
}

/// asn#3061：視窗登記在另一個 Claude 設定資料夾，命令列一樣認得出寄件的是哪一扇
#[test]
fn _3061_登記在另一個設定資料夾的視窗認得出寄件名() {
    let mut f = fx("http://127.0.0.1:1", None);
    let custom = f.home.join("custom").join("sessions");
    std::fs::create_dir_all(&custom).unwrap();
    std::fs::remove_file(f.env.sessions_dir.first().join(format!("{CLAUDE_PID}.json"))).unwrap();
    let s = json!({"pid": CLAUDE_PID, "kind": "interactive", "entrypoint": "cli", "name": "T-自訂"});
    std::fs::write(custom.join(format!("{CLAUDE_PID}.json")), s.to_string()).unwrap();
    f.env.sessions_dir = vec![f.home.join(".claude").join("sessions"), custom].into();
    assert_eq!(super::caller::find_caller(&f.env, "寄信").unwrap().name, "T-自訂");
}

/// 無視窗版自己更新換檔前試跑 asn-cli，靠這一行確認版本（#2863）
#[test]
fn _2863_指令列印得出版本() {
    let f = fx("http://127.0.0.1:1/relay", None);
    let (code, out, _) = go(&f.env, &["--version"], "");
    assert_eq!((code, out.trim()), (0, format!("asn-cli {}", env!("CARGO_PKG_VERSION")).as_str()));
}
