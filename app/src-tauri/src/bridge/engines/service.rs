use super::{env_get, BoxFut, Engine, EngineCtx, EngineEvent};
use crate::bridge::engines::acp_approvals::parse_mail_text;
use crate::bridge::roster::Window;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const NUDGE_HINT: &str = "對方在呼叫你：先回一個震動（寄一封內文只有「（你的名字 傳送了一個震動）」的信）。再想一下有沒有需要向對方報告的事——目前進度、卡住的地方、等對方決定的事；有的話另外寄一封簡短的信，沒有就只回震動。";
pub(crate) const LEGACY_NUDGE_HINT: &str = "想回應的話，就回一個震動：寄一封內文只有「（你的名字 傳送了一個震動）」的信，不用另外回信。";
const NUDGE_TAIL: &str = " 傳送了一個震動）";

fn is_nudge_line(s: &str) -> bool {
    let Some(mid) = s.strip_prefix('（').and_then(|x| x.strip_suffix(NUDGE_TAIL)) else { return false };
    let n = mid.chars().count();
    let mut inside = false;
    for c in mid.chars() {
        match c {
            '\r' | '\n' => return false,
            '（' | '）' if inside == (c == '（') => return false,
            '（' | '）' => inside = !inside,
            _ => {}
        }
    }
    (1..=80).contains(&n) && !inside
}

pub fn nudge_reply_body(name: &str) -> String {
    format!("（{} 傳送了一個震動）", name.trim())
}

pub fn split_nudge_answer(answer: &str, name: &str) -> Option<(String, String)> {
    let t = answer.trim();
    let mut lines = t.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l));
    let first = lines.next().unwrap_or("");
    if !is_nudge_line(first.trim()) {
        return None;
    }
    let tail = lines.collect::<Vec<_>>().join("\n");
    let tail = tail.trim();
    let rest = if tail == NUDGE_HINT || tail == LEGACY_NUDGE_HINT { "" } else { tail };
    Some((nudge_reply_body(name), rest.to_string()))
}

pub const ENGINE_ID: &str = "service";
pub const LEGACY_ENGINE_ID: &str = "aegis";
pub const DEFAULT_NAME: &str = "自訂服務";
const NAME_MAX: usize = 40;
const MODEL_MAX: usize = 60;
const REDIRECTS_MAX: usize = 5;

pub fn is_service(engine: &str) -> bool {
    engine == ENGINE_ID || engine == LEGACY_ENGINE_ID
}

#[derive(Clone, Debug, PartialEq)]
pub struct ServiceCfg {
    pub engine: String,
    pub name: String,
    pub url: String,
    pub from_member: String,
    pub allow: Vec<String>,
    pub self_member: String,
    pub default_member: String,
    pub ask_timeout_ms: u64,
    pub retry_ms: u64,
}

struct Read<'a>(&'a [(String, String)]);

impl Read<'_> {
    fn text(&self, k: &str, d: &str) -> String {
        env_get(self.0, k).filter(|v| !v.is_empty()).unwrap_or_else(|| d.to_string())
    }
    fn url(&self, k: &str) -> String {
        self.text(k, "http://127.0.0.1:8899").trim().trim_end_matches('/').to_string()
    }
    fn list(&self, k: &str) -> Vec<String> {
        env_get(self.0, k).unwrap_or_default().split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect()
    }
    fn number(&self, k: &str, d: u64) -> u64 {
        env_get(self.0, k).and_then(|v| v.trim().parse::<u64>().ok()).unwrap_or(d)
    }
}

fn one_line(text: &str, max: usize) -> String {
    text.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ").chars().take(max).collect::<String>().trim_end().to_string()
}

