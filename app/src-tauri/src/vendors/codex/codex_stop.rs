use super::daemon::{self, Step};
use super::server::Server;
use super::desk::Place;
use crate::bridge::engines::codex::{cut_off, turn_open};
use crate::bridge::engines::codex_state::{held_since_ms, rollout_of, takes_outside_words, NoOutsideWords, ALLOW_FULL_ACCESS};
use crate::launch::switch::Os;
use serde_json::{json, Value};

pub(crate) fn not_working_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_stop.not_working")
}

pub(crate) fn not_reachable_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_stop.not_reachable")
}

pub(crate) fn still_going_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_stop.still_going")
}

fn not_taken_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_stop.not_taken")
}

const RECENT: u32 = 20;

fn unread_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_stop.unread")
}

pub(super) const PLACEHOLDER: &str = "› Ask Codex to do anything";

pub(crate) fn go_on_text() -> &'static str {
    crate::i18n::fixed("zh-Hant", "codex_stop.go_on")
}

const TRY_MS: u64 = 3_000;
const TRIES: usize = 2;
const STEP_MS: u64 = 250;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stopped {
    MailGoesOn,
    MailWaits,
}

pub(crate) trait Hands {
    fn running(&self) -> Result<Option<String>, String>;
    fn in_daemon(&self) -> bool;
    fn daemon_stop(&self, turn: &str) -> Result<(), String>;
    fn daemon_say(&self, text: &str) -> Result<(), String>;
    fn press_esc(&self) -> Result<(), String>;
    fn type_when_empty(&self, placeholder: &str, text: &str) -> Result<bool, String>;
    fn turns(&self) -> Result<Value, String>;
    fn takes_words(&self) -> Result<(), NoOutsideWords>;
    fn daemon_do(&self, method: &'static str, params: Value) -> Result<(), String>;
    fn sleep(&self, ms: u64);
}

fn over(hands: &dyn Hands, turn: &str) -> Result<bool, String> {
    let mut left = TRY_MS / STEP_MS;
    loop {
        if hands.running()?.as_deref() != Some(turn) {
            return Ok(true);
        }
        if left == 0 {
            return Ok(false);
        }
        left -= 1;
        hands.sleep(STEP_MS);
    }
}

pub(crate) fn stop_with(hands: &dyn Hands) -> Result<Stopped, String> {
    let Some(turn) = hands.running()? else { return Err(not_working_text().into()) };
    let daemon = hands.in_daemon();
    let mut stopped = false;
    for _ in 0..TRIES {
        if daemon {
            hands.daemon_stop(&turn)?;
        } else {
            hands.press_esc()?;
        }
        stopped = over(hands, &turn)?;
        if stopped {
            break;
        }
    }
    if !stopped {
        return Err(still_going_text().into());
    }
    let told = if daemon { hands.daemon_say(go_on_text()).map(|()| true) } else { hands.type_when_empty(PLACEHOLDER, go_on_text()) };
    Ok(match told {
        Ok(true) => Stopped::MailGoesOn,
        Ok(false) => Stopped::MailWaits,
        Err(e) => {
            elog!("[Codex 停止] 停下來了，但沒能讓排著的信接著做：{e}");
            Stopped::MailWaits
        }
    })
}

struct Real<'a> {
    at: Place,
    srv: super::server::AppServer,
    os: &'a dyn Os,
    pid: Option<u32>,
    id: &'a str,
}

impl Hands for Real<'_> {
    fn running(&self) -> Result<Option<String>, String> {
        let turns = self.srv.turns(self.id, 1).map_err(|e| {
            elog!("[Codex 停止] 讀不到對話 {} 的狀態：{e}", self.id);
            unread_text().to_string()
        })?;
        let held = held_since_ms(&self.at.home, self.id, self.at.exists_only);
        let latest = turns.pointer("/data/0").filter(|t| turn_open(t) && !cut_off(t, held));
        Ok(latest.and_then(|t| t.get("id")).and_then(Value::as_str).map(str::to_string))
    }

    fn in_daemon(&self) -> bool {
        daemon::holds(&self.at.env, self.id)
    }

    fn daemon_stop(&self, turn: &str) -> Result<(), String> {
        let step = Step { method: "turn/interrupt", params: json!({ "threadId": self.id, "turnId": turn }) };
        daemon::ask(&self.at.env, &[step]).map(|_| ()).map_err(|e| {
            elog!("[Codex 停止] 背景服務沒有停下對話 {}：{e}", self.id);
            still_going_text().to_string()
        })
    }

    fn daemon_say(&self, text: &str) -> Result<(), String> {
        let step = Step { method: "turn/start", params: json!({ "threadId": self.id, "input": [{ "type": "text", "text": text, "text_elements": [] }] }) };
        daemon::ask(&self.at.env, &[step]).map(|_| ())
    }

    fn press_esc(&self) -> Result<(), String> {
        let pid = self.pid.ok_or(not_reachable_text())?;
        crate::launch::term::press_esc_in(self.os, pid).map_err(|e| {
            elog!("[Codex 停止] 按不到視窗（程序 {pid}）的 Esc：{e}");
            not_reachable_text().to_string()
        })
    }

    fn type_when_empty(&self, placeholder: &str, text: &str) -> Result<bool, String> {
        crate::launch::term::type_line_when(self.os, self.pid.ok_or(not_reachable_text())?, placeholder, text)
    }

    fn turns(&self) -> Result<Value, String> {
        self.srv.turns(self.id, RECENT).map_err(|e| {
            elog!("[Codex 指令] 讀不到對話 {} 的狀態：{e}", self.id);
            unread_text().to_string()
        })
    }

    fn takes_words(&self) -> Result<(), NoOutsideWords> {
        let allow_full = crate::bridge::engines::env_get(&self.at.env, ALLOW_FULL_ACCESS).as_deref() == Some("1");
        takes_outside_words(rollout_of(&self.at.home, self.id).as_deref(), allow_full)
    }

    fn daemon_do(&self, method: &'static str, mut params: Value) -> Result<(), String> {
        params["threadId"] = json!(self.id);
        daemon::ask(&self.at.env, &[Step { method, params }]).map(|_| ()).map_err(|e| {
            elog!("[Codex 指令] 背景服務沒有接下 {method}：{e}");
            not_taken_text().to_string()
        })
    }

    fn sleep(&self, ms: u64) {
        self.os.sleep(ms);
    }
}

pub(super) fn stop_real(os: &dyn Os, pid: Option<u32>, id: &str) -> Result<Stopped, String> {
    with_real(os, pid, id, stop_with)
}

pub(super) fn with_real<T>(os: &dyn Os, pid: Option<u32>, id: &str, work: impl FnOnce(&dyn Hands) -> Result<T, String>) -> Result<T, String> {
    let at = Place::here();
    let srv = at.server().map_err(|e| {
        elog!("[Codex 停止] app-server 開不起來：{e}");
        unread_text().to_string()
    })?;
    let mut hands = Real { at, srv, os, pid, id };
    let out = work(&hands);
    hands.srv.close();
    out
}
