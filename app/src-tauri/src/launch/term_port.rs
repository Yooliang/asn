//! 終端服務的通用語意（#2863，無頭機的第一步）。
//! 只放「讀畫面、查游標與大小、送字、列出、關閉」這幾件各種終端服務都要會的事，以及它們用到的小型別。
//! 不掛 desktop、不掛 gui：不引用 wezterm、不引用 tauri，無頭與手機的建置都編得進來。
//! 目前只有 `launch::term::LiveTerms`（wezterm）實作它；之後無頭機自己開 pty 的服務也實作同一個 trait。
//! wezterm 專屬的事（重啟共用服務、認領、GUI 檢視器、設定檔）不在這裡，仍在 `launch/term.rs`。
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// 窗格的游標與大小
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ViewMeta {
    pub cursor_x: i64,
    pub cursor_y: i64,
    pub cols: u32,
    pub rows: u32,
}

/// `term_list` 的一列。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TermListed {
    pub id: String,
    pub profile: String,
    pub pid: u32,
    pub started_ms: Option<u64>,
    /// 開啟時已通過授權的工作資料夾。記下來的那次，不是事後重查。
    pub cwd: String,
    /// 使用者自己開的窗格、由 ASN 接手（只存記憶體）。
    #[serde(default)]
    pub adopted: bool,
    /// 接手窗格：本機是否已解鎖代答（自己開的終端一律 true）。
    #[serde(default = "default_unlocked")]
    pub answer_unlocked: bool,
    /// 接手窗格：本機是否已解鎖代送（自己開的終端一律 true）。
    #[serde(default = "default_unlocked")]
    pub send_unlocked: bool,
}

fn default_unlocked() -> bool {
    true
}

/// 終端服務的通用語意。編號（`id`）一律是 ASN 終端對照表的面板編號（字串），錯誤一律是可以直接給人看的白話。
pub trait TermPort {
    /// 夥伴視窗的名字換成終端編號；同名不只一個、不是 ASN 開的、已結束都回錯，不猜
    fn term_id_of(&self, title: &str) -> Result<String, String>;
    /// 目前登記的終端（不含夥伴視窗）
    fn list(&self) -> Vec<TermListed>;
    /// 窗格現在的畫面（帶顏色跳脫碼，給 xterm.js 用）
    fn text(&self, id: &str) -> Result<String, String>;
    /// 游標與大小；`max_age` 內問過的可以直接用舊的
    fn meta(&self, id: &str, max_age: Duration) -> Result<ViewMeta, String>;
    /// 把字交給窗格；`paste` 為真時當貼上的文字（控制字元會被拿掉）
    fn send(&self, id: &str, data: &str, paste: bool) -> Result<(), String>;
    /// 關掉這個終端
    fn stop(&self, id: &str) -> Result<(), String>;
}

/// 看畫面要的一幅原料：夥伴視窗標題上的名字 → 編號 → 畫面與游標、大小。
/// 看別台畫面（被看的那台）的 `frame` 經這裡讀，不直接碰哪一種終端服務
pub fn read_screen(port: &dyn TermPort, title: &str, meta_max_age: Duration) -> Result<(String, ViewMeta), String> {
    let id = port.term_id_of(title)?;
    let text = port.text(&id)?;
    let meta = port.meta(&id, meta_max_age)?;
    Ok((text, meta))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    /// 假的終端服務：記下被問了什麼
    #[derive(Default)]
    struct Fake {
        calls: RefCell<Vec<String>>,
        no_such_window: bool,
    }
    impl TermPort for Fake {
        fn term_id_of(&self, title: &str) -> Result<String, String> {
            self.calls.borrow_mut().push(format!("term_id_of:{title}"));
            if self.no_such_window { Err("這位夥伴不是 ASN 開的視窗，這裡看不到畫面".into()) } else { Ok("t7".into()) }
        }
        fn list(&self) -> Vec<TermListed> {
            Vec::new()
        }
        fn text(&self, id: &str) -> Result<String, String> {
            self.calls.borrow_mut().push(format!("text:{id}"));
            Ok("hello\x1b[0m".into())
        }
        fn meta(&self, id: &str, max_age: Duration) -> Result<ViewMeta, String> {
            self.calls.borrow_mut().push(format!("meta:{id}:{}ms", max_age.as_millis()));
            Ok(ViewMeta { cursor_x: 3, cursor_y: 4, cols: 120, rows: 40 })
        }
        fn send(&self, _id: &str, _data: &str, _paste: bool) -> Result<(), String> {
            Ok(())
        }
        fn stop(&self, _id: &str) -> Result<(), String> {
            Ok(())
        }
    }

    /// 無頭建置（--no-default-features）也編得進這個檔並跑這支測試；舊程式沒有 trait 就找不到、編不過
    #[test]
    fn _2863_通用語意經trait讀一幅畫面_欄位照順序組出來() {
        let f = Fake::default();
        let (text, m) = read_screen(&f, "小明", Duration::from_secs(2)).unwrap();
        assert_eq!(text, "hello\x1b[0m");
        assert_eq!(m, ViewMeta { cursor_x: 3, cursor_y: 4, cols: 120, rows: 40 });
        assert_eq!(*f.calls.borrow(), vec!["term_id_of:小明", "text:t7", "meta:t7:2000ms"], "先換編號、再讀畫面、再問游標，編號與快取秒數原樣傳下去");
    }

    #[test]
    fn _2863_找不到視窗_原話回錯_不讀畫面() {
        let f = Fake { no_such_window: true, ..Default::default() };
        let e = read_screen(&f, "小明", Duration::from_secs(2)).unwrap_err();
        assert!(e.contains("不是 ASN 開的視窗"));
        assert_eq!(*f.calls.borrow(), vec!["term_id_of:小明"], "換不到編號就不再問別的");
    }

    #[test]
    fn _2863_列出的列_序列化欄位名不變() {
        let l = TermListed { id: "a".into(), profile: "grok".into(), pid: 1, started_ms: None, cwd: "/x".into(), adopted: false, answer_unlocked: true, send_unlocked: true };
        assert_eq!(serde_json::to_string(&l).unwrap(), r#"{"id":"a","profile":"grok","pid":1,"started_ms":null,"cwd":"/x","adopted":false,"answer_unlocked":true,"send_unlocked":true}"#);
    }
}
