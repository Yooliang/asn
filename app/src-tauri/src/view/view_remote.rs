//! 看別台電腦的畫面：發起觀看的那台（D）這一側（#597 別台看畫面 PR 5）。
//!
//! - 發起只有一個入口：本人按「終端」（lib.rs 的 `term_view_remote_start`），直接用設備金鑰簽。11-08 起不再跳本人確認（Hello 或確認框，`presence` 保留未用）。
//! - 那台的設備公鑰和本機記住的比（TOFU）：換了就不開始並通知本人；第一次看到的，驗過 T 的簽章才記住（first 通知只有 T 寄）。
//! - 之後的回報迴圈**不簽章、不確認本人**：每 [`REPORT_EVERY_S`] 秒回報一次狀態，拿到對方的一次性公鑰就導出金鑰、開始收。
//! - **只收不送：** 這裡只有接收頻道，沒有任何送出端（守門測試）。暫停、結束只走控制面的固定狀態值。
//! - 收到的畫面在 `DReceiver` 解密、擋重放、再過濾一次，才交給畫面；畫面那邊只能看。
//! - 紀錄只有長度和次數，沒有畫面內容。
#![cfg_attr(not(test), allow(dead_code))]
use crate::view_handshake::{self, Session};
use crate::view_frame::{DReceiver, Frame, Received};
use std::collections::HashMap;
use std::sync::Mutex;

/// 回報間隔（秒）。T 那邊超過 90 秒沒回報就停
pub const REPORT_EVERY_S: u64 = 15;
/// 對方還沒接受時，隔幾秒回報一次（越早拿到對方的公鑰，越早開始收畫面；頻道不留訊息，開始收之前送的幅會漏掉）
pub const WAIT_ACCEPT_EVERY_S: u64 = 1;
/// 等對方接受最多這麼久用快的間隔，之後回到 [`REPORT_EVERY_S`]（對方一直沒接受，不要一直每秒打後台）
pub const WAIT_ACCEPT_FOR_S: u64 = 60;

/// 下一次回報前要等幾秒。accepted：已經拿到對方的公鑰；waited_s：從開始到現在幾秒
pub fn report_wait_s(accepted: bool, waited_s: u64) -> u64 {
    if !accepted && waited_s < WAIT_ACCEPT_FOR_S { WAIT_ACCEPT_EVERY_S } else { REPORT_EVERY_S }
}
/// 一次觀看多久（秒），和後台上限相同（後台允許 10 分 30 秒，留 30 秒時鐘差）
pub const VIEW_SECS: i64 = 600;
/// 同時最多看幾個，和後台上限相同
pub const MAX_OPEN: usize = 3;
pub const TOO_MANY: &str = "同時最多看 3 個畫面，請先結束一個";
/// 那台的設備公鑰和這台記住的不同
pub const TARGET_KEY_CHANGED: &str = "那台電腦的設備金鑰變了，沒有開始看。如果是你重裝了那台，請到「設定 → 設備」那台的「詳情」按「重新認這台」再看一次";

/// 手機上那台電腦的金鑰和記住的不一樣時給本人看的話：帶新的完整指紋（分組），讓本人到那台的設定頁對照。
/// `old_fp` 只在原本那把確認過時才給（還沒確認的不顯示：確認時要從選項裡選出它）。
/// `local_name` 只能是這支手機自己記住的名字（不用後台這次給的）；沒記名字就寫「這台電腦」
pub fn phone_key_changed_text(local_name: &str, old_fp: Option<&str>, new_fp: &str) -> String {
    let who = if local_name.trim().is_empty() { "這台電腦".to_string() } else { format!("「{local_name}」") };
    let fps = match old_fp {
        Some(old) => format!("原本的指紋 {old}，現在是 {new_fp}"),
        None => format!("現在的指紋是 {new_fp}"),
    };
    format!("{who}的金鑰和這支手機記住的不一樣（{fps}），已經擋下。如果那台重灌或換了電腦，請到那台的設定頁確認指紋是 {new_fp}；確定是那台，再到這支手機「設備」裡那台的「詳情」按「重新認這台」，重新連一次。")
}

/// 本人在畫面上要的狀態：看、暫停（畫面被藏起來）、結束
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Want {
    Watching,
    Paused,
    Ended,
}

impl Want {
    pub fn report_state(self) -> &'static str {
        match self {
            Want::Watching => "watching",
            Want::Paused => "paused",
            Want::Ended => "ended",
        }
    }
}

