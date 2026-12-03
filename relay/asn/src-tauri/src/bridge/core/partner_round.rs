//! #2479：把各來源讀到的視窗轉成夥伴目錄的一筆觀察（[`Observation`]）。
//! 這裡只做轉換：不讀檔、不查程序、不寫目錄。查程序建立時間、把整份名單交給目錄是呼叫端的事。
//! 哪個來源帶哪幾把鍵：對話編號與引擎穩定鍵跟著視窗列走；程序由呼叫端查到建立時間才給；終端鍵只有「等本人按確認」那種有。
use crate::bridge::roster::Window;
use crate::launch::awaiting::Awaiting;
use crate::partner::id::{SessionId, SourceName};
use crate::partner::record::{Engine, Observation, Presence, ProcRef};

/// ASN 自己的視窗（引擎 `asn`）的穩定鍵
// 正式程式已經在用（`core/identity.rs`）；這行放行是接線前留下的，為了不動警告基準先留著
#[allow(dead_code)]
pub(super) const OWN_WINDOW_WORKER_ID: &str = "asn-window";

/// 自動回信視窗的穩定鍵
pub(super) const RESPOND_WORKER_ID: &str = "asn-respond";

/// 名單上的一列視窗 → 一筆觀察。`proc` 是呼叫端查到的（這一列的程序編號, 建立時間）；查不到就給 None。
/// 沒有程序的列（編號 0）與編號對不上的一律不填程序
// 正式程式已經在用（`core/identity.rs`）；這行放行是接線前留下的，為了不動警告基準先留著
#[allow(dead_code)]
pub(super) fn observe(w: &Window, proc: Option<ProcRef>) -> Observation {
    Observation {
        name: SourceName::from(w.name.clone()),
        engine: Engine(w.engine.clone()),
        presence: Presence::Online,
        session: w.session_id.as_deref().and_then(|s| s.parse::<SessionId>().ok()),
        process: proc.filter(|p| w.pid != 0 && p.0 == w.pid),
        terminal: None,
        worker_id: w.worker_id.clone(),
    }
}

