use super::*;

pub(super) type Seats = HashMap<String, Seat>;

pub(super) async fn tick(home: &Path, user_home: &Path, seats: &mut Seats, now_ms: i64, free_bytes: Option<u64>, log: &(impl Fn(String) + Sync)) {
    let s = load_settings(home);
    store(|st| st.retain(&s));
    read_sources(&SOURCES, &Place { home, user_home, now_ms, free_bytes }, &s, seats, log).await;
}

pub async fn run_loop(home: PathBuf, user_home: PathBuf, free_bytes: impl Fn() -> Option<u64>, log: impl Fn(String) + Sync) {
    let mut seats = Seats::default();
    let mut seen = CHANGES.load(std::sync::atomic::Ordering::SeqCst);
    loop {
        // 設定頁動過：換了 key、重新打開都不用等退避。失敗原因也清掉，下一次讀取再算。
        let now_changes = CHANGES.load(std::sync::atomic::Ordering::SeqCst);
        if now_changes != seen {
            seen = now_changes;
            seats = Seats::default();
            FAILURES.lock().unwrap_or_else(|e| e.into_inner()).clear();
        }
        let now_ms = crate::heartbeat::now_ms() as i64;
        tick(&home, &user_home, &mut seats, now_ms, free_bytes(), &log).await;
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    }
}
