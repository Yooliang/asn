/// #1303：busy 被舊後台拒絕要退回 rejected；三種情況都要分得出來
#[test]
fn 結束被後台拒絕_要看內容不只看連線() {
    let refused: Result<serde_json::Value, String> = Ok(serde_json::json!({ "error": "bad_request" }));
    assert!(super::stop_refused(&refused), "舊後台不認得：Ok 但帶 error，要退回");
    let ok: Result<serde_json::Value, String> = Ok(serde_json::json!({ "ok": true }));
    assert!(!super::stop_refused(&ok), "正常成功：不退回");
    let down: Result<serde_json::Value, String> = Err("term_view_stop 連線失敗".into());
    assert!(super::stop_refused(&down), "連線失敗：退回");
    for body in [serde_json::json!({ "ok": true, "error": null }), serde_json::json!({ "error": "" }), serde_json::Value::Null] {
        assert!(!super::stop_refused(&Ok::<_, String>(body.clone())), "{body}");
    }
    assert!(super::stop_refused(&Ok::<_, String>(serde_json::json!({ "error": "not_found" }))));
}

use super::*;
use crate::view_handshake::test_key;

const SECRET: &str = "SECRET-PASSWORD-123";
const START_MS: u64 = 1_800_000_000_000;

fn session() -> Session {
    Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: crate::view_handshake::Scope::View, expires_s: (START_MS / 1000 + 600) as i64 }
}
fn frame(text: &str) -> Frame {
    Frame { text: text.to_string(), cursor_x: 1, cursor_y: 2, cols: 120, rows: 40, ack: None, keys_dropped: None }
}

#[derive(Default)]
struct Fake {
    calls: Vec<String>,
    notify_err: bool,
    unknown_window: bool,
    now: u64,
    frames: Vec<Result<Frame, String>>,
    ctl: Vec<Result<Ctl, String>>,
    sent: Vec<String>,
    send_err: bool,
    stop_at_ms: Option<u64>,
    /// 從這個時間起本機不再允許
    disallow_at_ms: Option<u64>,
    logs: Vec<String>,
    reads: u32,
    /// 結束前送給 D 的結束訊號（#2518）
    ends: Vec<String>,
    end_err: bool,
}

fn fake() -> Fake {
    Fake { now: START_MS, ..Fake::default() }
}

impl TPort for Fake {
    fn window_ok(&mut self) -> bool {
        self.calls.push("window_ok".into());
        !self.unknown_window
    }
    fn notify(&mut self) -> Result<(), String> {
        self.calls.push("notify".into());
        if self.notify_err {
            Err("送不出去".into())
        } else {
            Ok(())
        }
    }
    fn set_watching(&mut self, on: bool) {
        self.calls.push(format!("watching={on}"));
    }
    fn frame(&mut self) -> Result<Frame, String> {
        self.reads += 1;
        if self.frames.is_empty() {
            Ok(frame(SECRET))
        } else {
            self.frames.remove(0)
        }
    }
    fn ctl(&mut self) -> Result<Ctl, String> {
        if self.ctl.is_empty() {
            Ok(Ctl::Active { paused: false, viewer_stale: false })
        } else {
            self.ctl.remove(0)
        }
    }
    fn send(&mut self, wire: &str) -> Result<(), String> {
        self.calls.push("send".into());
        if self.send_err {
            return Err("斷線".into());
        }
        self.sent.push(wire.to_string());
        Ok(())
    }
    fn stop_requested(&mut self) -> bool {
        self.stop_at_ms.is_some_and(|t| self.now >= t)
    }
    fn allowed(&mut self) -> bool {
        !self.disallow_at_ms.is_some_and(|t| self.now >= t)
    }
    fn now_ms(&mut self) -> u64 {
        self.now
    }
    fn sleep_ms(&mut self, ms: u64) {
        self.now += ms;
    }
    fn log(&mut self, line: &str) {
        self.logs.push(line.to_string());
    }
    fn send_end(&mut self, wire: &str) -> Result<(), String> {
        if self.end_err {
            return Err("斷線".into());
        }
        self.ends.push(wire.to_string());
        Ok(())
    }
}

/// D 那邊讀結束訊號：回原因代碼
fn end_code(f: &Fake, b: SessionKey) -> Option<String> {
    assert_eq!(f.ends.len(), 1, "結束只告訴 D 一次");
    DReceiver::new(b, "s1").receive_end(&f.ends[0])
}

#[test]
fn 讀不到窗格而結束_結束原因送給手機_2518() {
    let (a, b) = pair();
    let mut f = Fake { frames: vec![Err(SECRET.into())], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed);
    assert_eq!(end_code(&f, b).as_deref(), Some("read_failed"));
    assert!(f.logs.iter().any(|l| l.contains("end read_failed")), "原本的紀錄照舊");
    assert!(f.ends.iter().all(|w| !w.contains(SECRET)), "結束訊號不帶畫面");
}

#[test]
fn 結束訊號的序號比送過的畫面新_d_收得下來_2518() {
    let (a, b) = pair();
    // 先正常送幾幅，再讀不到
    let mut f = Fake { frames: vec![Ok(frame("甲")), Ok(frame("乙")), Err("x".into())], ..fake() };
    run_t(&session(), a, &mut f);
    let mut r = DReceiver::new(b, "s1");
    for w in &f.sent {
        assert!(matches!(r.receive(w), Received::Frame(..)));
    }
    assert_eq!(r.receive_end(&f.ends[0]).as_deref(), Some("read_failed"));
    assert_eq!(r.receive_end(&f.ends[0]), None, "重放不算");
}