/// 「視窗開著、在等本人按確認」的一筆 → 觀察。程序取程序樹最上層那一個（`root_pid`）；對話編號是開窗時帶的
// 正式程式已經在用（`core/identity.rs`）；這行放行是接線前留下的，為了不動警告基準先留著
#[allow(dead_code)]
pub(super) fn observe_awaiting(a: &Awaiting, proc: Option<ProcRef>) -> Observation {
    Observation {
        name: SourceName::from(a.partner.name.clone()),
        engine: Engine("claude".into()),
        presence: Presence::AwaitingConfirm,
        session: a.partner.session_id.parse::<SessionId>().ok(),
        process: proc.filter(|p| p.0 == a.root_pid),
        terminal: a.partner.term_key(),
        worker_id: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::stuck_resume::PartnerRef;
    use crate::partner::record::TermId;

    const SID: &str = "sess-0001-aaaa";
    const AT: u64 = 1_800_000_000_000;

    /// 有哪幾把鍵：（對話, 程序, 終端, 引擎穩定鍵）
    fn keys(o: &Observation) -> (bool, bool, bool, bool) {
        (o.session.is_some(), o.process.is_some(), o.terminal.is_some(), o.worker_id.is_some())
    }

    fn awaiting(session_id: &str, started_ms: Option<u64>) -> Awaiting {
        let partner = PartnerRef { id: "7".into(), name: "T-卡住".into(), session_id: session_id.into(), mux: true, gui_pid: 4100, started_ms, cwd: String::new() };
        Awaiting { partner, pids: vec![500, 501], root_pid: 500, started_ms: AT }
    }

    /// Aegis 與自動回信視窗「來源有沒有填鍵」在 `bridge/tests` 的 `_2479_c2_` 兩支（走真的名單流程）；
    /// codex 的對話編號與 acp 的穩定鍵由 `engines_it` 的名單測試看著
    #[test]
    fn _2479_c2_各來源至少一把鍵() {
        let claude = Window::claude("T-甲", None, "", 100, 0, Some(SID.into()));
        assert_eq!(keys(&observe(&claude, Some(ProcRef(100, AT)))), (true, true, false, false), "Claude 視窗");

        let home = tempfile::tempdir().unwrap();
        let dir = crate::bridge::engines::pi::windows_dir(home.path());
        std::fs::create_dir_all(&dir).unwrap();
        let entry = serde_json::json!({ "v": 1, "engine": "pi", "sessionId": SID, "name": "pi-甲", "pid": 200, "cwd": "D:/g/x", "state": "idle", "at": AT });
        std::fs::write(dir.join(format!("{SID}.json")), entry.to_string()).unwrap();
        let pi = crate::bridge::engines::pi::read_windows(&dir, AT, |_| true);
        assert_eq!(pi.len(), 1, "前提：讀得到 pi 的登記檔");
        let seen = observe(&pi[0], Some(ProcRef(200, AT)));
        assert_eq!(keys(&seen), (true, true, false, false), "pi");
        assert_eq!(seen.engine, Engine("pi".into()), "引擎照抄視窗列");

        let mut codex = Window::claude("視窗甲", None, "", 0, 0, Some("thread-0001".into()));
        codex.engine = "codex".into();
        assert_eq!(keys(&observe(&codex, Some(ProcRef(0, AT)))), (true, false, false, false), "codex 只有對話，沒有程序");

        let joined = crate::self_windows::Entry { name: "T-自接".into(), engine: "gemini".into(), pid: 300, started_ms: AT, at: AT };
        let joined = Window::self_pull(&joined, AT);
        assert_eq!(keys(&observe(&joined, Some(ProcRef(300, AT)))), (false, true, false, false), "本人接進的視窗");

        let mut keyed = Window::claude("小盾", None, "", 0, 0, None);
        keyed.engine = "aegis".into();
        keyed.worker_id = Some("aegis".into());
        let seen = observe(&keyed, None);
        assert_eq!(keys(&seen), (false, false, false, true), "只有穩定鍵的來源");
        assert_eq!(seen.worker_id.as_deref(), Some("aegis"), "穩定鍵照抄視窗列");
        assert_eq!(seen.presence, Presence::Online);

        assert_eq!(keys(&observe_awaiting(&awaiting(SID, Some(AT)), Some(ProcRef(500, AT)))), (true, true, true, false), "等本人按確認");
    }

    #[test]
    fn _2479_c2_固定常數兩者不同() {
        assert_ne!(OWN_WINDOW_WORKER_ID, RESPOND_WORKER_ID);
        assert_eq!((OWN_WINDOW_WORKER_ID, RESPOND_WORKER_ID), ("asn-window", "asn-respond"), "值是目錄存檔裡的鍵，改了就認不回同一位");
    }

    #[test]
    fn _2479_c2_終端鍵含建立識別_沒建立時間不填() {
        let key = |gui_pid: u32, started_ms: Option<u64>| {
            let mut a = awaiting(SID, started_ms);
            a.partner.gui_pid = gui_pid;
            observe_awaiting(&a, None).terminal
        };
        assert_eq!(key(4100, Some(1000)), Some(TermId("7:4100:1000".into())));
        assert_ne!(key(4100, Some(1000)), key(4100, Some(2000)), "面板編號相同、終端服務重開過：不是同一把鍵");
        assert_ne!(key(4100, Some(1000)), key(4200, Some(1000)), "不同終端程序");
        assert_eq!(key(4100, None), None, "沒有建立時間就沒有終端鍵");
    }

    #[test]
    fn _2479_c2_沒建立時間不填程序_等確認取root_pid() {
        let claude = Window::claude("T-甲", None, "", 100, 0, Some(SID.into()));
        assert_eq!(observe(&claude, Some(ProcRef(100, AT))).process, Some(ProcRef(100, AT)), "前提：查得到就填");
        assert_eq!(observe(&claude, None).process, None, "查不到建立時間就不填");
        assert_eq!(observe(&claude, Some(ProcRef(101, AT))).process, None, "別的程序不算這一列的");

        let a = awaiting(SID, Some(AT));
        let seen = observe_awaiting(&a, Some(ProcRef(500, AT)));
        assert_eq!(seen.presence, Presence::AwaitingConfirm);
        assert_eq!(seen.engine, Engine("claude".into()));
        assert_eq!(seen.process, Some(ProcRef(500, AT)));
        assert_eq!(seen.session, SID.parse::<SessionId>().ok(), "對話編號是開窗帶的");
        assert_eq!(observe_awaiting(&a, None).process, None, "查不到建立時間就不填");
        assert_eq!(observe_awaiting(&a, Some(ProcRef(501, AT))).process, None, "只認程序樹最上層那一個");
        assert_eq!(observe_awaiting(&awaiting("", Some(AT)), None).session, None, "開窗沒帶對話編號就不填");
    }
}
