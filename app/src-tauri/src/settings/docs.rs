//! 各個設定檔的宣告（一個檔一個型別）：語音、視窗名稱、帳號偏好、安裝偏好、pi 自動安裝、讀額度，其餘由後續的 PR 陸續搬進來。
//! 預設值以這裡的 `Default` 為唯一來源。

use serde::{Deserialize, Deserializer};
use serde_json::Value;

/// 單一欄位型別不符就當沒有（跟舊的逐欄容錯一致），不讓整份設定失效
fn lenient<'de, D: Deserializer<'de>, T: serde::de::DeserializeOwned + Default>(d: D) -> Result<T, D::Error> {
    let v = Value::deserialize(d)?;
    Ok(serde_json::from_value(v).unwrap_or_default())
}

fn lenient_true<'de, D: Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    let v = Value::deserialize(d)?;
    Ok(v.as_bool().unwrap_or(true))
}

pub use names_doc::NamesDoc;
#[cfg(desktop)]
pub use prefs::{AcctPrefsDoc, AgentSetupPrefsDoc, PiAutoDoc, QuotaReadersDoc};
#[cfg(desktop)]
pub use voice::VoiceDoc;
#[cfg(desktop)]
pub use launch_bridge::{BridgeDoc, LaunchPrefsDoc};

mod names_doc {
    use super::{lenient, lenient_true};
    use crate::names::OldName;
    use crate::settings::{Doc, Scope};
    use serde::{Deserialize, Serialize};
    use serde_json::{Map, Value};

    #[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
    #[serde(default)]
    pub struct NamesDoc {
        #[serde(deserialize_with = "lenient", skip_serializing_if = "Option::is_none")]
        pub window_name: Option<String>,
        #[serde(deserialize_with = "lenient")]
        pub old_names: Vec<OldName>,
        #[serde(deserialize_with = "lenient", skip_serializing_if = "Option::is_none")]
        pub default_title: Option<String>,
        #[serde(deserialize_with = "lenient_true", skip_serializing_if = "is_true")]
        pub link_enabled: bool,
        #[serde(deserialize_with = "lenient", skip_serializing_if = "std::ops::Not::not")]
        pub link_uplink: bool,
        #[serde(deserialize_with = "lenient", skip_serializing_if = "std::ops::Not::not")]
        pub link_slow_poll: bool,
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    fn is_true(b: &bool) -> bool {
        *b
    }

    impl Default for NamesDoc {
        fn default() -> Self {
            NamesDoc { window_name: None, old_names: Vec::new(), default_title: None, link_enabled: true, link_uplink: false, link_slow_poll: false, extra: Map::new() }
        }
    }

    impl Doc for NamesDoc {
        const NAME: &'static str = "settings";
        const SCOPE: Scope = Scope::Data;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {

            &self.extra

        }
        fn normalize(&mut self) {
            if self.window_name.as_deref().is_some_and(|s| !crate::valid_window_name(s)) {
                self.window_name = None;
            }
        }
    }
}

#[cfg(desktop)]
mod prefs {
    use super::{lenient, lenient_true};
    use crate::quota_readers::MAX_MINIMAX;
    use crate::settings::{Doc, Scope};
    use serde::{Deserialize, Serialize};
    use serde_json::{Map, Value};

    /// acct-prefs.json（data_dir）：遠端切換帳號的信任設定。預設值對照舊的 `pref_bool` 呼叫：
    /// remote_trust_own 預設關、remote_trust_signed 預設開、remote_allow_switch 沒存過就是 None（由前兩項換算）
    #[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
    #[serde(default)]
    pub struct AcctPrefsDoc {
        #[serde(deserialize_with = "lenient")]
        pub remote_trust_own: bool,
        #[serde(deserialize_with = "lenient_true")]
        pub remote_trust_signed: bool,
        #[serde(deserialize_with = "lenient", skip_serializing_if = "Option::is_none")]
        pub remote_allow_switch: Option<bool>,
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    impl Default for AcctPrefsDoc {
        fn default() -> Self {
            AcctPrefsDoc { remote_trust_own: false, remote_trust_signed: true, remote_allow_switch: None, extra: Map::new() }
        }
    }

