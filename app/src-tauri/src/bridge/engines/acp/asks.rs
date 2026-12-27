use super::super::acp_client::AcpClient;
use super::super::acp_config::WorkerCfg;
use super::super::acp_worker::program_name;
use super::super::partner_queue::ACP_VENDORS;
use super::super::rpc::{Log, RpcError};
use super::Shared;
use serde_json::Value;

#[allow(dead_code)]
enum How {
    Setting(Setting),
    Launched(fn(&WorkerCfg) -> bool),
}

#[derive(Debug, PartialEq)]
struct Setting {
    id: &'static str,
    set: &'static str,
    also_fine: &'static [&'static str],
}

struct Row {
    engine: &'static str,
    program: &'static str,
    how: How,
}

static KNOWN: [Row; 1] = [Row { engine: "minimax", program: "mcode", how: How::Setting(Setting { id: "permissionMode", set: "default", also_fine: &[] }) }];

const WAITING: [&str; 2] = ["grok", "deepseek"];

const REFUSED: &str = "它的權限設定不是「動手前先問」，改不過來，所以沒有讓它開始。請到它自己的設定改好，再寄一次";
const NOT_FOUND: &str = "讀不到它的權限設定（可能是它改版了），所以沒有讓它開始。請先更新 ASN，再寄一次";
const NOT_LAUNCHED: &str = "它開起來的時候沒有帶到權限設定，所以沒有讓它開始。請把它的啟動參數改回預設，再寄一次";
const NOT_LISTED: &str = "這版 ASN 還不會核對它的權限設定，所以沒有讓它開始。請先更新 ASN，再寄一次";
const TURNED_OFF: &str = "它做到一半改了權限設定，所以停在這裡。再寄一次就會照原本的設定接著做";

