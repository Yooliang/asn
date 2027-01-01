//! 背景讀取的迴圈：每一輪該讀哪些、記下結果、定時重來。
use super::*;

// ---------- 定時讀取 ----------
#[derive(Default)]
pub(super) struct Gates {
    pub(super) grok: Gate,
    pub(super) grok_tried: Option<i64>,
    pub(super) agy: Gate,
    pub(super) agy_stopped: Option<i64>,
    pub(super) minimax: HashMap<String, Gate>,
    pub(super) extra_claude: HashMap<String, Gate>,
    pub(super) muse: (Gate, String),
}

pub(super) fn note(log: &(impl Fn(String) + Sync), gate: &mut Gate, who: &str, f: &Failure, now_ms: i64, mark: Option<i64>) {
    let (key, src) = if who == "Grok" { ("grok", Source::Grok) } else { ("agy", Source::Gemini) };
    set_failure(key, Some(f.user_text(src)));
    if gate.failure(f, now_ms, mark) {
        log(format!("額度讀取 {who}：{}", f.text()));
    }
}

pub(super) fn note_minimax(log: &(impl Fn(String) + Sync), gate: &mut Gate, email: &str, f: &Failure, now_ms: i64) {
    set_failure(&format!("minimax:{email}"), Some(f.user_text(Source::MiniMax)));
    if gate.failure(f, now_ms, None) {
        log(format!("額度讀取 MiniMax：{}", f.text()));
    }
}

#[derive(Default)]
pub(super) struct AgyEnv {
    pub(super) watch: AgyWatch,
    pub(super) bin: Option<PathBuf>,
}

pub(super) async fn tick(home: &Path, grok_home: &Path, gates: &mut Gates, agy: &AgyEnv, now_ms: i64,free_bytes: Option<u64>, log: &(impl Fn(String) + Sync)) {
    let s = load_settings(home);
    store(|st| st.retain(&s));
    if s.grok_usage {
        let path = grok_home.join(".grok").join("auth.json");
        let mark = modified_ms(&path);
        if gates.grok.fails > 0 && mark.is_some() && mark != gates.grok_tried {
            gates.grok = Gate::default();
        }
        if gates.grok.due(now_ms, mark) {
            gates.grok_tried = mark;
            match std::fs::read(&path).ok().as_deref().and_then(grok_login) {
                None => note(log, &mut gates.grok, "Grok", &Failure::Other("沒有登入資料".into()), now_ms, mark),
                Some((email, key)) => match read_grok(&key, now_ms).await {
                    Ok((w, shape)) => {
                        if let Some(shape) = shape {
                            log(format!("額度讀取 Grok：重置時間的格式不認得（形狀 {shape}）"));
                        }
                        gates.grok.success(now_ms);
                        set_failure("grok", None);
                        store(|st| st.grok.insert(email, (w, now_ms)));
                    }
                    Err(f) => note(log, &mut gates.grok, "Grok", &f, now_ms, mark),
                },
            }
        }
    }
    for email in &s.minimax {
        let gate = gates.minimax.entry(email.clone()).or_default();
        // key 在憑證管理員看不到修改時間：被拒後要重開 ASN 或換 key（設定畫面會清掉這個狀態）才再試
        if !gate.due(now_ms, None) {
            continue;
        }
        match minimax_key(email) {
            None => note_minimax(log, gate, email, &Failure::Other("找不到 key".into()), now_ms),
            Some(key) => match read_minimax(&key, now_ms).await {
                Ok(w) => {
                    gate.success(now_ms);
                    set_failure(&format!("minimax:{email}"), None);
                    store(|st| st.minimax.insert(email.clone(), (w, now_ms)));
                }
                Err(f) => note_minimax(log, gate, email, &f, now_ms),
            },
        }
    }
    // 空記憶體不夠：跳過這一輪，不算失敗，下一分鐘再看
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
    if !s.agy_usage {
        return;
    }
    if gates.agy_stopped.is_some_and(|at| agy.watch.replied_at > at || terminal_read_since(home, at)) {
        gates.agy = Gate::default();
        gates.agy_stopped = None;
        set_failure("agy", None);
    }
    let Some(bin) = &agy.bin else { return };
    if !agy.watch.eligible(now_ms) || agy_paused(free_bytes) || !gates.agy.due(now_ms, None) {
        return;
    }
    match read_agy(home, bin, now_ms).await {
        Ok(()) => {
            gates.agy.success(now_ms);
            set_failure("agy", None);
        }
        Err(f) => {
            if f == Failure::Auth {
                gates.agy_stopped = Some(now_ms);
            }
            note(log, &mut gates.agy, "agy", &f, now_ms, None);
        }
    }
    if agy_log_path(home).exists() {
        log("額度讀取 agy：暫存的執行紀錄刪不掉".into());
    }
}

pub async fn run_loop(home: PathBuf, grok_home: PathBuf, muse: Option<Muse>, free_bytes: impl Fn() -> Option<u64>, log: impl Fn(String) + Sync) {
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
        if let Some(muse) = &muse {
            muse.tick(&mut gates.muse, now_ms, &log).await;
        }
        let watch = agy_watch();
        let bin = if watch.eligible(now_ms) { crate::agent_tools::resolve_binary("agy") } else { None };
        tick(&home, &grok_home, &mut gates, &AgyEnv { watch, bin }, now_ms, free_bytes(), &log).await;
        tokio::time::sleep(std::time::Duration::from_secs(60)).await;
    }
}
