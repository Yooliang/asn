use super::*;

impl Launcher {
    pub(super) async fn report_with(&self, l: &Value, status: &str, detail: &str, used: Option<&str>, stuck_code: Option<&str>) {
        self.record(l, status, detail);
        let id = l.get("id").and_then(Value::as_str).unwrap_or("");
        let mut body = json!({ "id": id, "status": status, "detail": detail });
        if let Some(u) = used.filter(|u| crate::model_id::valid_model_id(u)) {
            body["model_used"] = json!(u);
        }
        if let Some(c) = stuck_code {
            body["stuck_code"] = json!(c);
        }
        if let Err(e) = self.relay.api("launch_result", Some(body)).await {
            self.log.line(&format!("launch_result failed id={id}: {e}"));
        }
    }
}