#[test]
fn 其他結束原因也送_手機已經不在的不送_2518() {
    // 控制面連不上太久
    let (a, b) = pair();
    let mut f = Fake { ctl: vec![Ok(Ctl::Active { paused: false, viewer_stale: false }), Err("斷線".into()), Err("斷線".into()), Err("斷線".into()), Err("斷線".into()), Err("斷線".into()), Err("斷線".into()), Err("斷線".into())], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed);
    assert_eq!(end_code(&f, b).as_deref(), Some("ctl_lost"));
    // 本機關掉允許
    let (a, b) = pair();
    let mut f = Fake { disallow_at_ms: Some(START_MS), ..fake() };
    run_t(&session(), a, &mut f);
    assert_eq!(end_code(&f, b).as_deref(), Some("not_allowed"));
    // 控制面沒有這筆
    let (a, b) = pair();
    let mut f = Fake { ctl: vec![Ok(Ctl::Gone)], ..fake() };
    run_t(&session(), a, &mut f);
    assert_eq!(end_code(&f, b).as_deref(), Some("session_gone"));
    // 本人在這台按結束、到期
    let (a, b) = pair();
    let mut f = Fake { stop_at_ms: Some(START_MS + 1), ..fake() };
    run_t(&session(), a, &mut f);
    assert_eq!(end_code(&f, b).as_deref(), Some("target_ended"));
    let (a, b) = pair();
    let mut f = fake();
    run_t(&session(), a, &mut f);
    assert_eq!(end_code(&f, b).as_deref(), Some("expired"));
    // 手機已經不在、傳不出去：沒人收，不送
    let (a, _) = pair();
    let mut f = Fake { ctl: vec![Ok(Ctl::Active { paused: false, viewer_stale: true })], ..fake() };
    run_t(&session(), a, &mut f);
    assert!(f.ends.is_empty(), "viewer_gone 不送");
    let (a, _) = pair();
    let mut f = Fake { send_err: true, ..fake() };
    run_t(&session(), a, &mut f);
    assert!(f.ends.is_empty(), "send_lost 不送");
}

#[test]
fn 結束訊號送不出去_原本的結束和紀錄不受影響_2518() {
    let (a, _) = pair();
    let mut f = Fake { frames: vec![Err(SECRET.into())], end_err: true, ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed, "照樣結束");
    assert!(f.ends.is_empty());
    assert!(f.logs.iter().any(|l| l.contains("end read_failed")), "結束紀錄照舊");
    assert!(f.logs.iter().any(|l| l.contains("end notice not sent")), "送不出去記一行");
    assert!(f.logs.iter().all(|l| !l.contains(SECRET) && !l.contains("斷線")), "紀錄不帶內容");
    assert_eq!(f.calls.last().unwrap(), "watching=false", "照樣收掉正在被看");
}

#[test]
fn 打字結束的原因也送_2518() {
    assert_eq!(End::InputIdle.input_notice(), Some("input_idle"));
    assert_eq!((End::InputStopped.input_notice(), End::InputUntrusted.input_notice()), (Some("input_stopped"), Some("input_untrusted")));
    assert_eq!(End::HeldPrompt.input_notice(), Some(HELD_PROMPT));
    assert_eq!(End::Failed.input_notice(), None);
}

#[test]
fn 守門_被看的那台用專用事件送結束訊號_舊手機只認_frame_不會壞_2518() {
    let lib = include_str!("../live_port.rs");
    let port = lib.split("view_stream::TPort for LiveTPort<S, R, F> {").nth(1).expect("有 LiveTPort").split("\n}").next().unwrap();
    let send_end = port.split("fn send_end(").nth(1).expect("LiveTPort 有 send_end").split("\n    }").next().unwrap();
    assert!(send_end.contains("view_frame::END_NOTICE_EVENT") && !send_end.contains("\"frame\""), "結束訊號不走 frame 事件");
    assert_eq!(crate::view_frame::END_NOTICE_EVENT, "end");
    assert!(crate::view_remote::frame_wire("end", &serde_json::json!({ "w": "x" })).is_none(), "舊式只認 frame 的一端略過它");
}

fn pair()-> (SessionKey, SessionKey) {
    (test_key(7), test_key(7))
}

#[test]
fn 通知送不出去_不傳第一幅_也不讀窗格() {
    let (a, _) = pair();
    let mut f = Fake { notify_err: true, ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed);
    assert_eq!(f.calls, vec!["window_ok", "notify"]);
    assert_eq!(f.reads, 0);
}

#[test]
fn 視窗認不得_不通知_不顯示_不傳() {
    let (a, _) = pair();
    let mut f = Fake { unknown_window: true, ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed);
    assert_eq!(f.calls, vec!["window_ok"], "本人不會收到有人在看的通知");
    assert_eq!(f.reads, 0);
}

#[test]
fn 順序_先通知_再顯示正在被看_才傳第一幅_結束一定收掉() {
    let (a, _) = pair();
    let mut f = Fake { stop_at_ms: Some(START_MS + 1), ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::TargetEnded);
    assert_eq!(f.calls[0], "window_ok");
    assert_eq!(f.calls[1], "notify");
    assert_eq!(f.calls[2], "watching=true");
    assert_eq!(f.calls[3], "send");
    assert_eq!(f.calls.last().unwrap(), "watching=false");
}

#[test]
fn 控制面還沒查到_不傳第一幅() {
    let (a, _) = pair();
    let mut f = Fake { ctl: vec![Err("斷線".into()); 20], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed, "超過 90 秒就停");
    assert_eq!(f.reads, 0);
    assert!(f.sent.is_empty());
    assert_eq!(f.calls.last().unwrap(), "watching=false");
}

