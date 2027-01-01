use super::frame::word;
use super::{clean_label, taipei_hm};
use crate::bridge::engines::service::LEGACY_NUDGE_HINT;
use crate::timeutil::{civil_from_days, parse_ts_ms};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const BUILTIN: &str = include_str!("../../../../../shared/mail-tips.json");
const ASK_MAX: usize = 10;
const ASK_AGAIN_MS: u64 = 600_000;
const FRESH_MS: u64 = 1_800_000;

fn builtin() -> &'static Value {
    static TEXTS: OnceLock<Value> = OnceLock::new();
    TEXTS.get_or_init(|| serde_json::from_str(BUILTIN).expect("shared/mail-tips.json"))
}

#[cfg(test)]
pub fn now_v() -> u64 {
    version_of(builtin()).unwrap()
}

#[cfg(test)]
pub fn builtin_words() -> Value {
    quota_words(builtin()).clone()
}

fn tips_head() -> &'static str {
    builtin()["fixed"]["head"].as_str().and_then(|h| h.rsplit_once(' ')).map_or("", |(head, _)| head)
}

fn tips_foot() -> &'static str {
    builtin()["foot"].as_str().unwrap_or_default()
}

fn version_of(v: &Value) -> Option<u64> {
    v.get("v").and_then(Value::as_u64).filter(|n| *n > 0)
}

pub fn fixed_rules(texts: &Value, vendor: &str) -> (u64, Vec<String>) {
    let v = version_of(texts).unwrap_or_default();
    let lines = fixed_lines(texts, v, vendor).unwrap_or_default();
    (v, lines.into_iter().map(|l| if vendor == "claude" { l.replace(word("rules", "old_reply_way"), word("rules", "reply_way")) } else { l }).collect())
}

pub fn act_rules(texts: &Value, acts: &[&str]) -> Vec<String> {
    acts.iter().filter_map(|a| texts["changing"]["acts"][*a].as_str().map(String::from)).collect()
}

pub fn quota_words(texts: &Value) -> &Value {
    &texts["changing"]["status"]["quota"]
}

pub fn vendor_for(engine_id: &str, plugin: bool) -> &'static str {
    match engine_id {
        "claude" if plugin => "claude",
        "claude" => "claude_no_mod",
        "pi" => "pi",
        _ => "auto",
    }
}

pub fn acts_of(tips: &Value) -> Vec<&str> {
    tips.get("acts").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect()
}

pub fn grown_old(tips: &Value, now: u64) -> bool {
    let at = tips["now"]["at"].as_str().or_else(|| tips["at"].as_str()).and_then(parse_ts_ms).and_then(|t| u64::try_from(t).ok());
    at.is_some_and(|t| now.saturating_sub(t) > FRESH_MS)
}

fn usable(texts: &Value) -> bool {
    let has = |path: &[&str]| path.iter().try_fold(texts, |v, k| v.get(*k)).is_some_and(Value::is_string);
    version_of(texts).is_some()
        && texts["fixed"]["common"].is_array()
        && texts["fixed"]["vendors"]["auto"].is_array()
        && texts["foot"].as_str().is_some_and(|f| f.starts_with(tips_foot()))
        && ["fixed", "changing"].iter().all(|k| texts[*k]["head"].as_str().is_some_and(|h| h.starts_with(tips_head()) && !h.starts_with(tips_foot())))
        && [["fixed", "head"], ["fixed", "about"], ["changing", "head"], ["changing", "about"]].iter().all(|p| has(p))
        && ["line", "line_with_state", "from", "self", "late"].iter().all(|k| has(&["changing", "status", *k]))
        && has(&["changing", "status", "quota", "unknown"])
}

pub struct TipTexts {
    dir: PathBuf,
    kept: BTreeMap<u64, Value>,
    asked: BTreeMap<u64, u64>,
}

impl TipTexts {
    pub fn at(asn_home: &Path) -> TipTexts {
        TipTexts { dir: asn_home.join("ledger").join("tips"), kept: BTreeMap::new(), asked: BTreeMap::new() }
    }

    fn file_of(&self, v: u64) -> PathBuf {
        self.dir.join(format!("{v}.json"))
    }

    fn read(&self, v: u64) -> Option<Value> {
        let text = std::fs::read_to_string(self.file_of(v)).ok()?;
        serde_json::from_str::<Value>(&text).ok().filter(|t| version_of(t) == Some(v) && usable(t))
    }

    pub fn get(&mut self, v: u64) -> Option<&Value> {
        if version_of(builtin()) == Some(v) {
            self.save_builtin();
            return Some(builtin());
        }
        if !self.kept.contains_key(&v) {
            let read = self.read(v)?;
            self.kept.insert(v, read);
        }
        self.kept.get(&v)
    }

    fn save_builtin(&mut self) {
        let v = version_of(builtin()).unwrap_or_default();
        if self.kept.contains_key(&v) {
            return;
        }
        if self.read(v).is_none() {
            if let Err(e) = self.write(v, builtin()) {
                elog!("[tips] version {v} not saved: {e}");
            }
        }
        self.kept.insert(v, builtin().clone());
    }