    impl Doc for AcctPrefsDoc {
        const NAME: &'static str = "acct-prefs";
        const SCOPE: Scope = Scope::Data;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {

            &self.extra

        }
    }

    /// agent-setup-prefs.json（data_dir）：允許別台替這台安裝並登入，預設關
    #[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
    #[serde(default)]
    pub struct AgentSetupPrefsDoc {
        #[serde(deserialize_with = "lenient")]
        pub remote_allow_install: bool,
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    impl Doc for AgentSetupPrefsDoc {
        const NAME: &'static str = "agent-setup-prefs";
        const SCOPE: Scope = Scope::Data;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {

            &self.extra

        }
    }

    /// pi-auto.json（relay_home）：`auto` 是設定（允許自動安裝，預設開），`done` 是狀態（已處理過，預設否），同一個檔
    #[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
    #[serde(default)]
    pub struct PiAutoDoc {
        #[serde(deserialize_with = "lenient_true")]
        pub auto: bool,
        #[serde(deserialize_with = "lenient")]
        pub done: bool,
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    impl Default for PiAutoDoc {
        fn default() -> Self {
            PiAutoDoc { auto: true, done: false, extra: Map::new() }
        }
    }

    impl Doc for PiAutoDoc {
        const NAME: &'static str = "pi-auto";
        const SCOPE: Scope = Scope::Home;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {

            &self.extra

        }
    }

    #[derive(Serialize, Clone, Debug, PartialEq)]
    pub struct QuotaReadersDoc {
        pub grok_usage: bool,
        pub agy_usage: bool,
        /// 要讀的 MiniMax 帳號 email；key 在憑證管理員
        pub minimax: Vec<String>,
        pub extra_claude_usage: bool,
        pub extra_claude_refresh: bool,
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    impl Default for QuotaReadersDoc {
        fn default() -> Self {
            QuotaReadersDoc {
                grok_usage: true,
                agy_usage: true,
                minimax: Vec::new(),
                extra_claude_usage: true,
                extra_claude_refresh: false,
                extra: Map::new(),
            }
        }
    }

    const QUOTA_KEYS: [&str; 5] = ["grok_usage", "agy_usage", "minimax", "extra_claude_usage", "extra_claude_refresh"];

    impl<'de> Deserialize<'de> for QuotaReadersDoc {
        fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
            #[derive(Deserialize)]
            #[serde(default)]
            struct Strict {
                grok_usage: bool,
                agy_usage: bool,
                minimax: Vec<String>,
                extra_claude_usage: bool,
                extra_claude_refresh: bool,
            }
            impl Default for Strict {
                fn default() -> Self {
                    let d = QuotaReadersDoc::default();
                    Strict { grok_usage: d.grok_usage, agy_usage: d.agy_usage, minimax: d.minimax, extra_claude_usage: d.extra_claude_usage, extra_claude_refresh: d.extra_claude_refresh }
                }
            }
            let Value::Object(mut obj) = Value::deserialize(d)? else {
                return Err(serde::de::Error::custom("最上層不是物件"));
            };
            let mut extra = Map::new();
            for (k, v) in obj.iter() {
                if !QUOTA_KEYS.contains(&k.as_str()) {
                    extra.insert(k.clone(), v.clone());
                }
            }
            obj.retain(|k, _| QUOTA_KEYS.contains(&k.as_str()));
            let s: Strict = serde_json::from_value(Value::Object(obj)).unwrap_or_default();
            Ok(QuotaReadersDoc { grok_usage: s.grok_usage, agy_usage: s.agy_usage, minimax: s.minimax, extra_claude_usage: s.extra_claude_usage, extra_claude_refresh: s.extra_claude_refresh, extra })
        }
    }

    impl Doc for QuotaReadersDoc {
        const NAME: &'static str = "quota-readers";
        const SCOPE: Scope = Scope::Home;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {

            &self.extra

        }
        /// 原本 `load_settings` 的後處理：email 正規化並丟掉壞的、最多 MAX_MINIMAX 個；只開換新不算（要先開讀取）
        fn normalize(&mut self) {
            self.minimax = self.minimax.iter().filter_map(|e| crate::claude_accounts::normalize_email(e)).take(MAX_MINIMAX).collect();
            self.extra_claude_refresh = self.extra_claude_refresh && self.extra_claude_usage;
        }
    }
}

#[cfg(desktop)]
mod voice {
    use crate::settings::{Doc, Scope};
    use crate::voicecfg::{valid_voice, LANGS, MODEL_IDS};
    use super::lenient;
    use serde::{Deserialize, Serialize};
    use serde_json::{Map, Value};

