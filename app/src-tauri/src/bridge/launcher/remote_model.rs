use super::*;
use crate::agent_tools::models::sources::Remote;
use crate::agent_tools::models::{Status, Vendor, VendorModels};

pub(super) fn remote_model_vendors() -> Vec<&'static str> {
    let takes = |v: &Vendor| match v.source().remote {
        Remote::No => false,
        Remote::Arg(open) => open(),
        Remote::Listed { .. } => (v.source().on)(),
    };
    Vendor::ALL.into_iter().filter(takes).map(Vendor::id).collect()
}

fn background(profile_id: &str) -> Option<(Vendor, &'static str)> {
    Vendor::ALL.into_iter().find_map(|v| match v.source().remote {
        Remote::Listed { profile, label } if profile == profile_id => Some((v, label)),
        _ => None,
    })
}

pub(super) fn bg_model_listed(env: &dyn LaunchEnv, profile_id: &str, model: &str) -> Result<bool, String> {
    background(profile_id).map_or_else(|| Err(MODEL_BG_UNSUPPORTED.into()), |(vendor, label)| env.model_listed(vendor, label, model))
}

pub(crate) fn listed(label: &str, v: &VendorModels, model: &str) -> Result<bool, String> {
    if v.status != Status::Ok {
        return Err(unreadable(label));
    }
    Ok(v.models.iter().any(|m| m.id == model))
}

pub(crate) fn unreadable(label: &str) -> String {
    crate::i18n::text("zh-Hant", "launch.models_unreadable", &[("tool", label)])
}

#[derive(Debug, Clone, PartialEq)]
pub enum RemoteModel {
    None,
    Arg(String),
    Record(String),
}

/// 請求裡的 `model`：沒帶或 null＝沒指定；帶了就一定要是字串且符合統一規則，不合格回錯（不丟掉、不改成預設型號）
pub fn remote_model_field(l: &Value) -> Result<Option<String>, String> {
    match l.get("model") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if crate::model_id::valid_model_id(s) => Ok(Some(s.clone())),
        Some(_) => Err(crate::launch::local::MODEL_BAD.into()),
    }
}

pub fn remote_model_plan(l: &Value, profile_id: &str, p: &Profile, listed: &dyn Fn(&str) -> Result<bool, String>) -> Result<RemoteModel, String> {
    let Some(m) = remote_model_field(l)? else { return Ok(RemoteModel::None) };
    let has = |k: &str| l.get(k).is_some_and(|v| !v.is_null() && v.as_str().is_none_or(|x| !x.trim().is_empty()));
    if p.engine == "pi" || has("pi_provider") || has("pi_model") {
        return Err(MODEL_WITH_PI.into());
    }
    if p.mode == LaunchMode::Background {
        let Some((_, tool)) = background(profile_id).filter(|(v, _)| (v.source().on)()) else { return Err(MODEL_BG_UNSUPPORTED.into()) };
        return match listed(&m)? {
            true => Ok(RemoteModel::Record(m)),
            false => Err(crate::i18n::text("zh-Hant", "launch.model_gone", &[("tool", tool), ("model", &m)])),
        };
    }
    crate::launch::local::remote_model_args(&p.engine, &[], &m)?;
    Ok(RemoteModel::Arg(m))
}

