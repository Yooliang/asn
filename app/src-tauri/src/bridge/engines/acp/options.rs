use super::super::acp_client::AcpClient;
use super::super::acp_models::valid_model;
use super::super::rpc::RpcError;
use super::{asks, AcpDriver};
use serde_json::Value;

pub(super) fn session_models(r: &Value) -> Option<(Vec<String>, Option<String>)> {
    let m = r.get("models")?;
    let list = m.get("availableModels").and_then(Value::as_array).into_iter().flatten().filter_map(|x| x.get("modelId").and_then(Value::as_str)).filter(|x| valid_model(x)).map(String::from).collect();
    Some((list, m.get("currentModelId").and_then(Value::as_str).map(String::from)))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Reopen {
    Load,
    Resume,
    Never,
}

impl Reopen {
    pub(super) fn of(init: &Value) -> Reopen {
        let caps = init.get("agentCapabilities");
        if caps.and_then(|c| c.get("loadSession")).and_then(Value::as_bool) == Some(true) {
            Reopen::Load
        } else if caps.and_then(|c| c.pointer("/sessionCapabilities/resume")).is_some_and(Value::is_object) {
            Reopen::Resume
        } else {
            Reopen::Never
        }
    }

    pub(super) fn possible(self) -> bool {
        self != Reopen::Never
    }

    pub(super) async fn run(self, client: &AcpClient, sid: &str, cwd: &str) -> Result<Value, RpcError> {
        match self {
            Reopen::Load => client.load_session(sid, cwd).await,
            Reopen::Resume => client.resume_session(sid, cwd).await,
            Reopen::Never => Err(RpcError { message: "這個 agent 沒有宣告能接回既有的對話".into(), code: None }),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ModelOption {
    id: String,
    rows: Vec<(String, String)>,
    current: Option<String>,
}

fn parts_of(value: &str) -> Vec<String> {
    match serde_json::from_str::<Vec<String>>(value) {
        Ok(parts) if !parts.is_empty() => parts,
        _ if value.contains('/') => value.replace(['#', ':'], "-").split('/').map(String::from).collect(),
        _ => vec![value.to_string()],
    }
}

impl ModelOption {
    pub(super) fn of(resp: &Value) -> Option<ModelOption> {
        if session_models(resp).is_some_and(|(listed, _)| !listed.is_empty()) {
            return None;
        }
        let options = resp.get("configOptions")?.as_array()?;
        let named = |o: &&Value| match o.get("category").and_then(Value::as_str) {
            Some(category) => category == "model",
            None => o.get("id").and_then(Value::as_str) == Some("model"),
        };
        let model = options.iter().find(named)?;
        let id = model.get("id")?.as_str()?.to_string();
        let listed = model.get("options").and_then(Value::as_array).into_iter().flatten();
        let values: Vec<String> = listed
            .flat_map(|o| o.get("options").and_then(Value::as_array).cloned().unwrap_or_else(|| vec![o.clone()]))
            .filter_map(|o| o.get("value").and_then(Value::as_str).map(String::from))
            .collect();
        let short = |v: &str| parts_of(v).pop().unwrap_or_default();
        let shown = |v: &str| if values.iter().filter(|x| short(x) == short(v)).count() > 1 { parts_of(v).join(".") } else { short(v) };
        let rows: Vec<(String, String)> = values.iter().map(|v| (shown(v), v.clone())).filter(|(m, _)| valid_model(m)).collect();
        let current = model.get("currentValue").and_then(Value::as_str).and_then(|v| rows.iter().find(|r| r.1 == v)).map(|r| r.0.clone());
        Some(ModelOption { id, rows, current })
    }

    pub(super) fn models(&self) -> (Vec<String>, Option<String>) {
        (self.rows.iter().map(|r| r.0.clone()).collect(), self.current.clone())
    }

    fn value_of(&self, model: &str) -> Option<&str> {
        self.rows.iter().find(|r| r.0 == model).map(|r| r.1.as_str())
    }
}

async fn switch_model(client: &AcpClient, option: Option<&ModelOption>, sid: &str, model: &str) -> Result<Option<(ModelOption, Value)>, RpcError> {
    let Some(option) = option else { return client.set_model(sid, model).await.map(|_| None) };
    let fail = |message: String| Err(RpcError { message, code: None });
    let Some(value) = option.value_of(model) else { return fail(format!("可選的模型裡沒有 {model}")) };
    let told = client.set_option(sid, &option.id, value).await?;
    match ModelOption::of(&told) {
        Some(o) if o.current.as_deref() == Some(model) => Ok(Some((o, told))),
        other => fail(format!("送出 {model} 後，程式回報用的是 {}", other.and_then(|o| o.current).unwrap_or_else(|| "（沒有說）".into()))),
    }
}

impl AcpDriver {
    pub(super) async fn apply_recorded_model(&self, client: &AcpClient, sid: &str) -> Result<(), RpcError> {
        let want = self.a.cfg.model.trim();
        let (list, now) = self.sh.models.lock().unwrap().clone();
        if want.is_empty() || now.as_deref() == Some(want) {
            return Ok(());
        }
        if !list.iter().any(|m| m == want) {
            (self.a.log)(format!("記下的模型 {want} 不在這個 agent 列出的可選模型裡，照預設跑"));
            return Ok(());
        }
        match self.send_model(client, sid, want).await {
            Ok(told) => {
                self.sh.models.lock().unwrap().1 = Some(want.to_string());
                (self.a.log)(format!("已套用記下的模型 {want}"));
                self.recheck(client, sid, told.as_ref()).await
            }
            Err(e) => {
                (self.a.log)(format!("套用記下的模型 {want} 失敗，照預設跑：{}", e.message));
                Ok(())
            }
        }
    }

    pub(super) fn keep_option(&self, o: ModelOption) {
        *self.sh.models.lock().unwrap() = o.models();
        *self.sh.model_option.lock().unwrap() = Some(o);
    }

    pub(super) async fn send_model(&self, client: &AcpClient, sid: &str, model: &str) -> Result<Option<Value>, RpcError> {
        let option = self.sh.model_option.lock().unwrap().clone();
        let Some((after, told)) = switch_model(client, option.as_ref(), sid, model).await? else { return Ok(None) };
        self.keep_option(after);
        Ok(Some(told))
    }

    pub(super) async fn recheck(&self, client: &AcpClient, sid: &str, told: Option<&Value>) -> Result<(), RpcError> {
        asks::keep_asking(client, sid, &self.a.cfg, told, &self.a.log).await.inspect_err(|_| client.stop())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn recorded(method: &str) -> Value {
        let all: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/acp-options/dsh-0.3.0-rc.4.json")).unwrap();
        all[method]["result"].clone()
    }

    #[test]
    fn 接回對話_1917_照對方宣告的能力選方法() {
        assert_eq!(Reopen::of(&recorded("initialize")), Reopen::Resume);
        assert_eq!(Reopen::of(&json!({"agentCapabilities": {"loadSession": true, "sessionCapabilities": {"resume": {}}}})), Reopen::Load);
        for none in [json!({}), json!({"agentCapabilities": {"loadSession": false}}), json!({"agentCapabilities": {"sessionCapabilities": {"resume": null}}})] {
            assert_eq!(Reopen::of(&none), Reopen::Never, "{none}");
        }
    }

    #[test]
    fn 型號_1917_從選項讀出來_畫面用短名_送回去用原本的值() {
        let o = ModelOption::of(&recorded("session/new")).unwrap();
        assert_eq!(o.models(), (vec!["deepseek-v4-flash".into(), "deepseek-flash".into(), "deepseek-v4-pro".into()], Some("deepseek-v4-flash".into())));
        assert_eq!(o.value_of("deepseek-v4-pro"), Some(r#"["deepseek-official","deepseek-v4-pro"]"#));
        assert_eq!(o.value_of("沒有這個"), None);
        assert_eq!(ModelOption::of(&json!({"models": {"availableModels": []}})), None);
    }

    #[test]
    fn 型號_1917_grok_兩份清單都給_照舊用_models_那一份() {
        let real: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/grok-acp/effort.json")).unwrap();
        let opened = &real["session_new"];
        assert!(opened["configOptions"].is_array(), "樣本要兩份都有才測得到");
        assert_eq!(ModelOption::of(opened), None, "有值就會改送 session/set_config_option，Grok 的換法就變了");
        assert_eq!(session_models(opened).unwrap().1.as_deref(), Some("loc-a"));
        let mut empty = opened.clone();
        empty["models"] = json!({"availableModels": []});
        assert_eq!(ModelOption::of(&empty).unwrap().models().1.as_deref(), Some("loc-a"), "models 是空的才看選項");
    }

    #[test]
    fn 型號_1917_兩家有同名的型號時帶上來源分得開_沒分組的也讀得到() {
        let o = ModelOption::of(&json!({"configOptions": [{"id": "m", "category": "model", "currentValue": "[\"b\",\"x\"]", "options": [
            {"value": "[\"a\",\"x\"]"}, {"value": "[\"b\",\"x\"]"}, {"value": "plain-1"}, {"value": "有空格 的"}]}]})).unwrap();
        assert_eq!(o.models(), (vec!["a.x".into(), "b.x".into(), "plain-1".into()], Some("b.x".into())));
        assert_eq!(o.value_of("b.x"), Some(r#"["b","x"]"#));
    }

    #[test]
    fn 型號_1917_minimax_代號帶來源和斜線_畫面只寫型號_送回去用原本的值() {
        let real: Value = serde_json::from_str(include_str!("../../../../tests/fixtures/mcode-acp/0.9.2.json")).unwrap();
        let opened = &real["session_new"]["result"];
        assert_eq!(super::super::session_models(opened).unwrap().0, Vec::<String>::new(), "models 那份的代號全帶斜線，收不下，才走選項");
        let o = ModelOption::of(opened).unwrap();
        assert_eq!(o.models().0[..3], ["MiniMax-M4", "MiniMax-M3-none-thinking", "MiniMax-M3-thinking"]);
        assert_eq!((o.models().1.as_deref(), o.value_of("MiniMax-M3-thinking")), (Some("fake-1"), Some("minimax/MiniMax-M3#thinking")));
        let two = ModelOption::of(&json!({"configOptions": [{"id": "model", "currentValue": "b:x/m", "options": [{"value": "a/m"}, {"value": "b:x/m"}]}]})).unwrap();
        assert_eq!(two.models(), (vec!["a.m".into(), "b-x.m".into()], Some("b-x.m".into())), "同名時帶上來源");
    }

    #[test]
    fn 型號_1917_沒寫類別才看代號_寫了別的類別就不是() {
        let one = |extra: Value| {
            let mut o = json!({"id": "model", "currentValue": "m1", "options": [{"value": "m1"}]});
            o.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            ModelOption::of(&json!({ "configOptions": [o] }))
        };
        assert_eq!(one(json!({})).unwrap().models().1.as_deref(), Some("m1"));
        assert_eq!(one(json!({"category": "mode"})), None);
        assert_eq!(one(json!({"id": "other"})), None);
    }
}