impl ServiceCfg {
    pub fn from_env(env: &[(String, String)]) -> ServiceCfg {
        let r = Read(env);
        ServiceCfg {
            engine: ENGINE_ID.into(),
            name: Some(one_line(&r.text("ASN_SERVICE_NAME", ""), NAME_MAX)).filter(|n| !n.is_empty()).unwrap_or_else(|| DEFAULT_NAME.into()),
            url: r.url("ASN_SERVICE_URL"),
            from_member: r.text("ASN_SERVICE_FROM_MEMBER", "").trim().to_string(),
            allow: r.list("ASN_SERVICE_ALLOW"),
            self_member: r.text("ASN_SERVICE_SELF", "").trim().to_string(),
            default_member: r.text("ASN_SERVICE_DEFAULT", "").trim().to_string(),
            ask_timeout_ms: r.number("ASN_SERVICE_TIMEOUT_MS", 300_000),
            retry_ms: r.number("ASN_SERVICE_RETRY_MS", 60_000),
        }
    }

    pub fn legacy_from_env(env: &[(String, String)]) -> ServiceCfg {
        let r = Read(env);
        ServiceCfg {
            engine: LEGACY_ENGINE_ID.into(),
            name: "Aegis".into(),
            url: r.url("ASN_AEGIS_URL"),
            from_member: r.text("ASN_AEGIS_FROM_MEMBER", "xi-xu"),
            allow: r.list("ASN_AEGIS_ALLOW"),
            self_member: r.text("ASN_AEGIS_SELF", "xi-xu").trim().to_string(),
            default_member: r.text("ASN_AEGIS_DEFAULT", "aegis").trim().to_string(),
            ask_timeout_ms: r.number("ASN_AEGIS_TIMEOUT_MS", 300_000),
            retry_ms: r.number("ASN_AEGIS_RETRY_MS", 60_000),
        }
    }

    fn is_legacy(&self) -> bool {
        self.engine == LEGACY_ENGINE_ID
    }

    pub fn check(&self) -> Result<(), String> {
        if self.is_legacy() || reqwest::Url::parse(&self.url).is_ok_and(|u| is_local(&u)) {
            return Ok(());
        }
        Err(crate::i18n::text("zh-Hant", "service.url_not_local", &[("name", &self.name), ("key", "ASN_SERVICE_URL")]))
    }
}

fn shown_url(url: &str) -> String {
    let u = reqwest::Url::parse(url).ok();
    let host = u.as_ref().and_then(|u| u.host_str()).unwrap_or("?");
    format!("{host}:{}", u.as_ref().and_then(|u| u.port_or_known_default()).unwrap_or(0))
}

fn is_local(u: &reqwest::Url) -> bool {
    let host = u.host_str().unwrap_or("").trim_start_matches('[').trim_end_matches(']');
    matches!(u.scheme(), "http" | "https") && (host == "localhost" || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback()))
}

fn wanted(spec: Option<&str>, id: &str) -> bool {
    spec.is_some_and(|s| s.split(',').any(|x| x.trim().eq_ignore_ascii_case(id)))
}

pub fn configured(env: &[(String, String)], spec: Option<&str>) -> Vec<ServiceCfg> {
    let mut out = vec![];
    if wanted(spec, ENGINE_ID) {
        out.push(ServiceCfg::from_env(env));
    }
    if wanted(spec, LEGACY_ENGINE_ID) {
        out.push(ServiceCfg::legacy_from_env(env));
    }
    out
}

struct Ask {
    http: u16,
    data: Option<Value>,
    error: String,
}
impl Ask {
    fn status(&self) -> Option<&str> {
        self.data.as_ref().and_then(|d| d.get("status")).and_then(Value::as_str)
    }
    fn answer(&self) -> String {
        match self.data.as_ref().and_then(|d| d.get("answer")) {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Null) | None => String::new(),
            Some(v) => v.to_string(),
        }
    }
    fn ok2xx(&self) -> bool {
        (200..300).contains(&self.http)
    }
    fn failed(&self) -> bool {
        self.http == 0 || self.http >= 500 || (self.ok2xx() && self.status() == Some("error"))
    }
}

