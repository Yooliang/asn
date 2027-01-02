use super::*;

pub use crate::settings::QuotaReadersDoc as Settings;

pub fn settings_path(home: &Path) -> PathBuf {
    crate::home::system_item(home, FILE)
}

pub(crate) fn dir_of(home: &Path) -> PathBuf {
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
    match SOURCES.iter().find_map(|one| one.switch(home, source, on)) {
        Some(apply) => change_settings(home, apply?),
        None => Err("不認得的來源".into()),
    }
}

pub fn view(home: &Path) -> Value {
    let s = load_settings(home);
    let failures = FAILURES.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let mut page = json!({ "status": {} });
    for source in SOURCES {
        source.show(home, &s, &failures, &mut page);
    }
    page
}
