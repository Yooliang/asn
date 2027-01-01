use super::device_login::{Codex, DeviceCode, DeviceEngine, Grok, MiniMax, Outcome, Show};
use crate::device_id::DeviceKey;
use crate::device_relay::{seal, Request, Sealed};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub fn vendor_name(kind: &str) -> &'static str {
    [("codex", "Codex"), ("grok", "Grok"), ("minimax", "MiniMax")].iter().find(|(key, _)| *key == kind).map_or("CLI", |(_, name)| name)
}

type Engine = Box<dyn DeviceEngine + Send>;

fn kept(home: &Path, label: &str, tool: &str, engine: fn(PathBuf) -> Engine) -> Result<Engine, String> {
    super::kept::unchanged(home, tool).map(engine).ok_or_else(|| crate::i18n::text("zh-Hant", "npm.not_kept", &[("app", label)]))
}

pub fn engine_here(kind: &str) -> Result<Engine, String> {
    engine_in(&super::kept::here(), kind)
}

fn engine_in(home: &Path, kind: &str) -> Result<Engine, String> {
    match kind {
        "codex" => crate::codex_install::usable_here().map(|exe| Box::new(Codex { exe }) as Engine).ok_or_else(|| "這台電腦還沒有安裝 Codex，請先安裝".to_string()),
        "minimax" => kept(home, "MiniMax Code", "mcode", |exe| Box::new(MiniMax { exe })),
        "grok" => kept(home, "Grok CLI", "grok", |exe| Box::new(Grok { exe })),
        _ => Err("不支援的登入種類".to_string()),
    }
}

/// 為什麼停：交不出去或手機那邊已經結束。有值就請登入程序停下
pub type StopWhy = Arc<Mutex<Option<&'static str>>>;

pub fn stop_with(why: &StopWhy, text: &'static str) {
    let mut g = why.lock().unwrap_or_else(|e| e.into_inner());
    if g.is_none() {
        *g = Some(text);
    }
}

fn stopped(why: &StopWhy) -> Option<&'static str> {
    *why.lock().unwrap_or_else(|e| e.into_inner())
}

pub const STOP_SEAL: &str = "加密登入資料失敗，這台停止登入";
pub const STOP_GONE: &str = "手機那邊的要求已經結束，這台停止登入";
pub const STOP_UNSENT: &str = "登入資料送不到手機，這台停止登入";

/// 讀到網址＋代碼：加密後交給送出的那一頭；加密失敗或交不出去就停止登入。
/// `code_exp`＝這次登入程序會被收掉的時間（代碼過了這時間一定用不了），加密時再壓到不晚於請求的到期
pub struct RemoteShow {
    pub req: Request,
    pub key: DeviceKey,
    pub code_exp: i64,
    pub tx: tokio::sync::mpsc::UnboundedSender<Sealed>,
    pub stop: StopWhy,
    pub cancelled: fn() -> bool,
}

impl Show for RemoteShow {
    fn show(&self, dc: &DeviceCode) {
        match seal(&self.req, dc.url(), dc.code(), self.code_exp, &self.key) {
            Ok(s) => {
                if self.tx.send(s).is_err() {
                    stop_with(&self.stop, STOP_UNSENT);
                }
            }
            Err(_) => stop_with(&self.stop, STOP_SEAL),
        }
    }
    fn cancelled(&self) -> bool {
        stopped(&self.stop).is_some() || (self.cancelled)()
    }
}

pub fn step_json(s: super::device_login::Step) -> serde_json::Value {
    use super::device_login::Step;
    let text = match s {
        Step::WaitingCode => "正在取得登入代碼",
        Step::Shown => "登入代碼已加密送到你的手機，請在手機上完成登入",
        Step::Checking => "正在確認登入結果",
    };
    serde_json::json!({ "phase": "login", "text": text })
}

