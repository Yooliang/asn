use super::*;
use crate::bridge::directory_snapshot::{self, Bridge, Entry};
use crate::cli::env::{real_started, started_confirm_supported};
use crate::heartbeat::{is_bridge_process, pid_alive};
use crate::nowin::NoWindow;
use std::process::{Child, Command};

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";

struct Named(Child);
impl Drop for Named {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn spawn_as(dir: &Path, program: &str) -> Named {
    let exe = dir.join(program);
    std::fs::copy("/bin/sleep", &exe).unwrap();
    let c = Named(crate::agent_setup::proc::spawn_retrying_busy(|| Command::new(&exe).no_window().arg("60").spawn()).unwrap());
    let want = program.to_string();
    let t = std::time::Instant::now();
    while crate::heartbeat::process_image(c.0.id()) != Some(want.clone()) {
        assert!(t.elapsed().as_secs() < 10, "{program} 沒有起來");
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    c
}

fn card_use(bridge_program: &str) -> (i32, String, String) {
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": [{"id": "g1", "name": "客服群", "mine": [{"member": "T~T-視窗甲", "read_seq": 2}]}]})),
        "room_card_use" => Resp::ok(json!({"remaining": 4})),
        _ => Resp::json(404, json!({})),
    });
    let mut f = fx(&b.url(), None);
    let (bridge, window) = (spawn_as(&f.home, bridge_program), spawn_as(&f.home, "claude"));
    let pid = window.0.id();
    std::fs::write(f.home.join(".claude").join("sessions").join(format!("{pid}.json")), json!({"pid": pid, "name": "T-視窗甲"}).to_string()).unwrap();
    f.env.procs = Arc::new(move || Ok([(SELF_PID, (pid, "asn-cli".to_string())), (pid, (1, "claude".to_string()))].into_iter().collect()));
    f.env.started = real_started();
    f.env.started_confirm = started_confirm_supported();
    f.env.is_asn = Arc::new(is_bridge_process);
    f.env.alive = Arc::new(pid_alive);
    let started = real_started();
    let e = Entry { pid, partner_id: ME.parse().unwrap(), bridge_pid: 0, bridge_started: 0, window_started: started(pid).unwrap(), acp_sender: None, term_sender: None, own_only: false };
    let by = Bridge { pid: bridge.0.id(), started: started(bridge.0.id()).unwrap() };
    directory_snapshot::sync(&f.work(), &[Entry { bridge_pid: by.pid, bridge_started: by.started, ..e }]).unwrap();
    let r = go(&f.env, &["room", "card-use", "--room", "客服群", "--seq", "7", "--kind", "ask"], "");
    if r.0 == 0 {
        assert_eq!(b.of("room_card_use")[0].json()["partner_id"], ME);
    } else {
        assert_eq!(b.of("room_card_use").len(), 0);
    }
    r
}

#[test]
fn linux_有視窗版和無視窗版寫的名單_夥伴都扣得了卡() {
    for program in ["asn", "asn-bridge"] {
        let (c, out, err) = card_use(program);
        assert_eq!((c, out.contains("已扣 1 張詢問卡，剩 4 張")), (0, true), "{program}：{out}{err}");
    }
}

#[test]
fn linux_不是_asn_的程式寫的名單不算數() {
    for program in ["asn-cli", "other"] {
        let (c, _, err) = card_use(program);
        assert_eq!(c, 3, "{program}：{err}");
        assert!(err.contains("認不出你是哪一位夥伴"), "{program}：{err}");
    }
}

#[test]
fn _7790_linux_背景執行的夥伴自己寄得出信_寄件人是自己_橋結束後照舊拒絕() {
    let b = backend(200);
    let mut f = fx(&b.url(), None);
    let _ = std::fs::remove_file(f.env.sessions_dir.first().join(format!("{CLAUDE_PID}.json")));
    let (bridge, worker) = (spawn_as(&f.home, "asn-bridge"), spawn_as(&f.home, "grok"));
    let (bridge_pid, pid) = (bridge.0.id(), worker.0.id());
    f.env.procs = Arc::new(move || Ok([(SELF_PID, (pid, "asn-cli".to_string())), (pid, (bridge_pid, "grok".to_string()))].into_iter().collect()));
    f.env.started = real_started();
    f.env.started_confirm = started_confirm_supported();
    f.env.is_asn = Arc::new(is_bridge_process);
    f.env.alive = Arc::new(pid_alive);
    let started = |p| real_started()(p).unwrap();
    let e = Entry { pid, partner_id: ME.parse().unwrap(), bridge_pid, bridge_started: started(bridge_pid), window_started: started(pid), acp_sender: Some("Grok".into()), term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    let send = |f: &Fx| go(&f.env, &["send", "--to", "PC1", "--body", "結果", "--no-reply"], "");
    let (code, _, err) = send(&f);
    assert_eq!(code, 0, "{err}");
    assert_eq!(b.of("send")[0].json()["from_agent"], "Grok");
    drop(bridge);
    assert_eq!(send(&f).0, 2);
    assert_eq!(b.of("send").len(), 1);
}
