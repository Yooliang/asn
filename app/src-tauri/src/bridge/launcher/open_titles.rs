use crate::bridge::{engines, roster::Window};
use std::path::Path;

pub fn open_titles(claude: Option<Vec<Window>>, inbox: Vec<String>, pi_home: Option<&Path>, codex: Vec<String>) -> Option<Vec<String>> {
    let pi = pi_home.map(|h| engines::pi::read_every_window(&engines::pi::windows_dir(h), crate::heartbeat::now_ms(), crate::heartbeat::pid_alive));
    Some(claude?.into_iter().chain(pi.unwrap_or_default()).map(|w| w.name).chain(codex).chain(inbox).collect())
}

pub fn codex_titles() -> Vec<String> {
    use crate::launch::codex_open::desk::{manage_on, Desk, RealDesk};
    codex_titles_from(manage_on(), || RealDesk.open_labels(""))
}

fn codex_titles_from(on: bool, open: impl FnOnce() -> Vec<String>) -> Vec<String> {
    if on { open() } else { vec![] }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn pi_home(pid: u32) -> tempfile::TempDir {
        let h = tempfile::tempdir().unwrap();
        let sid = "11111111-1111-4111-8111-111111111111";
        let dir = engines::pi::windows_dir(h.path());
        std::fs::create_dir_all(&dir).unwrap();
        let row = json!({ "v": 1, "engine": "pi", "sessionId": sid, "name": "小派", "pid": pid, "cwd": "/x", "state": "idle", "at": crate::heartbeat::now_ms() });
        std::fs::write(dir.join(format!("{sid}.json")), row.to_string()).unwrap();
        h
    }

    #[test]
    fn _7849_開好的_pi_算在開著的視窗裡_程序不在的不算_pi_關掉的電腦不算() {
        let h = pi_home(std::process::id());
        let ask = |home: Option<&Path>| open_titles(Some(vec![]), vec!["n1-收發室".into()], home, vec![]).unwrap();
        assert_eq!(ask(Some(h.path())), ["小派", "n1-收發室"]);
        assert_eq!(ask(None), ["n1-收發室"], "這台把 pi 關掉了");
        assert_eq!(ask(Some(pi_home(u32::MAX - 1).path())), ["n1-收發室"], "程序不在");
        assert_eq!(open_titles(None, vec![], Some(h.path()), vec![]), None, "Claude 的視窗讀不到：照舊先不判斷");
    }

    #[test]
    fn _1917_開好的_codex_也算在開著的視窗裡_從別台開才會回報已開啟() {
        let shown = codex_titles_from(true, || vec!["小寇".into()]);
        assert_eq!(open_titles(Some(vec![]), vec!["n1-收發室".into()], None, shown).unwrap(), ["小寇", "n1-收發室"]);
        assert!(codex_titles_from(false, || panic!("入口關著不去讀")).is_empty());
    }

    #[test]
    fn _7849_收發橋等新視窗出現時_看的是這一份() {
        let src = include_str!("../mod/start_run.rs").replace("\r\n", "\n");
        assert!(src.contains("let pi_home = engines::want_pi(cfg.engines.as_deref()).then(|| cfg.home.clone());"));
        let list = src.split("let names: Arc<").nth(1).unwrap().split("Launcher::new(").next().unwrap();
        assert!(list.contains("open_titles(ws, r2.active_names(), pi_home.as_deref(), launcher::codex_titles())"), "{list}");
    }
}