    fn write(&self, v: u64, texts: &Value) -> Result<(), String> {
        crate::settings::atomic::write(&self.file_of(v), texts.to_string().as_bytes(), crate::settings::atomic::STATE).map_err(|e| e.to_string())
    }

    pub fn missing(&mut self, res: &Value, now: u64) -> Vec<u64> {
        let of = |v: &Value| v["messages"].as_array().into_iter().flatten().filter_map(|m| version_of(m.get("tips")?)).collect::<Vec<_>>();
        let mut want: Vec<u64> = of(res);
        want.extend(res["views"].as_array().into_iter().flatten().flat_map(of));
        want.sort_unstable();
        want.dedup();
        want.retain(|v| self.get(*v).is_none() && self.asked.get(v).is_none_or(|t| now.saturating_sub(*t) >= ASK_AGAIN_MS));
        want.truncate(ASK_MAX);
        self.asked.extend(want.iter().map(|v| (*v, now)));
        want
    }

    pub fn keep(&mut self, res: &Value) -> Vec<String> {
        let mut failed = vec![];
        for texts in res.get("tip_texts").and_then(Value::as_array).into_iter().flatten() {
            let Some(v) = version_of(texts).filter(|_| usable(texts)) else {
                failed.push("a version came back in a shape this program cannot read".to_string());
                continue;
            };
            if self.get(v).is_some() {
                continue;
            }
            if let Err(e) = self.write(v, texts) {
                failed.push(format!("version {v} not saved: {e}"));
            }
            self.kept.insert(v, texts.clone());
        }
        failed
    }

    pub async fn fetch<A: crate::inbox_mode::MailApi>(&mut self, relay: &A, action: &str, body: Option<Value>, now: u64, say: &mut (dyn FnMut(&str) + Send)) -> Result<Value, String> {
        let ask = |extra: String, body: Option<Value>| async move { relay.call(&format!("{action}{extra}"), body).await };
        let (first, more) = match body {
            Some(mut b) => {
                b["tips"] = json!(1);
                (String::new(), Some(b))
            }
            None => ("&tips=1".to_string(), None),
        };
        let res = ask(first.clone(), more.clone()).await?;
        let want = self.missing(&res, now);
        if want.is_empty() {
            return Ok(res);
        }
        let list = want.iter().map(u64::to_string).collect::<Vec<_>>().join(",");
        let again = match more {
            Some(mut b) => {
                b["tip_texts"] = json!(list);
                ask(first, Some(b)).await
            }
            None => ask(format!("{first}&tip_texts={list}"), None).await,
        };
        match again {
            Ok(got) => {
                self.keep(&got).iter().for_each(|why| say(&format!("tip texts: {why}")));
                let left = want.iter().filter(|v| self.get(**v).is_none()).map(u64::to_string).collect::<Vec<_>>().join(",");
                if !left.is_empty() {
                    say(&format!("tip texts {left} not given; mails with them go without tips"));
                }
            }
            Err(e) => say(&format!("tip texts {list} not fetched: {e}")),
        }
        Ok(res)
    }

    pub fn shown_body(&mut self, body: &str, tips: &Value) -> String {
        let of_mail = version_of(tips).and_then(|v| self.get(v)).cloned();
        body_without_acts(body, tips, &[Some(builtin()), of_mail.as_ref()].into_iter().flatten().collect::<Vec<_>>())
    }

    pub fn given(&mut self, tips: Option<&Value>) -> &Value {
        match tips.and_then(version_of) {
            Some(v) if self.get(v).is_some() => &self.kept[&v],
            _ => builtin(),
        }
    }

    pub fn section(&mut self, tips: &Value, vendor: &str) -> Option<String> {
        section_with(tips, self.get(version_of(tips)?)?, vendor)
    }
}

pub(super) fn day_time(iso: &str) -> Option<String> {
    let ms = parse_ts_ms(iso)?;
    let (_, m, d) = civil_from_days((ms + 8 * 3_600_000).div_euclid(86_400_000));
    Some(format!("{m}/{d} {}", taipei_hm(u64::try_from(ms).ok()?)))
}

pub(super) fn fill(text: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find('{') {
        out += &rest[..i];
        let known = values.iter().find_map(|(k, v)| rest[i + 1..].strip_prefix(k)?.strip_prefix('}').map(|next| (*v, next)));
        match known {
            Some((v, next)) => {
                out += v;
                rest = next;
            }
            None => {
                out.push('{');
                rest = &rest[i + 1..];
            }
        }
    }
    out + rest
}

fn status_line(s: &Value, words: &Value) -> Option<String> {
    let word = |v: &Value| v.as_str().map(String::from);
    let who = match s.get("who").and_then(Value::as_str) {
        Some("from") => fill(words["from"].as_str()?, &[("name", &clean_label(s.get("name").and_then(Value::as_str).unwrap_or("")))]),
        _ => word(&words["self"])?,
    };
    let resets = s["quota"]["resets_at"].as_str().and_then(day_time);
    let state = s["quota"]["state"].as_str().unwrap_or("unknown");
    let key = if state == "exhausted" && resets.is_none() { "exhausted_no_reset" } else { state };
    let quota = word(&words["quota"][key]).or_else(|| word(&words["quota"]["unknown"]))?;
    let quota = fill(&quota, &[("resets", resets.as_deref().unwrap_or(""))]);
    Some(match s.get("state").and_then(Value::as_str).and_then(|st| words["state"][st].as_str()) {
        Some(st) => fill(words["line_with_state"].as_str()?, &[("who", &who), ("quota", &quota), ("state", st)]),
        None => fill(words["line"].as_str()?, &[("who", &who), ("quota", &quota)]),
    })
}