/// 進行中的觀看：本人要的狀態。回報迴圈每次讀它
#[derive(Default)]
pub struct RemoteViews {
    open: Mutex<HashMap<String, Want>>,
    /// 那台傳來的結束原因代碼（#2518）。回報迴圈結束時讀它，畫面就能講白話
    ends: Mutex<HashMap<String, String>>,
}

impl RemoteViews {
    /// 登記一筆新的。滿了就拒絕
    pub fn add(&self, id: &str) -> Result<(), String> {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if open.len() >= MAX_OPEN {
            return Err(TOO_MANY.to_string());
        }
        open.insert(id.to_string(), Want::Watching);
        Ok(())
    }
    pub fn want(&self, id: &str) -> Want {
        self.open.lock().unwrap_or_else(|e| e.into_inner()).get(id).copied().unwrap_or(Want::Ended)
    }
    /// 本人改狀態。已經結束的不會再打開
    pub fn set(&self, id: &str, w: Want) {
        if let Some(v) = self.open.lock().unwrap_or_else(|e| e.into_inner()).get_mut(id) {
            if *v != Want::Ended {
                *v = w;
            }
        }
    }
    /// 那台說它結束了（原因代碼）：記下來並讓回報迴圈馬上收。本人已經按結束的、不在登記裡的不理（不蓋掉本人的結束）
    pub fn set_end(&self, id: &str, code: &str) {
        let mut open = self.open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(v) = open.get_mut(id) {
            if *v != Want::Ended {
                *v = Want::Ended;
                self.ends.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), code.to_string());
            }
        }
    }
    /// 取走那台傳來的結束原因代碼（沒有就是 None）
    pub fn take_end(&self, id: &str) -> Option<String> {
        self.ends.lock().unwrap_or_else(|e| e.into_inner()).remove(id)
    }
    pub fn remove(&self, id: &str) {
        self.open.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        self.ends.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }
}

/// 新的觀看編號（uuid v4）
pub fn new_session_id() -> Result<String, String> {
    crate::rand_id::try_uuid_v4().map_err(|_| "產生不了觀看編號".to_string())
}

/// 這次觀看的資料。到期時間取整秒，T 拿到的也是整秒
pub fn session(id: &str, me_node: &str, to_node: &str, window: &str, scope: view_handshake::Scope, now_s: i64) -> Session {
    Session { id: id.to_string(), d_node: me_node.to_string(), t_node: to_node.to_string(), window: window.to_string(), scope, expires_s: now_s + VIEW_SECS }
}

/// 回報的結果怎麼處理
#[derive(Debug, PartialEq)]
pub enum Step {
    /// 對方還沒接受，繼續等
    Waiting,
    /// 拿到對方的一次性公鑰和簽章，可以導出金鑰
    Accepted { t_eph: String, t_sig: String },
    /// 這次觀看結束了（對方拒絕、到期、任一方結束、這筆不見了）
    Ended(String),
}

/// 看後台回的 report：結束、還在等、已接受
pub fn step_of(report: &serde_json::Value) -> Step {
    let s = |k: &str| report.get(k).and_then(serde_json::Value::as_str);
    match s("status") {
        Some("ended") => Step::Ended(s("end_reason").unwrap_or("ended").to_string()),
        Some("requested") => Step::Waiting,
        Some("accepted" | "watching" | "paused") => match (s("t_eph_pub"), s("t_sig")) {
            (Some(e), Some(g)) => Step::Accepted { t_eph: e.to_string(), t_sig: g.to_string() },
            _ => Step::Waiting,
        },
        _ => Step::Ended("gone".to_string()),
    }
}

