use super::mux_watch::Watch;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Sealed {
    Forgotten,
    KeptForNextStart,
}

#[derive(Debug, Default)]
struct Inner {
    sealed: Option<Sealed>,
    refused: bool,
    failing: bool,
}

#[derive(Debug, Default)]
pub struct WatchLedger {
    inner: Mutex<Inner>,
}

pub fn left_for_next_start(watch: &Watch) -> bool {
    watch.ledger.as_ref().is_some_and(|l| l.left_for_next_start())
}

impl WatchLedger {
    pub fn new() -> WatchLedger {
        WatchLedger::default()
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn seal(&self, how: Sealed) {
        self.lock().sealed = Some(how);
    }

    fn left_for_next_start(&self) -> bool {
        let g = self.lock();
        g.refused && g.sealed == Some(Sealed::KeptForNextStart)
    }

    fn write_watch(&self, file: &Path, watch: &Watch) -> Option<String> {
        let mut g = self.lock();
        if g.sealed.is_some() {
            g.refused = true;
            return None;
        }
        put(file, serde_json::to_string(watch), &mut g.failing).1
    }
}

/// 監看寫狀態檔的唯一入口（#2578 P1a-1）。`watch_at` 一律蓋成 `now_ms`（牆上時間、毫秒）。
/// 掛了共用紀錄就在它的鎖裡寫（封存後不寫）。回這一次記下的那一行（沒記就是 None）
pub fn write_state(file: &Path, watch: &mut Watch, now_ms: u64) -> Option<String> {
    watch.watch_at = Some(now_ms);
    match watch.ledger.clone() {
        Some(ledger) => ledger.write_watch(file, watch),
        None => {
            let text = serde_json::to_string(&*watch);
            put(file, text, &mut watch.write_failing).1
        }
    }
}

/// 全專案唯一真的寫監看狀態檔的地方。呼叫很頻繁，所以寫失敗只在「成功→失敗」那一次記一行、恢復時再記一行；
/// 紀錄只放錯誤種類與系統代碼，不放路徑與內容。回（寫成功了嗎, 這一次記下的那一行）
fn put(file: &Path, text: serde_json::Result<String>, failing: &mut bool) -> (bool, Option<String>) {
    let failed: Option<String> = match text {
        // 監看狀態（看過哪些、斷了哪些），掉了下一輪重建：純狀態
        Ok(t) => crate::settings::atomic::write(file, t.as_bytes(), crate::settings::atomic::STATE)
            .err()
            .map(|e| format!("{:?}，系統代碼 {}", e.kind(), e.raw_os_error().map_or_else(|| "無".to_string(), |c| c.to_string()))),
        Err(e) => Some(format!("內容轉不成文字（{:?}）", e.classify())),
    };
    let ok = failed.is_none();
    let was_failing = std::mem::replace(failing, !ok);
    let line = match failed {
        Some(why) if !was_failing => Some(format!("監看狀態檔寫不進去：{why}（恢復前不重複記）")),
        None if was_failing => Some("監看狀態檔已恢復寫入".to_string()),
        _ => None,
    };
    if let Some(l) = &line {
        elog!("{l}");
    }
    (ok, line)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::mux_watch::{note_user_quit, pending_split, Observed, STATE_FILE};
    use serde_json::Value;
    use std::path::PathBuf;
    use std::sync::Arc;

    const OLD: &str = r#"{"seen":{"mux":[100,20000000],"partners":[{"id":"p_00000000000000000001","label":"甲"}],"at":0},"last_resume_at":7,"lost":[{"id":"p_00000000000000000002","label":"乙"}],"lost_at":1000,"exited":[]}"#;
    const OLD_WITH_DROPPED: &str = r#"{"seen":{"mux":[100,20000000],"partners":[{"id":"p_00000000000000000001","label":"甲"}],"parked":[{"id":"p_00000000000000000003","label":"丙"}],"at":0},"last_resume_at":7,"lost":[{"id":"p_00000000000000000002","label":"乙"}],"lost_at":1000,"exited":[],"watch_at":1500,"ledger":{"v":1,"boot":5000000,"events":[{"seq":1,"at":1,"basis":{"kind":"closed","row":"1","name":"甲"}}]}}"#;

    fn obs(name: &str) -> Observed {
        Observed { live: Some((100, 20_000_000)), partners: vec![name.into()], ..Default::default() }
    }

    fn saved(f: &Path) -> Value {
        serde_json::from_str(&std::fs::read_to_string(f).unwrap()).unwrap()
    }

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(STATE_FILE);
        (d, f)
    }

