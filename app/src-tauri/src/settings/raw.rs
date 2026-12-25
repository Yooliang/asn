//! 前端經 `store_load`／`store_save` 讀寫整段文字，這裡讓那兩個指令改走共用設定層：
//! 名稱用白名單、上限 8,000,000 位元組、每個檔一把鎖、原子寫入、整份存檔原文照寫（不讀舊檔、不搬檔）。
//! 另有 `patch_json`（欄位級合併：只動指定的頂層欄位，其餘原樣保留）與 `me_flags`（Rust 端讀 `asn-me.json` 三個欄位的唯讀讀法）。
//! 檔名與位置不變；格式也不變（單行 JSON）。
//!
//! 版本（#2162 第 7 張）：`asn-me.json`、`asn-onboard.json` 的 `VERSION = 1`（0→1 只是補上 `version` 欄位，遷移函式是空的）。
//! 前端改走 `settings_patch` 之後不再整份覆寫，`version` 不會被洗掉；`patch` 不准改 `version`。
//! 讀到版本 0 的舊檔照常讀、不改寫，第一次經共用層寫入（patch）才補上；整份 `store_save` 仍是原文照寫（不補、也不洗掉前端帶來的值）。
//! `asn-chats.json` 仍整份存、不加 `version`（`VERSION = 0`）：它是從記憶體整份重組的可重建快取，前端不走 patch，沒有欄位會被洗掉的問題，
//! 加了版本只會讓每次整份存檔的原文多一個前端不認得的欄位。
use super::{atomic, CODE_MERGE, CODE_NAME, merge_in, path_in, save_raw_in, slot_of, Doc, Scope, SettingsError};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

/// 存檔文字的位元組上限，超過就整筆拒絕、原檔不動（與前端 `core.mjs` 的 `SAVE_BUDGET` 配套）
pub const MAX_BYTES: usize = 8_000_000;

/// 可以經 `store_*`／`settings_patch` 存取的存檔：白名單，取代以前「任何小寫英文字」的檢查
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawName {
    Me,
    Onboard,
    Chats,
    Drafts,
}

impl RawName {
    pub fn parse(s: &str) -> Result<Self, SettingsError> {
        match s {
            "me" => Ok(RawName::Me),
            "onboard" => Ok(RawName::Onboard),
            "chats" => Ok(RawName::Chats),
            "drafts" => Ok(RawName::Drafts),
            _ => Err(SettingsError(format!("{CODE_NAME} 存檔名稱不合格"))),
        }
    }

    fn path(self, dir: &Path) -> PathBuf {
        match self {
            RawName::Me => path_in::<MeDoc>(dir),
            RawName::Onboard => path_in::<OnboardDoc>(dir),
            RawName::Chats => path_in::<ChatsDoc>(dir),
            RawName::Drafts => path_in::<DraftsDoc>(dir),
        }
    }
}

macro_rules! raw_doc {
    ($(#[$m:meta])* $name:ident, $file:literal, $version:literal, $compact:literal, $atomic:expr, $keep_bad:literal) => {
        $(#[$m])*
        #[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
        pub struct $name {
            #[serde(flatten)]
            pub extra: Map<String, Value>,
        }
        impl Doc for $name {
            const NAME: &'static str = $file;
            const SCOPE: Scope = Scope::Data;
            const VERSION: u32 = $version;
            const COMPACT: bool = $compact;
            const ATOMIC: atomic::Opts = $atomic;
            const KEEP_BAD: bool = $keep_bad;
            fn extra(&self) -> &Map<String, Value> {
                &self.extra
            }
        }
    };
}

raw_doc!(
    /// asn-me.json：個人設定。Rust 端也會讀其中的 `frame`、`closeTo`、`autoAddClaude`（見 [`me_flags`]），所以不拆檔
    MeDoc, "asn-me", 1, true, atomic::SETTINGS, true
);
raw_doc!(
    /// asn-onboard.json：新手引導完成旗標
    OnboardDoc, "asn-onboard", 1, true, atomic::SETTINGS, true
);
raw_doc!(
    ChatsDoc, "asn-chats", 0, true, atomic::STATE, false
);
raw_doc!(DraftsDoc, "asn-chats-drafts", 0, true, atomic::SETTINGS, false);

fn bare(e: SettingsError) -> String {
    e.0
}

pub fn load_text(dir: &Path, name: RawName) -> Result<Option<String>, String> {
    let path = name.path(dir);
    let slot = slot_of(&path);
    let _g = slot.lock().unwrap_or_else(|e| e.into_inner());
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::InvalidData) => Ok(None),
        Err(_) => Err(format!("{} 設定檔暫時讀不到（可能被其他程式占用）", super::CODE_UNREADABLE)),
    }
}

pub const TOO_BIG: &str = "[settings:too_big] 存檔太大";

