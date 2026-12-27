use super::grok_adopt::{read_active, resolve};
use crate::bridge::procscan::ProcAgent;
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Signals {
    #[serde(default)]
    context_tokens_used: u64,
    #[serde(default)]
    context_window_tokens: u64,
    primary_model_id: Option<String>,
}

fn dir_of(grok_home: &Path, session_id: &str) -> Option<PathBuf> {
    std::fs::read_dir(grok_home.join("sessions")).ok()?.flatten().map(|d| d.path().join(session_id)).find(|d| d.is_dir())
}

fn signals_of(grok_home: &Path, pid: u32, started_ms: Option<u64>) -> Option<Signals> {
    let found = resolve(&read_active(grok_home).ok()?, pid, &|sid| dir_of(grok_home, sid).is_some(), started_ms).ok()?;
    serde_json::from_slice(&std::fs::read(dir_of(grok_home, &found.session_id)?.join("signals.json")).ok()?).ok()
}

pub fn fill(procs: &mut [ProcAgent], grok_home: &Path, started_ms: &dyn Fn(u32) -> Option<u64>) {
    for p in procs.iter_mut().filter(|p| p.engine == "grok" && !p.background) {
        let Some(s) = signals_of(grok_home, p.pid, started_ms(p.pid)) else { continue };
        p.context = (s.context_tokens_used > 0).then_some((s.context_tokens_used, s.context_window_tokens));
        p.model = s.primary_model_id.filter(|m| super::acp_models::valid_model(m)).or(p.model.take());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SID: &str = "01a2b647-d63f-7651-8c0e-d7ffcdfec5fb";
    const OPENED_MS: u64 = 1_798_354_490_978;

    fn home(signals: &str) -> tempfile::TempDir {
        let d = tempfile::tempdir().unwrap();
        let talk = d.path().join("sessions").join("%2Fhome%2Fme%2Fwork").join(SID);
        std::fs::create_dir_all(&talk).unwrap();
        std::fs::write(talk.join("signals.json"), signals).unwrap();
        std::fs::write(d.path().join("active_sessions.json"), include_str!("../../../tests/fixtures/grok-term/active_sessions.json")).unwrap();
        d
    }

    fn grok(pid: u32) -> ProcAgent {
        ProcAgent { pid, engine: "grok".into(), model: None, label: None, background: false, hidden: None, detail: None, place_unknown: false, partner_id: None, context: None }
    }

    fn seen(signals: &str, p: ProcAgent, started: Option<u64>) -> serde_json::Value {
        let d = home(signals);
        let mut list = [p];
        fill(&mut list, d.path(), &|_| started);
        list[0].to_json()
    }

    const REAL: &str = include_str!("../../../tests/fixtures/grok-term/signals.json");

    #[test]
    fn _7762_自己在終端開的_grok_名單帶型號與對話用量_名字不變() {
        let v = seen(REAL, grok(14186), Some(OPENED_MS - 900));
        assert_eq!((&v["model"], &v["context_used"], &v["context_limit"], &v["context_pct"]), (&"grok-4.6".into(), &1333.into(), &200_000.into(), &1.into()));
        assert_eq!(v["name"], "grok #14186（前景）", "名單上認它靠這個名字，不能跟著型號變");
    }

    #[test]
    fn _7762_對不上這個程序_背景跑的_還沒說過話_都不帶用量() {
        for (p, started) in [(grok(14187), None), (grok(14186), Some(OPENED_MS + 60_000)), (ProcAgent { background: true, ..grok(14186) }, None), (ProcAgent { engine: "codex".into(), ..grok(14186) }, None)] {
            let v = seen(REAL, p, started);
            assert!(v.get("context_used").is_none() && v.get("model").is_none(), "{v}");
        }
        for bad in [r#"{"contextTokensUsed":0,"contextWindowTokens":200000}"#, "", "[]"] {
            assert!(seen(bad, grok(14186), None).get("context_used").is_none(), "{bad}");
        }
        let v = seen(r#"{"contextTokensUsed":5000}"#, grok(14186), None);
        assert!(v["context_used"] == 5000 && v.get("context_limit").is_none() && v.get("context_pct").is_none(), "沒有上限就只寫用了多少：{v}");
    }

    #[test]
    fn 守門_名單每一輪都補上() {
        let up = include_str!("../core/roster_upload.rs");
        let scan = up.split("let registered = super::procscan::registered_pids").nth(1).unwrap();
        assert!(scan.split(".await").next().unwrap().contains("super::engines::grok_seen::fill(&mut procs,"));
    }
}