#[test]
fn 控制面連續失敗超過_90_秒就停() {
    let (a, _) = pair();
    let mut ctl = vec![Ok(Ctl::Active { paused: false, viewer_stale: false })];
    ctl.extend(vec![Err("斷線".to_string()); 30]);
    let mut f = Fake { ctl, ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed);
    let used = f.now - START_MS;
    assert!(used > LOST_AFTER_MS && used <= LOST_AFTER_MS + CTL_EVERY_MS + FRAME_EVERY_MS, "{used}");
}

#[test]
fn 這筆不見了_d_太久沒回報_都馬上停() {
    let (a, _) = pair();
    let mut f = Fake { ctl: vec![Ok(Ctl::Gone)], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Gone);
    assert!(f.sent.is_empty());
    let (a, _) = pair();
    let mut f = Fake { ctl: vec![Ok(Ctl::Active { paused: false, viewer_stale: true })], ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::ViewerGone);
    assert_eq!(End::ViewerGone.reason(), Some("viewer_gone"));
}

#[test]
fn 到期用本機時鐘_不靠控制面() {
    let (a, _) = pair();
    let mut f = fake();
    assert_eq!(run_t(&session(), a, &mut f), End::Expired);
    assert!(f.now - START_MS >= 600_000);
}

#[test]
fn 傳不出去超過_90_秒就停_不會對空氣送滿十分鐘() {
    let (a, _) = pair();
    let mut f = Fake { send_err: true, ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::Failed);
    assert!(f.now - START_MS <= LOST_AFTER_MS + 2 * FRAME_EVERY_MS);
}

#[test]
fn 守門_被看的那台每次查控制面都看本機還允不允許() {
    let lib = include_str!("../live_port.rs");
    let port = lib.split("view_stream::TPort for LiveTPort<S, R, F> {").nth(1).expect("有 LiveTPort").split("\n}").next().unwrap();
    let allowed = port.split("fn allowed(").nth(1).expect("有 allowed").split("\n    }").next().unwrap();
    assert!(allowed.contains("bridge::read_settings(") && allowed.contains(".view_allowed(self.mobile)"), "每次都重讀設定，不用快取；移動設備另外看「允許移動設備查看終端」");
}

#[test]
fn 本機關掉允許_進行中的觀看下一次查控制面就結束() {
    let (a, _) = pair();
    let mut f = Fake { disallow_at_ms: Some(START_MS + 1), ..fake() };
    assert_eq!(run_t(&session(), a, &mut f), End::NotAllowed);
    assert_eq!(End::NotAllowed.reason(), Some("target_ended"));
    let sent = f.sent.len();
    assert!(sent >= 1, "關掉之前照常傳");
    assert!(f.now - START_MS <= CTL_EVERY_MS + FRAME_EVERY_MS, "最晚下一次查控制面就停：{}", f.now - START_MS);
    assert!(f.calls.last().is_some_and(|c| c == "watching=false"), "收掉「正在被看」");
    let (b, _) = pair();
    let mut off = Fake { disallow_at_ms: Some(START_MS), ..fake() };
    assert_eq!(run_t(&session(), b, &mut off), End::NotAllowed);
    assert!(off.sent.is_empty(), "一開始就關著：一幅都不送");
}

#[test]
fn 暫停時不讀窗格_恢復再傳() {
    let (a, _) = pair();
    let ctl = vec![Ok(Ctl::Active { paused: true, viewer_stale: false }), Ok(Ctl::Active { paused: false, viewer_stale: false })];
    let mut f = Fake { ctl, stop_at_ms: Some(START_MS + CTL_EVERY_MS + FRAME_EVERY_MS + 1), ..fake() };
    run_t(&session(), a, &mut f);
    assert_eq!(f.reads, 1, "暫停那段沒有讀");
}

#[test]
fn 畫面沒變不送_過濾過才送_d_再解得開() {
    let (a, b) = pair();
    let frames = vec![Ok(frame("甲\x1b]52;c;x\x07")), Ok(frame("甲")), Ok(frame("乙"))];
    let mut f = Fake { frames, stop_at_ms: Some(START_MS + 3 * FRAME_EVERY_MS), ..fake() };
    run_t(&session(), a, &mut f);
    assert!(f.sent.len() >= 2);
    let mut r = DReceiver::new(b, "s1");
    match r.receive(&f.sent[0]) {
        Received::Frame(1, got) => assert_eq!(got.text, "甲"),
        other => panic!("{other:?}"),
    }
    match r.receive(&f.sent[1]) {
        Received::Frame(2, got) => assert_eq!(got.text, "乙", "相同的那幅沒有送"),
        other => panic!("{other:?}"),
    }
}

#[test]
fn 畫面一直沒變_隔一陣子補送最新那幅_晚來的那台也看得到() {
    // 看的那台要等下一次回報才開始收，之前送的幅收不到；閒著的畫面不補送，那邊就一直是空的
    let (a, b) = pair();
    let mut f = Fake { stop_at_ms: Some(START_MS + 4 * RESEND_SAME_MS + 1), ..fake() };
    run_t(&session(), a, &mut f);
    let n = f.sent.len();
    assert!((4..=6).contains(&n), "第一幅加上每 {RESEND_SAME_MS} 毫秒補送一次：{n}");
    let mut r = DReceiver::new(b, "s1");
    // 晚來：前面幾幅都沒收到，只收最後一幅也畫得出來
    match r.receive(f.sent.last().unwrap()) {
        Received::Frame(_, got) => assert_eq!(got.text, SECRET),
        other => panic!("{other:?}"),
    }
    assert!(FRAME_EVERY_MS < RESEND_SAME_MS && RESEND_SAME_MS < CTL_EVERY_MS, "比看窗格慢、比回報快");
}

