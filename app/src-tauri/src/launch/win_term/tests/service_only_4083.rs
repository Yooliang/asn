use super::super::super::pi_term::{open_pi, PiTermHost, PI_TERM_FAILED};
use super::super::*;
use std::collections::BTreeMap;
use std::sync::atomic::AtomicUsize;

struct Host {
    service: Service,
    result: Result<u32, WinOpenError>,
    opened: AtomicUsize,
}

impl Host {
    fn new(service: Service, result: Result<u32, WinOpenError>) -> Self {
        Host { service, result, opened: AtomicUsize::new(0) }
    }
    fn opened(&self) -> usize {
        self.opened.load(Ordering::SeqCst)
    }
}

impl WinTermHost for Host {
    fn available(&self) -> bool {
        true
    }
    fn service(&self) -> Service {
        self.service
    }
    fn open_window(&self, _cwd: &Path, _spec: &WinSpec) -> Result<u32, WinOpenError> {
        self.opened.fetch_add(1, Ordering::SeqCst);
        self.result.clone()
    }
}

impl PiTermHost for Host {
    fn available(&self) -> bool {
        true
    }
    fn service(&self) -> Service {
        self.service
    }
    fn start_pi(&self, _cwd: &Path, _argv: &[String], _env: &EnvVars, _hidden: bool) -> Result<u32, WinOpenError> {
        self.opened.fetch_add(1, Ordering::SeqCst);
        self.result.clone()
    }
}

fn open_twice(host: &Host) -> (Vec<Opened>, usize) {
    let spec = spec_for("小乙", "claude.exe", &[], false, BTreeMap::new());
    let noted = AtomicBool::new(false);
    let fallbacks = std::cell::Cell::new(0);
    let opened = (0..2)
        .map(|_| {
            clear_native_why();
            open_window(Some(host), Path::new("D:\\p"), &spec, &noted, &|| {
                fallbacks.set(fallbacks.get() + 1);
                Ok(77)
            })
            .unwrap()
        })
        .collect();
    (opened, fallbacks.get())
}

#[test]
fn 服務開著_只開在終端服務() {
    let host = Host::new(Service::On, Ok(4321));
    let (opened, fallbacks) = open_twice(&host);
    assert_eq!(opened, vec![Opened { pid: 4321, note: None, in_term_service: true }, Opened { pid: 4321, note: None, in_term_service: true }]);
    assert_eq!((host.opened(), fallbacks), (2, 0));
    assert_eq!(take_native_why(), None);
}

#[test]
fn 服務沒起來_走原生主控台_只提示一次() {
    let cases = [
        (Service::Unavailable, Ok(4321), 0),
        (Service::On, Err(WinOpenError::NotStarted("終端服務起不來".into())), 2),
    ];
    for (service, result, tried) in cases {
        let host = Host::new(service, result);
        let (opened, fallbacks) = open_twice(&host);
        assert_eq!(opened, vec![Opened { pid: 77, note: Some(WIN_TERM_FALLBACK), in_term_service: false }, Opened { pid: 77, note: None, in_term_service: false }], "{service:?}");
        assert_eq!((host.opened(), fallbacks), (tried, 2), "{service:?}");
        assert_eq!(take_native_why(), Some(NATIVE_NO_SERVICE), "{service:?}");
    }
}

#[test]
fn 服務設定成不使用_直接開原生主控台_不開視窗程式_不提示() {
    let host = Host::new(Service::TurnedOff, Ok(4321));
    let (opened, fallbacks) = open_twice(&host);
    assert_eq!(opened, vec![Opened { pid: 77, note: None, in_term_service: false }, Opened { pid: 77, note: None, in_term_service: false }]);
    assert_eq!((host.opened(), fallbacks), (0, 2));
    assert_eq!(take_native_why(), Some(NATIVE_OFF));
}

#[test]
fn 經_pi_開夥伴_服務沒在用就不開在自帶終端() {
    for (service, note) in [(Service::TurnedOff, None), (Service::Unavailable, Some(PI_TERM_FAILED))] {
        let host = Host::new(service, Ok(4321));
        let r = open_pi(Some(&host), crate::launch::config::child_env_from(std::iter::empty()), "pi", &[], Path::new("D:\\p"), false, &[], &|| Ok(9)).unwrap();
        assert_eq!((r.pid, r.note, r.in_term_service, host.opened()), (9, note, false, 0), "{service:?}");
    }
}

#[test]
fn _4085_agy_grok_面板_服務沒在用就明確回錯不開視窗程式() {
    assert_eq!(panel_error(Service::On), None);
    assert!(panel_error(Service::TurnedOff).is_some_and(|e| e.contains("打開終端服務")));
    assert!(panel_error(Service::Unavailable).is_some_and(|e| e.contains("設定頁") && !e.contains("打開終端服務")));
    let open_rs = include_str!("../../term/open.rs");
    let start = open_rs.split("pub fn start(&self").nth(1).expect("start 本體");
    let gate = start.find("panel_error(self.panel_service)").expect("面板入口要先擋服務沒在用");
    let open = start.find("self.open(profile").expect("面板開啟");
    assert!(gate < open, "擋的判斷要在真的開終端之前");
}

#[test]
fn 服務狀態_只有_windows_會擋掉視窗程式那條路() {
    assert_eq!(service_for(true, true, false), Service::On);
    assert_eq!(service_for(true, false, false), Service::TurnedOff);
    assert_eq!(service_for(true, false, true), Service::Unavailable);
    assert_eq!(service_for(false, false, false), Service::On);
    assert_eq!(service_for(false, false, true), Service::On);
}

#[cfg(all(windows, feature = "gui"))]
#[test]
fn 正式的終端服務主機_照有沒有在用服務回答() {
    let dir = tempfile::tempdir().unwrap();
    let mut terms = crate::launch::term::live_for_test(dir.path());
    terms.set_use_mux(true);
    assert_eq!(WinTermHost::service(&terms), Service::On);
    assert_eq!(PiTermHost::service(&terms), Service::On);
    terms.set_use_mux(false);
    assert_ne!(WinTermHost::service(&terms), Service::On);
    assert_ne!(PiTermHost::service(&terms), Service::On);
}
