use super::{compare_versions, VersionState};
use crate::agent_setup::{net::Fetch, npm_latest, verified_install::valid_version};

const DSH_PACKAGE: &str = "@deepseek-ai/dsh";
const STAGES: [&str; 3] = ["alpha", "beta", "rc"];

type Order = ([u64; 3], usize, u64);

fn order_of(v: &str) -> Option<Order> {
    let (base, stage, nth) = match v.split_once('-') {
        None => (v, STAGES.len(), 0),
        Some((base, preview)) => {
            let (label, n) = preview.split_once('.')?;
            let digits = !n.is_empty() && n.len() <= 6 && n.bytes().all(|b| b.is_ascii_digit());
            (base, STAGES.iter().position(|s| *s == label)?, digits.then(|| n.parse().ok())??)
        }
    };
    if !valid_version(base) {
        return None;
    }
    let mut it = base.split('.').map(|p| p.parse::<u64>().ok());
    Some(([it.next()??, it.next()??, it.next()??], stage, nth))
}

pub(in crate::agent_tools) fn is_preview(v: &str) -> bool {
    v.contains('-') && order_of(v).is_some()
}

pub(super) fn dsh_latest(fetch: &dyn Fetch) -> Result<String, String> {
    npm_latest::latest_version(fetch, DSH_PACKAGE, |v| order_of(v).is_some())
}

pub(super) fn compare(installed: &str, latest: &str) -> VersionState {
    match (order_of(installed), order_of(latest)) {
        (Some(a), Some(b)) if b > a => VersionState::Behind,
        (Some(_), Some(_)) => VersionState::Latest,
        _ => compare_versions(installed, latest),
    }
}

#[cfg(test)]
mod tests {
    use super::super::{latest_for, version_view, LatestCache};
    use super::*;
    use std::{io::Write, time::Instant};

    const REAL: &str = include_str!("preview/npm-latest-0.3.0-rc.5.json");

    struct Npm(String);
    impl Fetch for Npm {
        fn get_text(&self, url: &str, _max: u64) -> Result<String, String> {
            assert_eq!(url, "https://registry.npmjs.org/@deepseek-ai/dsh/latest");
            Ok(self.0.clone())
        }
        fn download(&self, _u: &str, _o: &mut dyn Write, _m: u64) -> Result<u64, String> {
            panic!("查最新版不該下載任何檔案")
        }
    }
    fn asked(body: &str) -> Option<String> {
        latest_for(&LatestCache::default(), "dsh", Instant::now(), false, &Npm(body.into()))
    }

    #[test]
    fn _1917_dsh_只有預覽版也查得到最新版_裝的比較舊就說有新版() {
        let latest = asked(REAL);
        assert_eq!(latest.as_deref(), Some("0.3.0-rc.5"));
        assert_eq!(version_view("0.3.0-rc.4", latest.as_deref()), (VersionState::Behind, "0.3.0-rc.5".into()));
        for same_or_newer in ["0.3.0-rc.5", "0.3.0-rc.10", "0.3.0", "0.4.0-alpha.3"] {
            assert_eq!(version_view(same_or_newer, latest.as_deref()).0, VersionState::Latest, "{same_or_newer}");
        }
    }

    #[test]
    fn _1917_dsh_別的套件_看不懂的版本_都是查不到() {
        for body in ["<html></html>", "{}", r#"{"name":"dsh","version":"0.3.0"}"#, r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc"}"#, r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-rc.1/../x"}"#, r#"{"name":"@deepseek-ai/dsh","version":"0.3.0-nightly.1"}"#] {
            assert_eq!(asked(body), None, "{body}");
        }
    }

    #[test]
    fn _1917_裝著的預覽版讀得出版本號() {
        assert_eq!(crate::agent_tools::parse_version("0.3.0-rc.4\n").as_deref(), Some("0.3.0-rc.4"));
        assert_eq!(crate::agent_tools::parse_version("dsh 0.3.0-weird"), None);
    }
}
