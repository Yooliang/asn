use super::{BoxFut, Engine, EngineCtx, EngineEvent};
use crate::bridge::roster::Window;
use crate::launch::mark_book::Typed;
use crate::launch::typing::agy::Agy;
use crate::launch::typing::{open_book, AgentScreen, AgentTerm, AgentTerms, Screen, ScreenBook, Typist, QUEUE_BOOK};
use crate::key_tables::MailIdSet;
use crate::partner::id::PartnerId;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

#[cfg(test)]
pub(crate) mod tests;

const PATIENCE_MS: u64 = 30 * 60_000;
const LONG_DIR: &str = "typed-screen-mails";
const GONE_WINDOW: &str = "它的終端視窗已經結束或讀不到";
const TWO_WINDOWS: &str = "它有兩個終端視窗，先關掉其中一個";

pub(crate) struct TypedKind {
    id: &'static str,
    profile: &'static str,
    label: &'static str,
    agent: &'static (dyn AgentScreen + Sync),
}

pub(crate) const AGY: TypedKind = TypedKind { id: crate::bridge::directory_snapshot::TERM_ENGINE, profile: "agy", label: "gemini", agent: &Agy };

#[derive(Clone)]
struct Letter {
    id: String,
    at: PartnerId,
    text: String,
    since: u64,
}

type Terms = Arc<dyn AgentTerms + Send + Sync>;
type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;
type Pause = Arc<dyn Fn() + Send + Sync>;

struct Desk {
    ctx: EngineCtx,
    kind: TypedKind,
    terms: Terms,
    clock: Clock,
    pause: Pause,
    book: ScreenBook,
    long_dir: PathBuf,
    queue: Mutex<Vec<Letter>>,
    taken: Mutex<MailIdSet>,
    typing: AtomicBool,
}

pub(crate) struct TypedEngine(Arc<Desk>);

impl TypedEngine {
    pub(crate) fn new(ctx: EngineCtx, kind: TypedKind, terms: Terms, clock: Clock, pause: Pause) -> TypedEngine {
        let book = open_book(&ctx.work_dir, QUEUE_BOOK, clock());
        let long_dir = ctx.work_dir.join(LONG_DIR);
        TypedEngine(Arc::new(Desk { ctx, kind, terms, clock, pause, book, long_dir, queue: Default::default(), taken: Default::default(), typing: Default::default() }))
    }
}

impl Desk {
    fn step(&self) {
        let now = (self.clock)();
        let live = self.terms.agent_terms(self.kind.profile);
        for letter in self.heads() {
            let outcome = match seat_of(&live, &letter.at) {
                Ok(seat) => {
                    let typist = Typist { port: &*self.terms, agent: self.kind.agent, book: &self.book, long_dir: &self.long_dir, pause: &*self.pause, now };
                    typist.type_mail(&seat.id, &letter.id, &letter.text)
                }
                Err(why) => Typed::Skipped(why.into()),
            };
            let event = match outcome {
                Typed::Sent => EngineEvent::Sent(letter.id.clone()),
                Typed::Unsure(why) => EngineEvent::Fail(letter.id.clone(), unsure(&why)),
                Typed::Skipped(why) if now.saturating_sub(letter.since) >= PATIENCE_MS => EngineEvent::Fail(letter.id.clone(), self.gave_up(&letter.id, &why)),
                Typed::Skipped(_) => continue,
            };
            self.queue.lock().unwrap().retain(|l| l.id != letter.id);
            if self.ctx.events.send(event).is_err() {
                self.ctx.log(format!("{}: mail id={} settled, but nobody is listening for it", self.kind.id, letter.id));
            }
        }
    }

    fn heads(&self) -> Vec<Letter> {
        let queue = self.queue.lock().unwrap();
        queue.iter().enumerate().filter(|(at, l)| queue[..*at].iter().all(|earlier| earlier.at != l.at)).map(|(_, l)| l.clone()).collect()
    }

