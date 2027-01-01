use super::*;
use crate::bridge::directory_snapshot::{self, Entry};

const JIA: &str = "T";
const YI: &str = "Y";
const YI_KEY: &str = "fake-yi-key";
const DEAD_BRIDGE: u32 = 999_999;

fn yi_logged_in(url: &str) -> Fx {
    let mut f = fx(url, Some("T-視窗甲"));
    std::fs::write(f.rh().join(format!("{YI}.key")), YI_KEY).unwrap();
    std::fs::create_dir_all(f.rh().join("machine-Y")).unwrap();
    log_in(&f, YI);
    f.env.relay_id = None;
    f.env.owner.on = true;
    f
}

fn log_in(f: &Fx, node: &str) {
    std::fs::write(f.rh().join("node"), node).unwrap();
}

fn note(f: &Fx, node: &str, bridge_pid: u32) {
    note_in(&f.rh(), node, bridge_pid, true);
}

fn note_in(home: &Path, node: &str, bridge_pid: u32, own_only: bool) {
    let bridge_started = if bridge_pid == BRIDGE_PID { BRIDGE_ST } else { 1 };
    let e = Entry { pid: CLAUDE_PID, partner_id: "p_aaaaaaaaaaaaaaaaaaaa".parse().unwrap(), bridge_pid, bridge_started, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only };
    directory_snapshot::sync(&home.join(format!("machine-{node}")), &[e]).unwrap();
}

fn keys(b: &Fake) -> Vec<String> {
    let mut keys: Vec<String> = b.reqs.lock().unwrap().iter().filter_map(|r| r.headers.get("x-relay-key").cloned()).collect();
    keys.dedup();
    keys
}

fn inbox_of_jia() -> Fake {
    Fake::start(|req: &Req, _| match req.action().as_str() {
        "whoami" => Resp::ok(json!({"node": "T", "bell_topic": "bell-test"})),
        "inbox" => Resp::ok(json!({"messages": [{"id": uid(1), "from_node": "W", "from_agent": "W-政策", "to_node": "T", "to_agent": "T-視窗甲", "body": "給甲的", "created_at": "2026-12-30T00:00:00Z", "trust": "member"}]})),
        "ack" => Resp::ok(json!({"acked": 1})),
        _ => Resp::json(404, json!({})),
    })
}

fn send(f: &Fx) -> (i32, String, String) {
    go(&f.env, &["send", "--to", "PC1", "--no-reply", "--body", "哈囉"], "")
}

fn refused(f: &Fx, b: &Fake, words: &str) {
    let (code, out, err) = send(f);
    assert_eq!((code, out.as_str(), b.count()), (2, "", 0), "{err}");
    assert!(err.contains(words), "{err}");
}

#[test]
fn _9044_乙登入時_甲的夥伴寄信_貼群組_附件都用甲的節點_甲的收發室沒在跑也寄得出去() {
    let b = backend(200);
    let f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    let file = f.home.join("a.txt");
    std::fs::write(&file, "x").unwrap();
    let (code, out, err) = go(&f.env, &["send", "--to", "PC1", "--no-reply", "--file", file.to_str().unwrap(), "--body", "哈囉"], "");
    assert_eq!(code, 0, "{err}");
    assert!(out.starts_with(&format!("sent id={NEW_ID} to=PC1 from=T/T-視窗甲")), "{out}");
    assert_eq!(b.of("send")[0].json()["from_agent"], "T-視窗甲");
    assert_eq!(keys(&b), [KEY]);
    let b = Fake::start(|req: &Req, _| match req.action().as_str() {
        "room_list" => Resp::ok(json!({"rooms": [{"id": "g1", "name": "客服群", "mine": [{"member": "T~T-視窗甲", "read_seq": 2}]}]})),
        _ => Resp::ok(json!({"seq": 12})),
    });
    let f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    let (code, out, err) = go(&f.env, &["send", "--room", "客服群", "--body", "大家好"], "");
    assert!(code == 0 && out.contains("from=T/T-視窗甲"), "{out}{err}");
    assert_eq!((b.of("room_post").len(), keys(&b)), (1, vec![KEY.to_string()]));
}