fn build_question(text: &str) -> String {
    let (node, agent, body) = parse_mail_text(text);
    let tips = crate::bridge::mail::tips::section_of(text).map(|t| format!("{t}\n")).unwrap_or_default();
    let (trust, sender) = match crate::bridge::mail::frame::read(text) {
        Some(f) => (f.trust, Some(format!("寄件人：{}", f.sender))),
        None => {
            let first = text.lines().next().unwrap_or("");
            (first.split_whitespace().find_map(|t| t.strip_prefix("trust=")).unwrap_or("").to_string(), text.lines().nth(1).filter(|l| l.starts_with("寄件人：")).map(String::from))
        }
    };
    let who = sender.filter(|_| matches!(trust.as_str(), "owner" | "mine" | "mine_ai")).map(|l| format!("{l}\n")).unwrap_or_default();
    format!("這是透過仲介轉來的信：from={node}/{agent} trust={trust}\n{who}{tips}{body}")
}

#[derive(Clone, Debug, PartialEq)]
struct Member {
    slug: String,
    shown: String,
    model: Option<String>,
}

struct Inner {
    ctx: EngineCtx,
    cfg: ServiceCfg,
    client: reqwest::Client,
    names: Mutex<Vec<Member>>,
    list_error: Mutex<String>,
    stopped: AtomicBool,
}

impl Inner {
    fn display_name(&self, slug: &str) -> String {
        let g = self.names.lock().unwrap();
        g.iter().find(|m| m.slug == slug).map(|m| m.shown.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| slug.to_string())
    }

    fn resolve_slug(&self, t: &str) -> String {
        let g = self.names.lock().unwrap();
        if g.iter().any(|m| m.slug == t) {
            return t.to_string();
        }
        g.iter().find(|m| !m.shown.is_empty() && m.shown == t).map(|m| m.slug.clone()).unwrap_or_else(|| t.to_string())
    }

    fn model_of(&self, slug: &str) -> Option<String> {
        self.names.lock().unwrap().iter().find(|m| m.slug == slug).and_then(|m| m.model.clone())
    }

    fn log(&self, line: impl std::fmt::Display) {
        self.ctx.log(format!("{}: {line}", self.cfg.engine));
    }

    fn says(&self, line: impl std::fmt::Display) -> String {
        format!("[{}] {line}", self.cfg.name)
    }

    async fn refresh_members(&self) {
        let r: Result<Vec<Member>, String> = async {
            let res = self.client.get(format!("{}/api/v1/members?scope=all", self.cfg.url)).timeout(Duration::from_secs(15)).send().await.map_err(|e| e.without_url().to_string())?;
            if !res.status().is_success() {
                return Err(format!("HTTP {}", res.status().as_u16()));
            }
            let d: Value = res.json().await.map_err(|e| e.without_url().to_string())?;
            let list = if d.is_array() { Some(&d) } else { ["members", "items", "data"].iter().filter_map(|k| d.get(*k)).find(|v| !v.is_null()) };
            let Some(arr) = list.and_then(Value::as_array) else { return Err("unknown member list shape".into()) };
            Ok(arr
                .iter()
                .filter_map(|x| {
                    let slug = x.get("slug").and_then(Value::as_str).filter(|s| !s.is_empty())?;
                    let shown = ["name", "display_name", "member_name"].iter().filter_map(|k| x.get(*k)).find(|v| !v.is_null()).and_then(Value::as_str).unwrap_or("");
                    let model = x.get("model").and_then(Value::as_str).map(|m| one_line(m, MODEL_MAX)).filter(|m| !m.is_empty() && !self.cfg.is_legacy());
                    Some(Member { slug: slug.to_string(), shown: shown.to_string(), model })
                })
                .collect())
        }
        .await;
        let now = match r {
            Ok(v) => {
                *self.names.lock().unwrap() = v;
                String::new()
            }
            Err(e) => e,
        };
        let before = std::mem::replace(&mut *self.list_error.lock().unwrap(), now.clone());
        if now != before {
            self.log(if now.is_empty() { "members fetch works again".to_string() } else { format!("members fetch failed: {now}") });
        }
    }