/// 結果回報給手機的（成功與否、固定句子）。不帶網址或代碼
pub fn report_of(o: &Outcome, kind: &str, stop: Option<&'static str>) -> (bool, String) {
    let n = vendor_name(kind);
    match o {
        Outcome::Verified => (true, format!("已替這台登入 {n}")),
        Outcome::Unconfirmed(t) => (true, t.clone()),
        Outcome::NeedTerminal(t) => (false, t.clone()),
        Outcome::TimedOut => (false, "登入逾時，代碼已經失效".to_string()),
        Outcome::Cancelled => (false, stop.unwrap_or("已在這台電腦上取消").to_string()),
        Outcome::Failed(t) => (false, t.clone()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::device_id::{load_or_create, KnownPeers};
    use crate::device_relay::{new_request, verify_request};

    const NOW: i64 = 1_800_000_000;

    fn keys() -> (Vec<tempfile::TempDir>, DeviceKey, DeviceKey) {
        let (a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let p = load_or_create(a.path(), &crate::auth::PlainFile).unwrap();
        let t = load_or_create(b.path(), &crate::auth::PlainFile).unwrap();
        (vec![a, b], p, t)
    }

    #[test]
    fn 讀到代碼_加密後交出去_不顯示_手機解得開() {
        let (_d, p, t) = keys();
        let (pending, payload, sig) = new_request(&p, "PC", "PH", "codex", NOW).unwrap();
        let mut known = KnownPeers::default();
        known.remember("PH", "手機", &p.public_b64(), 1).unwrap();
        known.set_login_ok("PH", true, Some(&p.public_b64()));
        let req = verify_request(&payload, &sig, "codex", "PC", "PH", None, &known, NOW).unwrap();
        let t_pub = t.public_b64();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let stop: StopWhy = Arc::default();
        let show = RemoteShow { req, key: t, code_exp: NOW + 300, tx, stop: stop.clone(), cancelled: || false };
        show.show(&DeviceCode::for_test("https://auth.openai.com/codex/device", "ABCD-EFGH1"));
        assert!(!show.cancelled());
        let s = rx.try_recv().unwrap();
        let c = pending.open(&t_pub, &s.t_eph_pub, &s.cipher, &s.t_sig, NOW + 1).unwrap();
        assert_eq!((c.url.as_str(), c.code.as_str(), c.code_exp), ("https://auth.openai.com/codex/device", "ABCD-EFGH1", NOW + 300));
    }

    #[test]
    fn 交不出去或手機已結束_就請登入程序停下_回報用停下的原因() {
        let (_d, p, t) = keys();
        let (pending, _, _) = new_request(&p, "PC", "PH", "codex", NOW).unwrap();
        let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
        drop(rx);
        let stop: StopWhy = Arc::default();
        let show = RemoteShow { req: pending.req.clone(), key: t, code_exp: NOW + 300, tx, stop: stop.clone(), cancelled: || false };
        show.show(&DeviceCode::for_test("https://auth.openai.com/x", "ABCD-EFGH1"));
        assert!(show.cancelled());
        stop_with(&stop, STOP_GONE);
        assert_eq!(report_of(&Outcome::Cancelled, "codex", stopped(&stop)), (false, STOP_UNSENT.to_string()), "記第一個原因");
        assert_eq!(report_of(&Outcome::Cancelled, "codex", None), (false, "已在這台電腦上取消".to_string()));
        assert_eq!(report_of(&Outcome::Verified, "codex", None), (true, "已替這台登入 Codex".to_string()));
    }

    #[test]
    fn 這台本機按取消也會停() {
        let (_d, p, t) = keys();
        let (pending, _, _) = new_request(&p, "PC", "PH", "codex", NOW).unwrap();
        let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
        let show = RemoteShow { req: pending.req.clone(), key: t, code_exp: NOW + 300, tx, stop: Arc::default(), cancelled: || true };
        assert!(show.cancelled());
    }

    #[test]
    fn 手機共用的主機清單_和電腦端的完全相同() {
        assert_eq!(crate::device_relay::CODEX_LOGIN_HOSTS, super::super::device_login::CODEX_HOSTS);
        assert_eq!(crate::device_relay::GROK_LOGIN_HOSTS, super::super::device_login::GROK_HOSTS);
        assert_eq!(crate::device_relay::MINIMAX_LOGIN_HOSTS, super::super::device_login::MINIMAX_HOSTS);
    }

    #[test]
    fn 守門_重試才遇到_404_當成已送達() {
        let lib = crate::settings::src_scan::module_source("lib.rs");
        assert!(lib.contains("Err(relay::CodePutErr::Gone) if tries == 1 => {"));
        assert!(lib.contains("Err(relay::CodePutErr::Gone) => break,"));
    }

    #[test]
    fn 不是_asn_裝的_grok_minimax_和不認得的種類_不跑() {
        let home = tempfile::tempdir().unwrap();
        for (kind, says) in [("grok", "Grok CLI"), ("minimax", "MiniMax Code"), ("claude", "不支援的登入種類")] {
            assert!(engine_in(home.path(), kind).map(|_| ()).unwrap_err().contains(says), "{kind}");
        }
    }

    #[test]
    fn _9226_登入前核對過才給_minimax_的執行檔_沒裝過或換過都不給() {
        let dir = tempfile::tempdir().unwrap();
        let (home, code, exe) = (dir.path().join("setup"), dir.path().join("code"), dir.path().join("mcode"));
        std::fs::create_dir_all(code.join("node_modules")).unwrap();
        for file in [&exe, &code.join("cli.js"), &code.join("node_modules").join("x.js")] {
            std::fs::write(file, "原本的").unwrap();
        }
        let given = || engine_in(&home, "minimax").map(|eng| eng.exe());
        let refused = Err(crate::i18n::text("zh-Hant", "npm.not_kept", &[("app", "MiniMax Code")]));
        assert_eq!(given(), refused, "沒有安裝記錄");
        crate::agent_setup::kept::keep(&home, "mcode", &exe, Some(&code)).unwrap();
        assert_eq!(given(), Ok(exe.clone()));
        std::fs::write(code.join("node_modules").join("x.js"), "換過").unwrap();
        assert_eq!(given(), refused, "裝好後換過");
    }

    #[test]
    fn 進度文字不帶網址或代碼() {
        use super::super::device_login::Step;
        for s in [Step::WaitingCode, Step::Shown, Step::Checking] {
            let t = step_json(s).to_string();
            assert!(!t.contains("http") && !t.contains("-"), "{t}");
        }
    }

    #[test]
    fn 守門_這個檔不把網址或代碼寫進_log_或事件() {
        let src = include_str!("device_remote.rs");
        let code = &crate::settings::src_scan::prod_source(&src);
        for bad in ["elog!", "emit(", "println!", "dc.url().to_string", "dc.code().to_string"] {
            assert!(!code.contains(bad), "{bad}");
        }
    }
}
