//! 換帳號畫面自動選「繼續」（#2725 ②）的判斷與兩邊的交接。不碰畫面、不連後台：
//! 背景讀畫面（term/watch.rs）看到逐字認得的第一層，排一筆「問開關」；收發室（bridge/core/auto_continue_notice.rs）
//! 問後台的 account_flags 後回話；回「開」之後的下一次又讀到同一個畫面才按。按完或按不完，排一筆通知給收發室寄。
//! 只有後台明確回「開」才按：舊後台不認得、連不上、回別的樣子，一律不按。
//! 要不要讀畫面不依附「夥伴卡住時跳提示」：那個開關關著時，收發室定期問帳號設定，開著就照樣讀（只看這一種畫面）
use crate::key_tables::TermIdMap;
use crate::launch::claude_screen::{other_account_menu, other_account_screen, OtherAccountMenu};
use crate::partner::id::PartnerId;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

/// 問了沒有回話（收發室沒在跑、暫時連不上），隔多久再問
pub(crate) const ASK_AGAIN_MS: u64 = 60_000;
/// 「開」這個回答多久內有效：過了才讀到畫面就重新問
pub(crate) const YES_GOOD_MS: u64 = 120_000;
/// 佇列最多幾筆（收發室沒在跑時不讓它一直長）
const QUEUE_MAX: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Answer {
    Yes,
    No,
    /// 問不到：過一陣子再問
    Unknown,
}

/// 後台 account_flags 的回應怎麼算。只有明確的 true 是開
pub(crate) fn answer_of(res: &Result<Value, String>) -> Answer {
    match res {
        Ok(v) if v.get("other_account_auto") == Some(&Value::Bool(true)) => Answer::Yes,
        Ok(_) => Answer::No,
        Err(_) => Answer::Unknown,
    }
}

/// 一筆「問開關」或它的回話；`menu`＝這次畫面上的兩個帳號（只在記憶體裡比對，不外傳、不寫進紀錄）
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Ask {
    pub row: String,
    pub menu: String,
}

