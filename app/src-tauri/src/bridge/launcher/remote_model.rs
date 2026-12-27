use super::*;

pub const REMOTE_MODEL_VENDORS: [&str; 4] = ["claude", "codex", "gemini", "muse"];

pub(super) fn remote_model_vendors() -> Vec<&'static str> {
    REMOTE_MODEL_VENDORS.into_iter().filter(|v| *v != super::engines::codex::ENGINE_ID || crate::launch::codex_open::desk::manage_on()).collect()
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

/// 遠端指定型號 → 怎麼用。先驗格式（統一規則，不信任後台已驗過）、再依 profile 分流：
/// pi 與 `pi_*` 欄位不並存；Claude 視窗（明寫 engine）→ Arg；Gemini 背景（先核對 agy 清單）→ Record；
/// Grok、沒寫 engine 的自訂 profile、其他廠牌 → 回中文原因，不退回預設型號。
/// agy_listed＝這台 agy 列不列得出這個型號（Err＝讀不到清單）
pub fn remote_model_plan(l: &Value, profile_id: &str, p: &Profile, agy_listed: &dyn Fn(&str) -> Result<bool, String>) -> Result<RemoteModel, String> {
    let Some(m) = remote_model_field(l)? else { return Ok(RemoteModel::None) };
    let has = |k: &str| l.get(k).is_some_and(|v| !v.is_null() && v.as_str().is_none_or(|x| !x.trim().is_empty()));
    if p.engine == "pi" || has("pi_provider") || has("pi_model") {
        return Err(MODEL_WITH_PI.into());
    }
    if p.mode == LaunchMode::Background {
        if !matches!(profile_id, "gemini" | "muse") {
            return Err(MODEL_BG_UNSUPPORTED.into());
        }
        // 記下的模型載入時會濾掉不合窄規則的代號，所以先擋下，不讓它被無聲丟掉
        if !bg_model_valid(&m) {
            return Err(MODEL_BG_FORMAT.into());
        }
        return match agy_listed(&m)? {
            true => Ok(RemoteModel::Record(m)),
            false if profile_id == "muse" => Err(format!("這台電腦的 Muse 沒有「{m}」這個型號（可能清單剛換過），請重新選一次")),
            false => Err(format!("這台電腦的 agy 沒有「{m}」這個型號（可能清單剛換過），請重新選一次")),
        };
    }
    crate::launch::local::remote_model_args(&p.engine, &[], &m)?;
    Ok(RemoteModel::Arg(m))
}

pub(super) const MUSE_LIST_UNREADABLE: &str = "讀不到這台電腦的 Muse 型號清單（可能還沒登入），請稍後再試，或先不指定型號";

pub(super) fn muse_listed(read: &crate::agent_tools::models::VendorModels, model: &str) -> Result<bool, String> {
    match read.status {
        crate::agent_tools::models::Status::Ok => Ok(read.models.iter().any(|m| m.id == model)),
        _ => Err(MUSE_LIST_UNREADABLE.into()),
    }
}

pub(super) fn bg_model_valid(m: &str) -> bool {
    super::engines::acp_models::valid_model(m)
}

/// 工作者啟動成功後照它的固定編號鍵記下的型號，且跟請求指定的一致才算；沒有就 None
pub fn confirmed_bg_model(work_dir: &Path, key: &WorkerKey, model: &str) -> Option<String> {
    let rec = super::engines::acp_models::read(&work_dir.join(super::engines::acp_models::MODELS_FILE)).ok()?;
    rec.get(key).filter(|m| m.as_str() == model).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told_is_what_we_take() {
        let prof = |engine: &str, mode: LaunchMode| Profile { label: "x".into(), command: "c".into(), args: vec![], engine: engine.into(), mode, disabled: false, disabled_reason: String::new() };
        let cases = [("claude", prof("claude", LaunchMode::Window)), ("codex", prof("codex", LaunchMode::Window)), ("gemini", prof("acp", LaunchMode::Background)), ("grok", prof("acp", LaunchMode::Background)), ("muse", prof("muse-code", LaunchMode::Background))];
        for v in REMOTE_MODEL_VENDORS {
            assert!(cases.iter().any(|(id, _)| *id == v), "{v} 加進回報，這裡也要加它的開法");
        }
        let told = remote_model_vendors();
        for (id, p) in &cases {
            let taken = remote_model_plan(&json!({ "model": "m-1" }), id, p, &|_| Ok(true)).is_ok();
            assert_eq!(taken, told.contains(id), "{id}：回報說能選，就一定要收；收了就要回報");
        }
    }

    #[test]
    fn 回報能選型號的廠牌_跟真的收不收一致_1917() {
        for on in [false, true] {
            crate::launch::codex_open::desk::TEST_MANAGE.set(Some(on));
            assert_eq!(remote_model_vendors().contains(&"codex"), on);
            told_is_what_we_take();
        }
        crate::launch::codex_open::desk::TEST_MANAGE.set(None);
    }
}
