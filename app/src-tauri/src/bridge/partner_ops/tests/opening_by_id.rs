//! #2479 S2：「正在開」登記（`launch/opening.rs`）的鍵是夥伴代號，同名的另一位各登記各的、不會互相擋。
//! 含 pi 喚醒的三支登記測試（從 tests.rs 搬來，內容照舊）。
//! 還原驗證：把 `claim_opening`／`release_opening` 改回拿名字當鍵 → 「同名的另一位正在開」那支變紅。
use super::*;

#[test]
fn 喚醒守門_同名的另一位正在開_不擋這一位() {
    use crate::partner::record::{Observation, Presence};
    let r = resume_rig(Opt::default());
    // 目錄裡有兩位同名的「離線夥伴」（對話編號不同）：第二位剛登記要開，被喚醒的是第一位
    let closed = |sid: &str| Observation { presence: Presence::Offline { last_seen: 10 }, ..rig_seen(&r, "claude", "離線夥伴", Some(sid), None) };
    let ids = rig_directory(&r, vec![closed(SID), closed("sid-other-0002")]);
    assert!(r.env.claim_opening("sid-other-0002", &ids[1]));
    let res = resume_as(&r, &ids[0], "離線夥伴", SID);
    assert_eq!(res.status, "ok", "同名但不是同一位，不該被「正在開啟中」擋住：{}", res.detail);
    // 反過來：喚醒成功後這一位自己的登記還在，別條路再登記同一位會被擋
    assert!(!r.env.claim_opening(SID, &ids[0]), "喚醒成功後這一位的登記還在");
}

#[test]
fn 喚醒逾時_同名的另一位卡在確認畫面_不會講成這一位卡住() {
    use crate::partner::record::{Observation, Presence};
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    // 目錄裡有兩位同名的「離線夥伴」（對話編號不同）：被喚醒的是第一位，卡在確認畫面的是第二位
    let closed = |sid: &str| Observation { presence: Presence::Offline { last_seen: 10 }, ..rig_seen(&r, "claude", "離線夥伴", Some(sid), None) };
    let ids = rig_directory(&r, vec![closed(SID), closed("sid-other-0002")]);
    assert_ne!(ids[0], ids[1]);
    r.env.screens.lock().unwrap().push((ids[1].clone(), "trust"));
    assert_eq!(resume_as(&r, &ids[0], "離線夥伴", SID).detail, WAKE_UNCONFIRMED, "同名的別位卡住不算這一位");
    // 反過來：卡住的就是被喚醒的這一位，才會講出卡在哪
    r.env.screens.lock().unwrap().push((ids[0].clone(), "trust"));
    let res = resume_as(&r, &ids[0], "離線夥伴", SID);
    assert_eq!(res.detail, crate::launch::stuck_notice::trust_message(&crate::partner::id::DisplayName::new("離線夥伴")));
}

#[test]
fn pi_喚醒_會登記正在開_同一位已在開時第二次回正在開啟中_不開第二個() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    let id = rig_closed(&r, "pi", "Pi妹妹", SID_A);
    // 先登記（等於另一條路剛開了這一位）：pi 喚醒不能再開
    assert!(r.env.claim_opening(SID_A, &id));
    let res = resume_as(&r, &id, "Pi妹妹", SID_A);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains(crate::launch::opening::BUSY), "{}", res.detail);
    assert!(r.env.pi_launched.lock().unwrap().is_empty(), "不能呼叫開 pi");
    // 解除後開得了，而且開完登記還在：第二次喚醒被擋
    r.env.release_opening(SID_A, &id);
    assert_eq!(resume_as(&r, &id, "Pi妹妹", SID_A).status, "ok");
    assert!(!r.env.claim_opening(SID_A, &id), "pi 喚醒有登記");
}

#[test]
fn pi_喚醒_開不起來或沒上線_解除登記_之後能再喚醒() {
    for launch_fails in [true, false] {
        let r = rig(Opt::default());
        put_pi_file(&r, SID_A, SID_A);
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        if launch_fails {
            r.env.pi_launch_fail.store(true, Ordering::SeqCst);
        } else {
            r.env.pi_launch_registers.store(false, Ordering::SeqCst);
        }
        let id = rig_closed(&r, "pi", "Pi妹妹", SID_A);
        assert_ne!(resume_as(&r, &id, "Pi妹妹", SID_A).status, "ok");
        assert!(r.env.claim_opening(SID_A, &id), "失敗就解除了登記，這裡才登記得到");
        r.env.release_opening(SID_A, &id);
        r.env.pi_launch_fail.store(false, Ordering::SeqCst);
        r.env.pi_launch_registers.store(true, Ordering::SeqCst);
        assert_eq!(resume_as(&r, &id, "Pi妹妹", SID_A).status, "ok", "之後再喚醒不被擋");
    }
}

#[test]
fn pi_喚醒_與_claude_共用登記_同名正在開_也被擋() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    // Claude 那條路用別的對話編號、同一位（同一個夥伴代號）登記：「這是誰」相同就擋
    let id = rig_closed(&r, "pi", "Pi妹妹", SID_A);
    assert!(r.env.claim_opening("claude-sid-other", &id));
    let res = resume_as(&r, &id, "Pi妹妹", SID_A);
    assert!(res.status == "failed" && res.detail.contains(crate::launch::opening::BUSY), "{}", res.detail);
    assert!(r.env.pi_launched.lock().unwrap().is_empty());
}