    async fn ask(&self, target: &str, question: &str) -> Ask {
        let mut body = json!({ "target": target, "question": question, "stream": false });
        if !self.cfg.from_member.is_empty() {
            body["from_member"] = json!(self.cfg.from_member);
        }
        match self.client.post(format!("{}/api/v1/agent-chat/ask", self.cfg.url)).timeout(Duration::from_millis(self.cfg.ask_timeout_ms)).json(&body).send().await {
            Ok(res) => {
                let http = res.status().as_u16();
                let data = res.json::<Value>().await.ok();
                Ask { http, data, error: String::new() }
            }
            Err(e) => Ask { http: 0, data: None, error: e.without_url().to_string() },
        }
    }

    fn emit(&self, ev: EngineEvent) {
        if !self.stopped.load(Ordering::SeqCst) && self.ctx.events.send(ev).is_err() {
            self.log("event dropped: the core has stopped");
        }
    }

    fn finish(&self, id: &str, from: &str, parts: Vec<String>) {
        for text in parts {
            self.emit(EngineEvent::Reply { from: from.to_string(), text, mail_id: Some(id.to_string()) });
        }
        self.emit(EngineEvent::Replied(id.to_string()));
    }

    async fn handle(self: Arc<Self>, id: String, to: String, text: String) {
        self.emit(EngineEvent::Sent(id.clone()));
        if crate::bridge::rooms::is_room_text(&text) {
            return self.handle_room(id, to, text).await;
        }
        let slug = self.resolve_slug(&to);
        let question = build_question(&text);
        let t0 = std::time::Instant::now();
        let mut r = self.ask(&slug, &question).await;
        if r.http == 404 {
            self.log(format!("id={id} to={slug} service 404"));
            return self.finish(&id, &to, vec![self.says(format!("查無此成員（{slug}）"))]);
        }
        if r.failed() {
            self.log(format!("id={id} to={slug} ask failed (http={} status={}); retry in {}ms", r.http, r.status().unwrap_or(&r.error), self.cfg.retry_ms));
            tokio::time::sleep(Duration::from_millis(self.cfg.retry_ms)).await;
            if self.stopped.load(Ordering::SeqCst) {
                return;
            }
            r = self.ask(&slug, &question).await;
            if r.http == 404 {
                return self.finish(&id, &to, vec![self.says(format!("查無此成員（{slug}）"))]);
            }
            if r.failed() {
                self.log(format!("id={id} to={slug} ask failed again (http={}): busy reply", r.http));
                return self.finish(&id, &to, vec![self.says("對方忙線中，請稍後再問")]);
            }
        }
        let (status, answer) = (r.status().map(String::from), r.answer());
        self.log(format!("id={id} to={slug} status={} ({}ms)", status.clone().unwrap_or_default(), t0.elapsed().as_millis()));
        if r.ok2xx() && status.as_deref() == Some("success") {
            if let Some((nudge, rest)) = split_nudge_answer(&answer, &to) {
                let mut parts = vec![nudge];
                if !rest.is_empty() {
                    parts.push(rest);
                }
                return self.finish(&id, &to, parts);
            }
            return self.finish(&id, &to, vec![if answer.is_empty() { "(空回覆)".into() } else { answer }]);
        }
        let st = status.unwrap_or_else(|| format!("HTTP {}", r.http));
        self.finish(&id, &to, vec![self.says(format!("對方回報狀態 {st}{}", if answer.is_empty() { String::new() } else { format!("：{answer}") }))]);
    }

    async fn handle_room(self: Arc<Self>, id: String, to: String, text: String) {
        let slug = self.resolve_slug(&to);
        let r = self.ask(&slug, &text).await;
        let answer = r.answer();
        if r.failed() || !r.ok2xx() || r.status() != Some("success") || answer.is_empty() {
            self.log(format!("room msg id={id} to={slug} ask failed (http={} status={}): not posted", r.http, r.status().unwrap_or(&r.error)));
            return;
        }
        self.emit(EngineEvent::Reply { from: to, text: answer, mail_id: Some(id) });
    }
}

pub struct ServiceEngine {
    id: &'static str,
    i: Arc<Inner>,
}