fn fixed_lines(texts: &Value, v: u64, vendor: &str) -> Option<Vec<String>> {
    let knows = |t: &Value| t["fixed"]["vendors"][vendor].is_array();
    let (fixed, vendor) = match [texts, builtin()].into_iter().find(|t| knows(t)) {
        Some(t) => (&t["fixed"], vendor),
        None => (&texts["fixed"], "auto"),
    };
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let mut lines = vec![fill(fixed["about"].as_str()?, &[("v", &v.to_string())])];
    lines.extend(list(&fixed["common"]).iter().filter(|c| !list(&c["skip"]).contains(&json!(vendor))).filter_map(|c| c["text"].as_str().map(String::from)));
    lines.extend(list(&fixed["vendors"][vendor]).iter().filter_map(|t| t.as_str().map(String::from)));
    Some(lines)
}

fn section_with(tips: &Value, texts: &Value, vendor: &str) -> Option<String> {
    let v = version_of(tips).filter(|v| version_of(texts) == Some(*v))?;
    let changing = &texts["changing"];
    let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
    let mut lines = fixed_lines(texts, v, vendor)?;
    lines[0] = format!("{} {}", texts["fixed"]["head"].as_str()?, lines[0]);
    let mut changed: Vec<String> = acts_of(tips).iter().filter_map(|a| changing["acts"][*a].as_str().map(String::from)).collect();
    changed.extend(list(&tips["status"]).iter().filter_map(|s| status_line(s, &changing["status"])));
    if let Some(late) = tips["now"]["at"].as_str().and_then(day_time) {
        changed.push(fill(changing["status"]["late"].as_str()?, &[("at", &late)]));
        changed.extend(list(&tips["now"]["status"]).iter().filter_map(|s| status_line(s, &changing["status"])));
    }
    if !changed.is_empty() {
        let at = tips.get("at").and_then(Value::as_str).and_then(day_time)?;
        lines.push(format!("{} {}", changing["head"].as_str()?, fill(changing["about"].as_str()?, &[("at", &at)])));
        lines.extend(changed);
    }
    lines.push(texts["foot"].as_str()?.to_string());
    Some(lines.join("\n"))
}

fn act_lines(texts: &[&Value], act: &str) -> Vec<String> {
    texts.iter().filter_map(|t| t["changing"]["acts"][act].as_str().map(String::from)).collect()
}

fn body_without_acts(body: &str, tips: &Value, texts: &[&Value]) -> String {
    let acts = acts_of(tips);
    let line = |s: &str| s.trim_end_matches('\r').trim().to_string();
    let mut lines: Vec<&str> = body.split('\n').collect();
    let nudge = |l: &str| l == LEGACY_NUDGE_HINT || act_lines(texts, "nudge").iter().any(|n| n == l);
    let call = |l: &str| act_lines(texts, "call").iter().flat_map(|c| [c.as_str(), c.split('；').next().unwrap_or(c)]).any(|c| l.strip_prefix('（').and_then(|l| l.strip_suffix('）')) == Some(c));
    if acts.contains(&"nudge") && lines.get(1).is_some_and(|l| nudge(&line(l))) {
        lines.remove(1);
    }
    if acts.contains(&"call") && lines.len() > 1 && lines.first().is_some_and(|l| call(&line(l))) {
        lines.remove(0);
    }
    lines.join("\n")
}

fn section_range(lines: &[&str]) -> Option<(usize, usize)> {
    if super::frame::is_frame_lines(lines) {
        return super::frame::rules_range(lines);
    }
    let from = lines.iter().position(|l| l.starts_with(tips_head()))?;
    let to = from + lines[from..].iter().position(|l| l.starts_with(tips_foot()))?;
    Some((from, to))
}

pub fn section_of(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.split('\n').collect();
    section_range(&lines).map(|(from, to)| lines[from..=to].join("\n"))
}

pub fn without_section(text: &str) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    match section_range(&lines) {
        Some((from, to)) => [&lines[..from], &lines[to + 1..]].concat().join("\n"),
        None => text.to_string(),
    }
}

pub fn for_old_pi(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.split('\n').collect();
    let (from, to) = section_range(&lines)?;
    let changing = lines[from + 1..to].iter().position(|l| l.starts_with(tips_head())).map(|i| &lines[from + 1 + i..=to]).unwrap_or_default();
    let note = super::responsive_note("pi");
    Some([&lines[..from], &[note.as_str()], changing, &lines[to + 1..]].concat().join("\n"))
}

#[cfg(test)]
#[path = "tips_tests.rs"]
mod tests;
