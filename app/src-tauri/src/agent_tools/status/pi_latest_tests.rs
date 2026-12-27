use super::*;
use std::cell::RefCell;
use std::io::Write;
use std::time::Instant;

const REAL_1_12_0: &str = include_str!("../../agent_setup/pi_version/npm-latest-1.12.0.json");

struct Npm {
    body: Result<String, String>,
    asked: RefCell<Vec<String>>,
}
impl Fetch for Npm {
    fn get_text(&self, url: &str, _max: u64) -> Result<String, String> {
        self.asked.borrow_mut().push(url.to_string());
        self.body.clone()
    }
    fn download(&self, _u: &str, _o: &mut dyn Write, _m: u64) -> Result<u64, String> {
        panic!("查最新版不該下載任何檔案")
    }
}
fn npm(body: Result<&str, &str>) -> Npm {
    Npm { body: body.map(String::from).map_err(String::from), asked: Default::default() }
}

#[test]
fn _7863_pi_查得到最新版_裝的比較舊就說有新版() {
    let n = npm(Ok(REAL_1_12_0));
    let latest = latest_for(&LatestCache::default(), "pi", Instant::now(), false, &n);
    assert_eq!(latest.as_deref(), Some("1.12.0"));
    assert_eq!(*n.asked.borrow(), ["https://registry.npmjs.org/@earendil-works/pi-coding-agent/latest"]);
    assert_eq!(version_view("1.11.0", latest.as_deref()), (VersionState::Behind, "1.12.0".into()));
    assert_eq!(version_view("1.12.0", latest.as_deref()).0, VersionState::Latest);
}

#[test]
fn _7863_連不上_別的套件_看不懂的版本_都是查不到() {
    for body in [Err("連不上"), Ok("<html></html>"), Ok("{}"), Ok(r#"{"name":"pi","version":"1.12.0"}"#), Ok(r#"{"name":"@earendil-works/pi-coding-agent","version":"1.13.0-beta.1"}"#)] {
        assert_eq!(latest_for(&LatestCache::default(), "pi", Instant::now(), false, &npm(body)), None, "{body:?}");
    }
}

#[test]
fn _1917_mcode_查得到最新版_別的套件不算() {
    let n = npm(Ok(include_str!("mcode-npm-latest-0.9.2.json")));
    let latest = latest_for(&LatestCache::default(), "mcode", Instant::now(), false, &n);
    assert_eq!(*n.asked.borrow(), ["https://registry.npmjs.org/@minimax-ai/code/latest"]);
    assert_eq!(version_view("0.9.1", latest.as_deref()), (VersionState::Behind, "0.9.2".into()));
    assert_eq!(latest_for(&LatestCache::default(), "mcode", Instant::now(), false, &npm(Ok(REAL_1_12_0))), None);
}
