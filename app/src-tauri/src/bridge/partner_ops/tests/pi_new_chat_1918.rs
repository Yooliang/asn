use super::pi_handover::{asked, mail, opened, scene, unread, untouched, OLD};
use super::*;

fn fresh(r: &Rig, note: &str) -> OpResult {
    r.run("new_chat", json!({ "name": "小丙", "note": note }))
}

#[test]
fn _1918_pi_開新對話_不請它寫交接_關掉再開同名的_第一句話說舊紀錄在哪() {
    let r = scene();
    mail(&r.env.pi_home, OLD, "unseen");
    let res = fresh(&r, "從頭來");
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已開新對話，新的 pi 視窗已出現"));
    assert!(asked().is_empty(), "不請舊的寫交接");
    assert!(r.terminated().contains(&4001));
    let [new] = opened().try_into().unwrap();
    assert!(new.sid != OLD && new.first.contains("前一段沒有留下交接") && new.first.contains(&format!("{OLD}.jsonl")), "{}", new.first);
    assert!(new.first.ends_with("\n使用者交代：從頭來"), "{}", new.first);
    assert_eq!(unread(&r.env.pi_home, &new.sid), ["unseen.json"], "還沒看的信跟過去");
    let v = res.result.unwrap();
    assert_eq!((v["model"].as_str(), v["engine"].as_str()), (Some("minimax/MiniMax-M3.1"), Some("pi")));
}

#[test]
fn _1918_pi_開新對話_沒有交代就不多寫一行() {
    let r = scene();
    assert_eq!(fresh(&r, "  ").status, "ok");
    assert!(!opened().remove(0).first.contains("使用者交代"));
}

#[test]
fn _1918_pi_開新對話_開不成就不關舊的_不說換班_信還給它() {
    let r = scene();
    r.env.cfg.lock().unwrap().as_mut().unwrap().profiles.remove("pi");
    let res = fresh(&r, "");
    assert!(res.status == "failed" && res.detail.contains("所以沒有動它") && !res.detail.contains("換班"), "{}", res.detail);
    untouched(&r);

    let r = scene();
    mail(&r.env.pi_home, OLD, "m1");
    r.os().immortal.lock().unwrap().insert(4001);
    let res = fresh(&r, "");
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(opened().is_empty());
    assert_eq!(unread(&r.env.pi_home, OLD), ["m1.json"]);
}

#[test]
fn _1918_pi_開新對話_新的沒開起來_說得出舊的還接得回() {
    let r = scene();
    r.env.pi_launch_fail.store(true, Ordering::SeqCst);
    let res = fresh(&r, "");
    assert!(res.status == "failed" && res.detail.contains("可以按「喚醒」接回"), "{}", res.detail);
}