#[test]
fn _9044_乙自己的夥伴照舊用乙的節點_沒有任何紀錄的視窗也是() {
    let b = backend(200);
    let f = yi_logged_in(&b.url());
    assert_eq!(send(&f).0, 0);
    note(&f, YI, BRIDGE_PID);
    let (code, out, _) = send(&f);
    assert!(code == 0 && out.contains("from=Y/T-視窗甲"), "{out}");
    assert_eq!(keys(&b), [YI_KEY]);
}

#[test]
fn _9044_視窗裡的記號和紀錄對得上才照記號_沒有任何紀錄就當成現在登入的人() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    f.env.owner.mark = Some(JIA.into());
    note(&f, JIA, DEAD_BRIDGE);
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [KEY]);
    let b = backend(200);
    f = yi_logged_in(&b.url());
    f.env.owner.mark = Some(JIA.into());
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [YI_KEY], "只有記號不算數");
}

#[test]
fn _9044_記號不是節點代號就當沒有_照紀錄認主人() {
    for bad in ["../T", "T/x", "甲", " ", "T T"] {
        let b = backend(200);
        let mut f = yi_logged_in(&b.url());
        f.env.owner.mark = Some(bad.into());
        note(&f, JIA, DEAD_BRIDGE);
        assert_eq!(send(&f).0, 0, "{bad}");
        assert_eq!(keys(&b), [KEY], "{bad}");
    }
}

#[test]
fn _9044_記號和紀錄對不上_沒有寄出_講原因() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    f.env.owner.mark = Some(JIA.into());
    note(&f, YI, BRIDGE_PID);
    refused(&f, &b, "分不出這個視窗是哪個帳號開的");
}

#[test]
fn _9044_主人的金鑰不在_沒有寄出_也不改用現在登入的人的() {
    let b = backend(200);
    let f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    std::fs::remove_file(f.rh().join("T.key")).unwrap();
    refused(&f, &b, "請本人在這台重新登入 ASN");
}

#[test]
fn _9044_好幾個人的紀錄都有這個視窗_還在跑的那個收發室說了算() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    note(&f, JIA, BRIDGE_PID);
    note(&f, YI, DEAD_BRIDGE);
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [KEY]);
    let b = backend(200);
    f = yi_logged_in(&b.url());
    f.env.owner.mark = Some(JIA.into());
    note(&f, JIA, DEAD_BRIDGE);
    note(&f, YI, BRIDGE_PID);
    refused(&f, &b, "分不出這個視窗是哪個帳號開的");
}

#[test]
fn _9044_收發室都沒在跑_兩邊都說是自己的_分不出來就不寄_有記號才照記號() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    note(&f, YI, DEAD_BRIDGE);
    refused(&f, &b, "分不出這個視窗是哪個帳號開的");
    f = yi_logged_in(&b.url());
    f.env.owner.mark = Some(JIA.into());
    note(&f, JIA, DEAD_BRIDGE);
    note(&f, YI, DEAD_BRIDGE);
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [KEY]);
}

#[test]
fn _9044_沒有先篩過的紀錄列的是每個人的視窗_不拿來認主人() {
    let b = backend(200);
    let f = yi_logged_in(&b.url());
    note_in(&f.rh(), JIA, DEAD_BRIDGE, false);
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [YI_KEY]);
}

#[test]
fn _9044_收發室只在篩過之後才寫明這份只有自己的() {
    use crate::bridge::directory_snapshot::{entries_for, Bridge};
    let mut w = crate::bridge::roster::Window::claude("甲", None, "", CLAUDE_PID, 1, None);
    w.partner_id = Some("p_aaaaaaaaaaaaaaaaaaaa".parse().unwrap());
    let d = tempfile::tempdir().unwrap();
    let write = || {
        directory_snapshot::sync(d.path(), &entries_for(&[w.clone()], Bridge { pid: 1, started: 1 }, &|_| Some(WIN_ST))).unwrap();
        directory_snapshot::read(d.path(), CLAUDE_PID).unwrap().own_only
    };
    assert!(!write());
    crate::bridge::own_windows::set_for_test(Some(Box::new(|_, _| true)));
    let kept = write();
    crate::bridge::own_windows::set_for_test(None);
    assert!(kept);
}

#[test]
fn _9044_紀錄在搬家後的舊資料夾_一樣認得() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    let old = f.home.join("搬家前的位置");
    note_in(&old, JIA, DEAD_BRIDGE, true);
    f.env.relay_home_fallback = Some(old);
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [KEY]);
}

