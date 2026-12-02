//! TermService：本機看畫面的檢視視窗（開、關、認領）。
use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    /// B2c：要看某個 mux 窗格時才開的 GUI：`wezterm-gui --config-file <mux.lua> connect asn --workspace asn-{編號}`。
    /// 開之前先核對 mux 還是開窗格時那一個（verify_mux）；環境只給白名單（不繼承 ASN 的環境）。
    /// 這個編號已經有一個還活著的 GUI（編號＋建立時間對得上）就不再開第二個，只把它叫到前面。
    /// 剛起就結束（桌面沒人登入、顯示卡不支援…）＝開不了畫面，回 [`VIEW_NO_DESKTOP`]；夥伴照常在背景跑，不受影響。
    /// 只在 mux 模式有用；第 1 階段的視窗本來就有自己的 GUI
    pub fn view(&self, id: &str) -> Result<(), String> {
        if !self.use_mux {
            return Err("終端服務沒有開啟，沒有可以另外開的畫面".into());
        }
        let snap = self.snapshot_p(id, true)?;
        if !snap.window.mux {
            return Err("這個視窗不在共用的終端服務裡，沒有可以另外開的畫面".into());
        }
        // 「有沒有在看」與「登記正在開」在同一次持鎖裡做完：兩個請求同時進來時，只有一個會去開 GUI（#615 審查）
        let front = {
            let mut g = self.inner.lock().unwrap();
            view_log(&format!("mux-view view id={id} viewers={:?}", viewer_rows(&g.viewers)));
            let front = match g.viewers.iter().find(|v| v.id == id).cloned() {
                Some(v) if v.starting => return Ok(()),
                Some(v) if self.runner.started_ms(v.pid) == Some(v.started_ms) => Some(v.pid),
                Some(_) => {
                    // 使用者自己把畫面關了
                    g.viewers.retain(|v| v.id != id);
                    None
                }
                None => None,
            };
            if front.is_none() {
                g.viewers.push(Viewer { id: id.to_string(), pid: 0, started_ms: 0, starting: true });
            }
            front
        };
        if let Some(pid) = front {
            viewer_to_front(pid);
            return Ok(());
        }
        let r = self.start_viewer(id);
        view_log(&format!("mux-view start id={id} result={r:?}"));
        let mut g = self.inner.lock().unwrap();
        g.viewers.retain(|v| v.id != id);
        match r {
            Ok((pid, at)) => {
                g.viewers.push(Viewer { id: id.to_string(), pid, started_ms: at, starting: false });
                Ok(())
            }
            Err(e) => Err(e),
        }
    }

    pub(super) fn start_viewer(&self, id: &str) -> Result<(u32, u64), String> {
        let workspace = format!("asn-{id}");
        if !wezterm::workspace_name_ok(&workspace) {
            return Err("workspace 名稱不合法".into());
        }
        let dir = self.dir()?;
        let m = self.mux_handle(&dir, BTreeMap::new())?;
        // 設定檔是起 mux 時寫的；被刪了或是舊版寫的（沒有 no_serve_automatically）就補成現在的內容，
        // 不然 GUI 會讀到預設設定、找不到 asn 這個連線，或在 mux 掛掉時自己起一個
        if std::fs::read_to_string(&m.paths.config).ok().as_deref() != Some(super::super::mux::config_text(&m.paths.sock).as_str()) {
            std::fs::write(&m.paths.config, super::super::mux::config_text(&m.paths.sock)).map_err(|e| format!("寫入終端服務設定失敗：{e}"))?;
        }
        let args = view_args(&m.paths.config, &workspace);
        let env: BTreeMap<String, String> = super::super::config::child_env().into_iter().collect();
        let pid = self.runner.spawn_clean(dir.gui_path()?, &args, &env).map_err(|e| format!("開不了終端畫面：{e}"))?;
        // 查不到建立時間＝已經結束了（沒辦法確認是同一個，也就不動它）
        let mut at = self.runner.started_ms(pid);
        for _ in 0..VIEW_BIRTH_RETRIES {
            if at.is_some() {
                break;
            }
            self.runner.sleep(VIEW_POLL);
            at = self.runner.started_ms(pid);
        }
        let Some(at) = at else { return Err(VIEW_NO_DESKTOP.into()) };
        // 至少活過 VIEW_MIN_ALIVE（期間每次都核對建立時間）；之後看到視窗就算成功，看不到就等到 VIEW_FAIL_WINDOW 為止還活著也算
        let min_polls = VIEW_MIN_ALIVE.as_millis() / VIEW_POLL.as_millis();
        for i in 0..(VIEW_FAIL_WINDOW.as_millis() / VIEW_POLL.as_millis()) {
            // 查不到視窗的平台（Linux）：活過最短時間就算開好，不必等滿
            if i >= min_polls && (!self.runner.can_see_windows() || self.runner.window_up(pid)) {
                break;
            }
            self.runner.sleep(VIEW_POLL);
            if self.runner.started_ms(pid) != Some(at) {
                return Err(VIEW_NO_DESKTOP.into());
            }
        }
        Ok((pid, at))
    }

    /// 收掉看這個窗格的 GUI（＝「背景」）。窗格照常跑，只結束自己起的那一個程序（編號＋建立時間對得上才動）；絕不碰 mux
    pub fn unview(&self, id: &str) -> Result<(), String> {
        let v = {
            let mut g = self.inner.lock().unwrap();
            view_log(&format!("mux-view unview id={id} viewers={:?}", viewer_rows(&g.viewers)));
            let Some(i) = g.viewers.iter().position(|v| v.id == id && !v.starting) else { return Ok(()) };
            g.viewers.remove(i)
        };
        // 結束失敗不能當成功（#596）：還活著就把紀錄放回去、回錯。清掉紀錄的話，畫面還在、按鈕卻翻回「前台顯示」，再按會多開一個
        if !self.end_viewer(v.pid, v.started_ms) {
            view_log(&format!("mux-view unview pid={} 結束後還活著，保留紀錄", v.pid));
            self.inner.lock().unwrap().viewers.push(v);
            return Err("看畫面的視窗沒有關掉，請再按一次，或直接關掉那個視窗".into());
        }
        Ok(())
    }

    /// 結束一個看畫面的 GUI：程序編號＋建立時間對得上才動（對不上＝已經不是同一個或早就沒了，不碰）。
    /// 回 true＝已經不在了；false＝結束後還活著。`unview` 與收孤兒視窗（#2464）共用這一個結束方法
    pub(super) fn end_viewer(&self, pid: u32, started_ms: u64) -> bool {
        let now_at = self.runner.started_ms(pid);
        view_log(&format!("mux-view unview pid={pid} recorded={started_ms} now={now_at:?}"));
        if now_at != Some(started_ms) {
            return true;
        }
        self.runner.kill_tree(pid);
        for _ in 0..VIEW_GONE_RETRIES {
            if self.runner.started_ms(pid) != Some(started_ms) {
                return true;
            }
            self.runner.sleep(VIEW_POLL);
        }
        false
    }

    /// 對照表的這些列沒了（服務換過、窗格不在了）：連同它們記著的看畫面 GUI 一起收（#2464），
    /// 不然視窗連著已停的服務，從此沒人管。走 `unview`（編號＋建立時間對得上才結束）；每收一個寫一行 log
    /// 對照表的列被拿掉：收它們的看畫面視窗，並清掉「重啟時視同開著」的記號（#2464）
    pub(super) fn rows_removed(&self, ids: &[String], why: &str) {
        self.reap_viewers_of(ids, why);
        let mut g = self.inner.lock().unwrap();
        for id in ids {
            g.kept_view.remove(id);
        }
    }

    pub(super) fn reap_viewers_of(&self, ids: &[String], why: &str) {
        for id in ids {
            let rec = self.inner.lock().unwrap().viewers.iter().find(|v| v.id == *id && !v.starting).cloned();
            let Some(rec) = rec else { continue };
            let r = self.unview(id);
            view_log(&format!("mux-view reap id={id} pid={} 原因：{why} 結果={r:?}", rec.pid));
        }
    }

    /// 這個看畫面視窗的父程序是不是「正在跑的 ASN」（#2464）：Some(true)＝是；Some(false)＝父程序已經不在、編號被重用
    /// （建立時間晚於視窗）、或不是 ASN；None＝查不到（程序表讀不到、父程序的建立時間或執行檔讀不到），呼叫端不能當孤兒收
    pub(super) fn viewer_owner_is_running_asn(&self, gui_pid: u32, gui_started_ms: u64) -> Option<bool> {
        let parent = self.runner.parent_of(gui_pid)?;
        if parent == 0 || !self.runner.alive(parent) {
            return Some(false);
        }
        if self.runner.started_ms(parent)? > gui_started_ms {
            return Some(false);
        }
        let exe = self.runner.exe_path(parent)?;
        Some(crate::heartbeat::image_is_asn(&exe.to_string_lossy()))
    }

    /// 這個編號現在有沒有一個還活著的看畫面的 GUI
    pub fn viewing(&self, id: &str) -> bool {
        let v = self.inner.lock().unwrap().viewers.iter().find(|v| v.id == id && !v.starting).cloned();
        v.is_some_and(|v| self.runner.started_ms(v.pid) == Some(v.started_ms))
    }

    /// 重開 ASN 後，認回還開著的看畫面 GUI（#2309）：viewers 只存記憶體，重開後是空的，
    /// 原本的 `wezterm-gui connect` 視窗卻還在。掃一次本機的 wezterm-gui，命令列對得上這個 ASN 的服務與名單上的夥伴，
    /// 就照原本的方式（編號＋建立時間）登記回去，之後 `viewing`／`unview` 照舊運作。對不上的維持現狀、寫一行 log。
    /// 回（名單上開在服務裡的夥伴數, 認回幾個）；前者是 0 表示名單還沒接回來，呼叫端可以晚點再試
    pub fn adopt_viewers(&self) -> (usize, usize) {
        if !self.use_mux {
            return (0, 0);
        }
        let config = match self.dir().and_then(|d| self.mux_handle(&d, BTreeMap::new()).map(|m| m.paths.config.clone())) {
            Ok(c) => c,
            Err(e) => {
                view_log(&format!("mux-view adopt 讀不到終端服務：{e}"));
                return (0, 0);
            }
        };
        let (known, already): (Vec<(String, String)>, Vec<String>) = {
            let g = self.inner.lock().unwrap();
            (
                g.sessions.iter().filter(|s| s.window.mux).map(|s| (s.id.clone(), s.workspace.clone())).collect(),
                g.viewers.iter().map(|v| v.id.clone()).collect(),
            )
        };
        if known.is_empty() {
            return (0, 0);
        }
        let procs: Vec<super::super::viewer_adopt::GuiProc> = self
            .runner
            .gui_procs()
            .into_iter()
            .filter_map(|(pid, cmdline)| self.runner.started_ms(pid).map(|started_ms| super::super::viewer_adopt::GuiProc { pid, started_ms, cmdline }))
            .collect();
        let plan = super::super::viewer_adopt::plan(&procs, &config, &known, &already);
        // 舊編號、連著已停服務的 ASN 看畫面視窗（#2464）：收掉。名單空時 plan 不會給孤兒；使用者自己的 wezterm 本來就不在 plan 裡
        // 暫時接不回（parked）的夥伴也是名單上的人，它們開著的看畫面視窗不是孤兒；結束前在鎖裡再核一次
        // （這個 workspace 仍不在 sessions＋parked 裡才結束），名單這時剛好接回來也不會誤收
        for o in &plan.orphans {
            let listed = {
                let g = self.inner.lock().unwrap();
                g.sessions.iter().any(|s| s.workspace == o.workspace) || g.parked.iter().any(|t| t.workspace == o.workspace)
            };
            if listed {
                view_log(&format!("mux-view adopt 不收 pid={} workspace={}：夥伴在名單上（含暫時接不回的）", o.pid, o.workspace));
                continue;
            }
            // 同機同使用者的另一個 ASN 共用同一份 mux.lua：它開的看畫面視窗在這邊的名單上對不到，但父程序是正在跑的 ASN，不能收。
            // 只有父程序已經不在（或編號被重用）、或父程序不是 ASN，才算孤兒；查不到就不收
            match self.viewer_owner_is_running_asn(o.pid, o.started_ms) {
                Some(false) => {}
                other => {
                    view_log(&format!("mux-view adopt 不收 pid={} workspace={}：父程序是正在跑的 ASN 或查不到（{other:?}）", o.pid, o.workspace));
                    continue;
                }
            }
            let gone = self.end_viewer(o.pid, o.started_ms);
            view_log(&format!("mux-view reap pid={} workspace={} 原因：名單上已經沒有這個夥伴的舊看畫面視窗 結果={}", o.pid, o.workspace, if gone { "已收" } else { "結束後還活著" }));
            if gone {
                self.inner.lock().unwrap().viewers.retain(|v| v.pid != o.pid);
            }
        }
        let mut g = self.inner.lock().unwrap();
        let mut n = 0;
        for f in &plan.found {
            if g.viewers.iter().any(|v| v.id == f.id) {
                continue;
            }
            g.viewers.push(Viewer { id: f.id.clone(), pid: f.pid, started_ms: f.started_ms, starting: false });
            view_log(&format!("mux-view adopt id={} pid={} 認回還開著的畫面", f.id, f.pid));
            n += 1;
        }
        // 沒有 wezterm-gui 在跑是常態（夥伴都在背景），不寫；有掃到卻沒收的才留一行
        for s in &plan.skipped {
            view_log(&format!("mux-view adopt 沒收：{s}"));
        }
        (known.len(), n)
    }
}
