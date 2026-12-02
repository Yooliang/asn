//! 夥伴名字的共用對照（現名與 ASN 用的名字）在終端層怎麼取：註冊一份、各處讀同一份。
/// 橋共用的名字對照表（`bridge::Manager` 持有，啟動時由 lib.rs 登記一次；沒登記＝查不到對映，名字原樣）。
/// 讀畫面監看與「找活著的視窗」要把視窗現名換成 ASN 用的名字，用這一份（只讀，寫入只在橋的 `replace_name_map`）
#[cfg(feature = "gui")]
pub(super) static SHARED_NAMES: std::sync::OnceLock<crate::bridge::name_map::SharedNames> = std::sync::OnceLock::new();

/// 登記共用的名字對照表（lib.rs 在建立 `Manager` 之後呼叫一次）
#[cfg(feature = "gui")]
pub(crate) fn set_shared_names(n: crate::bridge::name_map::SharedNames) {
    let _ = SHARED_NAMES.set(n);
}

/// 拿著共用的名字對照表做一件事。鎖只在 `f` 裡持有，`f` 不要做慢的事。
/// 沒登記＝接線漏了（lib.rs 沒呼叫 `set_shared_names`）：測試版直接 panic；正式版退回「用現名比對」（空表），並記一行 log（只記一次，不靜默）
#[cfg(feature = "gui")]
pub(crate) fn with_names<R>(f: impl FnOnce(&crate::bridge::name_map::NameMap) -> R) -> R {
    match SHARED_NAMES.get() {
        Some(n) => f(&crate::bridge::name_map::read_names(n)),
        None => {
            names_not_registered();
            f(&crate::bridge::name_map::NameMap::default())
        }
    }
}

/// ASN 用的名字 → 視窗現名（共用對照表 `NameMap::raw_of`；沒有畫面的建置沒有對照表，原樣）。
/// 本機／遠端開新夥伴前的同名檢查與切前景用（H4b）；換算只有 `raw_of` 一份
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn raw_name_of(name: &str) -> String {
    #[cfg(feature = "gui")]
    {
        with_names(|names| names.raw_of(name))
    }
    #[cfg(not(feature = "gui"))]
    {
        name.to_string()
    }
}

#[cfg(feature = "gui")]
pub(super) fn names_not_registered() {
    const WHY: &str = "共用的名字對照表還沒登記（set_shared_names 沒被呼叫）：視窗名改用現名比對，名單顯示開關打開後手機看到的名字會對不上";
    if cfg!(test) {
        panic!("{WHY}");
    }
    static WARNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if !WARNED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        elog!("[名字對照表] {WHY}");
    }
}

/// 這個視窗名現在活著的 Claude 程序：session 檔的編號活著、建立時間相符，而且只有一份；不是一份就回 None。
/// `name` 現名或 ASN 用的名字都找得到（H4a，判斷在 `screen_watch::live_pid_named`）
#[cfg(feature = "gui")]
pub(super) fn live_session_named(name: &str) -> Option<u32> {
    let dir = crate::identity::home_dir().join(".claude").join("sessions");
    let live = crate::bridge::roster::read_sessions_with(&dir, crate::heartbeat::session_alive, 0, "").unwrap_or_default();
    with_names(|names| super::super::screen_watch::live_pid_named(&live, names, name))
}
