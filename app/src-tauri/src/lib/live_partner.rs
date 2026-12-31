//! 命令入口認「是哪一位夥伴」（名字根治 S5）：畫面帶夥伴代號，這裡問目錄那一位現在的程序與對話。
//! 找不到（橋沒在跑、目錄沒有這一位、程序已經不在或編號被別的程式用走）回白話錯誤，不改用名字找人；
//! 代號格式不對在命令參數那一關就被擋下（`PartnerId` 的反序列化只收 `p_` 加 20 個小寫十六進位字元）。
use super::*;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::{PartnerId, SessionId};

/// 找不到這一位時給畫面看的白話說明
pub(super) const GONE: &str = "找不到這位夥伴，可能已經關閉";

/// 這一位現在的程序編號：目錄記著的程序還在、建立時間也對得上才回
pub(super) fn live_pid_in(directory: Option<&PartnerDirectory>, who: &PartnerId, started: &dyn Fn(u32) -> Option<u64>) -> Result<u32, String> {
    directory.and_then(|d| d.live_pid(who, started)).ok_or_else(|| GONE.to_string())
}

/// 這一位現在的視窗現名：下游還拿名字比 sessions 的命令用（同名的別位下游會拒絕，不會送錯）。
/// 程序已經不在就不回（離線的夥伴目錄裡還留著最後一次看到的名字，不能拿來當現在的視窗）
pub(super) fn live_window_name_in(directory: Option<&PartnerDirectory>, who: &PartnerId, started: &dyn Fn(u32) -> Option<u64>) -> Result<String, String> {
    live_pid_in(directory, who, started)?;
    directory.and_then(|d| d.wire_name(who)).map(|n| n.to_string()).ok_or_else(|| GONE.to_string())
}

/// 這一位現在的對話編號（程序還在才回）
pub(super) fn live_session_in(directory: Option<&PartnerDirectory>, who: &PartnerId, started: &dyn Fn(u32) -> Option<u64>) -> Result<SessionId, String> {
    live_pid_in(directory, who, started)?;
    directory.and_then(|d| d.session_of(who)).ok_or_else(|| GONE.to_string())
}

pub(super) fn add_partner_ids(out: &mut Value, by_session: &dyn Fn(&SessionId) -> Option<PartnerId>) {
    let Some(rows) = out.get_mut("rows").and_then(|r| r.as_array_mut()) else { return };
    for r in rows.iter_mut().filter(|r| matches!(r.get("kind").and_then(|k| k.as_str()), Some("claude" | "pi" | "process"))) {
        let who = r.get("session_id").and_then(|s| s.as_str()).and_then(|s| s.parse::<SessionId>().ok()).and_then(|s| by_session(&s));
        if let Some(id) = who {
            r["partner_id"] = Value::String(id.to_string());
        }
    }
}

/// 命令用：問橋現在的夥伴目錄，程序的建立時間用這台電腦實際查到的
pub(super) fn live_pid(m: &bridge::Manager, who: &PartnerId) -> Result<u32, String> {
    live_pid_in(m.partner_directory().as_ref(), who, &heartbeat::process_started_ms)
}

/// 命令用：同 [`live_window_name_in`]
pub(super) fn live_window_name(m: &bridge::Manager, who: &PartnerId) -> Result<String, String> {
    live_window_name_in(m.partner_directory().as_ref(), who, &heartbeat::process_started_ms)
}

/// 命令用：同 [`live_session_in`]
pub(super) fn live_session(m: &bridge::Manager, who: &PartnerId) -> Result<SessionId, String> {
    live_session_in(m.partner_directory().as_ref(), who, &heartbeat::process_started_ms)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 橋沒在跑（沒有目錄）：任何代號都是找不到，回白話說明。
    /// 目錄裡同名的兩位各認各的、離線的不當成現在的視窗，測在 `partner/tests.rs`（目錄內部狀態只有那邊摸得到）
    #[test]
    fn 命令入口_橋沒在跑_回白話找不到() {
        let who: PartnerId = "p_0123456789abcdef0123".parse().unwrap();
        let started = |_: u32| Some(1);
        assert_eq!(live_pid_in(None, &who, &started), Err(GONE.to_string()));
        assert_eq!(live_window_name_in(None, &who, &started), Err(GONE.to_string()));
        assert!(live_session_in(None, &who, &started).is_err());
        assert!(!GONE.is_empty() && !GONE.contains("p_"), "給畫面看的字不帶代號");
    }

    /// 工作管理員的列：同名的兩個視窗各自問各自的對話編號，補上各自的代號；問不到、不是 Claude 視窗的列不帶
    #[test]
    fn 工作管理員的列照對話編號補夥伴代號_同名各補各的() {
        let a: PartnerId = "p_0000000000000000000a".parse().unwrap();
        let b: PartnerId = "p_0000000000000000000b".parse().unwrap();
        let c: PartnerId = "p_0000000000000000000c".parse().unwrap();
        let d: PartnerId = "p_0000000000000000000d".parse().unwrap();
        let mut out = serde_json::json!({"rows": [
            {"kind": "claude", "name": "同名", "session_id": "sess-a"},
            {"kind": "claude", "name": "同名", "session_id": "sess-b"},
            {"kind": "claude", "name": "同名", "session_id": "sess-none"},
            {"kind": "claude", "name": "沒有對話編號"},
            {"kind": "pi", "name": "同名", "session_id": "sess-pi"},
            {"kind": "terminal", "name": "同名", "session_id": "sess-a"},
            {"kind": "process", "name": "同名", "session_id": "sess-codex"},
            {"kind": "process", "name": "codex #9"},
        ]});
        add_partner_ids(&mut out, &|s| match s.to_string().as_str() {
            "sess-a" => Some(a.clone()),
            "sess-b" => Some(b.clone()),
            "sess-pi" => Some(c.clone()),
            "sess-codex" => Some(d.clone()),
            _ => None,
        });
        let ids: Vec<Option<&str>> = out["rows"].as_array().unwrap().iter().map(|r| r["partner_id"].as_str()).collect();
        assert_eq!(ids, vec![Some("p_0000000000000000000a"), Some("p_0000000000000000000b"), None, None, Some("p_0000000000000000000c"), None, Some("p_0000000000000000000d"), None]);
        let mut empty = serde_json::json!({"known": []});
        add_partner_ids(&mut empty, &|_| None);
        assert_eq!(empty, serde_json::json!({"known": []}));
    }

    /// 代號格式不對在命令參數那一關就被擋下，錯誤是白話（不是名字、大小寫與長度都不對）
    #[test]
    fn 命令入口_代號格式不對_回白話錯誤_不拿名字猜() {
        for bad in ["T-甲", "", "p_0123", "P_0123456789abcdef0123", "p_0123456789ABCDEF0123", "p_0123456789abcdef01234"] {
            let e = serde_json::from_value::<PartnerId>(serde_json::json!(bad)).unwrap_err().to_string();
            assert!(e.contains("夥伴代號格式不對"), "{bad:?}：{e}");
        }
        assert!(serde_json::from_value::<PartnerId>(serde_json::json!("p_0123456789abcdef0123")).is_ok());
    }
}
