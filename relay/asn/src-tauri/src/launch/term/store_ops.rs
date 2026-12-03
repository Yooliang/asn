//! TermService：核對窗格、認領別人開的窗、配編號、讀寫對照表存檔。
use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    /// mux 當掉後被下一次 `ensure()` 重新起來，新 mux 的窗格編號會從頭算：對照表裡舊的窗格編號可能對到新 mux 裡
    /// 別的夥伴。所以 mux 窗格的每一個操作（讀畫面、送字、代答、改名、關閉）前都核對 pid 檔記的 mux（pid＋建立時間）
    /// 跟開窗格時記下的一樣；對不上就把這一列移除（窗格已經跟著舊 mux 沒了）並回錯，不對新 mux 下任何指令（#607 審查）
    pub(super) fn verify_mux(&self, snap: &SessionSnap) -> Result<(), String> {
        if !snap.window.mux {
            return Ok(());
        }
        let dir = self.dir()?;
        let live = self.mux_handle(&dir, BTreeMap::new())?.live_pid();
        if live.is_some_and(|(pid, at)| pid == snap.window.gui_pid && Some(at) == snap.window.started_ms) {
            return Ok(());
        }
        let removed = {
            let mut g = self.inner.lock().unwrap();
            let removed = doomed_rows(&g.sessions, |x| x == snap.id);
            g.sessions.retain(|s| s.id != snap.id);
            removed
        };
        log_rows_removed(&removed, if live.is_none() { "操作前核對時查不到活著的終端服務" } else { "操作前核對時終端服務跟開窗格時記的不是同一個" });
        let _ = self.persist();
        self.rows_removed(std::slice::from_ref(&snap.id), "核對時服務已換掉，拿掉對照表的列");
        Err(MUX_GONE.into())
    }

    /// 自己的 GUI 視窗（非 mux）：下 cli 之前先核對視窗程序還在、而且還是開窗當時那一個（編號沒被回收）。
    /// 程序已經不在、或建立時間對不上，就把這一列移除並回錯，不下任何 cli（通訊檔 gui-sock-<PID> 異常結束後會留著，
    /// 對著死掉的視窗下 cli 會連不上）。只在「確定結束」時才移除：程序還在但查不到建立時間，寧可保留
    pub(super) fn verify_window(&self, snap: &SessionSnap) -> Result<(), String> {
        if snap.window.mux {
            return Ok(());
        }
        let pid = snap.window.gui_pid;
        if !window_gone(self.runner.alive(pid), snap.window.started_ms, self.runner.started_ms(pid)) {
            return Ok(());
        }
        let (removed, adopted_removed) = {
            let mut g = self.inner.lock().unwrap();
            let removed = doomed_rows(&g.sessions, |x| x == snap.id);
            g.sessions.retain(|s| s.id != snap.id);
            let before = g.adopted.len();
            g.adopted.retain(|s| s.id != snap.id);
            (removed, before != g.adopted.len())
        };
        log_rows_removed(&removed, "操作前核對時視窗的程序已經結束，或程序編號已被別的程序使用");
        if adopted_removed {
            elog!("終端對照表：拿掉一列接手的窗格（編號 {}），原因：操作前核對時視窗的程序已經結束，或程序編號已被別的程序使用", snap.id);
        }
        let _ = self.persist();
        Err(WINDOW_GONE.into())
    }

    pub(super) fn snapshot_raw_p(&self, id: &str, partner_ok: bool) -> Result<SessionSnap, String> {
        let g = self.inner.lock().unwrap();
        if let Some(s) = g.sessions.iter().find(|s| s.id == id) {
            // 夥伴視窗（claude／window）：讀畫面、送字、代答、改名、從面板關閉都是之後的階段，現在一律拒絕（B2c 的看／關除外）
            if !s.kind.is_empty() && !partner_ok {
                return Err("這個夥伴視窗還不能從終端面板操作".into());
            }
            return Ok(SessionSnap {
                id: s.id.clone(),
                profile: s.profile.clone(),
                window: s.window.clone(),
                pane_id: s.pane_id,
                cwd: s.cwd.clone(),
                send_granted: s.send_granted,
                adopted: None,
            });
        }
        if let Some(s) = g.adopted.iter().find(|s| s.id == id) {
            return Ok(SessionSnap {
                id: s.id.clone(),
                profile: s.profile.clone(),
                window: s.window.clone(),
                pane_id: s.pane_id,
                cwd: s.cwd.clone(),
                send_granted: false,
                adopted: Some(AdoptedSnap {
                    foreground: s.foreground.clone(),
                    answer_unlocked: s.answer_unlocked,
                    send_unlocked: s.send_unlocked,
                    version_verified: s.version_verified,
                }),
            });
        }
        Err("沒有這個終端".into())
    }

    pub(super) fn snapshot_owned(&self, id: &str) -> Result<SessionSnap, String> {
        let snap = self.snapshot(id)?;
        if snap.adopted.is_some() {
            return Err("沒有這個終端（只能操作這次由 ASN 開啟的）".into());
        }
        Ok(snap)
    }

    /// 列出可接手的 WezTerm 窗格（只列已知 CLI；ASN 絕不自動接手）。
    pub fn adopt_candidates(&self, config: &LaunchConfig) -> Result<Vec<TermAdoptCandidate>, String> {
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let keys = {
            let g = self.inner.lock().unwrap();
            g.adopted.iter().map(|s| (s.window.gui_pid, s.pane_id)).collect::<Vec<_>>()
        };
        Ok(term_adopt::scan_candidates(&self.home, &w, &self.fs, &self.runner, config, &keys))
    }

    /// 使用者在桌面清單按「接手」後呼叫。只存記憶體，不寫對照表檔。
    pub fn adopt(&self, pid: u32, pane_id: u64, started_ms: u64, config: &LaunchConfig) -> Result<String, String> {
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let mut row = term_adopt::adopt_pane(pid, pane_id, started_ms, &w, &self.home, &self.fs, &self.runner, config)?;
        let id = self.alloc_adopt_id();
        row.id = id.clone();
        {
            let mut g = self.inner.lock().unwrap();
            if g.adopted.iter().any(|s| s.window.gui_pid == pid && s.pane_id == pane_id) {
                return Err("這個窗格已經接手過了".into());
            }
            g.adopted.push(row);
        }
        Ok(id)
    }

    /// 解鎖接手窗格的寫入能力。只能由本機桌面命令呼叫，遠端與收信不得觸及。
    pub fn unlock_adopted(&self, id: &str, allow_answer: bool, allow_send: bool) -> Result<(), String> {
        let mut g = self.inner.lock().unwrap();
        let Some(s) = g.adopted.iter_mut().find(|s| s.id == id) else {
            return Err("沒有這個接手終端".into());
        };
        if allow_answer {
            s.answer_unlocked = true;
        }
        if allow_send {
            s.send_unlocked = true;
        }
        Ok(())
    }

    pub(super) fn sample(&self, w: &WezTerm<'_>, snap: &SessionSnap) -> Result<Sample, String> {
        let text = w.get_text(&snap.window.sock, snap.pane_id, Some(-STATUS_LINES))?;
        let panes = w.list(&snap.window.sock)?;
        let pane = panes.iter().find(|p| p.pane_id == snap.pane_id).ok_or_else(|| "清單裡沒有這個窗格".to_string())?;
        Ok(Sample {
            text,
            cursor_x: pane.cursor_x,
            cursor_y: pane.cursor_y,
        })
    }

    pub(super) fn alloc_id(&self) -> Result<String, String> {
        let id = {
            let mut g = self.inner.lock().unwrap();
            g.next += 1;
            g.next.to_string()
        };
        if let Err(e) = self.persist() {
            let mut g = self.inner.lock().unwrap();
            g.next = g.next.saturating_sub(1);
            return Err(e);
        }
        Ok(id)
    }

    /// 接手編號只存記憶體，不寫對照表檔。
    pub(super) fn alloc_adopt_id(&self) -> String {
        let mut g = self.inner.lock().unwrap();
        g.next += 1;
        g.next.to_string()
    }

    pub(super) fn load_store(&self) -> Result<Loaded, String> {
        if !self.store.is_file() {
            return Ok(Loaded::Missing);
        }
        let text = std::fs::read_to_string(&self.store).map_err(|e| format!("終端對照表讀不了：{e}"))?;
        let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| format!("終端對照表不是合法的內容：{e}"))?;
        let version = value.get("version").and_then(|v| v.as_u64()).unwrap_or(0);
        if version != u64::from(STORE_VERSION) {
            return Ok(Loaded::Foreign);
        }
        let file = serde_json::from_value(value).map_err(|e| format!("終端對照表欄位不符：{e}"))?;
        Ok(Loaded::Ready(file))
    }

    pub(super) fn persist(&self) -> Result<(), String> {
        let g = self.inner.lock().unwrap();
        let mut terms: Vec<StoreTerm> = g.sessions.iter().map(session_to_store).collect();
        terms.extend(g.parked.iter().cloned());
        let file = StoreFile { version: STORE_VERSION, next: g.next, terms };
        drop(g);
        let text = serde_json::to_string_pretty(&file).map_err(|e| format!("無法寫入終端對照表：{e}"))?;
        if let Some(parent) = self.store.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| format!("無法建立終端對照表資料夾：{e}"))?;
            }
        }
        crate::settings::atomic::write(&self.store, text.as_bytes(), crate::settings::atomic::STATE)
            .map_err(|e| format!("無法更新終端對照表：{e}"))
    }
}