    #[test]
    fn _3157_舊版寫的狀態檔帶_ledger_與_seen_parked_讀得進_下次寫入拿掉這兩欄() {
        let (_d, f) = setup();
        std::fs::write(&f, OLD_WITH_DROPPED).unwrap();
        let (lost, recent) = pending_split(&f, 2_000);
        let labels = |v: Vec<crate::launch::mux_watch::Member>| v.into_iter().map(|m| m.label).collect::<Vec<_>>();
        assert_eq!((labels(lost), labels(recent)), (vec!["乙".to_string()], vec!["甲".to_string()]), "還沒接回與新鮮名單照舊讀得到");
        let mut w = Watch::load(&f, None);
        assert!(w.has_record(), "記著的服務讀得回來");
        w.attach(Arc::new(WatchLedger::new()));
        w.tick(&obs("甲"), 3_000);
        assert_eq!(write_state(&f, &mut w, 3_000), None);
        let v = saved(&f);
        assert!(v.get("ledger").is_none() && v["seen"].get("parked").is_none(), "{v}");
        assert_eq!((v["lost"][0]["label"].as_str(), v["last_resume_at"].as_u64(), v["watch_at"].as_u64()), (Some("乙"), Some(7), Some(3_000)), "{v}");
        assert_eq!(v["seen"]["partners"][0]["label"].as_str(), Some("甲"), "{v}");
    }

    #[test]
    fn _3157_掛上鎖的寫入失敗只記一次_恢復再記一次() {
        let d = tempfile::tempdir().unwrap();
        let work = d.path().join("work");
        let f = work.join(STATE_FILE);
        let mut w = Watch::default();
        w.attach(Arc::new(WatchLedger::new()));
        std::fs::write(&work, "x").unwrap();
        assert!(write_state(&f, &mut w, 1).is_some_and(|l| l.contains("寫不進去")));
        assert_eq!(write_state(&f, &mut w, 2), None, "連續失敗不重複記");
        std::fs::remove_file(&work).unwrap();
        assert!(write_state(&f, &mut w, 3).is_some_and(|line| line.contains("已恢復")));
        assert_eq!(saved(&f)["watch_at"].as_u64(), Some(3));
    }

    #[test]
    fn _2578_p1_本人結束後不再寫回() {
        let (d, f) = setup();
        let l = Arc::new(WatchLedger::new());
        let mut w = Watch::default();
        w.attach(l.clone());
        write_state(&f, &mut w, 1);
        assert!(f.exists(), "前提");
        note_user_quit(d.path(), Some(&l), None);
        assert!(!f.exists());
        assert_eq!(write_state(&f, &mut w, 2), None, "進行中那一輪的監看寫入");
        assert!(!f.exists());
        for ledger in [Some(WatchLedger::new()), None] {
            std::fs::write(&f, OLD).unwrap();
            note_user_quit(d.path(), ledger.as_ref(), None);
            assert!(!f.exists());
        }
    }