    /// voice.json。`extra` 收下不認得的欄位（較新版本寫的），寫回時原樣保留。
    #[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
    #[serde(default)]
    pub struct VoiceDoc {
        #[serde(deserialize_with = "lenient")]
        pub tts_voice: String,
        #[serde(deserialize_with = "lenient")]
        pub tts_auto: bool,
        #[serde(deserialize_with = "lenient")]
        pub stt_lang: String,
        #[serde(deserialize_with = "lenient")]
        pub stt_model: String,
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    impl Default for VoiceDoc {
        fn default() -> Self {
            VoiceDoc { tts_voice: String::new(), tts_auto: false, stt_lang: "zh".into(), stt_model: "small".into(), extra: Map::new() }
        }
    }

    impl Doc for VoiceDoc {
        const NAME: &'static str = "voice";
        const SCOPE: Scope = Scope::Data;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {

            &self.extra

        }
        /// 原本 `voicecfg::load` 的逐欄過濾：壞值、舊值各自退回預設
        fn normalize(&mut self) {
            let d = VoiceDoc::default();
            if !valid_voice(&self.tts_voice) {
                self.tts_voice = d.tts_voice;
            }
            if !LANGS.contains(&self.stt_lang.as_str()) {
                self.stt_lang = d.stt_lang;
            }
            if !MODEL_IDS.contains(&self.stt_model.as_str()) {
                self.stt_model = d.stt_model;
            }
        }
    }
}

/// launch-prefs.json 與 bridge.json（#2162 第 5 張）。兩個檔都**只走 `*_in(dir)`**，不走 `Scope`：
/// 無視窗橋（asn-bridge）把 `data_dir` 設成節點工作資料夾，bridge.json 的位置不固定，所以這裡的 `SCOPE` 只是填給 trait 的，沒人用。
#[cfg(desktop)]
mod launch_bridge {
    use super::lenient;
    use crate::bridge::compact::{clamp_n, clamp_quota_used};
    use crate::settings::{Doc, Scope};
    use serde::{Deserialize, Serialize};
    use serde_json::{Map, Value};

    /// launch-prefs.json：自由格式的 JSON 物件（`cwdAllow`、`recentCwd`、`launchDisplay`、`maxPerHourSet`…），
    /// 畫面整份讀、整份存，所以每個欄位原樣放在 `extra`，不逐欄宣告（宣告了反而會把畫面新加的欄位吃掉）。
    #[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
    pub struct LaunchPrefsDoc {
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    impl Doc for LaunchPrefsDoc {
        const NAME: &'static str = "launch-prefs";
        const SCOPE: Scope = Scope::Data;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {

            &self.extra

        }
    }

    /// 壓縮次數：不是整數（含小數、超出範圍、字串）一律當沒存＝預設 3；整數夾在 2～10。跟舊的 `clamp_n(v.get(..).and_then(as_i64))` 一致
    fn lenient_n<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
        let v = Value::deserialize(d)?;
        Ok(clamp_n(v.as_i64()))
    }

    fn default_n() -> u32 {
        clamp_n(None)
    }

    fn lenient_quota_pct<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
        let v = Value::deserialize(d)?;
        Ok(clamp_quota_used(v.as_i64()))
    }

    fn default_quota_pct() -> u32 {
        clamp_quota_used(None)
    }

    /// 文字欄位：不是字串當空字串；前後空白去掉（跟舊的 `as_str().unwrap_or("").trim()` 一致）
    fn lenient_trimmed<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
        let v = Value::deserialize(d)?;
        Ok(v.as_str().unwrap_or("").trim().to_string())
    }