    fn gave_up(&self, id: &str, why: &str) -> String {
        let held = self.book.get(id).is_some();
        if held {
            unsure(why)
        } else {
            format!("等了 {} 分鐘還是打不進它的終端：{why}", PATIENCE_MS / 60_000)
        }
    }

    fn windows(&self) -> Vec<Window> {
        let pids = self.terms.agent_pids(self.kind.profile);
        let pid_of = |row: &str| pids.iter().find(|(id, _)| id == row).map_or(0, |found| found.1);
        self.terms.agent_terms(self.kind.profile).into_iter().map(|t| self.window_of(pid_of(&t.id), t)).collect()
    }

    fn window_of(&self, pid: u32, term: AgentTerm) -> Window {
        let status = self.terms.text(&term.id).ok().and_then(|screen| match self.kind.agent.read(&screen) {
            Screen::Busy | Screen::Guarded | Screen::Filled { busy: true, .. } => Some("busy"),
            Screen::Ready | Screen::Filled { busy: false, .. } => Some("idle"),
            Screen::Permission | Screen::Menu | Screen::Unknown => None,
        });
        Window {
            name: term.name,
            status: status.map(str::to_string),
            cwd: term.cwd,
            pid,
            updated_at: term.started_ms.unwrap_or(0),
            session_id: None,
            engine: self.kind.id.into(),
            engine_label: Some(self.kind.label.into()),
            no_fallback: false,
            cwd_label_override: None,
            detail: None,
            context_pct: None,
            context_used: None,
            context_limit: None,
            mod_loaded: false,
            model: None,
            hidden: None,
            kind: None,
            elevated: false,
            partner_id: term.partner_id,
            worker_id: None,
        }
    }
}

fn seat_of<'a>(live: &'a [AgentTerm], at: &PartnerId) -> Result<&'a AgentTerm, &'static str> {
    let mut hits = live.iter().filter(|t| t.partner_id.as_ref() == Some(at));
    match (hits.next(), hits.next()) {
        (Some(one), None) => Ok(one),
        (Some(_), Some(_)) => Err(TWO_WINDOWS),
        (None, _) => Err(GONE_WINDOW),
    }
}

fn unsure(why: &str) -> String {
    format!("已經打進它的終端，但看不出有沒有送出，不會重打。請到它的終端看一下（{why}）")
}

impl Engine for TypedEngine {
    fn id(&self) -> &'static str {
        self.0.kind.id
    }

    fn start(&self) {}

    fn stop(&self) {}

    fn list(&self) -> BoxFut<'_, Option<Vec<Window>>> {
        let desk = self.0.clone();
        Box::pin(async move { tokio::task::spawn_blocking(move || desk.windows()).await.ok() })
    }

    fn deliver(&self, _id: &str, to: &str, _text: &str) -> Result<(), String> {
        Err(format!("「{to}」的終端視窗只能照夥伴代號收信"))
    }

    fn deliver_at(&self, at: &PartnerId, id: &str, to: &str, text: &str) -> Result<(), String> {
        seat_of(&self.0.terms.agent_terms(self.0.kind.profile), at).map_err(|why| format!("「{to}」：{why}"))?;
        let mut queue = self.0.queue.lock().unwrap();
        if queue.iter().all(|l| l.id != id) {
            queue.push(Letter { id: id.into(), at: at.clone(), text: text.into(), since: (self.0.clock)() });
        }
        self.0.taken.lock().unwrap().insert(id.into());
        Ok(())
    }

    fn holding(&self, id: &str) -> bool {
        self.0.taken.lock().unwrap().contains(id)
    }

    fn poll(&self) {
        if self.0.queue.lock().unwrap().is_empty() || self.0.typing.swap(true, Ordering::SeqCst) {
            return;
        }
        let turn = TypingTurn(self.0.clone());
        std::thread::spawn(move || turn.0.step());
    }
}

struct TypingTurn(Arc<Desk>);

impl Drop for TypingTurn {
    fn drop(&mut self) {
        if std::thread::panicking() {
            self.0.ctx.log(format!("{}: typing stopped midway, the next check tries again", self.0.kind.id));
        }
        self.0.typing.store(false, Ordering::SeqCst);
    }
}