    #[test]
    fn _2578_p1_鎖毒化後照樣能寫能封存() {
        let (_d, f) = setup();
        let l = Arc::new(WatchLedger::new());
        let crashed: Result<(), _> = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _g = l.lock();
            panic!("拿著鎖當掉");
        }));
        assert!(crashed.is_err() && l.inner.is_poisoned(), "前提：鎖毒化了");
        let mut w = Watch::default();
        w.attach(l.clone());
        write_state(&f, &mut w, 1);
        assert_eq!(saved(&f)["watch_at"].as_u64(), Some(1));
        l.seal(Sealed::Forgotten);
        assert!(l.lock().sealed.is_some());
    }

    #[test]
    fn _2578_p1_守門_監看狀態檔只有一支寫檔函式() {
        use crate::settings::src_scan::{prod_files, strip_comments};
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let files: crate::key_tables::SourcePathMap<String> = prod_files(&root).into_iter().map(|(rel, prod)| (rel, strip_comments(&prod))).collect();
        let having = |needle: &str| -> Vec<String> { files.iter().filter(|(_, p)| p.contains(needle)).map(|(r, _)| r.clone()).collect() };
        let words = |p: &str| p.split(|c: char| !(c.is_alphanumeric() || c == '_')).filter(|w| *w == "STATE_FILE").count();
        let prod = |rel: &str| files.get(rel).map(String::as_str).expect("掃得到這支檔");
        assert_eq!(having(STATE_FILE), ["launch/mux_watch.rs"]);
        let named: Vec<&str> = files.iter().filter(|(_, p)| words(p) > 0).map(|(r, _)| r.as_str()).collect();
        assert_eq!(named, ["bridge/core/mux_notice.rs", "device/node_rotate.rs", "launch/mux_watch.rs", "launch/stuck_prompt.rs", "launch/term/watch.rs", "launch/wezterm_fetch.rs", "launch/wezterm_fetch/fail_state.rs"], "多了用到這個詞的檔：確認它沒有寫監看狀態檔再登記");
        for rel in ["device/node_rotate.rs", "launch/stuck_prompt.rs", "launch/wezterm_fetch/fail_state.rs"] {
            assert!(prod(rel).contains("const STATE_FILE: &str = ") && !prod(rel).contains("mux_watch"), "{rel}");
        }
        let term_all: String = files.iter().filter(|(r, _)| r.as_str() == "launch/term.rs" || r.starts_with("launch/term/")).map(|(_, p)| p.as_str()).collect::<Vec<_>>().join("
");
        let term = term_all.as_str();
        assert_eq!(words(term), term.matches("stuck_prompt::STATE_FILE").count(), "term.rs 只用畫面停住那一個");
        let reader = prod("bridge/core/mux_notice.rs");
        assert!(!reader.contains("atomic::write") && !reader.contains("fs::write"), "收發室只讀");
        let watch_all = [prod("launch/mux_watch.rs"), prod("launch/mux_watch/blind_notice.rs"), prod("launch/mux_watch/crash_notice.rs")].join("\n");
        let watch = watch_all.as_str();
        assert!(!watch.contains("fn save(") && !watch.contains("fn write_state("), "舊的寫法不能加回來");
        assert_eq!(watch.matches("atomic::write(").count(), 3);
        assert!(watch.contains("atomic::write(&work_dir.join(BLIND_FILE)") && watch.contains("atomic::write(&work_dir.join(NOTICE_FILE)") && watch.contains("atomic::write(&work_dir.join(CRASH_NOTICE_FILE)"));
        let own = prod("launch/watch_ledger.rs");
        assert_eq!(own.matches("atomic::write(").count(), 1);
        let body = |head: &str| own.split(head).nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(body("fn put(").contains("atomic::write(file, "));
        assert!(body("pub fn write_state(").contains("watch.watch_at = Some(now_ms);"));
        for p in [watch, own] {
            assert!(!p.contains("fs::write") && !p.contains("File::create") && !p.contains("OpenOptions"));
        }
        // 一輪裡拿到狀態檔路徑只用來交給它
        let round = prod("launch/mux_round.rs");
        assert_eq!(round.matches("ctx.state_file").count(), 3);
        assert_eq!(round.matches("write_state(ctx.state_file, w, now)").count(), 3);
    }

    #[test]
    fn _2578_p1_守門_認領前掛上紀錄_監看用同一個_結束時封存() {
        let src = |rel: &str, text: &str| crate::settings::src_scan::prod_source_of(rel, text.replace("\r\n", "\n"));
        let term = src("launch/term.rs", crate::settings::src_scan::module_source("launch/term.rs"));
        let body = |text: &str, head: &str| text.split(head).nth(1).expect(head).split("\n}\n").next().unwrap().to_string();
        let lib = src("lib.rs", crate::settings::src_scan::module_source("lib.rs"));
        assert!(lib.contains(concat!("Arc::new(launch::term::", "live(&term_data_dir));")));
        let live = body(&term, "pub fn live(data_dir: &Path) -> LiveTerms {");
        assert!(live.contains("std::sync::Arc::new(super::watch_ledger::WatchLedger::new())"), "{live}");
        let with = body(&term, "fn live_with(");
        let attach = with.find("svc.set_watch_ledger(ledger);").expect("掛上紀錄");
        assert!(attach < with.find("svc.reclaim()").unwrap() && attach < with.find("stop_if_empty(").unwrap(), "要早於認回與啟動收空服務");
        let watch = src("launch/mux_watch.rs", crate::settings::src_scan::module_source("launch/mux_watch.rs"));
        let start = body(&watch, "pub fn start(terms");
        let attach = start.find("w.attach(terms.watch_ledger());").expect("監看用終端服務那一個");
        assert!(start.find("Watch::load(&file, ").unwrap() < attach && attach < start.find("loop {").unwrap());
        let quit = body(&lib, "fn quit_app(");
        assert!(quit.contains("app.try_state::<Arc<launch::term::LiveTerms>>();"));
        assert!(quit.contains("let mux = terms.as_ref().and_then(|t| t.mux_now());"));
        assert!(quit.contains("launch::mux_watch::note_user_quit(&app.state::<App>().work_dir, ledger.as_deref(), mux);"));
        let note = body(&watch, "pub fn note_user_quit(");
        assert!(note.find("l.seal(").expect("封存") < note.find("remove_file(").expect("刪檔"));
        assert!(note.contains("elog!(\"結束時監看狀態檔刪不掉：{:?}\", e.kind());"), "刪不掉要記");
        let own = src("launch/watch_ledger.rs", include_str!("watch_ledger.rs"));
        assert!(own.contains("pub fn seal(&self, how: Sealed) {") && !own.contains("remove_file"), "刪檔只留在 note_user_quit");
    }
}