#[test]
fn 補送不增加送的次數上限_暫停或結束就不送() {
    // 補送和換畫面共用同一個「每 FRAME_EVERY_MS 最多一幅」的位置：再怎麼補也不會超過原本的上限
    let (a, _) = pair();
    let span = 60_000;
    let mut f = Fake { stop_at_ms: Some(START_MS + span), ..fake() };
    run_t(&session(), a, &mut f);
    assert!(f.sent.len() as u64 <= span / FRAME_EVERY_MS + 1, "一直沒變：{} 幅", f.sent.len());
    assert!(f.sent.len() as u64 <= span / RESEND_SAME_MS + 2, "沒變的畫面只照補送的間隔送：{} 幅", f.sent.len());
    // 暫停：一幅都不補（也不讀窗格）
    let (b, _) = pair();
    let ctl = vec![Ok(Ctl::Active { paused: true, viewer_stale: false }); 10];
    let mut p = Fake { ctl, stop_at_ms: Some(START_MS + 4 * CTL_EVERY_MS), ..fake() };
    run_t(&session(), b, &mut p);
    assert!(p.sent.is_empty() && p.reads == 0, "暫停時不補送");
    // 結束（控制面沒有這筆）：馬上停，不補送
    let (c, _) = pair();
    let mut g = Fake { ctl: vec![Ok(Ctl::Active { paused: false, viewer_stale: false }), Ok(Ctl::Gone)], ..fake() };
    assert_eq!(run_t(&session(), c, &mut g), End::Gone);
    let max = (CTL_EVERY_MS / RESEND_SAME_MS + 1) as usize;
    assert!(g.sent.len() <= max, "結束之後不再送：{}", g.sent.len());
}

#[test]
fn 太大的一幅不送() {
    let (a, _) = pair();
    let frames = vec![Ok(frame(&"x".repeat(MAX_FRAME_BYTES + 1)))];
    let mut f = Fake { frames, stop_at_ms: Some(START_MS + 1), ..fake() };
    run_t(&session(), a, &mut f);
    assert_eq!(f.sent.len(), 0);
    assert!(f.logs.iter().any(|l| l.contains("skipped")));
}

#[test]
fn 守門_紀錄不能有畫面() {
    let (a, _) = pair();
    let mut f = Fake { frames: vec![Err(SECRET.into())], ..fake() };
    run_t(&session(), a, &mut f);
    let (a2, _) = pair();
    let mut g = Fake { stop_at_ms: Some(START_MS + 3 * FRAME_EVERY_MS), ..fake() };
    run_t(&session(), a2, &mut g);
    let (a3, _) = pair();
    let mut h = Fake { notify_err: true, ..fake() };
    run_t(&session(), a3, &mut h);
    for l in f.logs.iter().chain(&g.logs).chain(&h.logs) {
        assert!(!l.contains(SECRET), "{l}");
        assert!(!l.contains("送不出去"), "錯誤內容也不記：{l}");
    }
    assert!(g.logs.iter().any(|l| l.contains("frames=") && l.contains("bytes=")));
    let src = include_str!("../view_stream.rs");
    let code = &crate::settings::src_scan::prod_source(src);
    assert!(!code.contains("elog!") && !code.contains("println!") && !code.contains("eprintln!"), "紀錄只走 port.log");
}

#[test]
fn 守門_沒有反向通道_傳輸只有一個方向() {
    let src = include_str!("../view_stream.rs");
    let code = &crate::settings::src_scan::prod_source(src);
    let frame_src = include_str!("../view_frame.rs");
    assert!(crate::settings::src_scan::prod_source(frame_src).contains("|t2d|"));
    assert!(!code.contains("d2t"), "不留反向");
    assert!(!code.contains("send_text") && !code.contains("send_bytes") && !code.contains("view_input"), "這裡碰不到打字（本機看畫面的打字走 view_input，別台看畫面不能呼叫）");
}

#[test]
fn 控制面清單_不在就是不在了_暫停和太久沒回報() {
    use serde_json::json;
    let a = vec![json!({ "id": "s1", "status": "paused", "viewer_stale": false }), json!({ "id": "s2", "status": "watching", "viewer_stale": true })];
    assert_eq!(ctl_from_active(&a, "s1"), Ctl::Active { paused: true, viewer_stale: false });
    assert_eq!(ctl_from_active(&a, "s2"), Ctl::Active { paused: false, viewer_stale: true });
    assert_eq!(ctl_from_active(&a, "s3"), Ctl::Gone);
    assert_eq!(ctl_from_active(&[], "s1"), Ctl::Gone);
}

