use super::*;
use tempfile::TempDir;

const T: Duration = Duration::from_secs(5000);
const HOUR: Duration = Duration::from_secs(3600);
const MS: Duration = Duration::from_millis(1);

struct Phone {
    home: TempDir,
    store: Store,
}

impl Phone {
    fn new() -> Phone {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join(MARKER_DIR)).unwrap();
        let phone = Phone { home, store: Store::default() };
        phone.shell("12 first 40");
        phone
    }

    fn shell(&self, text: &str) {
        std::fs::write(self.home.path().join(MARKER_DIR).join(LOCKS_FILE), text).unwrap();
    }

    fn start(&mut self, scope: Scope, node: &str, now: Duration) -> bool {
        self.store.gate_start(self.home.path(), scope, node, None, now, |_| panic!("沒帶憑證不碰憑證檔")).is_ok()
    }

    fn verify(&mut self, action: Action, node: &str, now: Duration) {
        let scope = if action == Action::Input { Scope::Input } else { Scope::View };
        let c = self.store.issue(action, node, now, |b| b.fill(7));
        let _ = self.store.gate_start(self.home.path(), scope, node, Some(&c), now, |_| true).unwrap();
    }

    fn free(&self, now: Duration) -> bool {
        granted_at(self.home.path(), now)
    }
}

#[test]
fn 驗一次整支手機都算_每台電腦看和打字都不用再驗() {
    for first in [Action::Screen, Action::Input] {
        let mut p = Phone::new();
        for node in ["pc", "pc2"] {
            assert!(!p.start(Scope::View, node, T) && !p.start(Scope::Input, node, T), "還沒驗過 {node}");
        }
        p.verify(first, "pc", T);
        for node in ["pc", "pc2", "沒看過的"] {
            assert!(p.start(Scope::View, node, T + MS) && p.start(Scope::Input, node, T + MS), "{first:?} {node}");
        }
    }
}

#[test]
fn 鎖屏第十次還不用驗_第十一次要重驗_看和打字不會多扣次數() {
    let mut p = Phone::new();
    p.verify(Action::Screen, "pc", T);
    for n in 0..=10 {
        p.shell(&format!("12 first {}", 40 + n));
        for _ in 0..30 {
            assert!(p.start(Scope::View, "pc", T + MS) && p.start(Scope::Input, "pc", T + MS), "第 {n} 次");
        }
    }
    p.shell("12 first 51");
    assert!(!p.start(Scope::View, "pc", T + MS) && !p.start(Scope::Input, "pc", T + MS));
    p.verify(Action::Input, "pc", T + MS);
    p.shell("12 first 61");
    assert!(p.free(T + MS * 2), "重驗之後重新算十次");
    p.shell("12 first 62");
    assert!(!p.free(T + MS * 2));
}

#[test]
fn 一小時前一毫秒還算_剛好一小時要重驗_中間用過也不延長() {
    let mut p = Phone::new();
    p.verify(Action::Screen, "pc", T);
    assert!(p.start(Scope::Input, "pc2", T + HOUR / 2));
    assert!(p.start(Scope::View, "pc", T + HOUR - MS));
    assert!(!p.start(Scope::View, "pc", T + HOUR) && !p.start(Scope::Input, "pc", T + HOUR));
    assert!(!p.free(T - MS), "開機時間比驗的那刻還早：重開機過");
}

#[test]
fn App被關掉再開_一小時內不用重驗_用掉的次數接著算() {
    let mut p = Phone::new();
    p.verify(Action::Screen, "pc", T);
    p.shell("12 first 48");
    let mut p = Phone { home: p.home, store: Store::default() };
    assert!(p.start(Scope::Input, "pc", T + HOUR - MS));
    p.shell("12 first 51");
    assert!(!p.start(Scope::Input, "pc", T + MS), "關掉前的八次也算");
}

#[test]
fn 手機重新開機_次數檔不見或壞掉_次數變少_都要重驗() {
    let mut p = Phone::new();
    p.verify(Action::Screen, "pc", T);
    for bad in ["13 second 40", "12 second 40", "", "12 first", "12 first x", "12  40", "12 first 39", "12 first 40 1", "12 first -1"] {
        p.shell(bad);
        assert!(!p.free(T + MS), "{bad:?}");
    }
    p.shell("12 first 40");
    assert!(p.free(T + MS));
    std::fs::remove_file(p.home.path().join(MARKER_DIR).join(LOCKS_FILE)).unwrap();
    assert!(!p.free(T + MS));
    let c = p.store.issue(Action::Screen, "pc", T, |b| b.fill(7));
    let kept = p.store.gate_start(p.home.path(), Scope::View, "pc", Some(&c), T + MS, |_| true).unwrap();
    assert!(kept.unwrap_err().contains("lock count"), "外殼沒在數鎖屏：這次照樣開，留得下原因");
    assert!(!p.free(T + MS * 2), "下次要再驗");
}

