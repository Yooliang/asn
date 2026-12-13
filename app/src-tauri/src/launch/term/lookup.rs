//! TermService：用夥伴找終端列、列出、停止、關窗格後的清理。
use super::*;

pub(super) const NOT_ASN_WINDOW: &str = "這位夥伴不是 ASN 開的視窗，這裡看不到畫面";
pub(super) const WINDOW_ENDED: &str = "這位夥伴的視窗已經結束了";
pub(super) const SAME_NAME_PARTNER: &str = "有兩個同名的夥伴視窗，先關掉其中一個";

impl<R: Runner, F: Fs> TermService<R, F> {
    /// 夥伴視窗的名字換成終端編號，給看別台畫面（那台送來的是名字）與主控台前台／背景（Linux）用。同名不只一個就拒絕，不猜
    pub fn partner_term_id(&self, name: &str) -> Result<String, String> {
        self.live_partner_row(|s| partner_label(&s.id, &s.title) == Some(name), SAME_NAME_PARTNER)
    }

    /// 夥伴代號換成終端編號，給本機畫面看畫面用。照列上記的代號與看畫面那份記錄找（見 `term_ident` 的 `view_key`）；
    /// 沒有代號、沒有這一位的列都是看不到畫面
    pub fn term_id_of_partner(&self, partner_id: Option<&PartnerId>) -> Result<String, String> {
        let wanted = self.view_key(partner_id);
        self.live_partner_row(|s| wanted.as_ref().is_some_and(|w| w.current(s)), "這位夥伴有兩個終端視窗，先關掉其中一個")
    }

    /// 兩種查法共用：`wanted` 挑出要找的夥伴視窗列，回它的終端編號。已結束的窗格不算；活著的不只一個回 `many`
    pub(super) fn live_partner_row(&self, wanted: impl Fn(&Session) -> bool, many: &str) -> Result<String, String> {
        self.live_row(|s| !s.kind.is_empty() && wanted(s), many)
    }