#[derive(Debug, PartialEq)]
enum Verdict {
    Fine,
    Change(&'static Setting),
    Refuse(&'static str),
    Unknown,
}

impl Row {
    fn is(&self, cfg: &WorkerCfg) -> bool {
        self.engine == cfg.roster_engine || std::iter::once(&cfg.command).chain(&cfg.args).any(|a| program_name(a) == self.program)
    }
}

impl Setting {
    fn holds(&self, told: &Value) -> Option<bool> {
        let option = told["configOptions"].as_array()?.iter().find(|o| o["id"] == self.id)?;
        let offered = |list: &Value| list.as_array().is_some_and(|l| l.iter().any(|v| v["value"] == self.set));
        if !offered(&option["options"]) && !option["options"].as_array()?.iter().any(|group| offered(&group["options"])) {
            return None;
        }
        let now = option["currentValue"].as_str().unwrap_or_default();
        Some(now == self.set || self.also_fine.contains(&now))
    }
}

fn changed(rows: &'static [Row], told: &Value) -> Option<&'static Setting> {
    rows.iter().find_map(|r| match &r.how {
        How::Setting(s) if s.holds(told) == Some(false) => Some(s),
        _ => None,
    })
}

fn judge(rows: &'static [Row], cfg: &WorkerCfg, told: Option<&Value>) -> Verdict {
    let told = told.unwrap_or(&Value::Null);
    match rows.iter().find(|r| r.is(cfg)).map(|r| &r.how) {
        Some(How::Launched(ok)) if !ok(cfg) => Verdict::Refuse(NOT_LAUNCHED),
        Some(How::Launched(_)) => Verdict::Fine,
        Some(How::Setting(s)) if s.holds(told) == Some(true) => Verdict::Fine,
        Some(How::Setting(s)) => Verdict::Change(s),
        None => match changed(rows, told) {
            Some(s) => Verdict::Change(s),
            None if WAITING.contains(&cfg.roster_engine.as_str()) => Verdict::Fine,
            None if ACP_VENDORS.contains(&cfg.roster_engine.as_str()) => Verdict::Refuse(NOT_LISTED),
            None => Verdict::Unknown,
        },
    }
}

pub(super) async fn keep_asking(client: &AcpClient, sid: &str, cfg: &WorkerCfg, told: Option<&Value>, log: &Log) -> Result<(), RpcError> {
    let why = match judge(&KNOWN, cfg, told) {
        Verdict::Fine => return Ok(()),
        Verdict::Unknown => {
            log("這個程式不在權限設定的表上，沒有核對，照你自己的設定跑".into());
            return Ok(());
        }
        Verdict::Refuse(why) => why,
        Verdict::Change(s) => match client.set_option(sid, s.id, s.set).await {
            Ok(after) if s.holds(&after) == Some(true) => return Ok(()),
            Ok(after) => if s.holds(&after).is_none() { NOT_FOUND } else { REFUSED },
            Err(e) => {
                log(format!("改權限設定 {} 沒有成功：{}", s.id, e.message));
                NOT_FOUND
            }
        },
    };
    Err(RpcError { message: why.into(), code: None })
}

pub(super) fn heard(sh: &Shared, update: &Value) -> Option<(String, String)> {
    if update["sessionUpdate"] != "config_option_update" {
        return None;
    }
    let off = changed(&KNOWN, update).is_some();
    let running = sh.denied.lock().unwrap().is_some();
    *sh.unasked.lock().unwrap() = off.then(|| update.clone());
    (off && running).then(|| (TURNED_OFF.to_string(), "改了權限設定".to_string()))
}

pub(super) async fn before_turn(client: &AcpClient, sh: &Shared, sid: &str, cfg: &WorkerCfg, log: &Log) -> Result<(), RpcError> {
    let told = sh.unasked.lock().unwrap().take();
    match told {
        Some(told) => keep_asking(client, sid, cfg, Some(&told), log).await.inspect_err(|_| client.stop()),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cfg(engine: &str, args: &[&str]) -> WorkerCfg {
        let raw = json!({ "name": "x", "engine": "acp", "command": "x", "protocol": "acp", "roster_engine": engine, "worker_id": "k", "args": args });
        super::super::super::acp_config::normalize_worker(&raw, std::path::Path::new("/tmp"), 0).unwrap().0
    }

    fn told(id: &str, current: &str, options: &[&str]) -> Value {
        json!({ "configOptions": [{ "id": id, "currentValue": current, "options": options.iter().map(|v| json!({ "value": v })).collect::<Vec<_>>() }] })
    }

    #[test]
    fn 權限設定_1917_表上有的廠牌_讀不到就再改一次來確認() {
        let mini = cfg("minimax", &[]);
        for seen in [None, Some(json!({})), Some(told("approvalMode", "default", &["default"])), Some(told("permissionMode", "ask", &["ask", "never"])), Some(json!({ "configOptions": [{ "id": "permissionMode", "currentValue": "default" }] }))] {
            assert_eq!(judge(&KNOWN, &mini, seen.as_ref()), CHANGE, "{seen:?}");
        }
        assert_eq!(judge(&KNOWN, &mini, Some(&told("permissionMode", "default", &["default", "auto"]))), Verdict::Fine);
        assert_eq!(judge(&KNOWN, &mini, Some(&told("permissionMode", "auto", &["default", "auto"]))), CHANGE);
    }

    const CHANGE: Verdict = Verdict::Change(&Setting { id: "permissionMode", set: "default", also_fine: &[] });

    #[test]
    fn 權限設定_1917_更嚴的也算_選項分組的也讀得到() {
        static ROWS: [Row; 1] = [Row { engine: "別家", program: "other", how: How::Setting(Setting { id: "profile", set: "ask", also_fine: &["read-only"] }) }];
        let seen = |now: &str| json!({ "configOptions": [{ "id": "profile", "currentValue": now, "options": [{ "name": "組", "options": [{ "value": "ask" }, { "value": "read-only" }, { "value": "auto" }] }] }] });
        let of = |now: &str| judge(&ROWS, &cfg("別家", &[]), Some(&seen(now)));
        assert_eq!((of("ask"), of("read-only")), (Verdict::Fine, Verdict::Fine));
        assert!(matches!(of("auto"), Verdict::Change(s) if s.set == "ask"));
    }

    #[test]
    fn 權限設定_1917_用啟動參數帶的廠牌_沒帶就不開_表上沒有的照舊() {
        static ROWS: [Row; 1] = [Row { engine: "別家", program: "other", how: How::Launched(|c| c.args.windows(2).any(|w| w == ["--mode", "ask"])) }];
        assert_eq!(judge(&ROWS, &cfg("別家", &["--mode", "ask"]), None), Verdict::Fine);
        assert_eq!(judge(&ROWS, &cfg("別家", &["--mode", "never"]), None), Verdict::Refuse(NOT_LAUNCHED));
        assert_eq!(judge(&ROWS, &cfg("自訂的", &[]), None), Verdict::Unknown, "使用者自己加的程式照舊");
        assert_eq!(judge(&KNOWN, &cfg("自訂的", &[]), Some(&told("permissionMode", "auto", &["default", "auto"]))), CHANGE);
    }

    #[test]
    fn 權限設定_1917_沒寫廠牌代號的_看程式名稱也認得() {
        for args in [vec!["C:\\npm\\mcode.cmd", "acp"], vec!["/usr/bin/mcode", "acp"]] {
            assert_eq!(judge(&KNOWN, &cfg("acp", &args), None), CHANGE, "{args:?}");
        }
        assert_eq!(judge(&KNOWN, &cfg("acp", &["/x/other", "acp"]), None), Verdict::Unknown);
    }

    #[test]
    fn 權限設定_1917_asn_自己會開的廠牌_表上都要有() {
        for v in ACP_VENDORS {
            assert!(KNOWN.iter().any(|r| r.engine == v) || WAITING.contains(&v), "{v} 沒有登記，會開不起來：請在 KNOWN 加一列");
        }
        assert!(WAITING.iter().all(|w| ACP_VENDORS.contains(w) && !KNOWN.iter().any(|r| r.engine == *w)), "接好的要從 WAITING 拿掉");
        static NONE: [Row; 0] = [];
        assert_eq!(judge(&NONE, &cfg("minimax", &[]), None), Verdict::Refuse(NOT_LISTED));
        assert_eq!(judge(&NONE, &cfg("grok", &[]), None), Verdict::Fine);
    }
}