pub fn end_text(reason: &str) -> String {
    if reason == "no_response" {
        return crate::i18n::text("zh-Hant", "view_end.no_response", &[]);
    }
    if reason == "verify_again" {
        return crate::i18n::text("zh-Hant", "view_end.verify_again", &[]);
    }
    match reason {
        "rejected" => "那台沒有接受，可能是現在沒有這個夥伴的畫面，或是那台沒有允許別台看",
        "mobile_off" => "帳號設定關掉了「允許移動設備查看終端」，所以看不了。要看請在電腦或手機的「設定 → 安全性」把它打開，再看一次",
        "clock_off" => "那台電腦的時間不準，所以看不了。請在那台的系統設定打開「自動設定時間」，再試一次",
        "busy" => "那台有另一個確認還沒處理，請先到那台電腦把它按掉，再重新開始",
        "input_off" => "那台的版本還關著遠端打字，請先更新那台的 ASN，再重新開始",
        "held_prompt" => "對方畫面出現需要本人確認的框，這次觀看和遠端輸入都已經結束。請在那台電腦的畫面上處理完再重新開始",
        "target_ended" => "那台結束了觀看",
        "expired" => "時間到了，要再看請再按一次",
        "viewer_ended" | "ended" => "已經結束",
        "bad_frames" => "收到的畫面一直解不開，已經結束",
        "input_untrusted" => "這位夥伴的工作資料夾在那台還沒有授權，不能從別台打字。把它「關閉視窗」再「喚醒」一次就可以了。",
        "input_stalled" | "input_stopped" => "網路不穩，打字已經停止，最後幾個字可能沒送到",
        "read_failed" => "那台電腦暫時讀不到畫面，可以試著重新啟動那台的終端服務，或稍後再看一次",
        "window_gone" => "這位夥伴的視窗關掉或重開了，這次觀看已經結束",
        "seal_failed" => "那台電腦這次沒能把畫面傳過來，請稍後再看一次；一直這樣的話，請重新啟動那台的 ASN",
        "ctl_lost" => "那台電腦連不上伺服器，已經停止傳畫面，等它連上網路後再看一次",
        "not_allowed" => "那台電腦剛剛關掉了允許別台查看，這次觀看已經結束",
        "session_gone" => "那台電腦找不到這次觀看，已經結束，請再看一次",
        "input_idle" => "太久沒有打字，這次已經結束",
        _ => "這次觀看結束了",
    }
    .to_string()
}

pub const WAIT_ACCEPT_GIVE_UP_S: u64 = 120;
pub fn accept_timed_out(accepted: bool, waited_s: u64) -> bool {
    !accepted && waited_s >= WAIT_ACCEPT_GIVE_UP_S
}

pub const REMOTE_OFF: &str = "帳號設定關掉了「允許我的其他設備替你的電腦開新夥伴」，所以看不了別台的畫面，也不能遠端打字。要用請在電腦或手機的「設定 → 安全性」把它打開，再按一次「終端」";

pub fn remote_off(data_dir: &std::path::Path) -> Option<&'static str> {
    use crate::settings::account_security::{read, Known};
    match read(data_dir) {
        (a, Known::Read) if !a.remote_launch => Some(REMOTE_OFF),
        _ => None,
    }
}

pub fn start_error_text(err: &str, scope: view_handshake::Scope) -> &'static str {
    use view_handshake::Scope;
    let code = err.split_whitespace().last().unwrap_or("");
    match (code, scope) {
        (crate::relay::TENANT_INACTIVE, _) => crate::relay::TENANT_INACTIVE_TEXT,
        ("clock_off", _) => "這台設備的時間不準，所以看不了。請到系統設定打開「自動設定時間」，再試一次",
        ("busy", Scope::Input) => "你的另一台設備正在那台電腦打字，請先結束那邊，再試一次。沒有別台在打字的話，過幾分鐘再試",
        ("busy", Scope::View) => "你已經有三個畫面在看那台電腦，請先關掉一個，再試一次",
        ("rate_limited", _) => "這一小時開太多次了，請晚一點再試",
        ("not_found", _) => "找不到那台電腦，可能已經移除或停用了",
        ("no_key", _) => "那台電腦還沒準備好讓別台看，請先在那台打開最新版的 ASN，再試一次",
        ("forbidden", _) => "這個帳號看不了那台電腦，請確認兩台登入的是同一個帳號",
        _ => "沒有發起成功，請稍後再試",
    }
}

pub fn frame_wire(event: &str, payload: &serde_json::Value) -> Option<String> {
    if event != "frame" {
        return None;
    }
    payload.get("w").and_then(serde_json::Value::as_str).map(str::to_string)
}

/// 那台傳來的結束訊號（#2518）：事件名要對、解得開、序號比收過的新，才回結束原因代碼；舊版電腦不會送，收不到就照舊靠後台回報
pub fn receive_end(rx: &mut DReceiver, event: &str, payload: &serde_json::Value) -> Option<String> {
    if event != crate::view_frame::END_NOTICE_EVENT {
        return None;
    }
    rx.receive_end(payload.get("w").and_then(serde_json::Value::as_str)?)
}

/// 解出來的畫面交給畫面前要做的事：解密、擋重放、再過濾（DReceiver），回要顯示的畫面或要結束
pub enum Show {
    Frame(Frame),
    Skip,
    End,
}

