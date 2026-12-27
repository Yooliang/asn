use super::super::acp_client::AcpClient;
use super::super::rpc::RpcError;
use serde_json::Value;

const SETTING: &str = "permissionMode";
const ASKS: &str = "default";
const REFUSED: &str = "它現在設成動手前不先問，ASN 改不回來，擋不住它，所以沒有讓它開始";

fn mode_of(opened: &Value) -> Option<&str> {
    let option = opened["configOptions"].as_array()?.iter().find(|o| o["id"] == SETTING)?;
    option["options"].as_array()?.iter().any(|v| v["value"] == ASKS).then(|| option["currentValue"].as_str().unwrap_or_default())
}

pub(super) async fn keep_asking(client: &AcpClient, sid: &str, opened: Option<&Value>) -> Result<(), RpcError> {
    if opened.and_then(mode_of).is_none_or(|m| m == ASKS) {
        return Ok(());
    }
    let after = client.set_option(sid, SETTING, ASKS).await?;
    match mode_of(&after) {
        Some(ASKS) => Ok(()),
        _ => Err(RpcError { message: REFUSED.into(), code: None }),
    }
}
