use super::codex_manage::CODEX_ENGINE;
use super::handoff_ask::{HANDOFF_DETAIL_RULES, HANDOFF_WAIT_NEXT};
use super::handover::{HandoverSide, HeldMail};
use super::*;
use crate::bridge::engines::codex_ops;
use crate::launch::codex_open::desk::{codex_profile, Look, MSG_NO_PROFILE};
use crate::launch::codex_open::succeed::{Answer, Seat};
use crate::partner::id::SessionId;
use std::cell::RefCell;

const SWAPPED: &str = "這個視窗在等待交接期間換了，請重新操作";
const PRESSED_STOP: &str = "它的視窗被按過中斷，要有人先在那裡送出一句話，它才會寫交接";
const EMPTY_HANDOFF: &str = "它回了話，但沒有交接的內容";
const TOOK_TOO_LONG: &str = "等了很久（最長 3 小時），交接還沒寫完";
const GO: &str = "（收發室）你是剛接手的下一任。前面那一則就是前任留給你的交代，照著它把手上的工作接下去。";
const NO_HANDOFF_WORDS: &str = "（收發室）使用者替你換了一段新的對話，前一段沒有留下交接。需要知道之前做到哪，可以讀前一段對話的紀錄";
const NOT_SEEN: &str = "新的 Codex 視窗開了，但一直沒看到它接上（可能停在確認畫面，請到電腦前看一下）";

fn ask_text(op: &Op) -> String {
    let who = if op.ask.who == Notifier::System { "系統" } else { "使用者" };
    let used = op.ask.ctx_pct.map(|p| format!("，目前上下文為 {p}%")).unwrap_or_default();
    format!(
        "（收發室）{who}通知該換手了{used}，手上有子代理就讓它做完收尾，再寫交接。請把交接全文直接寫在你這一輪的最後回覆裡，不要存成檔案，也不用另外寄信；ASN 會把它交給下一任。\n{HANDOFF_DETAIL_RULES}\n{HANDOFF_WAIT_NEXT}"
    )
}

const NEXT_NEW_CHAT: &str = "換班沒做成，舊視窗還在。可以再試一次，或從選單按「開新對話」：不要交接，直接換一段新的";

fn broken(why: &str) -> OpResult {
    let mut r = failed(format!("{why}。{NEXT_NEW_CHAT}"));
    r.result = Some(json!({ "next": "new_chat" }));
    r
}

struct CodexSide<'a> {
    ops: &'a PartnerOps,
    op: &'a Op,
    id: PartnerId,
    sid: String,
    look: Look,
    window: RefCell<Option<u32>>,
}

impl CodexSide<'_> {
    fn find_window(&self) -> Result<u32, String> {
        self.ops.codex_target(&self.id, &self.sid).map(|t| t.pid)
    }

    fn close_old(&self) -> Result<(), String> {
        let desk = self.ops.env.codex_desk();
        let status = desk.look(&self.sid)?.map(|l| l.status);
        codex_ops::close(self.ops.env.os(), &self.ops.env.timing(), &|| self.ops.codex_target(&self.id, &self.sid), status)?;
        if !self.ops.codex_let_go(&self.sid) {
            self.ops.log.line(&format!("codex handover: old window closed, its background service still holds the conversation, partner={}", self.id));
        }
        Ok(())
    }

    fn seat(&self) -> Seat<'_> {
        Seat { name: &self.op.name, cwd: &self.look.cwd, model: self.look.model.as_deref(), effort: self.look.effort.as_deref() }
    }
}

