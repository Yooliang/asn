//! #2863 3c：開不了新視窗時（沒有視窗版缺終端），「先關舊的再開新的」要在關之前擋下。沿用上層的假作業系統與 rig。
use super::*;


const BLOCKED: &str = "這台找不到內建終端需要的 WezTerm，這次沒有開窗";

fn assert_kept(r: &Rig, res: &OpResult, what: &str) {
    assert_eq!((res.status, res.detail.as_str()), ("failed", format!("原本的視窗沒有關閉。{BLOCKED}").as_str()), "{what}");
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "{what}：不關舊的、不開新的");
}

#[test]
fn _2863_3c_開不了新視窗_改名換模型換班都不關舊的() {
    for (op, extra) in [("rename", json!({ "new_name": "新名字" })), ("model", json!({ "model": "sonnet" })), ("handover", json!({}))] {
        let r = rig(Opt::default());
        write_old_transcript(&r);
        rig_partner(&r, "目標");
        *r.env.blocked.lock().unwrap() = Some(BLOCKED.into());
        let res = r.run(op, extra);
        assert_kept(&r, &res, op);
        assert!(r.env.told.lock().unwrap().is_empty(), "{op}：換不了班就不要先請前任寫交接");
    }
}

/// 請前任寫交接的時候終端才壞掉（入口問的那一次還開得成）：真正關舊視窗之前還要再問一次
#[test]
fn _2863_3c_等交接期間終端壞了_仍然不關舊的() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    r.env.blocked_after.store(1, Ordering::SeqCst);
    *r.env.blocked.lock().unwrap() = Some(BLOCKED.into());
    let res = r.run("handover", json!({}));
    assert_eq!(r.env.told.lock().unwrap().len(), 1, "入口那次開得成，所以已經請它寫交接");
    assert_kept(&r, &res, "handover 等待後");
}

#[test]
fn _2863_3c_開不了新視窗_接手_pi_不關原本的() {
    let r = rig(Opt::default());
    let pid = put_user_pi(&r, &[(SID_A, NOW)]);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    *r.env.blocked.lock().unwrap() = Some(BLOCKED.into());
    let res = r.run("handover", json!({ "name": format!("pi #{pid}（前景）") }));
    assert_kept(&r, &res, "pi 接手");
    assert!(r.env.pi_launched.lock().unwrap().is_empty());
}

/// 本機發起（壓縮自動交接）走另一份環境：一樣要問得到
#[test]
fn _2863_3c_本機發起的交接也問得到開不開得了() {
    let r = rig(Opt::default());
    *r.env.blocked.lock().unwrap() = Some(BLOCKED.into());
    assert_eq!(r.ops.local_twin().env.relaunch_blocked().as_deref(), Some(BLOCKED));
}

/// 「怎麼辦」由環境給（沒有視窗版沒有設定頁），本機發起那一份也一樣
#[test]
fn _2863_3c_喚醒資料夾不在清單_做法照環境給的講() {
    let r = resume_rig(Opt::default());
    let other = r.tmp.path().join("別的資料夾");
    std::fs::create_dir_all(&other).unwrap();
    *r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[&other]));
    let res = resume(&r, "離線夥伴", SID);
    assert!(res.detail.ends_with("；假環境的做法"), "{}", res.detail);
    assert_eq!(r.ops.local_twin().env.allow_folder_hint(), "假環境的做法");
}

/// 無視窗版自己更新要等開窗、換班做完（#2863）：有任何一位的操作做到一半就算忙
#[tokio::test]
async fn _2863_有操作做到一半就算忙() {
    let r = rig(Opt::default());
    let keys = vec!["p1".to_string()];
    assert!(!r.ops.busy());
    assert!(r.ops.claim(&keys));
    assert!(r.ops.busy());
    r.ops.release(&keys);
    assert!(!r.ops.busy());
}