    /// bridge.json：收發室設定，13 個布林／字串／數字欄位（逐欄容錯：型別不對就是該欄預設，其餘照讀）。
    /// `enabled` 在檔案裡照存，但讀回給呼叫端一律當 true（內建收發室固定開啟，見 `bridge::read_settings`）。
    #[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
    #[serde(default)]
    pub struct BridgeDoc {
        #[serde(deserialize_with = "lenient")]
        pub enabled: bool,
        #[serde(deserialize_with = "lenient")]
        pub allow_takeover: bool,
        #[serde(deserialize_with = "lenient")]
        pub allow_remote_launch: bool,
        #[serde(deserialize_with = "lenient_trimmed")]
        pub unaddressed_to: String,
        #[serde(deserialize_with = "lenient")]
        pub auto_resume_off: bool,
        #[serde(deserialize_with = "lenient")]
        pub term_server_off: bool,
        #[serde(deserialize_with = "lenient")]
        pub term_server_on: bool,
        #[serde(deserialize_with = "lenient")]
        pub screen_watch_off: bool,
        #[serde(deserialize_with = "lenient")]
        pub status_nudge_off: bool,
        #[serde(deserialize_with = "lenient")]
        pub perm_phone_off: bool,
        #[serde(deserialize_with = "lenient")]
        pub mobile_view_off: bool,
        #[serde(deserialize_with = "lenient")]
        pub compact_handoff_off: bool,
        #[serde(deserialize_with = "lenient_n")]
        pub compact_handoff_n: u32,
        #[serde(deserialize_with = "lenient_quota_pct")]
        pub compact_handoff_quota_pct: u32,
        /// 系統告警代寄（#2440）：要寄到哪個群組；空白＝不代寄（也完全不讀告警檔）
        #[serde(deserialize_with = "lenient_trimmed", skip_serializing_if = "String::is_empty")]
        pub sys_alert_room: String,
        /// 系統告警代寄（#2440）：告警檔位置；空白＝預設位置
        #[serde(deserialize_with = "lenient_trimmed", skip_serializing_if = "String::is_empty")]
        pub sys_alert_file: String,
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    impl Default for BridgeDoc {
        fn default() -> Self {
            BridgeDoc {
                enabled: false,
                allow_takeover: false,
                allow_remote_launch: false,
                unaddressed_to: String::new(),
                auto_resume_off: false,
                term_server_off: false,
                term_server_on: false,
                screen_watch_off: false,
                status_nudge_off: false,
                perm_phone_off: false,
                mobile_view_off: false,
                compact_handoff_off: false,
                compact_handoff_n: default_n(),
                compact_handoff_quota_pct: default_quota_pct(),
                sys_alert_room: String::new(),
                sys_alert_file: String::new(),
                extra: Map::new(),
            }
        }
    }

    impl Doc for BridgeDoc {
        const NAME: &'static str = "bridge";
        const SCOPE: Scope = Scope::Data;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {

            &self.extra

        }
        fn normalize(&mut self) {
            self.extra.remove("remote_input_off");
            self.unaddressed_to = self.unaddressed_to.trim().to_string();
            self.sys_alert_room = self.sys_alert_room.trim().to_string();
            self.sys_alert_file = self.sys_alert_file.trim().to_string();
            self.compact_handoff_n = clamp_n(Some(i64::from(self.compact_handoff_n)));
            self.compact_handoff_quota_pct = clamp_quota_used(Some(i64::from(self.compact_handoff_quota_pct)));
        }
    }
}

#[cfg(desktop)]
pub use quota_widget::QuotaWidgetDoc;

#[cfg(desktop)]
mod quota_widget {
    use super::lenient;
    use crate::settings::screen_fit::Corner;
    use crate::settings::{Doc, Scope};
    use serde::{Deserialize, Serialize};
    use serde_json::{Map, Value};

    #[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
    #[serde(default)]
    pub struct QuotaWidgetDoc {
        #[serde(deserialize_with = "lenient")]
        pub open: bool,
        #[serde(deserialize_with = "lenient")]
        pub pinned: bool,
        #[serde(deserialize_with = "lenient")]
        pub folded: bool,
        #[serde(deserialize_with = "lenient", skip_serializing_if = "Option::is_none")]
        pub corner: Option<Corner>,
        #[serde(flatten)]
        pub extra: Map<String, Value>,
    }

    impl Doc for QuotaWidgetDoc {
        const NAME: &'static str = "quota-widget";
        const SCOPE: Scope = Scope::Data;
        const VERSION: u32 = 1;

        fn extra(&self) -> &Map<String, Value> {
            &self.extra
        }
    }
}
