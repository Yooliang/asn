use crate::login_phone::run;
use crate::agent_setup::claude_login::{NO_NETWORK, SERVICE_BUSY};
use crate::agent_setup::login::NOT_DONE;
use crate::agent_setup::proc::EXE_SWAPPED;

pub const GENERIC_TEXT: &str = "授權沒有完成，請按重來；一直不行，請到那台檢查 Claude Code 能不能正常執行";
pub const BUSY_TEXT: &str = "那台已經有一個授權在進行，請等它結束後再按重來";
pub const CODE_REJECTED_TEXT: &str = "授權碼無效或已過期，請按重來，把授權頁上的授權碼整串重新複製貼上";
pub const START_FAILED_TEXT: &str = "那台沒辦法開始授權，請到那台確認 Claude Code 能正常執行，再按重來";
pub const EXE_SWAPPED_TEXT: &str = "開起來的程式和檢查過的不一樣，為了安全已經停止授權。請到那台確認 Claude Code 有沒有被換掉，再按重來";
pub const HANDOFF_FAILED_TEXT: &str = "授權碼沒能交給那台的 Claude Code，請按重來";
pub const CODE_INCOMPLETE_TEXT: &str = "授權碼一直沒有貼完整，這次授權停掉了。請按重來，把授權頁上的授權碼整串複製（中間的 # 也要）";
pub const NOT_FINISHED_TEXT: &str = "那台的 Claude Code 沒有在時限內完成授權，請按重來；一直不行，請到那台檢查 Claude Code";
pub const NOT_CONFIRMED_TEXT: &str = "授權碼送出了，但那台確認不到授權成功，請按重來；一直不行，請到那台檢查 Claude Code";
pub const REFUSED_TEXT: &str = "那台的 Claude Code 沒有接受這次授權，請按重來，把授權頁上的授權碼整串重新複製貼上";
pub const NO_NETWORK_TEXT: &str = "那台連不到 Claude 的授權服務，請到那台確認網路，再按重來";
pub const SERVICE_BUSY_TEXT: &str = "Claude 的授權服務現在忙不過來，請過幾分鐘再按重來";
pub const CODE_NOT_TEXT: &str = "手機傳回的授權碼不是文字，請按重來，整串重新貼一次";
pub const CODE_BAD_TEXT: &str = "手機傳回的授權碼是空的或格式不對，請按重來，整串重新貼一次";
pub const CODE_UNREADABLE_TEXT: &str = "收到的授權碼解不開，已丟棄。請按重來，整串重新貼一次";
pub const INTERRUPTED_TEXT: &str = "授權中途中斷，請按重來";

pub enum Key {
    Exact(&'static str),
    Prefix(&'static str),
}

pub const SHARED: &[(Key, &str)] = &[
    (Key::Exact("已經有一個登入在進行，請等它結束"), BUSY_TEXT),
    (Key::Exact("授權碼無效或已過期，重試後仍然失敗"), CODE_REJECTED_TEXT),
    (Key::Prefix("無法啟動登入程序："), START_FAILED_TEXT),
    (Key::Exact(EXE_SWAPPED), EXE_SWAPPED_TEXT),
    (Key::Exact("無法把授權碼交給登入程序"), HANDOFF_FAILED_TEXT),
    (Key::Prefix("授權碼一直沒有貼完整，這次登入停掉了"), CODE_INCOMPLETE_TEXT),
    (Key::Exact("登入程序沒有在時限內結束"), NOT_FINISHED_TEXT),
    (Key::Exact("登入程序結束了，但確認不到已登入"), NOT_CONFIRMED_TEXT),
    (Key::Exact(NOT_DONE), REFUSED_TEXT),
    (Key::Exact(NO_NETWORK), NO_NETWORK_TEXT),
    (Key::Exact(SERVICE_BUSY), SERVICE_BUSY_TEXT),
];

pub const OWN: &[&str] = &[
    run::TOO_LONG_TEXT,
    run::NOT_BOUND_TEXT,
    run::SEND_FAILED_TEXT,
    run::SENT_LOST_TEXT,
    run::GONE_TEXT,
    run::WRONG_HOME_TEXT,
    run::SAVE_FAILED_TEXT,
    CODE_NOT_TEXT,
    CODE_BAD_TEXT,
    CODE_UNREADABLE_TEXT,
];

pub fn for_failure(raw: &str) -> &'static str {
    if let Some(own) = OWN.iter().find(|t| **t == raw) {
        return own;
    }
    SHARED
        .iter()
        .find(|(k, _)| match k {
            Key::Exact(t) => *t == raw,
            Key::Prefix(p) => raw.starts_with(p),
        })
        .map(|(_, text)| *text)
        .unwrap_or(GENERIC_TEXT)
}
