use super::*;

#[derive(Default)]
pub(super) struct Gates {
    pub(super) seats: HashMap<String, Seat>,
    pub(super) extra_claude: HashMap<String, Gate>,
}

pub(super) async fn tick(home: &Path, user_home: &Path, gates: &mut Gates, now_ms: i64, free_bytes: Option<u64>, log: &(impl Fn(String) + Sync)) {
    let s = load_settings(home);
    store(|st| st.retain(&s));
    read_sources(&SOURCES, &Place { home, user_home, now_ms, free_bytes }, &s, &mut gates.seats, log).await;
    if s.extra_claude_usage {
        for (name, dir) in crate::claude_extra::dirs(home) {
            let gate = gates.extra_claude.entry(name.clone()).or_default();
            let mark = crate::claude_extra::modified_ms(&dir);
            if !gate.due(now_ms, mark) {
                continue;
            }
            match crate::claude_extra::read_dir(home, &name, &dir, s.extra_claude_refresh, now_ms).await {
                Ok((email, w)) => {
                    gate.success(now_ms);
                    set_failure(&format!("claude:{name}"), None);
                    store(|st| st.extra_claude.insert(email, (w, now_ms)));
                }
                Err(f) => {
                    set_failure(&format!("claude:{name}"), Some(f.user_text(Source::ClaudeExtra(&name))));
                    // 換新可能剛改過憑證檔，記號要用失敗後的：沒變就不再試
                    if gate.failure(&f, now_ms, crate::claude_extra::modified_ms(&dir)) {
                        log(format!("額度讀取 Claude 額外帳號 {name}：{}", f.text()));
                    }
                }
            }
        }
    }
}

pub async fn run_loop(home: PathBuf, user_home: PathBuf, free_bytes: impl Fn() -> Option<u64>, log: impl Fn(String) + Sync) {
    let mut gates = Gates::default();
    let mut seen = CHANGES.load(std::sync::atomic::Ordering::SeqCst);
    loop {
        // 設定頁動過：換了 key、重新打開都不用等退避。失敗原因也清掉，下一次讀取再算。
        let now_changes = CHANGES.load(std::sync::atomic::Ordering::SeqCst);
        if now_changes != seen {
            seen = now_changes;
            gates = Gates::default();
            FAILURES.lock().unwrap_or_else(|e| e.into_inner()).clear();
        }
        let now_ms = crate::heartbeat::now_ms() as i64;
        tick(&home, &user_home, &mut gates, now_ms, free_bytes(), &log).await;
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    }
}