    /// 同上，但不限夥伴視窗列（pi 的列沒有種類，見 `open_wait`）
    pub(super) fn live_row(&self, wanted: impl Fn(&Session) -> bool, many: &str) -> Result<String, String> {
        let hits: Vec<(String, u64, PathBuf, Option<String>)> = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().filter(|s| wanted(s)).map(|s| (s.id.clone(), s.pane_id, s.window.sock.clone(), s.exit_nonce.clone())).collect()
        };
        if hits.is_empty() {
            return Err(NOT_ASN_WINDOW.into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let mut live: Vec<String> = hits.into_iter().filter(|(_, pane, sock, nonce)| w.pane_exit(sock, *pane, nonce.as_deref()).is_none()).map(|h| h.0).collect();
        match live.len() {
            0 => Err(WINDOW_ENDED.into()),
            1 => Ok(live.remove(0)),
            _ => Err(many.into()),
        }
    }

    /// 這位夥伴在不在共用終端服務裡（ASN 在服務裡開的夥伴視窗）：在才能在 ASN 裡看它的終端。
    /// 只看對照表與記下的代號，不叫 wezterm（聊天頁一打開就問，要快），只回是或否（不回、不記窗格編號或路徑）；
    /// 沒有代號、更新前開的（第 1 階段自己的視窗）、終端面板開的、沒開 mux 模式都回 false
    pub fn in_service_of_partner(&self, partner_id: Option<&PartnerId>) -> bool {
        let Some(wanted) = self.view_key(partner_id).filter(|_| self.use_mux) else {
            return false;
        };
        let g = self.inner.lock().unwrap();
        g.sessions.iter().any(|s| s.window.mux && !s.kind.is_empty() && wanted.current(s))
    }

    /// 同 [`Self::in_service_of_partner`]，照分頁標題上的名字看：主控台前台／背景（Linux）找剛開的夥伴用。
    /// 名字不合夥伴名規則的回 false
    pub fn partner_in_service(&self, name: &str) -> bool {
        if !self.use_mux || !crate::bridge::name_gate::is_compliant(name) {
            return false;
        }
        let g = self.inner.lock().unwrap();
        g.sessions.iter().any(|s| s.window.mux && !s.kind.is_empty() && partner_label(&s.id, &s.title) == Some(name))
    }

    pub(super) fn view_snapshot(&self, id: &str) -> Result<SessionSnap, String> {
        let snap = self.snapshot_p(id, true)?;
        if snap.adopted.is_some() {
            return Err("接手來的窗格還不能在這裡看".into());
        }
        self.verify_window(&snap)?;
        Ok(snap)
    }

    pub fn list(&self) -> Vec<TermListed> {
        let g = self.inner.lock().unwrap();
        // 夥伴視窗（claude／window）這一階段不進終端面板（不能從那裡讀畫面、送字）
        let mut out: Vec<TermListed> = g
            .sessions
            .iter()
            .filter(|s| s.kind.is_empty())
            .map(|s| TermListed {
                id: s.id.clone(),
                profile: s.profile.clone(),
                pid: s.window.gui_pid,
                started_ms: s.window.started_ms,
                cwd: s.cwd.clone(),
                adopted: false,
                answer_unlocked: true,
                send_unlocked: true,
            })
            .collect();
        out.extend(g.adopted.iter().map(|s| TermListed {
            id: s.id.clone(),
            profile: s.profile.clone(),
            pid: s.window.gui_pid,
            started_ms: s.window.started_ms,
            cwd: s.cwd.clone(),
            adopted: true,
            answer_unlocked: s.answer_unlocked,
            send_unlocked: s.send_unlocked,
        }));
        out
    }

    pub fn set_closing(&self, id: &str, on: bool) {
        let mut g = self.inner.lock().unwrap();
        if on {
            g.closing.retain(|_, at| at.elapsed() < super::CLOSING_HOLD);
            g.closing.insert(id.to_string(), Instant::now());
        } else {
            g.closing.remove(id);
        }
    }

    /// 結束自己開的視窗。只拿對照表裡的 Window 交給 wezterm::stop（裡面核對 started_ms），不接受呼叫端傳入的程序編號。
    /// 成功（含視窗早已不在）才從表上移除；建立時間對不上就保留編號，方便呼叫端知道沒關掉。
    pub fn stop(&self, id: &str) -> Result<(), String> {
        self.stop_p(id, false)
    }

    /// B2c：關共用 mux 裡的夥伴視窗（claude／window）：關它的窗格＋收掉看它的 GUI。只動這個窗格，絕不結束 mux。
    /// 不在共用 mux 裡的夥伴視窗（第 1 階段自己的 GUI）不走這裡，仍由 `stop_gui` 收
    pub fn stop_partner(&self, id: &str) -> Result<(), String> {
        let in_mux = self.inner.lock().unwrap().sessions.iter().any(|s| s.id == id && s.window.mux && !s.kind.is_empty());
        if !in_mux {
            return Err("這個視窗不在共用的終端服務裡".into());
        }
        self.stop_p(id, true)
    }

    pub(super) fn stop_p(&self, id: &str, partner_ok: bool) -> Result<(), String> {
        if self.is_adopted_id(id)? {
            let removed = {
                let mut g = self.inner.lock().unwrap();
                let before = g.adopted.len();
                g.adopted.retain(|s| s.id != id);
                before != g.adopted.len()
            };
            if removed {
                elog!("終端對照表：拿掉一列接手的窗格（編號 {id}），原因：收到關閉要求，不再接手（窗格本身不關）");
            }
            return Ok(());
        }
        let snap = match self.snapshot_p(id, partner_ok).and_then(|s| if s.adopted.is_some() { Err("沒有這個終端（只能操作這次由 ASN 開啟的）".to_string()) } else { Ok(s) }) {
            // mux 已經換過：窗格跟著舊 mux 沒了，verify_mux 也已經把這一列移除，視為關好（同第 1 階段「視窗早已不在」）
            Err(e) if e == MUX_GONE => {
                let _ = self.unview(id);
                return Ok(());
            }
            r => r?,
        };
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if snap.window.mux {
            // 共用 mux 裡的窗格：只關這個窗格，絕不 kill_tree（snap.window.gui_pid 是 mux 的編號）。
            // mux 的連線檔都不在了＝mux 已經沒了、窗格跟著沒了，視為完成（同第 1 階段「視窗早已不在」）
            let had_mark = self.inner.lock().unwrap().is_closing(id);
            self.set_closing(id, true);
            if let Err(e) = w.kill_pane(&snap.window.sock, snap.pane_id) {
                if self.fs.exists(&snap.window.sock) {
                    if !had_mark {
                        self.set_closing(id, false);
                    }
                    return Err(e);
                }
            }
        } else {
            w.stop(&snap.window)?;
        }
        let removed = {
            let mut g = self.inner.lock().unwrap();
            let removed = doomed_rows(&g.sessions, |x| x == id);
            g.sessions.retain(|s| s.id != id);
            removed
        };
        log_rows_removed(&removed, "收到關閉要求，窗格或視窗已關掉（或原本就不在了）");
        self.forget_meta(&snap.window.sock, snap.pane_id);
        // 窗格都沒了，看它的 GUI 也一起收（只收自己起的那一個，見 unview）
        let _ = self.unview(id);
        self.persist()?;
        if snap.window.mux {
            self.collect_empty_mux(&dir, "最後一個夥伴關了");
        }
        Ok(())
    }

    /// mux 模式開窗格不會有畫面：選了前台顯示就開看畫面的 GUI。開不了只記下來：夥伴已經在背景跑，不算開窗失敗
    pub(super) fn show_after_open(&self, id: &str, hidden: bool) {
        if !self.use_mux || hidden {
            return;
        }
        if let Err(e) = self.view(id) {
            elog!("開夥伴視窗：夥伴已在背景執行，但開不了畫面：{e}");
        }
    }

    /// 沒有夥伴就收掉空的 mux（判斷與保險都在 `Mux::stop_if_empty`）
    pub(super) fn collect_empty_mux(&self, dir: &WezTermDir, reason: &str) {
        if let Ok(m) = self.mux_handle(dir, mux_base_env()) {
            m.stop_if_empty(reason);
        }
    }
}