fn merge<T: Doc + RawLike>(dir: &Path, patch: Map<String, Value>) -> Result<(), SettingsError> {
    let r = merge_in::<T>(dir, |d| {
        let e = d.extra_mut();
        for (k, v) in patch {
            if k == "version" {
                continue; // 版本號由共用層管，不讓畫面改
            }
            if v.is_null() {
                e.shift_remove(&k);
            } else {
                e.insert(k, v);
            }
        }
        // 合併後的整份也要守上限，超過就不寫
        if serde_json::to_string(&*e).map(|s| s.len()).unwrap_or(usize::MAX) > MAX_BYTES {
            return Err(TOO_BIG.to_string());
        }
        Ok(())
    })?;
    // 舊檔解析不了：不搬、不寫，白話回報；原因（固定句，不含內容）寫進 log
    r.map_err(|why| {
        if why == TOO_BIG {
            return SettingsError(TOO_BIG.into());
        }
        elog!("[ASN] 設定檔 {}.json 無法合併（{why}），這次沒有存，原檔不動", T::NAME);
        SettingsError(format!("{CODE_MERGE} 設定檔內容無法合併，這次沒有存"))
    })
}

/// 內部：讓上面兩個泛型函式拿得到可寫的 `extra`
trait RawLike {
    fn extra_mut(&mut self) -> &mut Map<String, Value>;
}
macro_rules! raw_like {
    ($($t:ty),*) => {$(impl RawLike for $t { fn extra_mut(&mut self) -> &mut Map<String, Value> { &mut self.extra } })*};
}
raw_like!(MeDoc, OnboardDoc, ChatsDoc, DraftsDoc);

/// 存整份文字（`store_save`）：只檢查 [`MAX_BYTES`]，超過整筆拒絕、原檔不動；其餘**原文照寫**（不 parse、不重新序列化、不讀舊檔、不判斷壞檔、不搬檔：整份存的內容就是畫面的全部狀態，直接蓋過去；寫入失敗時原檔不動）。
/// 畫面的 `JSON.stringify` 遇到孤立的 surrogate 會輸出 `"\ud83d"`（孤立的半個表情符號），serde_json 讀不了這種字串，
/// 所以這條路一律不經 serde（以前的 `store_save` 也從不解析）。錯誤是固定的白話句，不含系統原文
pub fn save_text(dir: &Path, name: RawName, text: &str) -> Result<(), String> {
    if text.len() > MAX_BYTES {
        return Err(TOO_BIG.into());
    }
    match name {
        RawName::Me => save_raw_in::<MeDoc>(dir, text),
        RawName::Onboard => save_raw_in::<OnboardDoc>(dir, text),
        RawName::Chats => save_raw_in::<ChatsDoc>(dir, text),
        RawName::Drafts => save_raw_in::<DraftsDoc>(dir, text),
    }
    .map_err(bare)
}

/// 欄位級合併（`settings_patch`）：合併後的整份超過 [`MAX_BYTES`] 就不寫、回「[settings:too_big] 存檔太大」、原檔不動。舊檔一定要 parse 才能合併；舊檔解析不了（壞檔或含孤立 surrogate）就回「[settings:merge] 設定檔內容無法合併，這次沒有存」，原檔不動、也不當壞檔搬走。
/// 對頂層欄位逐一覆蓋，`null` 代表刪除該欄，沒提到的欄位（含不認得的）原樣保留。
/// 持鎖下重讀原檔、改、寫，兩條執行緒同時改不同欄位不會互相蓋掉
pub fn patch_json(dir: &Path, name: RawName, patch: Map<String, Value>) -> Result<(), String> {
    if serde_json::to_string(&patch).map(|s| s.len()).unwrap_or(usize::MAX) > MAX_BYTES {
        return Err(TOO_BIG.into());
    }
    match name {
        RawName::Me => merge::<MeDoc>(dir, patch),
        RawName::Onboard => merge::<OnboardDoc>(dir, patch),
        RawName::Chats => merge::<ChatsDoc>(dir, patch),
        RawName::Drafts => merge::<DraftsDoc>(dir, patch),
    }
    .map_err(bare)
}

/// Rust 端讀 `asn-me.json` 的三個欄位（原本散在 `lib.rs`、`wins.rs`、`tray.rs`、`claude_accounts.rs` 各自的小函式）
#[cfg(desktop)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MeFlags {
    /// 視窗外框：只有 `"frame":"native"` 才是原生；沒這欄位、壞檔、壞值一律是自訂外框（false）
    pub native_frame: bool,
    /// 關閉時縮到系統匣：只有明確寫 `"closeTo":"quit"` 才是結束；沒這欄位、壞檔、壞值一律縮到系統匣（true）
    pub close_to_tray: bool,
    /// Claude 帳號自動加入：固定開啟，寫什麼（含 false）、壞檔都一律是開（擁有者 10-24 決定，不再有開關）
    pub auto_add_claude: bool,
}

/// 唯讀讀取（比照 `peek_in`）：不搬壞檔、不寫檔。壞檔、缺欄位、壞值各欄退回上面註解寫的預設
#[cfg(desktop)]
pub fn me_flags(dir: &Path) -> MeFlags {
    let d = super::peek_in::<MeDoc>(dir).value;
    MeFlags {
        native_frame: d.extra.get("frame").and_then(Value::as_str) == Some("native"),
        close_to_tray: d.extra.get("closeTo").and_then(Value::as_str).map(|c| c != "quit").unwrap_or(true),
        auto_add_claude: true,
    }
}