#[test]
fn _9044_程序編號被別的程式用走_舊紀錄不算() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    f.env.started = Arc::new(|p| (p == CLAUDE_PID).then_some(WIN_ST + 3_600_000));
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [YI_KEY]);
}

#[cfg(target_os = "linux")]
#[test]
fn _9044_linux_校時讓建立時間差幾秒_還是同一個視窗() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    f.env.started = Arc::new(|p| (p == CLAUDE_PID).then_some(WIN_ST + 2_000));
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [KEY]);
}

#[test]
fn _9044_背景執行找不到父程序時_靠視窗的通道認主人() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    let s = json!({"pid": CLAUDE_PID, "name": "T-視窗甲", "messagingSocketPath": "/s/1"});
    std::fs::write(f.env.sessions_dir.first().join(format!("{CLAUDE_PID}.json")), s.to_string()).unwrap();
    f.env.procs = Arc::new(|| Ok([(SELF_PID, (1, "asn-cli".to_string()))].into_iter().collect()));
    f.env.socket = Some("/s/1".into());
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [KEY]);
}

#[test]
fn _9044_主人沒登入時不領信_講明信還在_主人登入後收得到() {
    let b = inbox_of_jia();
    let f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    for args in [vec!["recv", "--once"], vec!["recv", "--peek"], vec!["recv", "--watch"]] {
        let (code, out, err) = go(&f.env, &args, "");
        assert_eq!((code, out.as_str(), b.count()), (2, "", 0), "{args:?}");
        assert!(err.contains("信留在後台"), "{err}");
    }
    log_in(&f, JIA);
    let (code, out, err) = go(&f.env, &["recv", "--once"], "");
    assert!(code == 0 && out.contains("給甲的"), "{out}{err}");
    assert_eq!((b.of("ack").len(), keys(&b)), (1, vec![KEY.to_string()]));
}

#[test]
fn _9044_一直開著收信的_換人登入就停下來_不再領() {
    let b = inbox_of_jia();
    let mut f = yi_logged_in(&b.url());
    log_in(&f, JIA);
    note(&f, JIA, DEAD_BRIDGE);
    f.env.poll_ms = 50;
    f.env.window_check_ms = 50;
    let env = f.env.clone();
    let watching = std::thread::spawn(move || go(&env, &["recv", "--watch"], ""));
    let until = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while b.of("inbox").is_empty() {
        assert!(std::time::Instant::now() < until, "沒有開始收信");
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    log_in(&f, YI);
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !watching.is_finished() && std::time::Instant::now() < until {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    f.window_alive.store(false, Ordering::SeqCst);
    let (code, _, err) = watching.join().unwrap();
    assert!(code == 2 && err.contains("信留在後台"), "{code} {err}");
}

#[test]
fn _9044_主人沒登入時_回報狀態_固定提醒_扣卡_查帳本_講的是真的原因() {
    let b = backend(200);
    let f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    let room = uid(1);
    for args in [
        vec!["status", "忙"],
        vec!["note", "set", "先看單子"],
        vec!["note", "show"],
        vec!["note", "clear"],
        vec!["room", "card-use", "--room", &room, "--seq", "7", "--kind", "ask"],
        vec!["room", "card-request", "--room", &room, "--seq", "7", "--summary", "整理檔案"],
        vec!["ledger", "list"],
    ] {
        let (code, out, err) = go(&f.env, &args, "");
        assert_eq!((code, out.as_str(), b.count()), (2, "", 0), "{args:?} {err}");
        assert!(err.contains("要等開這個視窗的人登入 ASN"), "{args:?} {err}");
    }
    log_in(&f, JIA);
    let (_, _, err) = go(&f.env, &["status", "忙"], "");
    assert!(err.contains("剛開的視窗等一分鐘再試"), "{err}");
}

#[test]
fn _9044_換人登入後_主人的收發室還在跑_固定提醒用主人的節點存_清_讀() {
    let me = "p_aaaaaaaaaaaaaaaaaaaa";
    let b = Fake::start(move |req: &Req, _| match req.action().as_str() {
        "partner_note_set" => Resp::ok(json!({"partner_id": me, "note_at": null})),
        "partner_note" => Resp::ok(json!({"partner_id": me, "note": "先看單子", "note_at": null})),
        _ => Resp::json(404, json!({})),
    });
    let f = yi_logged_in(&b.url());
    note(&f, JIA, BRIDGE_PID);
    for (args, said) in [(vec!["note", "set", "先看單子"], "note updated"), (vec!["note", "clear"], "note cleared"), (vec!["note", "show"], "先看單子")] {
        let (code, out, err) = go(&f.env, &args, "");
        assert_eq!((code, out.trim()), (0, said), "{args:?} {err}");
    }
    let sent: Vec<_> = b.of("partner_note_set").iter().map(|r| r.json()).collect();
    assert_eq!(sent, [json!({"partner_id": me, "text": "先看單子"}), json!({"partner_id": me, "text": ""})]);
    assert_eq!(b.of("partner_note")[0].param("partner").as_deref(), Some(me));
    assert_eq!((b.count(), keys(&b)), (3, vec![KEY.to_string()]));
}

#[test]
fn _9044_登入的就是主人_金鑰不在照舊說找不到金鑰() {
    let b = backend(200);
    let f = yi_logged_in(&b.url());
    log_in(&f, JIA);
    note(&f, JIA, DEAD_BRIDGE);
    std::fs::remove_file(f.rh().join("T.key")).unwrap();
    let (code, _, err) = send(&f);
    assert!(code == 1 && err.contains("找不到機器金鑰"), "{code} {err}");
}

#[test]
fn _9044_開關關著_或自己指定了節點_就跟以前一樣() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    f.env.owner.mark = Some(JIA.into());
    note(&f, JIA, DEAD_BRIDGE);
    f.env.owner.on = false;
    assert_eq!(send(&f).0, 0);
    let mut f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    f.env.relay_id = Some(YI.into());
    assert_eq!(send(&f).0, 0);
    let mut f = yi_logged_in(&b.url());
    note(&f, JIA, DEAD_BRIDGE);
    f.env.relay_key = Some(YI_KEY.into());
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [YI_KEY]);
}

