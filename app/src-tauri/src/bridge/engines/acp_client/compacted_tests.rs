use super::compacted::{Compacted, Packed};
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
pub(crate) fn named(dir: &tempfile::TempDir, program: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.path().join(program);
    std::fs::write(&path, "#!/bin/sh\nexec node \"$@\"\n").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path.display().to_string()
}

#[cfg(unix)]
#[tokio::test]
async fn _9229_mcode_用量掉下來_算壓縮一次_再漲回去不算_換對話從零算() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().display().to_string();
    let c = fake_client_as(&named(&dir, "mcode"), &dir, "", &[], Arc::new(|_| {}));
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

#[cfg(unix)]
#[tokio::test]
async fn _9229_mcode_用量只寫在回覆裡_掉下來一樣算壓縮一次() {
    let dir = tempfile::tempdir().unwrap();
    let env = [("FAKE_ACP_META_USAGE", "1"), ("FAKE_ACP_MODELS", "m"), ("FAKE_ACP_MODEL_LIMITS", "m=512000")];
    let c = fake_client_as(&named(&dir, "mcode"), &dir, "", &env, Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    for (used, times) in [(505_005, None), (15_005, Some(1)), (20_005, Some(1))] {
        c.prompt(&sid, &format!("@@META {used}"), 10_000).await.unwrap();
        assert_eq!((c.context_read(&sid), c.compacted(&sid).map(|s| s.times)), (ContextRead::Known(used, 512_000), times));
    }
    c.stop();
}

#[cfg(unix)]
#[tokio::test]
async fn _1918_接回同一段對話_壓縮次數接著數_讀到用量前先不判斷_沒有紀錄的不寫成總數() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().display().to_string();
    let env = [("FAKE_ACP_STATE", cwd.as_str()), ("FAKE_ACP_LOAD", "1")];
    let open = |program: &str| fake_client_as(&named(&dir, program), &dir, "", &env, Arc::new(|_| {}));
    let c = open("mcode");
    c.initialize().await.unwrap();
    let sid = c.new_session(&cwd).await.unwrap();
    assert_eq!((c.compactions(&sid), c.compacted(&sid)), (Some(0), None), "新對話從零開始數");
    for (used, times) in [(505_005, 0), (15_005, 1)] {
        c.prompt(&sid, &format!("@@USED {used},512000"), 10_000).await.unwrap();
        assert_eq!(c.compactions(&sid), Some(times));
    }
    c.stop();
    for (kept, total, seen) in [(Some(1), Some(2), 2), (None, None, 1)] {
        let c = open("mcode");
        c.initialize().await.unwrap();
        c.load_session(&sid, &cwd).await.unwrap();
        c.carry_on(&sid, kept);
        assert_eq!((c.compactions(&sid), c.compacted(&sid)), (kept, None), "還沒讀到用量");
        c.prompt(&sid, "@@USED 480000,512000", 10_000).await.unwrap();
        assert_eq!(c.compacted(&sid).map(|s| (u64::from(s.times), s.last_ms, s.read_ms > 0)), kept.map(|n| (n, 0, true)));
        c.prompt(&sid, "@@USED 15005,512000", 10_000).await.unwrap();
        assert_eq!((c.compactions(&sid), c.compacted(&sid).unwrap().times), (total, seen), "{kept:?}");
        c.stop();
    }
    let c = open("grok");
    c.initialize().await.unwrap();
    c.load_session(&sid, &cwd).await.unwrap();
    c.carry_on(&sid, Some(3));
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    assert_eq!(c.compactions(&sid), Some(4), "會自己說的也接著數");
    c.stop();
}

#[tokio::test]
async fn _1918_不知道怎麼看壓縮的程式_不報次數() {
    let dir = tempfile::tempdir().unwrap();
    let c = fake_client_env(&dir, "", &[], Arc::new(|_| {}));
    c.initialize().await.unwrap();
    let sid = c.new_session(&dir.path().display().to_string()).await.unwrap();
    assert_eq!(c.compactions(&sid), None);
    c.prompt(&sid, "@@COMPACT", 10_000).await.unwrap();
    assert_eq!((c.compacted(&sid).map(|s| s.times), c.compactions(&sid)), (Some(1), None));
    c.carry_on(&sid, Some(2));
    assert_eq!(c.compactions(&sid), None);
    c.stop();
}

#[test]
fn _1918_接回時重播的舊用量不再算一次() {
    let p = Packed::of_program("mcode");
    let replay = || p.read("s", Some(ContextRead::Known(505_005, 512_000)), ContextRead::Known(15_005, 512_000));
    replay();
    p.carry_on("s", Some(1));
    assert_eq!((p.whole_talk("s"), p.of("s")), (Some(1), None));
    replay();
    p.carry_on("s", None);
    assert_eq!((p.whole_talk("s"), p.of("s")), (None, None));
    p.carry_on("s", Some(u64::MAX));
    assert_eq!(p.whole_talk("s"), Some(u32::MAX.into()), "太大就停在上限，不變回零");
    assert_eq!(Compacted::counted(u64::MAX, 1).map(|c| c.times), Some(u32::MAX));
}
