//! TermService：讀畫面、送字、看歷史與中繼資料、遠端輸入守門。
use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    /// 使用者在 UI 確認後才把文字送進自己開的終端。不收程序編號或通訊路徑。
    /// 工作資料夾沒有授權記錄就不送。文字走會壓行的送字，不走方向鍵那條。
    /// 這個方法證明不了使用者有按確認。UI 的確認必須是唯一入口；後端其他路徑不得呼叫。
    pub fn confirm_send(&self, id: &str, text: &str, enter: bool) -> Result<(), String> {
        let snap = self.snapshot(id)?;
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if let Some(ad) = &snap.adopted {
            let config = self.launch_config_for_adopt()?;
            let live = term_adopt::fetch_live_pane(&w, &snap.window, snap.pane_id, &self.runner)?;
            term_adopt::ensure_user_idle_for_adopt_write(&w, &snap.window.sock, snap.pane_id)?;
            if !ad.version_verified {
                return Err("WezTerm 版本未驗證，不能代送".into());
            }
            if !ad.send_unlocked {
                return Err("這個接手窗格還沒在本機開啟「允許代送文字」".into());
            }
            term_adopt::verify_adopted_for_write(&live, ad, &config)?;
        } else if !snap.send_granted || snap.cwd.trim().is_empty() {
            return Err("這個工作資料夾還沒有使用者的授權，不能代送".into());
        }
        if enter {
            w.send_line_and_enter(&snap.window.sock, snap.pane_id, text)
        } else {
            w.send_line(&snap.window.sock, snap.pane_id, text)
        }
    }

    /// `lines` 對應 `--start-line=-lines`（從畫面頂端往上 lines 行的捲動紀錄起，一直讀到畫面底部），範圍 1..=MAX_READ_LINES。回傳再截到字數上限。
    pub fn read(&self, id: &str, lines: i32) -> Result<String, String> {
        let snap = self.snapshot(id)?;
        if !(1..=MAX_READ_LINES).contains(&lines) {
            return Err(format!("讀取行數必須介於 1 到 {MAX_READ_LINES}"));
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        if snap.adopted.is_some() {
            let _ = term_adopt::fetch_live_pane(&w, &snap.window, snap.pane_id, &self.runner)?;
        }
        let text = w.get_text(&snap.window.sock, snap.pane_id, Some(-lines))?;
        Ok(cap_output(&text))
    }

    /// 給畫面裡的 xterm.js 看的快照（#597）：只有 ASN 開的窗格，接手來的不給。mux 換過、視窗不在就回錯，不對別的窗格下指令。
    /// 夥伴視窗也可以看，這是本人在這台電腦上看自己的夥伴；只接本機畫面的命令，不接後台
    pub fn view_text(&self, id: &str) -> Result<String, String> {
        let snap = self.view_snapshot(id)?;
        let dir = self.dir()?;
        super::super::cli_gate::source(super::super::cli_gate::Source::View, || self.wez(&dir).get_text_escapes(&snap.window.sock, snap.pane_id))
    }

    /// 讀歷史（B3）：帶顏色、往上 `lines` 行的捲動紀錄，連同同一時刻的游標與大小。一次性呼叫，不碰每幅輪詢用的狀態。
    /// 回的文字還沒過濾、沒截斷（由 `term_view::finish_history` 做）。行數夾在 1..=MAX_READ_LINES
    pub fn view_history(&self, id: &str, lines: u32) -> Result<(String, super::super::term_view::ViewMeta), String> {
        let lines = super::super::term_view::clamp_history_lines(Some(lines)) as i32;
        let snap = self.view_snapshot(id)?;
        let dir = self.dir()?;
        let w = self.wez(&dir);
        let text = super::super::cli_gate::source(super::super::cli_gate::Source::View, || w.get_text_escapes_history(&snap.window.sock, snap.pane_id, lines))?;
        let meta = self.meta_cached(&w, &snap, LOCAL_META_MAX_AGE)?;
        Ok((text, meta))
    }

    pub(super) fn meta_now(&self) -> Instant {
        #[cfg(test)]
        {
            return Instant::now() + *self.test_clock_offset.lock().unwrap();
        }
        #[cfg(not(test))]
        Instant::now()
    }

    /// 先看快取：同一個 (通訊檔, 窗格) 在 `max_age` 內取過就直接回，不再問 `cli list`；過期或沒有才問並存起來。
    /// 查不到窗格的錯誤不存。鎖不跨過 list 呼叫
    pub(super) fn meta_cached(&self, w: &WezTerm<'_>, snap: &SessionSnap, max_age: Duration) -> Result<super::super::term_view::ViewMeta, String> {
        let key = (snap.window.sock.clone(), snap.pane_id);
        let now = self.meta_now();
        if let Some((at, m)) = self.view_meta_cache.lock().unwrap().get(&key) {
            if now.saturating_duration_since(*at) < max_age {
                return Ok(m.clone());
            }
        }
        let panes = w.list(&snap.window.sock)?;
        let p = panes.iter().find(|p| p.pane_id == snap.pane_id).ok_or("這個窗格已經不在了")?;
        let m = super::super::term_view::ViewMeta { cursor_x: p.cursor_x, cursor_y: p.cursor_y, cols: p.size.cols, rows: p.size.rows };
        self.view_meta_cache.lock().unwrap().insert(key, (now, m.clone()));
        Ok(m)
    }

    /// 窗格關掉或換掉：丟掉它的快取，窗格編號被重用時不會看到舊的游標與大小
    pub(super) fn forget_meta(&self, sock: &Path, pane_id: u64) {
        self.view_meta_cache.lock().unwrap().remove(&(sock.to_path_buf(), pane_id));
    }

    /// 看畫面用的游標與大小（帶快取）：`max_age` 內不重問 `cli list`。本機看用 [`LOCAL_META_MAX_AGE`]，遠端看用 [`REMOTE_META_MAX_AGE`]。
    /// 游標與大小可以稍微落後
    pub fn view_meta_cached(&self, id: &str, max_age: Duration) -> Result<super::super::term_view::ViewMeta, String> {
        let snap = self.view_snapshot(id)?;
        let dir = self.dir()?;
        self.meta_cached(&self.wez(&dir), &snap, max_age)
    }

    /// 看畫面用的游標與大小。查不到這個窗格就回錯
    pub fn view_meta(&self, id: &str) -> Result<super::super::term_view::ViewMeta, String> {
        let snap = self.view_snapshot(id)?;
        let dir = self.dir()?;
        let panes = self.wez(&dir).list(&snap.window.sock)?;
        let p = panes.iter().find(|p| p.pane_id == snap.pane_id).ok_or("這個窗格已經不在了")?;
        Ok(super::super::term_view::ViewMeta { cursor_x: p.cursor_x, cursor_y: p.cursor_y, cols: p.size.cols, rows: p.size.rows })
    }

    /// 本機畫面裡打字（#597 D）：只有 ASN 開的窗格（接手來的不給），mux 換過、視窗不在就回錯，不對別的窗格下指令；
    /// 工作資料夾的授權和 `confirm_send` 一樣。字的內容先過 `check_input`（不是按鍵的序列不送）；太長的分段送，順序不變。
    /// 只接本機畫面的命令，不接後台，也沒有任何 relay 動作會呼叫它
    pub fn view_input(&self, id: &str, data: &str, paste: bool) -> Result<(), String> {
        super::super::term_view::check_input(data)?;
        // 貼上是文字不是按鍵：ESC 等控制字元拿掉，才不會跳出貼上模式變成按鍵（打字不經過這裡）
        let cleaned;
        let data = if paste {
            cleaned = super::super::term_view::sanitize_paste(data);
            if cleaned.is_empty() {
                return Err("貼上的內容沒有可以送的字".into());
            }
            cleaned.as_str()
        } else {
            data
        };
        let snap = self.view_snapshot(id)?;
        if !snap.send_granted || snap.cwd.trim().is_empty() {
            return Err("這個工作資料夾還沒有使用者的授權，不能打字".into());
        }
        let dir = self.dir()?;
        let w = self.wez(&dir);
        for part in super::super::term_view::split_chunks(data, super::super::term_view::INPUT_CHUNK_BYTES) {
            w.send_input(&snap.window.sock, snap.pane_id, part, paste)?;
        }
        Ok(())
    }

    /// 遠端打字（別台電腦、之後的手機）這一批字交給窗格之前的檢查（#1254）：重讀一次畫面。
    /// 停在外來訊息的確認框＝這次遠端打字要結束；Claude 停在認不出的選單＝只送文字，不送 Enter 和方向鍵；讀不到畫面也當只送文字
    pub fn remote_input_guard(&self, id: &str) -> RemoteGuard {
        let Ok(snap) = self.view_snapshot(id) else { return RemoteGuard::TextOnly };
        let Ok(dir) = self.dir() else { return RemoteGuard::TextOnly };
        let w = self.wez(&dir);
        match self.sample(&w, &snap) {
            Ok(s) => remote_guard_of(&snap.profile, &s.text),
            Err(_) => RemoteGuard::TextOnly,
        }
    }
}