impl HandoverSide for CodexSide<'_> {
    fn shown(&self) -> DisplayName {
        DisplayName::new(&self.op.name)
    }

    fn ready(&self) -> Result<(), String> {
        if !is_compliant(&self.op.name) {
            return Err(crate::launch::resume_name::NAME_RULE_TEXT.into());
        }
        if !self.ops.env.allow_remote() {
            return Err(CONSENT_OFF.into());
        }
        let config = self.ops.env.launch_config().map_err(|e| crate::bridge::launcher::setup_error(self.ops.env.headless_viewable().is_some(), &e))?;
        let profile = codex_profile(&config).ok_or(MSG_NO_PROFILE)?;
        if !Path::new(&self.look.cwd).is_dir() {
            return Err("原本的工作資料夾已經不存在了".into());
        }
        let mut req = LaunchReq { profile: &profile, name: &self.op.name, cwd: self.look.cwd.clone() };
        check_launch(&config, &mut req, &[], self.ops.env.now_ms()).map_err(|e| format!("{e}，不能換班"))?;
        if self.ops.env.codex_desk().label_taken(&self.op.name, &self.sid) {
            return Err(HANDOVER_SAME_NAME.into());
        }
        Ok(())
    }

    fn alone(&self) -> Result<(), String> {
        let pid = self.find_window()?;
        self.window.replace(Some(pid));
        Ok(())
    }

    fn transcript(&self) -> Option<PathBuf> {
        self.look.rollout.clone()
    }

    fn ask(&self, _path: &Path) -> Result<Option<String>, OpResult> {
        let (env, desk) = (&self.ops.env, self.ops.env.codex_desk());
        let mut asked = desk.ask(&self.sid, &self.op.name, &ask_text(self.op)).map_err(|e| failed(handoff_wait::fail_text(e.trim_end_matches('。'))))?;
        let (t0, total, poll) = (env.mono_ms(), env.handoff_wait_ms(), env.handoff_poll_ms());
        let mut last_notice = None;
        loop {
            match asked.answer() {
                Answer::Done(text) if text.trim().is_empty() => return Err(broken(EMPTY_HANDOFF)),
                Answer::Done(text) => return Ok(Some(text)),
                Answer::Broke(why) => return Err(broken(why.trim_end_matches('。'))),
                Answer::Paused => return Err(failed(handoff_wait::fail_text(PRESSED_STOP))),
                Answer::Waiting if self.op.abandon.as_ref().is_some_and(|f| f.load(Ordering::SeqCst)) => {
                    self.ops.log.line(&format!("codex handover: compacted again while the handoff was being written, round abandoned, partner={}", self.id));
                    return Err(abandoned(handoff_wait::abandon_text(self.op.ask.who == Notifier::System)));
                }
                Answer::Waiting => {}
            }
            if !desk.is_open(&self.sid) {
                return Err(failed(format!("舊視窗在等交接的時候被關掉了，{}", handoff_wait::FAIL_NEXT_GONE)));
            }
            let elapsed = env.mono_ms().saturating_sub(t0);
            if handoff_wait::notice_due(elapsed, last_notice) {
                last_notice = Some(elapsed);
                self.ops.notify_owner_waiting(&self.shown(), None, elapsed / 60_000);
            }
            if elapsed >= total {
                return Err(failed(handoff_wait::fail_text(TOOK_TOO_LONG)));
            }
            env.os().sleep(handoff_wait::poll_interval(poll, elapsed));
        }
    }

    fn hold_mail(&self, hold: bool) {
        self.ops.env.codex_desk().hold_mail(&self.sid, hold);
    }

    fn unchanged(&self) -> Result<(), String> {
        if !self.ops.env.codex_desk().is_open(&self.sid) || self.find_window().ok() != *self.window.borrow() {
            return Err(SWAPPED.into());
        }
        Ok(())
    }

    fn replace(&self, partner: &PartnerId, _transcript: Option<&Path>, first_words: &str) -> OpResult {
        let (env, desk) = (&self.ops.env, self.ops.env.codex_desk());
        let config = match env.launch_config() {
            Ok(c) => c,
            Err(e) => return failed(e),
        };
        self.ops.stage(self.op, "closing");
        if let Err(e) = self.close_old() {
            return failed(e);
        }
        self.ops.stage(self.op, "opening");
        let mut inherit = |new: &str| match new.parse::<SessionId>() {
            Ok(session) => {
                self.ops.note_handover_next(partner, &self.sid, &session);
                self.ops.note_inherit(session, partner);
            }
            Err(_) => self.ops.log.line("codex handover: the new conversation id is not readable, the roster will treat it as a new partner"),
        };
        let (pid, new) = match desk.start_new(&config, &self.seat(), first_words, &mut inherit) {
            Ok(opened) => opened,
            Err(e) => return reopen_retry::failed_after_close(format!("原視窗已關閉，但新的開不起來：{e}")),
        };
        let native = env.launched_native();
        let t = env.timing();
        let mut result = json!({ "engine": CODEX_ENGINE, "pid": pid, "session_id": new, "model": self.look.model });
        if !switch::wait_until(env.os(), t.appear_wait_ms, t.poll_ms, || desk.is_open(&new)) {
            let mut r = unconfirmed(NOT_SEEN);
            r.result = Some(result);
            return r;
        }
        let note = native.map_or("", |why| {
            result["term"] = json!("native");
            result["reason"] = json!(why);
            NATIVE_TERM_NOTE
        });
        match desk.say(&new, GO) {
            Ok(()) => ok(format!("新視窗已出現{note}"), Some(result)),
            Err(_) => ok(format!("新視窗已出現，但沒能請它開始，請到它的視窗跟它說一聲{note}"), Some(result)),
        }
    }
}

impl PartnerOps {
    pub(super) fn codex_successor(&self, op: &Op, partner: &Partner, sid: &str, look: Look) -> OpResult {
        let side = CodexSide { ops: self, op, id: partner.id.clone(), sid: sid.to_string(), look, window: RefCell::new(None) };
        if op.op == "handover" {
            return self.handover_with(op, &side);
        }
        if let Err(why) = side.ready().and_then(|()| side.alone()) {
            return failed(why);
        }
        let mut words = NO_HANDOFF_WORDS.to_string();
        if let Some(path) = side.transcript() {
            words.push_str(&format!("：{}", path.display()));
        }
        words.push('。');
        if !op.note.trim().is_empty() {
            words.push_str(&format!("\n使用者交代：{}", keep_text(&op.note, 1000)));
        }
        let _held = HeldMail::start(&side);
        side.replace(&partner.id, None, &words)
    }
}