#[test]
fn 紀錄壞掉要重驗_記住忘記重新記住驗過的不算() {
    let mut p = Phone::new();
    for action in [Action::Confirm, Action::Forget, Action::Restore] {
        let c = p.store.issue(action, "pc", T, |b| b.fill(9));
        assert!(p.store.redeem(action, "pc", &c, T, |_| true));
        assert!(!p.free(T), "{action:?}");
    }
    p.verify(Action::Screen, "pc", T);
    let file = p.home.path().join(MARKER_DIR).join(GRANT_FILE);
    for bad in ["", "{}", "{\"boot\":\"first\",\"issued_ms\":5000000}"] {
        std::fs::write(&file, bad).unwrap();
        assert!(!p.free(T + MS), "{bad:?}");
    }
}

#[test]
fn 真的命令路徑_憑證檔和時鐘都是真的_撤銷後要重驗_沒有紀錄時撤銷不算錯() {
    let p = Phone::new();
    let dir = p.home.path();
    let c = issue(Action::Screen, "grant-live-pc").unwrap();
    assert!(gate_start(dir, Scope::View, "grant-live-pc", Some(&c)).is_err(), "外殼還沒寫憑證檔");
    std::fs::write(dir.join(MARKER_DIR).join(hash_hex(&c)), "1").unwrap();
    assert_eq!(gate_start(dir, Scope::View, "grant-live-pc", Some(&c)), Ok(Ok(())));
    assert!(granted(dir));
    drop_node("grant-live-pc");
    assert_eq!(gate_start(dir, Scope::Input, "別台", None), Ok(Ok(())));
    revoke_grant(dir).unwrap();
    revoke_grant(dir).unwrap();
    assert!(!granted(dir) && gate_start(dir, Scope::Input, "別台", None).is_err());
}

#[test]
fn 畫面能存的檔只有固定幾種_寫不到驗過的紀錄和鎖屏次數() {
    for name in [GRANT_FILE, LOCKS_FILE, "consent/grant", "../consent/grant", "consent\\grant", "consent/locks"] {
        assert!(crate::settings::RawName::parse(name).is_err(), "{name}");
    }
}

fn live_phone() -> (Phone, RemoteViews) {
    let p = Phone::new();
    Grant::save(p.home.path(), crate::boottime::now_boot()).unwrap();
    let views = RemoteViews::default();
    views.add("v").unwrap();
    (p, views)
}

#[test]
fn 開著的那一次_鎖屏第十次回來接著看_第十一次回來就結束要重驗() {
    let (p, views) = live_phone();
    let dir = p.home.path();
    for n in 1..=10 {
        set_paused(dir, &views, "v", true);
        assert_eq!(views.want("v"), Want::Paused);
        p.shell(&format!("12 first {}", 40 + n));
        set_paused(dir, &views, "v", false);
        assert_eq!(views.want("v"), Want::Watching, "第 {n} 次");
    }
    set_paused(dir, &views, "v", true);
    p.shell("12 first 51");
    set_paused(dir, &views, "v", false);
    assert_eq!(views.want("v"), Want::Ended);
    assert_eq!(views.take_end("v").as_deref(), Some(VERIFY_AGAIN));
    assert!(crate::view_remote::end_text(VERIFY_AGAIN).contains("再驗一次"));
}

#[tokio::test(start_paused = true)]
async fn 開著的那一次_畫面沒通知回來也會自己結束_還在期限內不會停() {
    let (p, views) = live_phone();
    let views = std::sync::Arc::new(views);
    let watch = tokio::spawn(end_when_over(p.home.path().to_path_buf(), views.clone(), "v".into()));
    p.shell("12 first 50");
    tokio::time::sleep(OVER_CHECK_EVERY * 30).await;
    assert_eq!(views.want("v"), Want::Watching);
    p.shell("12 first 51");
    tokio::time::sleep(OVER_CHECK_EVERY * 2).await;
    assert_eq!(views.want("v"), Want::Ended);
    assert_eq!(views.take_end("v").as_deref(), Some(VERIFY_AGAIN));
    watch.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn 開著的那一次_本人先結束就不改原因_期限的檢查跟著停() {
    let (p, views) = live_phone();
    let views = std::sync::Arc::new(views);
    let watch = tokio::spawn(end_when_over(p.home.path().to_path_buf(), views.clone(), "v".into()));
    views.set("v", Want::Ended);
    p.shell("12 first 51");
    watch.await.unwrap();
    assert_eq!(views.take_end("v"), None);
}