pub fn confirmed_bg_model(work_dir: &Path, key: &WorkerKey, model: &str) -> Option<String> {
    let rec = super::engines::acp_models::read(&work_dir.join(super::engines::acp_models::MODELS_FILE)).ok()?;
    rec.get(key).filter(|m| m.as_str() == model).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_tools::models::sources::SOURCES;
    use crate::agent_tools::models::Code;
    use crate::muse_models::TEST_MUSE;

    const MUSE: &str = "muse";
    const MCODE: &str = "mcode";

    fn told_is_what_we_take() {
        let prof = |engine: &str, mode: LaunchMode| Profile { label: "x".into(), command: "c".into(), args: vec![], engine: engine.into(), mode, disabled: false, disabled_reason: String::new() };
        let cases = [("claude", prof("claude", LaunchMode::Window)), ("codex", prof("codex", LaunchMode::Window)), ("gemini", prof("acp", LaunchMode::Background)), ("grok", prof("acp", LaunchMode::Background)), ("muse", prof("acp", LaunchMode::Background)), ("deepseek", prof("acp", LaunchMode::Background)), ("minimax", prof("acp", LaunchMode::Background))];
        let profile_of = |vendor: &str| SOURCES.iter().find(|s| s.id == vendor).map_or(vendor.to_string(), |s| if let Remote::Listed { profile, .. } = s.remote { profile.to_string() } else { vendor.to_string() });
        for s in SOURCES.iter().filter(|s| !matches!(s.remote, Remote::No)) {
            assert!(cases.iter().any(|(id, _)| *id == s.id), "{} 加進回報，這裡也要加它的開法", s.id);
        }
        let told = remote_model_vendors();
        for (id, p) in &cases {
            let taken = remote_model_plan(&json!({ "model": "m-1" }), &profile_of(id), p, &|_| Ok(true)).is_ok();
            assert_eq!(taken, told.contains(id), "{id}：回報說能選，就一定要收；收了就要回報");
        }
    }

    #[test]
    fn 回報能選型號的廠牌_跟真的收不收一致_1917() {
        for on in [false, true] {
            for codex_on in [false, true] {
                TEST_MUSE.set(Some(on));
                crate::launch::codex_open::desk::TEST_MANAGE.set(Some(codex_on));
                told_is_what_we_take();
                let told = remote_model_vendors();
                assert_eq!((told.contains(&MUSE), told.contains(&"codex")), (on, codex_on));
            }
        }
        TEST_MUSE.set(None);
        crate::launch::codex_open::desk::TEST_MANAGE.set(None);
    }

    #[test]
    fn _9231_遠端指定_muse_型號_清單有才收_沒有就說是_muse_code_沒有() {
        TEST_MUSE.set(Some(true));
        let p = Profile { label: "x".into(), command: "muse".into(), args: vec![], engine: "acp".into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() };
        let plan = |m: &str| remote_model_plan(&json!({ "model": m }), MUSE, &p, &|x| Ok(x == "muse-spark-1.2"));
        assert_eq!(plan("muse-spark-1.2"), Ok(RemoteModel::Record("muse-spark-1.2".into())));
        let e = plan("muse-9").unwrap_err();
        assert!(e.contains("Muse Code 沒有「muse-9」") && !e.contains("agy"), "{e}");
        TEST_MUSE.set(None);
    }

    struct Lists;
    impl LaunchEnv for Lists {
        fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
            Err(String::new())
        }
        fn start(&self, _: &LaunchConfig, _: &str, _: &str, _: &str, _: &[String], _: Option<&str>) -> Result<u32, String> {
            Err(String::new())
        }
        fn model_listed(&self, vendor: Vendor, _: &str, m: &str) -> Result<bool, String> {
            Ok(m.to_lowercase().starts_with(vendor.id()))
        }
    }

    #[test]
    fn _9231_各家的型號只跟自己的清單比() {
        for (profile, model, want) in [(MUSE, "muse-spark-1.2", true), (MUSE, "gemini-3.8-flash", false), ("gemini", "gemini-3.8-flash", true), ("gemini", "muse-spark-1.2", false), (MCODE, "MiniMax-M4", true), (MCODE, "muse-spark-1.2", false), (MUSE, "MiniMax-M4", false)] {
            assert_eq!(bg_model_listed(&Lists, profile, model), Ok(want), "{profile} {model}");
        }
    }

    struct NoLists;
    impl LaunchEnv for NoLists {
        fn config(&self, _fresh: bool) -> Result<LaunchConfig, String> {
            Err(String::new())
        }
        fn start(&self, _: &LaunchConfig, _: &str, _: &str, _: &str, _: &[String], _: Option<&str>) -> Result<u32, String> {
            Err(String::new())
        }
    }

    #[test]
    fn _9545_沒有清單可對_或不是這幾家的背景設定_都不放行() {
        assert_eq!(bg_model_listed(&NoLists, "grok", "grok-4.7"), Err(unreadable("Grok")));
        for other in ["my-custom-bg", "claude", "pi", ""] {
            assert_eq!(bg_model_listed(&Lists, other, "grok-4.7"), Err(MODEL_BG_UNSUPPORTED.into()), "{other}");
        }
    }

    #[test]
    fn _9231_讀不到_muse_的清單就不放行_說是哪一家() {
        let muse_listed = |v: &VendorModels, m: &str| listed(background(MUSE).unwrap().1, v, m);
        let ok = VendorModels::from_text(Vendor::Muse, "muse-spark-1.2\n");
        assert_eq!((muse_listed(&ok, "muse-spark-1.2"), muse_listed(&ok, "muse-9")), (Ok(true), Ok(false)));
        let out = muse_listed(&VendorModels::unavailable(Vendor::Muse, Code::NotLoggedIn, ""), "muse-spark-1.2").unwrap_err();
        assert!(out.contains("Muse Code") && !out.contains("agy"), "{out}");
    }

    #[test]
    fn _9227_遠端指定_minimax_型號_跟這台_mcode_的清單比_沒有或讀不到都說是_minimax_code() {
        let own = background(MCODE).unwrap().1;
        let list = crate::minimax_models::models_from(&serde_json::from_str(include_str!("../../../tests/fixtures/mcode-acp/0.9.2.json")).map(|v: Value| v["session_new"].clone()).unwrap());
        let p = Profile { label: "x".into(), command: "mcode".into(), args: vec![], engine: "acp".into(), mode: LaunchMode::Background, disabled: false, disabled_reason: String::new() };
        let plan = |m: &str| remote_model_plan(&json!({ "model": m }), MCODE, &p, &|x| listed(own, &list, x));
        assert_eq!(plan("MiniMax-M4"), Ok(RemoteModel::Record("MiniMax-M4".into())));
        assert!(plan("MiniMax-M9").unwrap_err().contains("MiniMax Code 沒有「MiniMax-M9」"));
        let out = listed(own, &VendorModels::unavailable(Vendor::Minimax, Code::NotLoggedIn, ""), "MiniMax-M4").unwrap_err();
        assert!(out.contains("讀不到 MiniMax Code"), "{out}");
    }
}