#[test]
fn 請求_第一次看到要記住_一樣的照常_換了就拒絕_缺欄位回錯誤() {
    use crate::device_id::{KnownPeers, Tofu};
    use serde_json::json;
    let dir = |_: u8| tempfile::tempdir().unwrap();
    let (dd, td) = (dir(0), dir(1));
    let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
    let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
    let now = 1_800_000_000i64;
    let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: crate::view_handshake::Scope::View, expires_s: now + 60 };
    let (eph, sig) = crate::view_handshake::d_start(&d, &s, now).unwrap();
    let row = json!({ "id": "s1", "from_node": "d", "from_name": "工作機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
    let mut known = KnownPeers::default();
    let a = accept_request(&row, "t", &known, &t, now, true).unwrap();
    assert_eq!((a.tofu, a.from_name.as_str()), (Tofu::New, "工作機"), "第一次：呼叫端要記住");
    known.remember("d", "工作機", &d.public_b64(), 1).unwrap();
    assert_eq!(accept_request(&row, "t", &known, &t, now, true).unwrap().tofu, Tofu::Same);
    let mut other = KnownPeers::default();
    other.remember("d", "工作機", "別的公鑰", 1).unwrap();
    assert!(matches!(accept_request(&row, "t", &other, &t, now, true), Err(Refused::KeyChanged { .. })), "公鑰換了：拒絕");
    let mut forged = row.clone();
    forged["from_pub"] = json!(t.public_b64());
    assert!(matches!(accept_request(&forged, "t", &KnownPeers::default(), &t, now, true), Err(Refused::Bad(_))), "公鑰對不上簽章：拒絕");
    assert!(matches!(accept_request(&json!({ "id": "s1" }), "t", &known, &t, now, true), Err(Refused::Bad(_))));
}

#[test]
fn 看的那台是不是移動設備_依後台登記_對不上一律當移動設備() {
    use serde_json::json;
    assert!(!viewer_is_mobile(None, None), "缺欄位（舊後台）＝電腦");
    assert!(!viewer_is_mobile(Some(&json!(null)), None), "登記是空的（舊資料）＝電腦");
    assert!(!viewer_is_mobile(Some(&json!("desktop")), None));
    assert!(viewer_is_mobile(Some(&json!("android")), None));
    assert!(viewer_is_mobile(Some(&json!("ios")), None), "不認得的值＝移動設備");
    assert!(viewer_is_mobile(Some(&json!(7)), None), "型別不對＝移動設備");
    assert!(!viewer_is_mobile(Some(&json!("desktop")), Some("desktop")));
    assert!(!viewer_is_mobile(None, Some("desktop")), "登記沒有、D 報電腦：一致");
    assert!(viewer_is_mobile(Some(&json!("android")), Some("android")));
    assert!(viewer_is_mobile(Some(&json!("desktop")), Some("android")), "D 報的和登記對不上＝移動設備");
    assert!(viewer_is_mobile(Some(&json!("android")), Some("desktop")), "D 報的和登記對不上＝移動設備");
    assert!(viewer_is_mobile(None, Some("android")), "登記沒有、D 報手機＝移動設備");
}

#[test]
fn 允許移動設備查看終端_開關與登記平台的組合() {
    use serde_json::json;
    let (dd, td) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
    let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
    let now = 1_800_000_000i64;
    let known = crate::device_id::KnownPeers::default();
    let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: crate::view_handshake::Scope::View, expires_s: now + 60 };
    let (eph, sig) = crate::view_handshake::d_start(&d, &s, now).unwrap();
    let base = json!({ "id": "s1", "from_node": "d", "from_name": "工作機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
    let with = |p: Option<serde_json::Value>| {
        let mut r = base.clone();
        if let Some(p) = p {
            r["from_platform"] = p;
        }
        r
    };
    // 登記 desktop／null／缺欄位：開關開、關都照常
    for allow in [true, false] {
        for p in [Some(json!("desktop")), Some(json!(null)), None] {
            let a = accept_request(&with(p.clone()), "t", &known, &t, now, allow).unwrap_or_else(|_| panic!("電腦照常 allow={allow} p={p:?}"));
            assert!(!a.mobile);
        }
    }
    // 登記 android：開著可以看；關著拒絕
    assert!(accept_request(&with(Some(json!("android"))), "t", &known, &t, now, true).unwrap().mobile);
    assert!(matches!(accept_request(&with(Some(json!("android"))), "t", &known, &t, now, false), Err(Refused::MobileOff)));
    // 不認得的登記值：當移動設備
    assert!(matches!(accept_request(&with(Some(json!("tablet"))), "t", &known, &t, now, false), Err(Refused::MobileOff)));
    assert_eq!(MOBILE_OFF, "mobile_off");
}

#[test]
fn 守門_移動設備被擋要在記住對方和驗章之前() {
    let src = include_str!("../view_stream.rs");
    let f = src.split("pub fn accept_request_with(").nth(1).unwrap().split("\n}").next().unwrap();
    let block = f.find("Refused::MobileOff").expect("有擋移動設備");
    assert!(block < f.find("known.check(").unwrap() && block < f.find("t_accept(").unwrap(), "先擋，再 TOFU、驗章");
}

#[test]
fn 請求的範圍_沒帶是看畫面_打字要簽進去_不認得的不接受() {
    use crate::view_handshake::Scope;
    use serde_json::json;
    let (dd, td) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
    let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
    let now = 1_800_000_000i64;
    let known = crate::device_id::KnownPeers::default();
    let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope: Scope::Input, expires_s: now + 60 };
    let (eph, sig) = crate::view_handshake::d_start(&d, &s, now).unwrap();
    let row = json!({ "id": "s1", "scope": "input", "from_node": "d", "from_name": "工作機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
    assert_eq!(accept_request(&row, "t", &known, &t, now, true).unwrap().session.scope, Scope::Input);
    let mut as_view = row.clone();
    as_view.as_object_mut().unwrap().remove("scope");
    assert!(matches!(accept_request(&as_view, "t", &known, &t, now, true), Err(Refused::Bad(_))), "打字的簽章不能當看畫面接受");
    let mut odd = row.clone();
    odd["scope"] = json!("admin");
    assert!(matches!(accept_request(&odd, "t", &known, &t, now, true), Err(Refused::Bad(_))));
}

#[test]
fn 移動設備的工作階段_查看照舊_打字也接受_允許移動設備關著一律拒絕() {
    use crate::view_handshake::Scope;
    use serde_json::json;
    let (dd, td) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
    let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
    let now = 1_800_000_000i64;
    let known = crate::device_id::KnownPeers::default();
    let row_of = |scope: Scope, platform: Option<&str>| {
        let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope, expires_s: now + 60 };
        let (eph, sig) = crate::view_handshake::d_start(&d, &s, now).unwrap();
        let mut row = json!({ "id": "s1", "from_node": "d", "from_name": "手機", "from_pub": d.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
        if scope == Scope::Input {
            row["scope"] = json!("input");
        }
        if let Some(p) = platform {
            row["from_platform"] = json!(p);
        }
        row
    };
    // 移動設備查看：和以前一樣
    let a = accept_request(&row_of(Scope::View, Some("android")), "t", &known, &t, now, true).unwrap();
    assert_eq!((a.session.scope, a.mobile), (Scope::View, true));
    // 移動設備打字：本機允許移動設備時接受（之後問不問本人由呼叫端決定，規則和電腦相同），帶著是移動設備
    let a = accept_request(&row_of(Scope::Input, Some("android")), "t", &known, &t, now, true).unwrap();
    assert_eq!((a.session.scope, a.mobile, a.tofu), (Scope::Input, true, crate::device_id::Tofu::New));
    // 「允許移動設備」關著：查看、打字一律拒絕
    for scope in [Scope::View, Scope::Input] {
        assert!(matches!(accept_request(&row_of(scope, Some("android")), "t", &known, &t, now, false), Err(Refused::MobileOff)), "{scope:?}");
        assert!(matches!(accept_request(&row_of(scope, Some("ios")), "t", &known, &t, now, false), Err(Refused::MobileOff)), "{scope:?}");
    }
    // 範圍簽在握手裡：打字的簽章不能被改成查看，查看的也不能被改成打字
    let mut as_view = row_of(Scope::Input, Some("android"));
    as_view.as_object_mut().unwrap().remove("scope");
    assert!(matches!(accept_request(&as_view, "t", &known, &t, now, true), Err(Refused::Bad(_))));
    let mut as_input = row_of(Scope::View, Some("android"));
    as_input["scope"] = json!("input");
    assert!(matches!(accept_request(&as_input, "t", &known, &t, now, true), Err(Refused::Bad(_))));
    // 電腦照舊
    assert_eq!(accept_request(&row_of(Scope::Input, Some("desktop")), "t", &known, &t, now, false).unwrap().session.scope, Scope::Input);
    assert_eq!(accept_request(&row_of(Scope::Input, None), "t", &known, &t, now, true).unwrap().session.scope, Scope::Input);
}

#[test]
fn 守門_打字不再問本人_電腦和手機同一套規則() {
    // start_view_poller 打字的分支（#1745）：不問、不等、不記按過允許；不看是不是移動設備
    let lib = include_str!("../live_port.rs").replace("\r\n", "\n");
    let poll_src = include_str!("../view_poll.rs").replace("\r\n", "\n"); let poller = poll_src.split("fn run_view_poller<").nth(1).expect("有 run_view_poller").split("\n}\n").next().unwrap();
    assert!(!poller.contains("input_consent::ask(") && !poller.contains("confirm_input") && !poller.contains("view_still_pending"), "遠端打字不再有確認框");
    assert!(poller.contains("accept_request_with(&row, &me_node, &known, &key, now_s, allow_mobile, allow_input)"), "打字開關跟驗章在同一個函式裡先後處理");
    assert!(poller.contains("let allow_input = settings.input_allowed();"), "每一輪都重讀開關");
    // 每次把字交給窗格前都重讀「允許移動設備」「允許遠端在這台打字」（關掉就結束）
    let port = lib.split("    fn input(&mut self, now_ms: u64) -> Result<Option<u64>, view_stream::End> {").nth(1).expect("有 LiveTPort::input");
    assert!(port.contains(".view_allowed(self.mobile)") && port.contains("!st.input_allowed()"));
    let allowed = lib.split("    fn allowed(&mut self) -> bool {").nth(1).expect("有 LiveTPort::allowed").split("\n    }\n").next().unwrap();
    assert!(allowed.contains("st.input_allowed()") && allowed.contains("self.input.is_none()"), "進行中的打字也看開關，看畫面的不受影響");
    // 移動設備的範圍不再寫死只能查看
    let me = include_str!("../view_stream.rs");
    let f = me.split("pub fn accept_request_with(").nth(1).unwrap().split("\n}").next().unwrap();
    assert!(!f.contains("Scope::View {"), "accept_request 不依設備種類限制範圍");
}

/// #1745：關著「允許遠端在這台打字」只擋打字，而且排在公鑰比對與驗章之後：
/// 金鑰變了、驗章失敗的請求照舊用自己的原因被拒（不管開關開或關），不會被「沒開啟遠端打字」蓋掉
#[test]
fn 遠端打字開關_只擋打字_金鑰對不上仍然被拒() {
    use crate::view_handshake::Scope;
    use serde_json::json;
    let (dd, td, ed) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let d = crate::device_id::load_or_create(dd.path(), &crate::auth::PlainFile).unwrap();
    let t = crate::device_id::load_or_create(td.path(), &crate::auth::PlainFile).unwrap();
    let evil = crate::device_id::load_or_create(ed.path(), &crate::auth::PlainFile).unwrap();
    let now = 1_800_000_000i64;
    let row_of = |scope: Scope, signer: &crate::device_id::DeviceKey| {
        let s = Session { id: "s1".into(), d_node: "d".into(), t_node: "t".into(), window: "小乙".into(), scope, expires_s: now + 60 };
        let (eph, sig) = crate::view_handshake::d_start(signer, &s, now).unwrap();
        let mut row = json!({ "id": "s1", "from_node": "d", "from_name": "工作機", "from_pub": signer.public_b64(), "window_name": "小乙", "expires_s": now + 60, "d_eph_pub": eph.public_b64(), "d_sig": sig });
        if scope == Scope::Input {
            row["scope"] = json!("input");
        }
        row
    };
    let known = crate::device_id::KnownPeers::default();
    // 開關開著（預設）：打字直接接受，不需要任何確認；看畫面也照常
    for scope in [Scope::View, Scope::Input] {
        assert_eq!(accept_request_with(&row_of(scope, &d), "t", &known, &t, now, true, true).unwrap().session.scope, scope);
    }
    // 開關關著：打字被拒（InputOff），看畫面照常
    assert!(matches!(accept_request_with(&row_of(Scope::Input, &d), "t", &known, &t, now, true, false), Err(Refused::InputOff)));
    assert_eq!(accept_request_with(&row_of(Scope::View, &d), "t", &known, &t, now, true, false).unwrap().session.scope, Scope::View);
    // 預設的 accept_request（開關開著）和舊行為一樣
    assert!(accept_request(&row_of(Scope::Input, &d), "t", &known, &t, now, true).is_ok());
    // 本機已經記住 d 的公鑰；另一把金鑰冒名送來：不管開關開或關，都是 KeyChanged，不會變成 InputOff 或被接受
    let mut known = crate::device_id::KnownPeers::default();
    known.remember("d", "工作機", &d.public_b64(), 1).unwrap();
    for allow_input in [true, false] {
        let r = accept_request_with(&row_of(Scope::Input, &evil), "t", &known, &t, now, true, allow_input);
        assert!(matches!(r, Err(Refused::KeyChanged { .. })), "金鑰變了照樣拒絕（allow_input={allow_input}）：{:?}", r.as_ref().err());
    }
    // 公鑰對得上、但簽章被改過（換了視窗名）：驗章失敗，同樣不是 InputOff
    for allow_input in [true, false] {
        let mut forged = row_of(Scope::Input, &d);
        forged["window_name"] = json!("別的視窗");
        let r = accept_request_with(&forged, "t", &known, &t, now, true, allow_input);
        assert!(matches!(r, Err(Refused::Bad(_))), "驗章失敗照樣拒絕（allow_input={allow_input}）：{:?}", r.as_ref().err());
    }
    // 本機有記住且金鑰對得上、開關關著：才是 InputOff
    assert!(matches!(accept_request_with(&row_of(Scope::Input, &d), "t", &known, &t, now, true, false), Err(Refused::InputOff)));
    assert_eq!(INPUT_OFF, "input_off");
}

#[test]
fn 守門_移動設備被擋也在記住對方和驗章之前_查看打字都一樣() {
    let src = include_str!("../view_stream.rs");
    let f = src.split("pub fn accept_request_with(").nth(1).unwrap().split("\n}").next().unwrap();
    let block = f.find("if mobile && !allow_mobile {").expect("有擋移動設備");
    assert!(block < f.find("known.check(").unwrap() && block < f.find("t_accept(").unwrap(), "先擋，再 TOFU、驗章");
    assert!(!f[..block].contains("scope =="), "擋移動設備不看範圍");
}

#[test]
fn 打字_收到的字依序交出_確認放進下一幅_出錯就結束() {
    struct Typing {
        inner: Fake,
        acks: Vec<Result<Option<u64>, End>>,
        sleeps: Vec<u64>,
    }
    impl TPort for Typing {
        fn window_ok(&mut self) -> bool {
            self.inner.window_ok()
        }
        fn notify(&mut self) -> Result<(), String> {
            self.inner.notify()
        }
        fn set_watching(&mut self, on: bool) {
            self.inner.set_watching(on)
        }
        fn frame(&mut self) -> Result<Frame, String> {
            self.inner.frame()
        }
        fn ctl(&mut self) -> Result<Ctl, String> {
            self.inner.ctl()
        }
        fn send(&mut self, wire: &str) -> Result<(), String> {
            self.inner.send(wire)
        }
        fn stop_requested(&mut self) -> bool {
            self.inner.stop_requested()
        }
        fn allowed(&mut self) -> bool {
            self.inner.allowed()
        }
        fn now_ms(&mut self) -> u64 {
            self.inner.now_ms()
        }
        fn sleep_ms(&mut self, ms: u64) {
            self.sleeps.push(ms);
            self.inner.sleep_ms(ms)
        }
        fn log(&mut self, line: &str) {
            self.inner.log(line)
        }
        fn input(&mut self, _now_ms: u64) -> Result<Option<u64>, End> {
            if self.acks.is_empty() {
                Err(End::InputIdle)
            } else {
                self.acks.remove(0)
            }
        }
    }
    let (tk, dk) = pair();
    let s = Session { scope: crate::view_handshake::Scope::Input, ..session() };
    let mut p = Typing { inner: fake(), acks: vec![Ok(Some(1)), Ok(Some(2)), Err(End::InputStopped)], sleeps: Vec::new() };
    assert_eq!(run_t(&s, tk, &mut p), End::InputStopped);
    let mut rx = DReceiver::new(dk, &s.id);
    let acks: Vec<Option<u64>> = p.inner.sent.iter().filter_map(|w| match rx.receive(w) {
        Received::Frame(_, f) => Some(f.ack),
        _ => None,
    }).collect();
    assert_eq!(acks.first().copied().flatten(), Some(1), "確認跟著畫面幀：{acks:?}");
    assert!(acks.contains(&Some(2)), "確認變了就算畫面沒變也要再送一幅：{acks:?}");
    assert!(p.sleeps.iter().all(|&ms| ms == INPUT_FRAME_EVERY_MS), "打字時看得比較勤");
    assert_eq!(End::InputStopped.reason(), Some("failed"));
    assert_eq!(End::HeldPrompt.reason(), Some("held_prompt"), "#1254：窗格停在外來訊息的確認框");
    assert_eq!(End::InputIdle.reason(), Some("target_ended"));
}

#[test]
fn 看畫面的幀沒有確認欄位_和以前一樣() {
    let f = frame("x");
    let j = serde_json::to_string(&f).unwrap();
    assert!(!j.contains("ack"), "{j}");
    let back: Frame = serde_json::from_str(r#"{"text":"x","cursor_x":1,"cursor_y":2,"cols":120,"rows":40}"#).unwrap();
    assert_eq!(back, f, "舊的幀照樣解得開");
}

#[test]
fn 按鍵被拿掉的次數跟著畫面幀_沒拿掉過就沒有這一欄_舊的幀照樣解得開() {
    let mut f = frame("x");
    assert!(!serde_json::to_string(&f).unwrap().contains("keys_dropped"), "沒拿掉過：沒有這一欄（舊的一端看到的跟以前一樣）");
    f.keys_dropped = Some(2);
    let j = serde_json::to_string(&f).unwrap();
    assert!(j.contains(r#""keys_dropped":2"#), "{j}");
    assert_eq!(serde_json::from_str::<Frame>(&j).unwrap(), f);
}

#[test]
fn 守門_遠端打字_enter_前補間隔_交之前先看畫面() {
    // #1512 B：同一輪收進來的字一口氣交給窗格，字和 Enter 之間的間隔要由電腦這頭補
    let lib = include_str!("../live_port.rs").replace("\r\n", "\n");
    let port = lib.split("    fn input(&mut self, now_ms: u64) -> Result<Option<u64>, view_stream::End> {").nth(1).expect("有 LiveTPort::input");
    let port = &port[..port.find("\n    }\n").unwrap()];
    let gap = port.find("enter_wait_ms(").expect("Enter 前算要等多久");
    let send = port.find(".view_input(&pane, d, k.p)").expect("交給窗格");
    assert!(gap < send, "等完才交");
    assert!(port.find("remote_input_guard(").unwrap() < send, "交之前照樣重讀畫面（單鍵也一樣，不另開入口）");
    assert!(port.contains("let d = k.d.as_str();"), "收到的按鍵原樣交給窗格（#3279）");
    // 貼上結尾換行只在手機遠端打字拿掉（#1561 必修②）；共用的 view_input 不拿
    assert!(port.contains("let d = if k.p && self.mobile {") && port.contains("trim_paste_tail(d)"), "只有手機的貼上才拿掉結尾換行");
    let term = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
    let vi = term.split("pub fn view_input(").nth(1).unwrap().split("pub fn remote_input_guard").next().unwrap();
    assert!(!vi.contains("trim_paste_tail"), "本機看終端共用的入口不動貼上的內容");
    assert!(crate::settings::src_scan::module_source("lib.rs").contains(r#""keys_dropped": f.keys_dropped"#), "舊版電腦回報的拿掉次數照樣交給畫面");
}

#[test]
fn 傳輸沒接上就送不出去() {
    assert!(NoTransport.send("x").is_err());
}

/// 從一段程式碼找出 get("鍵")／field("鍵")／s("鍵") 讀的鍵
fn read_keys(code: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = code;
    while let Some(i) = rest.find("(\"") {
        let before = &rest[..i];
        let name: String = before.chars().rev().take_while(|c| c.is_ascii_alphanumeric() || *c == '_').collect::<Vec<_>>().into_iter().rev().collect();
        let after = &rest[i + 2..];
        if let Some(j) = after.find('"') {
            let key = &after[..j];
            if ["get", "field", "s"].contains(&name.as_str()) && !key.is_empty() && key.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
                out.push(key.to_string());
            }
        }
        rest = after;
    }
    out
}

/// 取一個函式的本體：頂層函式到 "\n}"，方法到 "\n    }"
fn fn_body<'a>(src: &'a str, head: &str, method: bool) -> &'a str {
    let src_from = &src[src.find(head).unwrap_or_else(|| panic!("找不到 {head}"))..];
    let end = if method { "\n    }" } else { "\n}" };
    &src_from[..src_from.find(end).unwrap_or(src_from.len())]
}

#[test]
fn 契約_電腦端讀的後台欄位都在共用清單裡() {
    let contract: serde_json::Value = serde_json::from_str(include_str!("../../../../../supabase/functions/_shared/term_view_contract.json")).unwrap();
    let listed = |k: &str| -> Vec<String> { contract[k].as_array().unwrap_or_else(|| panic!("清單少了 {k}")).iter().map(|v| v.as_str().unwrap().to_string()).collect() };
    let lib = include_str!("../live_port.rs").replace("\r\n", "\n");
    let me = include_str!("../view_stream.rs").replace("\r\n", "\n");
    let remote = include_str!("../view_remote.rs").replace("\r\n", "\n");
    let cases: [(&str, String); 6] = [
        ("term_view_start", fn_body(&include_str!("../view_d.rs").replace("\r\n", "\n"), "async fn begin_on<", false).to_string()),
        ("term_view_report", fn_body(&remote, "pub fn step_of(", false).to_string()),
        ("term_view_pending.requests[]", fn_body(&me, "pub fn accept_request_with(", false).to_string()),
        ("term_view_pending.active[]", fn_body(&me, "pub fn ctl_from_active(", false).to_string()),
        ("term_view_notice", fn_body(&lib, "    fn notify(&mut self)", true).to_string()),
        ("term_view_pending", fn_body(&lib, "    fn ctl(&mut self)", true).to_string()),
    ];
    for (action, code) in cases {
        let keys = read_keys(&code);
        assert!(!keys.is_empty(), "{action}：找不到讀欄位的程式，守門失效");
        let ok = listed(action);
        for k in keys {
            assert!(ok.contains(&k), "{action} 讀了 {k}，但共用清單沒有（Edge 不一定會回）");
        }
    }
    // 被看的那台領請求時讀的
    let poll_src = include_str!("../view_poll.rs").replace("\r\n", "\n"); let poll = fn_body(&poll_src, "pub async fn run_view_poller<", false);
    let mut ok = listed("term_view_pending");
    ok.extend(listed("term_view_pending.requests[]"));
    for k in read_keys(poll) {
        assert!(ok.contains(&k), "run_view_poller 讀了 {k}，但共用清單沒有");
    }
}
