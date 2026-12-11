use super::pair_cmd::*;
use super::record;
use crate::bridge;
use crate::device_id;
use crate::device_relay::pair;
use std::cell::Cell;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

const NOW: u64 = 1_800_000_000_000;

struct Probe {
    published: Cell<u32>,
    publish_ok: bool,
}

fn run(dir: &Path, cmd: PairCmd, partner: bool, probe: &Probe, owner: Option<u32>) -> Result<String, String> {
    let publish = || {
        probe.published.set(probe.published.get() + 1);
        if probe.publish_ok { Ok(()) } else { Err("down".to_string()) }
    };
    let owner_of = move |_: &Path| owner;
    let load = |d: &Path| device_id::load_or_create(d, &crate::auth::PlainFile);
    execute(cmd, &Setup { dir, node: "NODE1", now_ms: NOW, partner_window: partner, service_uid: 1000, owner_of: &owner_of, publish: &publish, load_key: &load })
}

fn probe() -> Probe {
    Probe { published: Cell::new(0), publish_ok: true }
}

fn managed() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    bridge::update_settings(d.path(), |s| s.allow_remote_launch = true).unwrap();
    d
}

#[test]
fn 夥伴視窗裡執行_拒絕並講白話原因_什麼都不建() {
    let d = managed();
    let p = probe();
    let e = run(d.path(), PairCmd::Pair, true, &p, None).unwrap_err();
    assert!(e.contains("夥伴視窗") && e.contains("SSH"), "{e}");
    assert_eq!(p.published.get(), 0);
    assert!(!d.path().join(record::FILE).exists());
    assert!(!device_id::live::key_exists(d.path()), "拒絕時不建金鑰");
}

#[test]
fn 夥伴視窗的記號是終端模組設的兩個變數() {
    assert!(in_partner_window(|v| v == "WEZTERM_PANE"));
    assert!(in_partner_window(|v| v == "WEZTERM_UNIX_SOCKET"));
    assert!(!in_partner_window(|_| false));
    assert_eq!(MARKER_VARS, ["WEZTERM_PANE", "WEZTERM_UNIX_SOCKET"]);
}

#[test]
fn 遠端管理沒開_說明怎麼開_不產碼不建金鑰() {
    let d = tempfile::tempdir().unwrap();
    let p = probe();
    let e = run(d.path(), PairCmd::Pair, false, &p, None).unwrap_err();
    assert!(e.contains("asn-bridge remote on"), "{e}");
    assert!(!d.path().join(record::FILE).exists());
    assert!(!device_id::live::key_exists(d.path()));
    assert_eq!(p.published.get(), 0);
}

#[test]
fn 用別的帳號執行_請改用服務帳號() {
    let d = managed();
    let e = run(d.path(), PairCmd::Pair, false, &probe(), Some(4242)).unwrap_err();
    assert!(e.contains("sudo -u"), "{e}");
    assert!(!d.path().join(record::FILE).exists());
}

#[test]
fn 配對成功_印指紋與四組配對碼_紀錄權限_上傳一次_記錄不含碼() {
    let d = managed();
    let p = probe();
    let out = run(d.path(), PairCmd::Pair, false, &p, Some(1000)).unwrap();
    assert_eq!(p.published.get(), 1);
    let key = device_id::load_or_create(d.path(), &crate::auth::PlainFile).unwrap();
    assert!(out.contains(&device_id::fp_grouped(&key.public_b64())), "{out}");
    assert!(out.contains("節點代號 NODE1") && out.contains("10 分鐘") && out.contains("只能用一次"), "{out}");
    let shown = out.lines().find_map(|l| l.strip_prefix("配對碼：")).unwrap();
    let groups: Vec<&str> = shown.split('-').collect();
    assert_eq!(groups.len(), 4);
    assert!(groups.iter().all(|g| g.len() == 4));
    let code = pair::normalise(shown).unwrap();
    match record::peek(d.path(), NOW + 1).unwrap() {
        record::Peek::Live(l) => assert_eq!(l.code.as_str(), code.as_str()),
        _ => panic!("紀錄要在"),
    }
    assert_eq!(std::fs::metadata(d.path().join(record::FILE)).unwrap().permissions().mode() & 0o777, 0o600);
    let log = std::fs::read_to_string(d.path().join("bridge.log")).unwrap();
    assert!(log.contains("remote pair issued"), "{log}");
    assert!(!log.contains(code.as_str()) && !log.contains(shown) && !log.contains(&key.public_b64()), "記錄不能有碼與公鑰：{log}");
}

