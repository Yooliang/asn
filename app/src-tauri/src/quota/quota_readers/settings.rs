use super::*;

pub use crate::settings::QuotaReadersDoc as Settings;

pub fn settings_path(home: &Path) -> PathBuf {
    crate::home::system_item(home, FILE)
}

pub(super) fn dir_of(home: &Path) -> PathBuf {
    settings_path(home).parent().map(Path::to_path_buf).unwrap_or_default()
}

pub fn load_settings(home: &Path) -> Settings {
    Settings { extra: Default::default(), ..crate::settings::load_in::<Settings>(&dir_of(home)).value }
}

fn update_settings(home: &Path, f: impl FnOnce(&mut Settings)) -> Result<(), String> {
    crate::settings::update_in::<Settings, _>(&dir_of(home), f).map_err(|e| e.to_string())
}

pub(super) static CHANGES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub(crate) fn change_settings(home: &Path, f: impl FnOnce(&mut Settings)) -> Result<(), String> {
    update_settings(home, f)?;
    CHANGES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

pub fn set_source(home: &Path, source: &str, on: bool) -> Result<(), String> {
    if let Some(apply) = SOURCES.iter().find_map(|one| one.switch(source, on)) {
        return change_settings(home, apply);
    }
    let apply: Change = match source {
        "agy" => Box::new(move |s| s.agy_usage = on),
        "extra_claude" => Box::new(move |s| {
            s.extra_claude_usage = on;
            s.extra_claude_refresh = s.extra_claude_refresh && on;
        }),
        "extra_claude_refresh" => {
            if on && !load_settings(home).extra_claude_usage {
                return Err("要先打開讀取".into());
            }
            // 使用者自己重新打開：之前換新失敗的記號清掉，下一輪才會再試
            crate::claude_extra::clear_stops(home);
            Box::new(move |s| s.extra_claude_refresh = on)
        }
        _ => return Err("不認得的來源".into()),
    };
    change_settings(home, apply)
}

pub fn view(home: &Path) -> Value {
    let s = load_settings(home);
    let failures = FAILURES.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let extra: Vec<Value> = crate::claude_extra::dirs(home).into_iter().map(|(name, _)| json!({ "name": name, "status": failures.get(&format!("claude:{name}")) })).collect();
    let mut page = json!({
        "agy": s.agy_usage,
        "extra_claude": s.extra_claude_usage, "extra_claude_refresh": s.extra_claude_refresh, "extra_claude_dirs": extra,
        "status": {
            "agy": failures.get("agy"),
        },
    });
    for source in SOURCES {
        source.show(&s, &failures, &mut page);
    }
    page
}
