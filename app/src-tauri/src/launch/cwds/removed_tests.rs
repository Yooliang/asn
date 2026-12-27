use super::super::*;
use super::*;
use crate::bridge::launcher::SystemEnv;
use crate::launch::config::{check_launch, LaunchReq};
use std::path::{Path, PathBuf};

struct Box8226 {
    _tmp: tempfile::TempDir,
    home: PathBuf,
    data: PathBuf,
    file: PathBuf,
    env: SystemEnv,
}

fn mkdir(p: &Path) -> String {
    std::fs::create_dir_all(p).unwrap();
    norm_path(&p.to_string_lossy()).unwrap()
}

fn write(p: &Path, v: Value) {
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, v.to_string()).unwrap();
}

fn setup(launcher_allow: &[&str], prefs: Value) -> Box8226 {
    let tmp = tempfile::tempdir().unwrap();
    let (home, data) = (tmp.path().join("home"), tmp.path().join("data"));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&data).unwrap();
    let base = mkdir(&tmp.path().join("base"));
    let mut allow: Vec<&str> = launcher_allow.to_vec();
    if allow.is_empty() {
        allow.push(&base);
    }
    let file = tmp.path().join("launcher.json");
    write(&file, json!({ "cwd_allow": allow, "profiles": { "default": { "label": "一般", "command": "claude", "args": ["-n", "{name}"] } } }));
    crate::launch::prefs::launch_prefs_set_sync(&data, prefs).unwrap();
    crate::test_guard::isolate_launcher_file();
    let env = SystemEnv::new(data.clone());
    Box8226 { _tmp: tmp, home, data, file, env }
}

impl Box8226 {
    fn wake(&self, cwd: &str) -> Result<(), String> {
        let cfg = self.env.build_at(self.file.clone(), true, &self.home)?;
        check_launch(&cfg, &mut LaunchReq { profile: "default", name: "小乙", cwd: cwd.to_string() }, &[], 0)
    }
    fn prefs(&self) -> Value {
        crate::launch::prefs::launch_prefs_get_sync(&self.data).unwrap()
    }
    fn dir(&self, sub: &str) -> String {
        mkdir(&self.home.join(sub))
    }
}

fn blocked(r: Result<(), String>) -> bool {
    r.is_err_and(|e| e.contains("不在允許清單") || e == crate::bridge::launcher::NO_CWD)
}

#[test]
fn _8226_移除後從手機喚醒會被擋() {
    let tmp = tempfile::tempdir().unwrap();
    let other = mkdir(&tmp.path().join("other"));
    let b = setup(&[other.as_str()], json!({}));
    let proj = b.dir("proj");
    add_to_prefs_allow(&b.data, &proj).unwrap();
    crate::launch::launch_prefs_set_checked(&b.data, json!({ "recentCwd": [proj.clone()], "cwdAllow": [proj.clone()] })).unwrap();
    assert_eq!(b.wake(&proj), Ok(()), "移除前喚醒得了");
    remove_from_prefs_allow(&b.data, &proj).unwrap();
    assert!(blocked(b.wake(&proj)), "移除後從別的設備喚醒要被擋：{:?}", b.wake(&proj));
    assert_eq!(b.wake(&other), Ok(()), "沒移除過的照舊");
    let p = b.prefs();
    assert_eq!(p["recentCwd"], json!([]), "最近用過也拿掉");
    assert_eq!(p[KEY], json!([proj]));
}

#[test]
fn _8226_開著的視窗與信任過的資料夾_移除後也不算() {
    let b = setup(&[], json!({}));
    let (win, trusted, keep) = (b.dir("win"), b.dir("trusted"), b.dir("keep"));
    write(&b.home.join(".claude/sessions/1.json"), json!({ "cwd": win }));
    write(&b.home.join(".claude/sessions/2.json"), json!({ "cwd": keep }));
    write(&b.home.join(".claude.json"), json!({ "projects": { trusted.clone(): { "hasTrustDialogAccepted": true } } }));
    for p in [&win, &trusted] {
        add_to_prefs_allow(&b.data, p).unwrap();
    }
    for p in [&win, &trusted, &keep] {
        assert_eq!(b.wake(p), Ok(()), "移除前喚醒得了：{p}");
    }
    remove_from_prefs_allow(&b.data, &win).unwrap();
    remove_from_prefs_allow(&b.data, &trusted).unwrap();
    assert!(blocked(b.wake(&win)), "開著的 Claude 視窗所在資料夾，移除後不算：{:?}", b.wake(&win));
    assert!(blocked(b.wake(&trusted)), "Claude 信任過的資料夾，移除後不算：{:?}", b.wake(&trusted));
    assert_eq!(b.wake(&keep), Ok(()), "沒移除過的開著視窗照舊算");
    assert!(candidates(&b.home, &b.data, &[]).contains(&keep));
}

