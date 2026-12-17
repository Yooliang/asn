use super::*;
use crate::bridge::known::{test_id, Known, KNOWN_FILE};
use crate::launch::auto_resume::{perm_args_from_argv, resumed_args};

const BYPASS: &str = "--dangerously-skip-permissions";

fn strings(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

fn remember_then_forget(r: &Rig, perm: &[&str]) {
    let file = r.env.pi_home.with_file_name(KNOWN_FILE);
    let now = crate::heartbeat::now_ms();
    let id = test_id("舊視窗");
    let mut k = Known::load(&file, now);
    k.touch(&id, "離線夥伴", "claude", now);
    k.note_mode(SID, &strings(perm));
    k.save_if_dirty(&file, now).unwrap();
    k.forget(&id);
    k.save_if_dirty(&file, now).unwrap();
}

fn woken(r: &Rig) -> Vec<String> {
    let res = resume(r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    r.launched()[0].2.clone()
}

#[test]
fn _4814_喚醒照原本的權限_夥伴那一列忘掉也帶得到_和自動接回一致() {
    for perm in [&["--permission-mode", "auto"][..], &[], &[BYPASS]] {
        let r = resume_rig(Opt::default());
        remember_then_forget(&r, perm);
        let argv = woken(&r);
        assert_eq!(perm_args_from_argv(&argv), strings(perm), "{perm:?} → {argv:?}");
        assert!(argv_has(&argv, &["--resume", SID]) && argv_has(&argv, &["--model", "opus"]), "{argv:?}");
        let profile = launch_cfg(&[&r.work]).profiles["claude"].args.clone();
        let (auto, _) = resumed_args("claude", &profile, SID, &strings(perm), Some(&r.projects), &r.work.to_string_lossy(), "離線夥伴").unwrap();
        assert_eq!(perm_args_from_argv(&argv), perm_args_from_argv(&auto), "兩條路組出的權限參數要一致");
    }
}

#[test]
fn _4814_完全沒有紀錄_喚醒照啟動設定() {
    let r = resume_rig(Opt::default());
    let argv = woken(&r);
    assert_eq!(perm_args_from_argv(&argv), strings(&[BYPASS]), "{argv:?}");
}
