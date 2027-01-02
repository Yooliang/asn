use super::compacted::Packed;
use super::usage_tests::{fake_client_as, fake_client_env};
use super::ContextRead;
use std::sync::Arc;

#[tokio::test]
async fn _1917_程式說壓縮好了才算一次_失敗不算_換對話從零算() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().display().to_string();
    let c = fake_client_env(&dir, "", &[("FAKE_ACP_META_USAGE", "9000")], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&cwd).await.unwrap();
    c.prompt(&sid, "@@NOCOMPACT", 10_000).await.unwrap();
    assert_eq!(c.compacted(&sid), None, "壓縮沒成功不算");
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    let seen = c.compacted(&sid).unwrap();
    assert_eq!((seen.times, c.context_read(&sid)), (2, ContextRead::UsedOnly(9000)));
    assert!(seen.last_ms > 0 && seen.read_ms >= seen.last_ms, "{seen:?}");
    c.new_session(&cwd).await.unwrap();
    assert_eq!(c.compacted(&sid), None);
    c.stop();
}

#[tokio::test]
async fn _1917_壓縮後還沒報新的用量_讀數的時間不往前走() {
    let dir = tempfile::tempdir().unwrap();
    let c = fake_client_env(&dir, "", &[], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    assert_eq!(c.compacted(&sid).map(|s| (s.times, s.read_ms)), Some((1, 0)), "沒有新讀數，不能拿壓縮前的來判斷");
    c.stop();
    let c = fake_client_env(&dir, "800,1000", &[], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    let seen = c.compacted(&sid).unwrap();
    assert!(seen.read_ms >= seen.last_ms, "會隨時報用量的，照它報的時間：{seen:?}");
    c.stop();
}

#[test]
fn _9229_不會說壓縮的程式_用量從過半掉到不到一半才算一次() {
    let known = |used| ContextRead::Known(used, 512_000);
    let times = |command: &str, before: Option<ContextRead>, now: ContextRead| {
        let p = Packed::of_program(command);
        p.read("s", before, now);
        p.of("s").map(|c| (c.times, c.read_ms >= c.last_ms && c.last_ms > 0))
    };
    for command in ["mcode", "C:\\npm\\mcode.cmd", "/opt/bin/mcode"] {
        assert_eq!(times(command, Some(known(505_005)), known(15_005)), Some((1, true)), "{command}");
    }
    for command in ["grok", "agy", "node", "muse"] {
        assert_eq!(times(command, Some(known(505_005)), known(15_005)), None, "{command} 自己會說，或不知道怎麼算");
    }
    for (before, now) in [
        (None, known(15_005)),
        (Some(ContextRead::Unknown), known(15_005)),
        (Some(ContextRead::UsedOnly(505_005)), known(15_005)),
        (Some(known(505_005)), ContextRead::Unknown),
        (Some(known(505_005)), known(0)),
        (Some(known(505_005)), known(400_000)),
        (Some(known(200_000)), known(15_005)),
        (Some(known(15_005)), known(505_005)),
    ] {
        assert_eq!(times("mcode", before, now), None, "{before:?} → {now:?}");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn _9229_mcode_用量掉下來_算壓縮一次_再漲回去不算_換對話從零算() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let mcode = dir.path().join("mcode");
    std::fs::write(&mcode, "#!/bin/sh\nexec node \"$@\"\n").unwrap();
    std::fs::set_permissions(&mcode, std::fs::Permissions::from_mode(0o755)).unwrap();
    let cwd = dir.path().display().to_string();
    let c = fake_client_as(&mcode.display().to_string(), &dir, "", &[], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&cwd).await.unwrap();
    for (used, times) in [(20_005, None), (300_005, None), (505_005, None), (505_005, None), (15_005, Some(1)), (15_005, Some(1)), (480_000, Some(1)), (30_000, Some(2))] {
        c.prompt(&sid, &format!("@@USED {used},512000"), 10_000).await.unwrap();
        assert_eq!(c.compacted(&sid).map(|s| s.times), times, "{used}");
    }
    let seen = c.compacted(&sid).unwrap();
    assert!(seen.read_ms >= seen.last_ms && seen.last_ms > 0, "{seen:?}");
    c.new_session(&cwd).await.unwrap();
    assert_eq!(c.compacted(&sid), None);
    c.stop();
}
