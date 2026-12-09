//! TermService：共用終端服務的快照、重啟、巡檢、結束與當掉的記錄。
use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    /// 共用 mux 的現況，給掛掉監看用（`mux_watch`）：mux 現在活不活（程序編號＋建立時間）、裡面有哪些夥伴（名字）、
    /// ASN 自己停 mux 的記號。沒開 mux 模式、或找不到 WezTerm 就回 None（不監看）
    /// 用了終端服務、這一輪卻看不到它的狀態（mux_snapshot 回 None）時的原因；沒用終端服務回 None（監看不用報）
    pub fn mux_blind_reason(&self) -> Option<String> {
        if !self.use_mux {
            return None;
        }
        let dir = match self.dir() {
            Ok(d) => d,
            Err(e) => return Some(format!("找不到終端服務的程式（{e}）")),
        };
        Some(match self.mux_handle(&dir, BTreeMap::new()) {
            Ok(_) => "讀不到終端服務的狀態".to_string(),
            Err(e) => e,
        })
    }

    pub fn mux_snapshot(&self) -> Option<super::mux_watch::Observed> {
        self.mux_snapshot_at(Instant::now())
    }

    /// 工作管理員的「重啟終端服務」：抓名單 → 停 → 起新的 → 名單交給 `resume`。流程與失敗處理見 `mux_restart::run_steps`。
    /// 呼叫端要放在背景執行緒（停與起各要等幾秒）
    /// `down`：起新的失敗、有夥伴斷線時呼叫（呼叫端排通知給本人）
    /// `confirmed`：本人已確認「終端服務沒有回應也要重啟」（第一次呼叫給 false；回 `NeedConfirm` 後畫面問過本人，再帶 true 呼叫）
    pub fn restart_mux(&self, confirmed: bool, resume: impl FnOnce(Vec<super::mux_watch::Member>), down: impl FnOnce(&[String])) -> Result<(), super::mux_restart::RestartError> {
        self.restart_mux_with(confirmed, |m| m.ensure().map(|_| ()), resume, down)
    }

    /// 同 [`Self::restart_mux`]，「起新的」由外面給（測試用：數它被叫了幾次）
    pub(super) fn restart_mux_with(&self, confirmed: bool, ensure: impl FnOnce(&super::mux::Mux<'_>) -> Result<(), String>, resume: impl FnOnce(Vec<super::mux_watch::Member>), down: impl FnOnce(&[String])) -> Result<(), super::mux_restart::RestartError> {
        use super::mux_restart::{run_steps, RestartError, STASH, STOP_NOT_RUNNING};
        let m = self.restart_mux_handle()?;
        let note = |l: &str| {
            elog!("{l}");
            super::mux::note(&m.paths.dir, l);
        };
        // 從抓名單到起好新服務，一直持著「開窗格」的鎖：中間不會有新窗格開進來而不在名單上。
        // 起好、要交給接回之前放掉（接回要開窗格，要拿同一把鎖）。拿不到鎖（有人正在開窗格卡住）就回錯、什麼都不動
        let guard = std::cell::RefCell::new(Some(m.open_lock().map_err(|e| RestartError::Failed(format!("有視窗正在開啟，拿不到開窗格的鎖：{e}")))?));
        let members = || self.mux_snapshot().map(|o| o.partners);
        // 核對：服務還在時，它裡面夥伴窗格（asn-N）的數量不能比 ASN 記錄的多。多出來的是 ASN 沒記錄的視窗，
        // 重啟會一起關掉又接不回，寧可不重啟（使用者先關掉它們）。數不出來（沒送出、逾時、清單看不懂）＝無法核對，
        // 不確定就不結束服務：中止重啟、寫 log，請使用者稍後再試
        let verify = || {
            let live = m.live_pid();
            if live.is_none() {
                return Ok(());
            }
            match m.pane_count() {
                Ok(panes) => {
                    let managed = self.managed_mux_panes(live);
                    if panes > managed { Err(RestartError::Unmanaged(panes - managed)) } else { Ok(()) }
                }
                // 數不出來＝無法確認沒有 ASN 沒記錄的視窗，分三種：
                // 1. 排隊沒送出、被暫停略過（指令根本沒問到）＝忙碌，請稍後再試；就算本人確認過也一樣，沒有依據
                // 2. 真的逾時、或連不上（服務沒有回應，卡住的服務最需要重啟）＝要本人確認一次；確認後照 ASN 的記錄重啟
                // 3. 執行檔起不來、清單看不懂＝一般失敗，不重啟
                Err(e) => {
                    let not_sent = super::cli_gate::not_sent(&e) && !e.starts_with(super::wezterm::CANNOT_RUN);
                    let no_reply = e.contains(crate::err_code::CMD_TIMED_OUT) || e == super::mux::NOT_RUNNING;
                    if not_sent {
                        note("工作管理員重啟終端服務：核對時終端服務忙碌（指令沒送出），不重啟");
                        Err(RestartError::Busy(e))
                    } else if no_reply && confirmed {
                        note(&format!("工作管理員重啟終端服務：核對時終端服務沒有回應（{e}），本人已確認，照 ASN 的記錄重啟"));
                        Ok(())
                    } else if no_reply {
                        note("工作管理員重啟終端服務：核對時終端服務沒有回應，等本人確認");
                        Err(RestartError::NeedConfirm(e))
                    } else {
                        note("工作管理員重啟終端服務：數不出服務裡的視窗數，無法核對，不重啟");
                        Err(RestartError::Failed(e))
                    }
                }
            }
        };
        // 「沒有服務在跑」＝已經停了（例如上次起新的失敗）：繼續起新的並接回
        let stop = || {
            let r = match m.stop() {
                Err(e) if e == STOP_NOT_RUNNING => Ok(()),
                other => other,
            };
            // 舊服務停掉了：連到它的看畫面視窗沒有用了，一起收（#2464）；停失敗時服務還在，不動
            if r.is_ok() {
                // 接回重開畫面看的是名單的 hidden，而 hidden 來自「看畫面開著沒」（roster::hidden_of_named）：
                // 先記下原本開著畫面的舊編號，列被拿掉前一直回報「開著」，名單更新才不會把它們記成背景
                // 注意：viewing 自己會拿 inner 的鎖，所以先把清單取出、放掉鎖，再逐個問（鎖不能重入）
                let all: Vec<String> = self.inner.lock().unwrap().viewers.iter().filter(|v| !v.starting).map(|v| v.id.clone()).collect();
                let ids: Vec<String> = all.iter().filter(|id| self.viewing(id)).cloned().collect();
                self.inner.lock().unwrap().kept_view.extend(ids);
                self.reap_viewers_of(&all, "重啟終端服務，舊服務已停");
            }
            r
        };
        let resume = |list: Vec<super::mux_watch::Member>| {
            drop(guard.borrow_mut().take());
            resume(list)
        };
        let r = run_steps(true, &STASH, members, verify, stop, || ensure(&m), resume, down, &note);
        // 起不來（代理斷線）＝記下，工作管理員據此列「沒有在運行」的佔位；成功就清掉。其他失敗（沒動服務）不改
        match &r {
            Ok(()) => super::mux_restart::set_last_failed(false),
            Err(RestartError::Down(_)) => super::mux_restart::set_last_failed(true),
            Err(_) => {}
        }
        drop(guard.borrow_mut().take());
        r
    }

    /// 重啟用的終端服務控制：沒開終端服務模式是 NoMux；用了卻找不到程式／拿不到控制是失敗（原文寫 log），不是「這台沒有終端服務」。
    /// 起新服務的環境和平常開窗時 ensure 用的一樣（[`mux_base_env`]），不用空的
    pub(super) fn restart_mux_handle(&self) -> Result<super::mux::Mux<'_>, super::mux_restart::RestartError> {
        use super::mux_restart::RestartError;
        if !self.use_mux {
            return Err(RestartError::NoMux);
        }
        let dir = self.dir().map_err(|e| RestartError::Failed(format!("找不到終端服務的程式（{e}）")))?;
        self.mux_handle(&dir, mux_base_env()).map_err(RestartError::Failed)
    }

    /// 屬於這個（活著的）服務、ASN 有記錄的窗格數：對照表裡開在 mux 的列（夥伴、pi、終端面板都算，不分有沒有包裝殼）
    pub(super) fn managed_mux_panes(&self, live: Option<(u32, u64)>) -> usize {
        let g = self.inner.lock().unwrap();
        g.sessions.iter().filter(|s| s.window.mux).filter(|s| live.map_or(true, |(p, b)| s.window.gui_pid == p && s.window.started_ms == Some(b))).count()
    }

    /// 同 [`Self::mux_snapshot`]，現在時刻由外面給（測試用）。其餘每輪照做，只有核對窗格清單受 [`SWEEP_MISSING_EVERY`] 限制
    pub(super) fn mux_snapshot_at(&self, now: Instant) -> Option<super::mux_watch::Observed> {
        if !self.use_mux {
            return None;
        }
        // 心跳最先讀（#1897 ③）：早於下面會在服務卡死時各等逾時的 cli 呼叫。只讀不判，結果只放進 Observed.hb
        let (hb, hb_at) = self.read_heartbeat(now);
        let dir = self.dir().ok()?;
        // 夥伴自己 /exit 之後窗格因為 Hold 留著：先收掉，才不會被當成還在（服務不收、中斷時又被接回）。
        // 有當掉類的夥伴就不收空服務：要直接接回到現有的服務（#2578 S0）
        if self.sweep_exited(&dir) > 0 && !self.has_crashed() {
            self.collect_empty_mux(&dir, "夥伴自己結束了");
        }
        let m = self.mux_handle(&dir, BTreeMap::new()).ok()?;
        let live = m.live_pid();
        // 還沒認到代號的夥伴列有幾列：要在下面 `sweep_missing` 拿掉舊服務的列之前數（服務換掉的事故才算得到），
        // 只給事故紀錄補一句數量（#2479）
        let keyless = self.keyless_rows();
        // 窗格被 ASN 以外收掉、或服務換成新的 mux：對照表裡對不上的列收掉，免得同名夥伴對到兩筆（#923）
        let due =self.inner.lock().unwrap().last_sweep.is_none_or(|at| now.saturating_duration_since(at) >= SWEEP_MISSING_EVERY);
        self.sweep_missing(&dir, live, due);
        if due && live.is_some() {
            self.inner.lock().unwrap().last_sweep = Some(now);
        }
        // 兩份名單在同一把鎖裡取：列在背景重試時從 parked 搬進 sessions，不會剛好兩邊都漏掉
        let (partners, parked) = {
            let g = self.inner.lock().unwrap();
            // 現行的 mux 還活著時只算屬於它的夥伴（換掉的舊 mux 留下的列不算）；認人看列上的代號，同一位只留一筆，還沒認到代號的列不算
            let in_table = super::mux_watch::first_of_each(g.sessions.iter().filter_map(|s| {
                live_partner_label(live, s.window.mux, &s.kind, (s.window.gui_pid, s.window.started_ms), &s.id, &s.title)?;
                row_member(s.partner_id.as_ref(), &s.id, &s.title)
            }));
            // 暫時接不回的列（#2578 P1a-1）：條件同上，另外帶給監看，不併進上面那份
            let waiting = super::mux_watch::first_of_each(g.parked.iter().filter_map(|t| {
                live_partner_label(live, t.mux, &t.kind, (t.pid, t.started_ms), &t.id, &t.title)?;
                row_member(t.partner_id.as_ref(), &t.id, &t.title)
            }));
            (in_table, waiting)
        };
        // 名單收完再問一次服務：開頭讀完到這裡之間要下 cli（可能卡很久），服務可能在中間沒了、別的操作核對時
        // 已經把列拿掉。這時當成這一輪看不到服務，監看才不會用空名單蓋掉記住的那份（#2578）
        let live = live.filter(|_| {
            let same = m.live_pid() == live;
            if !same {
                elog!("終端：監看這一輪的中途終端服務沒了，不拿這一輪的名單蓋掉上一份");
            }
            same
        });
        Some(super::mux_watch::Observed { live, partners, parked, keyless, stopped: super::mux::stopped_mark(&m.paths.dir), record: m.recorded(), hb, hb_at })
    }

    /// 對照表裡開在 mux 的夥伴列（含暫時接不回的）中，認不出是哪位（`row_member` 回 None：還沒有代號或標題沒名字）的有幾列。
    /// 這些列不在監看名單內，服務中斷時不會被接回；只拿來在事故紀錄補數量，不放代號與名字（#2479）
    fn keyless_rows(&self) -> usize {
        let g = self.inner.lock().unwrap();
        let live_rows = g.sessions.iter().filter(|s| s.window.mux && !s.kind.is_empty()).filter(|s| row_member(s.partner_id.as_ref(), &s.id, &s.title).is_none()).count();
        let parked_rows = g.parked.iter().filter(|t| t.mux && !t.kind.is_empty()).filter(|t| row_member(t.partner_id.as_ref(), &t.id, &t.title).is_none()).count();
        live_rows + parked_rows
    }

    /// 卡死處置（#1897 ④）：心跳停了、程序還在時，確認後結束記錄的那個終端服務並清檔。九步與取消條件見 `mux::stuck`
    pub fn dispose_stuck_mux(&self, expected: (u32, u64), seq: u64) -> super::mux::Disposal {
        let dir = match self.dir() {
            Ok(d) => d,
            Err(e) => return super::mux::Disposal::Cancelled(format!("找不到終端服務的程式（{e}）")),
        };
        let m = match self.mux_handle(&dir, BTreeMap::new()) {
            Ok(m) => m,
            Err(e) => return super::mux::Disposal::Cancelled(e),
        };
        let hb = super::mux::heartbeat_path(&m.paths.dir);
        m.dispose_stuck(expected, seq, &|| super::mux_heartbeat::peek_file(&hb))
    }

    /// 讀終端服務心跳檔，轉成 [`Hb`](super::mux_heartbeat::Hb)。單調時鐘取自 `now`（相對第一次呼叫），牆上時鐘取系統時間；
    /// 要寫進 mux.log 的行這裡寫。找不到使用者資料夾或沒有 pid 檔記錄＝沒有心跳
    pub(super) fn read_heartbeat(&self, now: Instant) -> (super::mux_heartbeat::Hb, Option<((u32, u64), u64)>) {
        use super::mux_heartbeat::{read_file, Hb};
        static ANCHOR: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
        let Some(base) = self.mux_base.as_ref() else { return (Hb::NotSupported, None) };
        let Ok(paths) = super::mux::paths(base) else { return (Hb::NotSupported, None) };
        let record = super::mux::recorded_at(&paths);
        let read = if record.is_some() { read_file(&super::mux::heartbeat_path(&paths.dir)) } else { super::mux_heartbeat::FileRead::Missing };
        let mono = now.saturating_duration_since(*ANCHOR.get_or_init(|| now)).as_millis() as u64;
        let wall = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let (hb, logs, at) = {
            let mut g = self.inner.lock().unwrap();
            let (hb, logs) = g.hb.observe(record, read, mono, wall);
            (hb, logs, if matches!(hb, Hb::Stale { .. }) { g.hb.stale_at() } else { None })
        };
        for l in logs {
            elog!("{l}");
            super::mux::note(&paths.dir, &l);
        }
        (hb, at)
    }

    /// 已經結束的夥伴窗格（看得到帶暗號的結束標記）：收掉窗格、從對照表拿掉。回收掉幾個。
    /// 只看現行 mux 裡、有暗號的夥伴；讀不到畫面當作還活著，不收。
    /// 重開認領在 [`RECENT_PROBE`] 內剛讀過、確認還活著的窗格這一輪跳過（#897：啟動時不要連讀兩次）；過期的記錄順手丟掉
    pub(super) fn sweep_exited(&self, dir: &WezTermDir) -> usize {
        let rows: Vec<(String, u64, PathBuf, String, Option<super::mux_watch::Member>)> = {
            let mut g = self.inner.lock().unwrap();
            g.probed.retain(|_, at| at.elapsed() < RECENT_PROBE);
            let g = &*g;
            g.sessions
                .iter()
                .filter(|s| s.window.mux && !s.kind.is_empty())
                .filter(|s| !g.probed.contains_key(&s.id))
                .filter_map(|s| s.exit_nonce.clone().map(|n| (s.id.clone(), s.pane_id, s.window.sock.clone(), n, row_member(s.partner_id.as_ref(), &s.id, &s.title))))
                .collect()
        };
        if rows.is_empty() {
            return 0;
        }
        let w = self.wez(dir);
        let dead: Vec<(String, u64, PathBuf, Option<super::mux_watch::Member>, i32)> = rows.iter().filter_map(|(id, pane, sock, nonce, who)| super::cli_gate::source(super::cli_gate::Source::MuxWatch, || super::cli_gate::routine(|| w.pane_exit(sock, *pane, Some(nonce)))).map(|code| (id.clone(), *pane, sock.clone(), who.clone(), code))).collect();
        for (id, pane, sock, who, code) in &dead {
            let _ = w.kill_pane(sock, *pane);
            elog!("終端：夥伴自己結束了，收掉它的窗格（編號 {id}）");
            // 上面那一行是對照表移除的紀錄；結束碼與判成哪一種另寫一行（#2578 S0）
            elog!("{}", super::mux_watch::partner_exit_line(id, *code, false));
            // 還沒認到代號的列：下面不會記進結束名單（不接回、不退信），這件事要留一行（#2479）
            if who.is_none() {
                view_log(&super::mux_watch::keyless_end_line(id, *code));
            }
        }
        if !dead.is_empty() {
            {
                let mut g = self.inner.lock().unwrap();
                g.sessions.retain(|s| !dead.iter().any(|(id, ..)| *id == s.id));
                for (_, _, _, who, code) in &dead {
                    if let Some(who) = who {
                        g.note_partner_end(who.clone(), *code);
                    }
                }
            }
            let _ = self.persist();
        }
        dead.len()
    }

    /// 對照表裡已經對不上服務的夥伴列（#923），回收掉幾筆。只在現行 mux 活著（live 有值）時才收：
    /// - 屬於舊 mux 的列（pid＋建立時間跟現行 mux 對不上）：服務換過了，窗格已經跟著舊的沒了，直接收；
    /// - 屬於現行 mux、但服務的窗格清單裡沒有它：**連續兩輪**都沒有才收（剛開的窗格一輪可能還沒出現、清單可能剛好讀到一半）。
    /// 服務沒在跑（還沒接回）、讀清單失敗都不收；不關任何窗格，只拿掉對照表的列。收掉的不算「自己結束」（不進 exited）。
    ///
    /// `due`＝false（離上次讀清單還不到 [`SWEEP_MISSING_EVERY`]）：不下 cli，舊 mux 的列照收，「缺一輪」的記錄原封不動，
    /// 所以「連續兩輪」是以真的讀清單的次數算
    pub(super) fn sweep_missing(&self, dir: &WezTermDir, live: Option<(u32, u64)>, due: bool) -> usize {
        self.inner.lock().unwrap().last_live = live;
        let Some((lp, lb)) = live else {
            self.inner.lock().unwrap().missing_once.clear();
            return 0;
        };
        let rows: Vec<(String, u64, PathBuf, bool)> = {
            let g = self.inner.lock().unwrap();
            g.sessions.iter().filter(|s| s.window.mux && !s.kind.is_empty()).map(|s| (s.id.clone(), s.pane_id, s.window.sock.clone(), s.window.gui_pid == lp && s.window.started_ms == Some(lb))).collect()
        };
        let w = self.wez(dir);
        let mut lists: BTreeMap<PathBuf, Option<std::collections::BTreeSet<u64>>> = BTreeMap::new();
        let mut gone: Vec<String> = Vec::new();
        let mut missing_now = std::collections::BTreeSet::new();
        let prev = self.inner.lock().unwrap().missing_once.clone();
        for (id, pane, sock, current) in rows {
            if !current {
                gone.push(id);
                continue;
            }
            if !due {
                // 這輪不讀清單：這筆的狀態維持上一輪
                if prev.contains(&id) {
                    missing_now.insert(id);
                }
                continue;
            }
            let panes = lists.entry(sock.clone()).or_insert_with(|| w.list(&sock).ok().map(|v| v.into_iter().map(|p| p.pane_id).collect()));
            let Some(panes) = panes else { continue };
            if !panes.contains(&pane) {
                if prev.contains(&id) {
                    gone.push(id);
                } else {
                    missing_now.insert(id);
                }
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            g.missing_once = missing_now;
            if !gone.is_empty() {
                g.sessions.retain(|s| !gone.contains(&s.id));
            }
        }
        if !gone.is_empty() {
            for id in &gone {
                elog!("終端：服務裡已經沒有這個窗格，拿掉對照表的列（編號 {id}）");
            }
            let _ = self.persist();
            self.rows_removed(&gone, "對照表的列被拿掉（服務換過或窗格已不在）");
        }
        gone.len()
    }

    /// 這一位（照代號，見 `view_key`：列上記的代號或看畫面那份記錄）的 Claude 夥伴列裡，還對得上服務的那幾筆（#923）。
    /// 用上一輪 mux_snapshot 的結果，不另外下 cli：
    /// 屬於舊 mux 的（跟上一輪看到的現行 mux 對不上）不算；上一輪服務的窗格清單裡就沒有窗格的不算。
    /// 剛開、還沒經過一輪的窗格照常算；上一輪沒看到 mux（服務沒起來、沒開 mux 模式）就不濾；不是 mux 的視窗照舊算。
    /// 同名的別位不會混進來；沒有這一位的列（或列上沒記代號）＝空
    pub(super) fn current_partner_rows(&self, id: &PartnerId) -> Vec<String> {
        let Some(wanted) = self.view_key(Some(id)) else { return Vec::new() };
        let g = self.inner.lock().unwrap();
        g.sessions
            .iter()
            .filter(|s| s.kind == super::win_term::KIND_CLAUDE && wanted.current(s))
            .filter(|s| {
                if !s.window.mux {
                    return true;
                }
                if g.missing_once.contains(&s.id) {
                    return false;
                }
                g.last_live.map_or(true, |(lp, lb)| s.window.gui_pid == lp && s.window.started_ms == Some(lb))
            })
            .map(|s| s.id.clone())
            .collect()
    }

    /// 拿走確定自己結束的夥伴（給監看寫進狀態檔，收發室讀）
    pub fn take_exited(&self) -> Vec<super::mux_watch::Member> {
        std::mem::take(&mut self.inner.lock().unwrap().exited)
    }

    /// 拿走當掉的夥伴（誰, 結束碼）給監看（#2578 S0）。同一位只留一筆；對照表裡還有同一位、屬於現行服務的活列（已經又開起來了）就丟掉。
    /// 要比對照表而不是監看手上的快照：快照可能比較舊
    pub fn take_crashed(&self) -> Vec<(super::mux_watch::Member, i32)> {
        let mut g = self.inner.lock().unwrap();
        let all = std::mem::take(&mut g.crashed);
        let alive = |id: &PartnerId| {
            g.sessions.iter().any(|s| {
                s.window.mux
                    && !s.kind.is_empty()
                    && !g.missing_once.contains(&s.id)
                    && g.last_live.is_some_and(|(p, b)| s.window.gui_pid == p && s.window.started_ms == Some(b))
                    && s.partner_id.as_ref() == Some(id)
            })
        };
        let mut seen = std::collections::HashSet::new();
        let out: Vec<(super::mux_watch::Member, i32)> = all.into_iter().filter(|(m, _)| seen.insert(m.id.clone()) && !alive(&m.id)).collect();
        out
    }

    /// 有沒有還沒被監看拿走的當掉夥伴（只讀不取走，#2578 S0）
    pub fn has_crashed(&self) -> bool {
        !self.inner.lock().unwrap().crashed.is_empty()
    }

    /// 對照表裡的夥伴視窗（claude）列：有對話編號、有名字的才算。只讀，給工作管理員找「卡在接回中」的視窗
    pub fn partner_refs(&self) -> Vec<super::stuck_resume::PartnerRef> {
        let g = self.inner.lock().unwrap();
        g.sessions
            .iter()
            .filter(|s| s.kind == super::win_term::KIND_CLAUDE)
            .filter_map(|s| {
                let sid = s.session_id.clone().filter(|x| !x.is_empty())?;
                let name = partner_label(&s.id, &s.title)?.to_string();
                Some(super::stuck_resume::PartnerRef { id: s.id.clone(), name, session_id: sid, mux: s.window.mux, gui_pid: s.window.gui_pid, started_ms: s.window.started_ms, cwd: s.cwd.clone() })
            })
            .collect()
    }

    /// 對照表裡所有的夥伴視窗（claude）列，有名字就算（對話編號可以是空的：新開的對話沒有）。只讀，找「等你按確認」的視窗用
    pub fn partner_rows(&self) -> Vec<super::stuck_resume::PartnerRef> {
        let g = self.inner.lock().unwrap();
        g.sessions
            .iter()
            .filter(|s| s.kind == super::win_term::KIND_CLAUDE)
            .filter_map(|s| {
                let name = partner_label(&s.id, &s.title)?.to_string();
                let sid = s.session_id.clone().unwrap_or_default();
                Some(super::stuck_resume::PartnerRef { id: s.id.clone(), name, session_id: sid, mux: s.window.mux, gui_pid: s.window.gui_pid, started_ms: s.window.started_ms, cwd: s.cwd.clone() })
            })
            .collect()
    }

    /// 記著這個對話編號的夥伴視窗列；沒有、或同一個編號對到兩列以上（不猜）＝None。只讀
    pub fn partner_by_session(&self, sid: &str) -> Option<super::stuck_resume::PartnerRef> {
        let mut hits = self.partner_refs().into_iter().filter(|p| p.session_id == sid);
        let first = hits.next()?;
        hits.next().is_none().then_some(first)
    }

    /// 對照表裡有沒有帶這段對話編號的列（#3065）：暫時接不回的和已接上的一起看，同一把鎖裡看
    /// （列在背景重試時從前者搬到後者，不會剛好兩邊都漏掉）。只讀
    pub fn has_session_row(&self, sid: &str) -> bool {
        let g = self.inner.lock().unwrap();
        g.parked.iter().any(|t| t.session_id.as_deref() == Some(sid)) || g.sessions.iter().any(|s| s.session_id.as_deref() == Some(sid))
    }

    /// 夥伴清單的「前台／背景」在 mux 視窗上的查詢：前台＝看畫面的 GUI 開著
    pub fn console_query_mux(&self, id: &str) -> serde_json::Value {
        // visible_for_resume：給名單的 hidden 用（接回時決定要不要重開畫面）；重啟收掉的舊視窗在列被拿掉前仍算開著（#2464）
        let kept = self.inner.lock().unwrap().kept_view.contains(id);
        serde_json::json!({ "ok": true, "can_toggle": true, "visible": self.viewing(id), "visible_for_resume": self.viewing(id) || kept })
    }
}
