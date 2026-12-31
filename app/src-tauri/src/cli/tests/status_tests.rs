use super::*;
use crate::bridge::directory_snapshot::{self, Entry};

const ME: &str = "p_aaaaaaaaaaaaaaaaaaaa";

fn known(url: &str) -> Fx {
    let f = fx(url, Some("T-視窗甲"));
    let e = Entry { pid: CLAUDE_PID, partner_id: ME.parse().unwrap(), bridge_pid: BRIDGE_PID, bridge_started: BRIDGE_ST, window_started: WIN_ST, acp_sender: None, term_sender: None, own_only: false };
    directory_snapshot::sync(&f.work(), &[e]).unwrap();
    f
}

fn backend_with(status: u16, error: &'static str) -> Fake {
    Fake::start(move |req: &Req, _| {
        if req.action() != "partner_status" {
            return Resp::json(404, json!({}));
        }
        if status == 200 {
            return Resp::ok(json!({"partner_id": "p_00000000000000000001", "status_at": null}));
        }
        Resp::json(status, json!({"error": error}))
    })
}

#[test]
fn 回報狀態_只送夥伴代號_換行收成一行_金鑰先遮掉_清掉送空字串() {
    let b = backend_with(200, "");
    let f = known(&b.url());
    let (c, out, err) = go(&f.env, &["status", "審 #7788\n token=abcdef123456"], "");
    assert_eq!(c, 0, "{err}");
    assert_eq!(out.trim(), "status updated");
    let (c, out, _) = go(&f.env, &["status", "--clear"], "");
    assert_eq!((c, out.trim()), (0, "status cleared"));
    let sent: Vec<_> = b.of("partner_status").iter().map(|r| r.json()).collect();
    assert_eq!(sent, vec![json!({"partner_id": ME, "text": "審 #7788 token=［已遮蔽］"}), json!({"partner_id": ME, "text": ""})]);
}

#[test]
fn 狀態空的_太長_沒加引號_都在本機擋下不送出() {
    let b = backend_with(200, "");
    let f = known(&b.url());
    let long = "字".repeat(61);
    for (args, why) in [(vec!["status", "  "], "狀態是空的"), (vec!["status", &long], "超過 60 字"), (vec!["status", "審", "程式"], "引號"), (vec!["status"], "參數不對")] {
        let (c, _, err) = go(&f.env, &args, "");
        assert_eq!(c, 1, "{args:?}");
        assert!(err.contains(why), "{err}");
    }
    assert_eq!(b.count(), 0);
}

#[test]
fn 後台說找不到夥伴_照實講() {
    let b = backend_with(404, "not_found");
    let f = known(&b.url());
    let (c, _, err) = go(&f.env, &["status", "忙"], "");
    assert_eq!(c, 4);
    assert!(err.contains("找不到這位夥伴"), "{err}");
}

#[test]
fn 認不出是哪一位的視窗_講清楚_不送出() {
    let b = backend_with(200, "");
    let f = fx(&b.url(), Some("T-視窗甲"));
    let (c, _, err) = go(&f.env, &["status", "忙"], "");
    assert_eq!(c, 2);
    assert!(err.contains("認不出是哪一位"), "{err}");
    assert_eq!(b.count(), 0);
}
