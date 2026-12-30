use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize, Debug, PartialEq, Clone)]
pub struct CodexLogin {
    /// 帳號 email；用 API 金鑰登入或讀不到時是空字串
    pub email: String,
    pub plan: String,
    /// "chatgpt"（用 ChatGPT 帳號登入）／"api_key"（只有 API 金鑰，沒有帳號 email）
    pub mode: String,
}

/// 真實的 Codex 家目錄（CODEX_HOME 優先）；只有 Tauri 指令會呼叫，測試不碰
pub fn codex_home() -> PathBuf {
    std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| crate::identity::home_dir().join(".codex"))
}

pub fn auth_file(dir: &Path) -> PathBuf {
    dir.join("auth.json")
}

fn str_at<'a>(v: &'a serde_json::Value, ptr: &str) -> Option<&'a str> {
    v.pointer(ptr).and_then(|x| x.as_str()).filter(|s| !s.is_empty())
}

pub fn current(dir: &Path) -> Result<Option<CodexLogin>, String> {
    let text = match std::fs::read_to_string(dir.join("auth.json")) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("讀不到 Codex 登入檔：{}", e.kind())),
    };
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|_| "Codex 登入檔格式不對".to_string())?;
    drop(text);
    if let Some(jwt) = str_at(&v, "/tokens/id_token") {
        let payload = jwt.split('.').nth(1).and_then(|p| URL_SAFE_NO_PAD.decode(p.trim_end_matches('=')).ok()).and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok());
        let Some(c) = payload else { return Err("Codex 登入檔裡的身分資料壞了".into()) };
        let email = str_at(&c, "/email").unwrap_or("").to_string();
        let plan = str_at(&c, "/https:~1~1api.openai.com~1auth/chatgpt_plan_type").unwrap_or("").to_string();
        return Ok(Some(CodexLogin { email, plan, mode: "chatgpt".into() }));
    }
    // 只看有沒有 API 金鑰（不取值）
    if str_at(&v, "/OPENAI_API_KEY").is_some() {
        return Ok(Some(CodexLogin { email: String::new(), plan: String::new(), mode: "api_key".into() }));
    }
    Ok(None)
}

pub fn login_state(dir: &Path) -> crate::claude_login::Login {
    use crate::claude_login::Login;
    match current(dir) {
        Ok(None) => Login::NotLoggedIn,
        Ok(Some(c)) if c.email.is_empty() => Login::In(c.mode),
        Ok(Some(c)) => Login::In(c.email),
        Err(why) => Login::Unreadable(why),
    }
}

#[cfg_attr(feature = "gui", tauri::command)]
pub fn codex_account_current() -> Result<Option<CodexLogin>, String> {
    current(&codex_home())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jwt(payload: &str) -> String {
        format!("{}.{}.{}", URL_SAFE_NO_PAD.encode(r#"{"alg":"none"}"#), URL_SAFE_NO_PAD.encode(payload), "FAKE-SIGNATURE")
    }
    fn write_auth(dir: &Path, body: &str) {
        std::fs::write(dir.join("auth.json"), body).unwrap();
    }

    #[test]
    fn 讀出_email_與方案_其他欄位不外流() {
        let d = tempfile::tempdir().unwrap();
        let id = jwt(r#"{"email":"me@x.test","sub":"FAKE-SUB","https://api.openai.com/auth":{"chatgpt_plan_type":"plus","chatgpt_account_id":"FAKE-ACC"}}"#);
        write_auth(d.path(), &format!(r#"{{"OPENAI_API_KEY":null,"tokens":{{"id_token":"{id}","access_token":"FAKE-ACCESS","refresh_token":"FAKE-REFRESH","account_id":"FAKE-ACC"}},"last_refresh":"2026-10-21T00:00:00Z"}}"#));
        let c = current(d.path()).unwrap().unwrap();
        assert_eq!((c.email.as_str(), c.plan.as_str(), c.mode.as_str()), ("me@x.test", "plus", "chatgpt"));
        let shown = serde_json::to_string(&c).unwrap();
        assert!(!shown.contains("FAKE-"), "{shown}");
    }

    #[test]
    fn 沒登入_只有_api_金鑰_壞掉的檔案() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(current(d.path()), Ok(None));
        write_auth(d.path(), r#"{"OPENAI_API_KEY":"sk-FAKE","tokens":null}"#);
        let c = current(d.path()).unwrap().unwrap();
        assert_eq!((c.email.as_str(), c.mode.as_str()), ("", "api_key"));
        assert!(!serde_json::to_string(&c).unwrap().contains("FAKE"));
        write_auth(d.path(), r#"{"OPENAI_API_KEY":null}"#);
        assert_eq!(current(d.path()), Ok(None));
        write_auth(d.path(), "{壞掉");
        assert!(current(d.path()).is_err());
        write_auth(d.path(), r#"{"tokens":{"id_token":"not-a-jwt"}}"#);
        let e = current(d.path()).unwrap_err();
        assert!(!e.contains("not-a-jwt"), "錯誤訊息不帶檔案內容");
    }

    #[test]
    fn 方案缺少時只有_email() {
        let d = tempfile::tempdir().unwrap();
        write_auth(d.path(), &format!(r#"{{"tokens":{{"id_token":"{}"}}}}"#, jwt(r#"{"email":"a@b.test"}"#)));
        let c = current(d.path()).unwrap().unwrap();
        assert_eq!((c.email.as_str(), c.plan.as_str()), ("a@b.test", ""));
    }
}