/// 按完（`continued`）或按不完要寄給本人的通知
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Notice {
    /// 視窗上顯示的夥伴名（只拿來寫在通知裡）
    pub label: String,
    pub partner_id: Option<PartnerId>,
    pub continued: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Act {
    Nothing,
    Ask(Ask),
    Press,
}

#[derive(Debug, Clone, Copy)]
enum State {
    /// `since`＝這一次第一次問的時間，`at`＝最近一次問
    Asking { since: u64, at: u64 },
    Yes(u64),
    /// 這一次不用再問、也不再按（按過了，或回「不開」）
    Done,
}

/// 每扇視窗目前停在哪一次換帳號畫面
#[derive(Default)]
pub(crate) struct AutoContinue {
    rows: TermIdMap<(String, State)>,
}

impl AutoContinue {
    /// 讀到一扇視窗的畫面，回要做什麼。只有第一層、游標還在預設的「離開」那一項才動手：本人已經在操作就不插手
    pub(crate) fn observe(&mut self, row: &str, screen: &str, now: u64) -> Act {
        let Some(OtherAccountMenu::First { cursor: 0, started, current }) = other_account_menu(screen) else {
            // 換帳號畫面整個不見了：這一次結束，下次出現重新問。還在（游標移了、第二層）就留著原本的狀態
            if other_account_screen(screen).is_none() {
                self.rows.remove(row);
            }
            return Act::Nothing;
        };
        let menu = format!("{started}\n{current}");
        let ask = Act::Ask(Ask { row: row.to_string(), menu: menu.clone() });
        let state = self.rows.get(row).filter(|(m, _)| *m == menu).map(|(_, s)| *s);
        let first = State::Asking { since: now, at: now };
        let (next, act) = match state {
            None => (first, ask),
            Some(State::Asking { since, at }) if now.saturating_sub(at) >= ASK_AGAIN_MS => (State::Asking { since, at: now }, ask),
            Some(State::Yes(at)) if now.saturating_sub(at) <= YES_GOOD_MS => (State::Done, Act::Press),
            Some(State::Yes(_)) => (first, ask),
            Some(s) => (s, Act::Nothing),
        };
        self.rows.insert(row.to_string(), (menu, next));
        act
    }

    /// 收發室的回話。問的那一次已經不在（畫面不見了、換了帳號）就丟掉
    pub(crate) fn answered(&mut self, ask: &Ask, answer: Answer, now: u64) {
        let Some((menu, state)) = self.rows.get_mut(&ask.row) else { return };
        if *menu != ask.menu || !matches!(state, State::Asking { .. }) {
            return;
        }
        match answer {
            Answer::Yes => *state = State::Yes(now),
            Answer::No => *state = State::Done,
            Answer::Unknown => {}
        }
    }

    /// 這扇視窗的換帳號畫面還輪得到自動選嗎（#2439：輪得到就先不當成停著等本人）。
    /// 剛回「開」等下一次讀到畫面去按、或在問開關而且第一次問還沒超過一輪，算輪得到；回「不開」、按過了、一直問不到都不算
    pub(crate) fn pending(&self, row: &str, now: u64) -> bool {
        match self.rows.get(row) {
            Some((_, State::Asking { since, .. })) => now.saturating_sub(*since) < ASK_AGAIN_MS,
            Some((_, State::Yes(at))) => now.saturating_sub(*at) <= YES_GOOD_MS,
            _ => false,
        }
    }

    #[cfg(any(headless_term, test))]
    pub(crate) fn held(&self, row: &str, now: u64) -> bool {
        self.rows.contains_key(row) && !self.pending(row, now)
    }

    pub(crate) fn retain(&mut self, rows: &[&str]) {
        self.rows.retain(|id, _| rows.contains(&id.as_str()));
    }
}

static ASKS: Mutex<Vec<Ask>> = Mutex::new(Vec::new());
static ANSWERS: Mutex<Vec<(Ask, Answer)>> = Mutex::new(Vec::new());
static NOTICES: Mutex<Vec<Notice>> = Mutex::new(Vec::new());

fn push<T>(queue: &Mutex<Vec<T>>, item: T) {
    let mut g = queue.lock().unwrap_or_else(|e| e.into_inner());
    if g.len() < QUEUE_MAX {
        g.push(item);
    }
}

fn take<T>(queue: &Mutex<Vec<T>>) -> Vec<T> {
    std::mem::take(&mut *queue.lock().unwrap_or_else(|e| e.into_inner()))
}

pub(crate) fn push_ask(ask: Ask) {
    push(&ASKS, ask);
}
pub(crate) fn take_asks() -> Vec<Ask> {
    take(&ASKS)
}
pub(crate) fn push_answer(ask: Ask, answer: Answer) {
    push(&ANSWERS, (ask, answer));
}
pub(crate) fn take_answers() -> Vec<(Ask, Answer)> {
    take(&ANSWERS)
}
pub(crate) fn push_notice(notice: Notice) {
    push(&NOTICES, notice);
}
pub(crate) fn take_notices() -> Vec<Notice> {
    take(&NOTICES)
}

/// 帳號設定的自動選是不是開著（定期問、設定頁讀到或改完也更新）。只用來決定「夥伴卡住時跳提示」關著時還要不要讀畫面；
/// 按鍵前一律另外再問一次
static WANTED: AtomicBool = AtomicBool::new(false);
/// 監看請收發室問一次帳號設定
static REFRESH: AtomicBool = AtomicBool::new(false);
/// 「夥伴卡住時跳提示」關著時，多久問一次帳號設定（一天 144 次）
pub(crate) const REFRESH_EVERY_MS: u64 = 600_000;

pub(crate) fn set_wanted(on: bool) {
    WANTED.store(on, Ordering::SeqCst);
}
pub(crate) fn wanted() -> bool {
    WANTED.load(Ordering::SeqCst)
}
pub(crate) fn request_refresh() {
    REFRESH.store(true, Ordering::SeqCst);
}
pub(crate) fn take_refresh() -> bool {
    REFRESH.swap(false, Ordering::SeqCst)
}

/// 這一輪要不要讀畫面：兩個需要任一個就讀（「夥伴卡住時跳提示」或帳號設定的自動選）
pub(crate) fn should_read(prompts_on: bool, auto_wanted: bool) -> bool {
    prompts_on || auto_wanted
}