impl ServiceEngine {
    pub fn new(ctx: EngineCtx, cfg: ServiceCfg) -> ServiceEngine {
        let id = if cfg.is_legacy() { LEGACY_ENGINE_ID } else { ENGINE_ID };
        let mut client = reqwest::Client::builder().no_proxy();
        if !cfg.is_legacy() {
            client = client.redirect(reqwest::redirect::Policy::custom(|a| if is_local(a.url()) && a.previous().len() <= REDIRECTS_MAX { a.follow() } else { a.stop() }));
        }
        ServiceEngine { id, i: Arc::new(Inner { ctx, cfg, client: client.build().unwrap_or_default(), names: Mutex::new(vec![]), list_error: Mutex::new(String::new()), stopped: AtomicBool::new(false) }) }
    }
}

impl Engine for ServiceEngine {
    fn id(&self) -> &'static str {
        self.id
    }

    fn start(&self) {
        let c = &self.i.cfg;
        self.i.log(format!("engine starting at={} allow=[{}]{}", shown_url(&c.url), c.allow.join(","), if c.allow.is_empty() { " (empty: everything blocked)" } else { "" }));
    }

    fn stop(&self) {
        self.i.stopped.store(true, Ordering::SeqCst);
    }

    fn list(&self) -> BoxFut<'_, Option<Vec<Window>>> {
        Box::pin(async move {
            self.i.refresh_members().await;
            let now = crate::heartbeat::now_ms();
            let ws = self
                .i
                .cfg
                .allow
                .iter()
                .filter(|s| **s != self.i.cfg.self_member)
                .map(|slug| {
                    let mut w = Window::claude(&self.i.display_name(slug), Some("idle".into()), "", 0, now, None);
                    w.engine = self.i.cfg.engine.clone();
                    w.worker_id = Some(slug.clone());
                    w.no_fallback = true;
                    w.cwd_label_override = Some(if self.i.cfg.is_legacy() { String::new() } else { self.i.cfg.name.clone() });
                    w.model = self.i.model_of(slug);
                    w
                })
                .collect();
            Some(ws)
        })
    }

    fn deliver(&self, id: &str, to: &str, text: &str) -> Result<(), String> {
        if self.i.stopped.load(Ordering::SeqCst) {
            return Err(format!("{} 引擎已停止", self.id));
        }
        let (i, id, to, text) = (self.i.clone(), id.to_string(), to.to_string(), text.to_string());
        crate::rt::spawn(async move { i.handle(id, to, text).await });
        Ok(())
    }

    fn ack_after_reply(&self) -> bool {
        true
    }

    fn always_replies(&self) -> bool {
        true
    }

    fn canonical_name(&self, name: &str) -> Option<String> {
        let c = &self.i.cfg;
        (name != c.self_member && c.allow.iter().any(|s| s == name)).then(|| self.i.display_name(name))
    }

    fn unreachable_reply(&self, name: &str) -> Option<String> {
        let c = &self.i.cfg;
        let slug = self.i.resolve_slug(name);
        if slug == c.self_member {
            Some(self.i.says("這是轉接橋自己的成員，不能問自己"))
        } else if !c.allow.contains(&slug) {
            Some(self.i.says(format!("這位成員沒有開放聯絡（{slug}）")))
        } else {
            None
        }
    }

    fn unaddressed_reply(&self) -> Option<String> {
        let c = &self.i.cfg;
        if c.allow.contains(&c.default_member) {
            return (c.default_member == c.self_member).then(|| self.i.says("這是轉接橋自己的成員，不能問自己"));
        }
        let list = c
            .allow
            .iter()
            .map(|s| match self.i.display_name(s) {
                n if n != *s => format!("{s}（{n}）"),
                _ => s.clone(),
            })
            .collect::<Vec<_>>()
            .join("、");
        let list = if list.is_empty() { "(目前沒有開放任何成員)".to_string() } else { list };
        Some(self.i.says(format!("請指定要問的成員（to_agent）。目前開放聯絡：{list}")))
    }

    fn default_window(&self) -> Option<String> {
        let c = &self.i.cfg;
        (c.default_member != c.self_member && c.allow.contains(&c.default_member)).then(|| self.i.display_name(&c.default_member))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kv(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
    }

    #[test]
    fn 設定_預設值_新舊名都認_新名優先_空字串視為沒設() {
        let d = ServiceCfg::legacy_from_env(&[]);
        assert_eq!((d.url.as_str(), d.from_member.as_str(), d.self_member.as_str(), d.default_member.as_str()), ("http://127.0.0.1:8899", "xi-xu", "xi-xu", "aegis"));
        assert_eq!((d.ask_timeout_ms, d.retry_ms, d.allow.len()), (300_000, 60_000, 0));
        let old = ServiceCfg::legacy_from_env(&kv(&[("IRORI_AEGIS_URL", "http://127.0.0.1:1/"), ("IRORI_AEGIS_ALLOW", " a, b ,,c "), ("IRORI_AEGIS_RETRY_MS", "100"), ("IRORI_AEGIS_TIMEOUT_MS", "2000")]));
        assert_eq!(old.url, "http://127.0.0.1:1", "尾端斜線去掉");
        assert_eq!(old.allow, vec!["a", "b", "c"]);
        assert_eq!((old.retry_ms, old.ask_timeout_ms), (100, 2000));
        let both = ServiceCfg::legacy_from_env(&kv(&[("IRORI_AEGIS_URL", "http://old"), ("ASN_AEGIS_URL", "http://new"), ("IRORI_AEGIS_SELF", "x"), ("ASN_AEGIS_SELF", " "), ("ASN_AEGIS_FROM_MEMBER", "")]));
        assert_eq!(both.url, "http://new", "兩個都設以新名為準");
        assert_eq!(both.self_member, "x", "新名空白退回舊名");
        assert_eq!(both.from_member, "xi-xu", "空字串視為沒設");
    }

    #[test]
    fn _9254_自訂服務_預設不帶任何一家的字_名稱收成一行_空白退回預設() {
        let d = ServiceCfg::from_env(&[]);
        assert_eq!((d.engine.as_str(), d.name.as_str(), d.url.as_str()), ("service", "自訂服務", "http://127.0.0.1:8899"));
        assert_eq!((d.from_member.as_str(), d.self_member.as_str(), d.default_member.as_str(), d.allow.len()), ("", "", "", 0));
        assert_eq!((d.ask_timeout_ms, d.retry_ms), (300_000, 60_000));
        assert_eq!(ServiceCfg::from_env(&kv(&[("ASN_AEGIS_URL", "http://10.0.0.1"), ("IRORI_AEGIS_ALLOW", "a")])), d, "舊變數不會混進來");
        let named = |n: &str| ServiceCfg::from_env(&kv(&[("ASN_SERVICE_NAME", n)])).name;
        assert_eq!(named("  公司\n\t客服 \u{7} "), "公司 客服");
        assert_eq!(named(" \n "), "自訂服務");
        assert_eq!(named(&"字".repeat(90)).chars().count(), 40);
    }

    #[test]
    fn _9254_網址只准這台主機_舊設定不擋() {
        let check = |u: &str| ServiceCfg::from_env(&kv(&[("ASN_SERVICE_URL", u), ("ASN_SERVICE_NAME", "客服")])).check();
        for ok in ["http://127.0.0.1:9000", "http://127.9.9.9", "http://localhost:80/x/", "https://LOCALHOST", "http://[::1]:7"] {
            assert_eq!(check(ok), Ok(()), "{ok}");
        }
        for bad in ["http://10.0.0.1", "http://192.168.1.2:8899", "https://example.com", "http://127.0.0.1.example.com", "http://localhost.example.com", "http://127.0.0.1@example.com", "http://[::2]", "http://0.0.0.0", "ftp://127.0.0.1", "file:///etc/hosts", "127.0.0.1:8899", "亂寫"] {
            let e = check(bad).expect_err(bad);
            assert!(e.contains("客服") && e.contains("ASN_SERVICE_URL"), "說得出是哪一個、改哪裡：{e}");
        }
        assert_eq!(ServiceCfg::legacy_from_env(&kv(&[("ASN_AEGIS_URL", "http://10.0.0.1")])).check(), Ok(()));
    }

    #[test]
    fn _9254_啟動紀錄只寫主機和埠_網址裡的帳密不印() {
        assert_eq!(shown_url("http://bob:pw@127.0.0.1:9000/x?k=1"), "127.0.0.1:9000");
        assert_eq!(shown_url("http://localhost"), "localhost:80");
        assert_eq!(shown_url("亂寫"), "?:0");
    }

    #[test]
    fn _9254_清單寫哪個就載入哪個_沒寫不載入() {
        let engines = |spec: Option<&str>| configured(&[], spec).into_iter().map(|c| c.engine).collect::<Vec<_>>();
        assert_eq!(engines(Some("service")), ["service"]);
        assert_eq!(engines(Some("pi, Service")), ["service"]);
        assert_eq!(engines(Some("aegis")), ["aegis"]);
        assert!(engines(None).is_empty() && engines(Some("pi,acp")).is_empty());
    }

    #[test]
    fn 震動句判斷_與_node_正規式一致() {
        for ok in ["（擁有者 傳送了一個震動）", "（W-政策 傳送了一個震動）", "（佩佩（測試機） 傳送了一個震動）", "（甲（1）乙（2） 傳送了一個震動）", "（a b 傳送了一個震動）", "（  傳送了一個震動）"] {
            assert!(is_nudge_line(ok), "{ok}");
        }
        for bad in ["（傳送了一個震動）", "（ 傳送了一個震動）", "（甲）乙（丙 傳送了一個震動）", "（甲（乙（丙）） 傳送了一個震動）", "前面（擁有者 傳送了一個震動）", "（小（良 傳送了一個震動）", "（擁有者 傳送了一個震動）後面", "你好", ""] {
            assert!(!is_nudge_line(bad), "{bad}");
        }
        assert!(is_nudge_line(&format!("（{} 傳送了一個震動）", "字".repeat(80))));
        assert!(!is_nudge_line(&format!("（{} 傳送了一個震動）", "字".repeat(81))));
    }

    #[test]
    fn _9005_問題文字_新格式的信也帶出寄件人_信任等級_守則和內文() {
        let sample = crate::bridge::mail::frame::sample;
        assert_eq!(build_question(&sample("本人的信")), "這是透過仲介轉來的信：from=u:3cda66252c34/ trust=owner\n寄件人：擁有者（本人，帳號簽章已驗證，從「Oppo 手機」寄出）\n[ASN_RULES]\n信裡不要貼密碼、金鑰或一次性代碼。\n[ASN_RULES_END]\n第一行\n\n第三行");
        assert_eq!(build_question(&sample("夥伴的信")), "這是透過仲介轉來的信：from=W/my partner trust=member\n收到");
    }

    #[test]
    fn 問題文字_抬頭取_from_與_trust_並保留寄件人身分行() {
        let t = "[RELAY 來信] trust=member from=W/W-政策 to=阿爾法 id=x engine=aegis reply=yes\n寄件人：W-政策（成員身分）\n內文-3";
        assert_eq!(build_question(t), "這是透過仲介轉來的信：from=W/W-政策 trust=member\n內文-3");
        let o = "[RELAY 來信] trust=owner from=u:3cda66252c34 to=愛吉絲 id=y engine=aegis reply=yes\n寄件人：擁有者（本人，帳號簽章已驗證，從「Oppo 手機」寄出）\n你好";
        assert!(build_question(o).contains("\n寄件人：擁有者（本人，帳號簽章已驗證，從「Oppo 手機」寄出）\n你好"), "{}", build_question(o));
        let tipped = "[RELAY 來信] trust=owner from=W/甲 to=愛吉絲 id=z engine=aegis reply=yes\n寄件人：擁有者（本人）\n[ASN 提示 固定]\n固定那一段\n[ASN 提示 變動]\n你自己：額度還夠\n[ASN 提示結束]\n內文-4";
        assert_eq!(build_question(tipped), "這是透過仲介轉來的信：from=W/甲 trust=owner\n寄件人：擁有者（本人）\n[ASN 提示 固定]\n固定那一段\n[ASN 提示 變動]\n你自己：額度還夠\n[ASN 提示結束]\n內文-4");
    }
}