#[test]
fn 上傳公鑰失敗_不產碼_講白話() {
    let d = managed();
    let p = Probe { published: Cell::new(0), publish_ok: false };
    let e = run(d.path(), PairCmd::Pair, false, &p, None).unwrap_err();
    assert!(e.contains("沒有上傳成功") && !e.contains("down"), "{e}");
    assert!(!d.path().join(record::FILE).exists());
}

#[test]
fn 再執行一次_換新碼_舊碼作廢() {
    let d = managed();
    let a = run(d.path(), PairCmd::Pair, false, &probe(), None).unwrap();
    let b = run(d.path(), PairCmd::Pair, false, &probe(), None).unwrap();
    let code_of = |o: &str| pair::normalise(o.lines().find_map(|l| l.strip_prefix("配對碼：")).unwrap()).unwrap().to_string();
    assert_ne!(code_of(&a), code_of(&b));
    match record::peek(d.path(), NOW + 1).unwrap() {
        record::Peek::Live(l) => assert_eq!(l.code.as_str(), code_of(&b)),
        _ => panic!(),
    }
}

#[test]
fn 指紋命令_唯讀_沒有金鑰不會建() {
    let d = tempfile::tempdir().unwrap();
    let e = run(d.path(), PairCmd::Fingerprint, false, &probe(), None).unwrap_err();
    assert!(e.contains("還沒有設備金鑰"), "{e}");
    assert!(!device_id::live::key_exists(d.path()));
}

#[test]
fn 指紋命令_有金鑰就印同一個指紋_不產碼不上傳() {
    let d = managed();
    run(d.path(), PairCmd::Pair, false, &probe(), None).unwrap();
    std::fs::remove_file(d.path().join(record::FILE)).unwrap();
    let p = probe();
    let out = run(d.path(), PairCmd::Fingerprint, true, &p, None).unwrap();
    let key = device_id::load_or_create(d.path(), &crate::auth::PlainFile).unwrap();
    assert!(out.contains(&device_id::fp_grouped(&key.public_b64())));
    assert!(!out.contains("配對碼"));
    assert_eq!(p.published.get(), 0);
    assert!(!d.path().join(record::FILE).exists());
}

#[test]
fn 兩個程序同時建設備金鑰_只有一把留下_兩邊拿到同一把() {
    let d = tempfile::tempdir().unwrap();
    let dir = d.path().to_path_buf();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
    let handles: Vec<_> = (0..8)
        .map(|_| {
            let (dir, b) = (dir.clone(), barrier.clone());
            std::thread::spawn(move || {
                b.wait();
                device_id::load_or_create(&dir, &crate::auth::PlainFile).unwrap().public_b64()
            })
        })
        .collect();
    let pubs: Vec<String> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    assert!(pubs.windows(2).all(|w| w[0] == w[1]), "{pubs:?}");
    assert_eq!(device_id::load_or_create(&dir, &crate::auth::PlainFile).unwrap().public_b64(), pubs[0]);
    let leftovers: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    assert_eq!(leftovers, vec!["device_key.bin".to_string()], "沒有留下暫存檔");
}

#[test]
fn 公鑰上傳了但沒有金鑰庫_看畫面照樣被擋_入口文字不變() {
    let d = managed();
    let p = probe();
    run(d.path(), PairCmd::Pair, false, &p, None).unwrap();
    assert_eq!(p.published.get(), 1);
    assert!(!device_id::can_be_viewed_here(d.path()), "只靠檔案權限的金鑰不能讓別台看畫面");
    assert_eq!(device_id::NOT_VIEWABLE_HERE, "這台目前不能讓別台看畫面");
}