pub fn receive(rx: &mut DReceiver, wire: &str) -> Show {
    match rx.receive(wire) {
        Received::Frame(_, f) => Show::Frame(f),
        Received::Dropped => Show::Skip,
        Received::TooManyBad => Show::End,
    }
}

/// D 導出金鑰：用 T 的設備公鑰（呼叫端已經和本機記住的比過）驗 T 的簽章
pub fn finish(t_pub: &str, eph: view_handshake::Eph, s: &Session, t_eph: &str, t_sig: &str, now_s: i64) -> Result<DReceiver, String> {
    let key = view_handshake::d_finish(t_pub, eph, s, t_eph, t_sig, now_s)?;
    Ok(DReceiver::new(key, &s.id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn 觀看編號是_uuid_v4_每次不同() {
        let a = new_session_id().unwrap();
        assert_eq!(a.len(), 36);
        assert_eq!(&a[14..15], "4");
        assert!("89ab".contains(&a[19..20]));
        assert_ne!(a, new_session_id().unwrap());
    }

    #[test]
    fn 同時最多三個_結束的不會再打開() {
        let v = RemoteViews::default();
        for i in 0..MAX_OPEN {
            v.add(&format!("s{i}")).unwrap();
        }
        assert_eq!(v.add("多").unwrap_err(), TOO_MANY);
        v.set("s0", Want::Paused);
        assert_eq!(v.want("s0"), Want::Paused);
        v.set("s0", Want::Ended);
        v.set("s0", Want::Watching);
        assert_eq!(v.want("s0"), Want::Ended, "結束了就是結束了");
        assert_eq!(v.want("沒有"), Want::Ended);
        v.remove("s0");
        v.add("新").unwrap();
    }

    #[test]
    fn 帳號關掉允許其他設備_看的這一台先擋下_講清楚是哪個開關() {
        let d = tempfile::tempdir().unwrap();
        assert_eq!(remote_off(d.path()), None, "還沒讀到帳號設定：照起始值，不擋");
        crate::settings::account_security::put(d.path(), "remote_launch", false).unwrap();
        let why = remote_off(d.path()).expect("帳號關掉了：不發起，免得那台不理、這邊等到到期");
        assert!(why.contains("允許我的其他設備替你的電腦開新夥伴") && why.contains("設定 → 安全性"), "{why}");
        crate::settings::account_security::put(d.path(), "remote_launch", true).unwrap();
        assert_eq!(remote_off(d.path()), None);
        let src = include_str!("../lib/view_poller.rs").replace("\r\n", "\n");
        let start = src.split("pub(super) async fn term_view_remote_start(").nth(1).expect("有電腦版發起").split("\n}\n").next().unwrap();
        let gate = start.find("view_remote::remote_off(").expect("電腦版發起前先看帳號的開關");
        assert!(gate < start.find("view_d::begin(").unwrap(), "擋在打後台之前");
    }

    #[test]
    fn 回報結果_等待_接受_結束() {
        assert_eq!(step_of(&json!({ "status": "requested" })), Step::Waiting);
        assert_eq!(step_of(&json!({ "status": "accepted" })), Step::Waiting, "還沒有公鑰");
        assert_eq!(step_of(&json!({ "status": "accepted", "t_eph_pub": "e", "t_sig": "g" })), Step::Accepted { t_eph: "e".into(), t_sig: "g".into() });
        assert_eq!(step_of(&json!({ "status": "ended", "end_reason": "rejected" })), Step::Ended("rejected".into()));
        assert_eq!(step_of(&json!({ "error": "not_found" })), Step::Ended("gone".into()), "這筆不見了");
        assert_eq!(end_text("expired"), "時間到了，要再看請再按一次");
        assert_eq!(end_text("mobile_off"), "帳號設定關掉了「允許移動設備查看終端」，所以看不了。要看請在電腦或手機的「設定 → 安全性」把它打開，再看一次");
        assert_eq!(end_text("busy"), "那台有另一個確認還沒處理，請先到那台電腦把它按掉，再重新開始");
        assert_ne!(end_text("busy"), end_text("rejected"), "忙碌要有自己的一句話，不能和沒接受混在一起");
        assert_eq!(end_text("input_off"), "那台的版本還關著遠端打字，請先更新那台的 ASN，再重新開始");
        assert_ne!(end_text("input_off"), end_text("rejected"), "舊版關著遠端打字要有自己的一句話");
        assert_eq!(end_text("input_untrusted"), "這位夥伴的工作資料夾在那台還沒有授權，不能從別台打字。把它「關閉視窗」再「喚醒」一次就可以了。");
        assert_ne!(end_text("input_untrusted"), end_text("input_stopped"), "沒授權和網路不穩各講各的");
        assert!(end_text("input_stopped").contains("網路不穩"), "舊版那台回的舊原因照舊");
        assert!(end_text("held_prompt").starts_with("對方畫面出現需要本人確認的框，這次觀看和遠端輸入都已經結束"));
    }

    #[test]
    fn 那台說它結束了_記下原因_畫面講白話_本人先按結束的不被蓋掉_2518() {
        let v = RemoteViews::default();
        v.add("s1").unwrap();
        v.set_end("s1", "read_failed");
        assert_eq!(v.want("s1"), Want::Ended, "回報迴圈下一秒就收");
        assert_eq!(v.take_end("s1").as_deref(), Some("read_failed"));
        assert_eq!(v.take_end("s1"), None);
        v.add("s2").unwrap();
        v.set("s2", Want::Ended);
        v.set_end("s2", "read_failed");
        assert_eq!(v.take_end("s2"), None, "本人先按結束：不蓋掉");
        v.set_end("沒有", "read_failed");
        assert_eq!(v.take_end("沒有"), None);
        v.add("s3").unwrap();
        v.set_end("s3", "expired");
        v.remove("s3");
        assert_eq!(v.take_end("s3"), None);
        assert_eq!(end_text("read_failed"), "那台電腦暫時讀不到畫面，可以試著重新啟動那台的終端服務，或稍後再看一次");
        for code in ["read_failed", "window_gone", "seal_failed", "ctl_lost", "not_allowed", "session_gone", "verify_again", "input_idle", "input_stopped", "input_untrusted"] {
            let t = end_text(code);
            assert_ne!(t, end_text("沒有這個代碼"), "{code} 要有自己的一句話");
            assert!(!t.contains('_') && t.chars().any(|c| ('\u{4e00}'..='\u{9fff}').contains(&c)), "{t}");
        }
    }

    #[test]
    fn 收結束訊號_只認_end_事件_金鑰對得上才算_2518() {
        use crate::view_handshake::test_key;
        let a = test_key(7);
        let mut rx = DReceiver::new(test_key(7), "s1");
        let w = crate::view_frame::seal_end(&a, "s1", 4, "read_failed").unwrap();
        assert_eq!(receive_end(&mut rx, "frame", &json!({ "w": w })), None, "frame 事件不是結束訊號");
        assert_eq!(receive_end(&mut rx, "end", &json!({ "x": w })), None);
        assert_eq!(receive_end(&mut rx, "end", &json!({ "w": "亂寫的" })), None);
        assert_eq!(receive_end(&mut rx, "end", &json!({ "w": w })).as_deref(), Some("read_failed"));
        let untrusted = crate::view_frame::seal_end(&a, "s1", 5, "input_untrusted").unwrap();
        let got = receive_end(&mut rx, "end", &json!({ "w": untrusted })).unwrap();
        assert!(end_text(&got).contains("還沒有授權"), "端對端加密通道裡的新原因碼，D 端換成授權那一句");
        let forged = crate::view_frame::seal_end(&test_key(9), "s1", 9, "read_failed").unwrap();
        assert_eq!(receive_end(&mut rx, "end", &json!({ "w": forged })), None, "別人偽造的不算");
    }

    #[test]
    fn 守門_電腦和手機兩條背景都收結束訊號_結束時優先用那台說的原因_2518() {
        let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
        let d = include_str!("view_d.rs").replace("\r\n", "\n");
        let desk = lib.split("\nfn start_remote_view(").nth(1).expect("有 start_remote_view").split("\n}\n").next().unwrap();
        let phone = d.split("async fn run_view<").nth(1).expect("有 run_view").split("\n#[cfg(test)]").next().unwrap();
        for (name, body) in [("電腦", desk), ("手機", phone)] {
            assert!(body.contains("view_remote::receive_end("), "{name}：要收結束訊號");
            assert!(body.contains(".set_end(&id2"), "{name}：收到要記下原因並收掉");
            assert!(body.contains("views.take_end(&id)") && body.contains("peer_end.unwrap_or(reason)"), "{name}：結束時用那台說的原因");
        }
    }

    #[test]
    fn 只認_frame_事件() {
        assert_eq!(frame_wire("frame", &json!({ "w": "abc" })), Some("abc".into()));
        assert_eq!(frame_wire("frame", &json!({ "x": "abc" })), None);
        assert_eq!(frame_wire("bell", &json!({ "w": "abc" })), None);
        assert_eq!(frame_wire("input", &json!({ "w": "abc" })), None);
    }

    #[test]
    fn 對方還沒接受時每秒回報_接受後或等太久回到_15_秒() {
        assert_eq!(report_wait_s(false, 0), 1, "還沒接受：快一點拿到公鑰、早一點開始收");
        assert_eq!(report_wait_s(false, WAIT_ACCEPT_FOR_S - 1), 1);
        assert_eq!(report_wait_s(false, WAIT_ACCEPT_FOR_S), REPORT_EVERY_S, "一直沒接受：不要一直每秒打後台");
        assert_eq!(report_wait_s(true, 0), REPORT_EVERY_S, "已經在收：照舊 15 秒");
        // 開始收之前送的幅會漏掉：被看的那台補送的間隔要比這邊等接受的間隔長
        #[cfg(desktop)]
        assert!(WAIT_ACCEPT_EVERY_S * 1000 < crate::view_stream::RESEND_SAME_MS);
    }

    #[test]
    fn 那台約兩分鐘沒接受就結束_8725() {
        assert_eq!(WAIT_ACCEPT_GIVE_UP_S, 120);
        assert!(!accept_timed_out(false, WAIT_ACCEPT_GIVE_UP_S - 1), "還沒滿兩分鐘：繼續等");
        assert!(accept_timed_out(false, WAIT_ACCEPT_GIVE_UP_S), "滿兩分鐘還沒接受：結束");
        assert!(!accept_timed_out(true, WAIT_ACCEPT_GIVE_UP_S * 5), "已經接受：在看不受影響");
        assert_eq!(end_text("no_response"), "那台沒有回應，可能睡著或沒開 ASN，打開後再試一次");
        let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
        let desk = lib.split("\nfn start_remote_view(").nth(1).expect("有 start_remote_view").split("\n}\n").next().unwrap();
        let d = include_str!("view_d.rs").replace("\r\n", "\n");
        let phone = d.split("async fn run_view<").nth(1).expect("有 run_view").split("\n#[cfg(test)]").next().unwrap();
        for (name, body) in [("電腦", desk), ("手機", phone)] {
            assert!(body.contains("accept_timed_out(eph.is_none()"), "{name}：等接受的迴圈要查兩分鐘");
            assert!(body.contains("Scope::View &&") && body.contains("\"no_response\""), "{name}：只限看畫面，結束原因講沒回應");
        }
    }

    #[test]
    fn 守門_回報迴圈不確認本人也不用設備金鑰簽_也不算進發起的次數上限() {
        let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
        let body = lib.split("\nfn start_remote_view(").nth(1).expect("有 start_remote_view").split("\n}\n").next().unwrap();
        assert!(body.contains("pair_token("), "回報用登入的權杖");
        for bad in [concat!("presence", "::"), "key_async", "device_id::live::key", ".sign("] {
            assert!(!body.contains(bad), "回報迴圈不能有 {bad}");
        }
        // 後台每小時 30 次的上限只數發起（term_views 新增的列）；回報只更新那一列，不新增、不檢查次數
        let sql = include_str!("../../../../supabase/migrations/20261107110000_term_views.sql").replace("\r\n", "\n");
        let report = sql.split("function public.asn_relay_term_view_report(").nth(1).unwrap().split("$function$;").next().unwrap();
        assert!(!report.to_lowercase().contains("insert into") && !report.contains("rate_limited"), "回報不新增列、沒有次數上限");
        let start = sql.split("function public.asn_relay_term_view_start(").nth(1).unwrap().split("$function$;").next().unwrap();
        assert!(start.contains("interval '1 hour'") && start.contains("rate_limited"), "次數上限在發起");
    }

    #[test]
    fn 守門_這裡只收不送_也不確認本人不簽章() {
        let src = include_str!("view_remote.rs");
        let code = &crate::settings::src_scan::prod_source(&src);
        for bad in ["Outbound", "send_via", "broadcast_msg", "presence::", "sign_b64", "live::see", "live::forget"] {
            assert!(!code.contains(bad), "看的那台的背景流程不能有：{bad}");
        }
    }
}