#[test]
fn _9044_只有一個人用過的電腦_寄信收信照舊() {
    let b = backend(200);
    let mut f = fx(&b.url(), Some("T-視窗甲"));
    f.env.relay_id = None;
    log_in(&f, JIA);
    assert_eq!(send(&f).0, 0);
    let plain = b.of("send")[0].json();
    f.env.owner.on = true;
    f.env.owner.mark = Some(JIA.into());
    note(&f, JIA, BRIDGE_PID);
    let (code, out, err) = send(&f);
    assert!(code == 0 && out.contains("from=T/T-視窗甲"), "{out}{err}");
    let sent = b.of("send")[1].json();
    assert_eq!((&sent["body"], &sent["from_agent"], &sent["to_node"]), (&plain["body"], &plain["from_agent"], &plain["to_node"]));
    assert_eq!(keys(&b), [KEY]);
}

#[test]
fn _9046_甲拿到新節點_舊節點開的夥伴改用新的寄_新的金鑰不在就照舊() {
    let b = backend(200);
    let mut f = yi_logged_in(&b.url());
    f.env.owner.mark = Some(JIA.into());
    note(&f, JIA, DEAD_BRIDGE);
    note(&f, "T2", DEAD_BRIDGE);
    let who = |node: &str| crate::people::note(&f.rh(), Some("甲"), node).unwrap();
    who(JIA);
    who("T2");
    assert_eq!(send(&f).0, 0);
    assert_eq!(keys(&b), [KEY], "新節點的金鑰還沒寫好");
    let b = backend(200);
    let mut f2 = yi_logged_in(&b.url());
    f2.env.owner.mark = Some(JIA.into());
    note(&f2, JIA, DEAD_BRIDGE);
    note(&f2, "T2", DEAD_BRIDGE);
    std::fs::write(f2.rh().join("T2.key"), "fake-new-key").unwrap();
    for node in [JIA, "T2"] {
        crate::people::note(&f2.rh(), Some("甲"), node).unwrap();
    }
    let (code, out, err) = send(&f2);
    assert!(code == 0 && out.contains("from=T2/T-視窗甲"), "{out}{err}");
    assert_eq!(keys(&b), ["fake-new-key"]);
    f2.env.owner = Default::default();
    f2.env.owner.on = true;
    let (code, out, err) = send(&f2);
    assert!(code == 0 && out.contains("from=T2/T-視窗甲"), "沒有記號時，兩個節點的紀錄算同一個人：{out}{err}");
}