#[test]
fn _8226_設定裡再加回來就恢復_加入資料夾與建議的加入都算() {
    let b = setup(&[], json!({}));
    let proj = b.dir("proj");
    let keep = b.dir("keep");
    add_to_prefs_allow(&b.data, &keep).unwrap();
    add_to_prefs_allow(&b.data, &proj).unwrap();
    remove_from_prefs_allow(&b.data, &proj).unwrap();
    assert!(blocked(b.wake(&proj)));
    assert_eq!(add_validated(&b.data, &proj, false), Ok(proj.clone()), "「加入資料夾…」");
    assert_eq!(b.wake(&proj), Ok(()), "加回來就恢復");
    assert!(b.prefs().get(KEY).is_none());

    remove_from_prefs_allow(&b.data, &proj).unwrap();
    assert!(blocked(b.wake(&proj)));
    assert_eq!(crate::rt::block_on(crate::launch::launch_cwd_add(b.data.clone(), proj.clone(), false)), Ok(proj.clone()), "建議列按「加入」");
    assert_eq!(b.wake(&proj), Ok(()), "建議列按「加入」也恢復");
    assert!(b.prefs().get(KEY).is_none());

    remove_from_prefs_allow(&b.data, &proj).unwrap();
    add_to_prefs_allow(&b.data, &proj).unwrap();
    assert_eq!(b.wake(&proj), Ok(()), "在這台自己開在那裡、記回清單，也恢復");
}

#[test]
fn _8226_整份存檔不會洗掉移除記號_最近用過也不帶回() {
    let b = setup(&[], json!({}));
    let (proj, keep) = (b.dir("proj"), b.dir("keep"));
    add_to_prefs_allow(&b.data, &keep).unwrap();
    add_to_prefs_allow(&b.data, &proj).unwrap();
    remove_from_prefs_allow(&b.data, &proj).unwrap();
    let stale = json!({ "recentCwd": [proj.clone(), keep.clone()], "cwdAllow": [keep.clone()], "maxPerHourSet": 3, "cwdRemoved": [] });
    crate::launch::launch_prefs_set_checked(&b.data, stale).unwrap();
    let p = b.prefs();
    assert_eq!(p[KEY], json!([proj.clone()]), "畫面送來的整份存檔改不到移除記號");
    assert_eq!(p["recentCwd"], json!([keep.clone()]));
    assert_eq!(p["maxPerHourSet"], json!(3));
    assert!(blocked(b.wake(&proj)));
    crate::launch::launch_prefs_set_checked(&b.data, json!({ "maxPerHourSet": 4 })).unwrap();
    assert_eq!(b.prefs()[KEY], json!([proj.clone()]), "沒帶資料夾清單的存檔也留著");
    assert!(blocked(b.wake(&proj)));
    let opened_before = json!({ "recentCwd": [keep.clone()], "cwdAllow": [keep.clone(), proj.clone()], "maxPerHourSet": 5 });
    crate::launch::launch_prefs_set_checked(&b.data, opened_before).unwrap();
    let p = b.prefs();
    assert_eq!(p[KEY], json!([proj.clone()]), "移除前就開著的設定頁存別的設定，帶著舊清單也洗不掉記號");
    assert_eq!(p["cwdAllow"], json!([keep.clone()]), "移除過的不會被舊清單帶回");
    assert_eq!(p["maxPerHourSet"], json!(5));
    assert!(blocked(b.wake(&proj)), "別的設備照樣喚醒不了：{:?}", b.wake(&proj));
}

#[test]
fn _8226_啟動設定檔裡寫的資料夾_設定裡移除了也不算_全部移除說白名單是空的() {
    let tmp = tempfile::tempdir().unwrap();
    let proj = mkdir(&tmp.path().join("proj"));
    let b = setup(&[proj.as_str()], json!({}));
    add_to_prefs_allow(&b.data, &proj).unwrap();
    assert_eq!(b.wake(&proj), Ok(()));
    remove_from_prefs_allow(&b.data, &format!("{proj}/")).unwrap();
    let cfg = b.env.build_at(b.file.clone(), true, &b.home);
    assert_eq!(crate::bridge::launcher::closed_reason_of(&cfg), Some(crate::bridge::launcher::CLOSED_NO_CWD));
}

#[cfg(unix)]
#[test]
fn _8226_用別名移除_真正的資料夾也擋() {
    let b = setup(&[], json!({}));
    let real = b.dir("real");
    let alias = b.home.join("alias");
    std::os::unix::fs::symlink(&real, &alias).unwrap();
    let alias = alias.to_string_lossy().into_owned();
    add_to_prefs_allow(&b.data, &alias).unwrap();
    assert_eq!(b.wake(&real), Ok(()));
    remove_from_prefs_allow(&b.data, &alias).unwrap();
    assert!(blocked(b.wake(&real)));
    assert!(blocked(b.wake(&alias)));
    add_validated(&b.data, &real, false).unwrap();
    assert_eq!(b.wake(&alias), Ok(()), "用真正的路徑加回來也算");
}
