use super::*;
use crate::bridge::compact::{self, Act, Input, Progress, Tracker, Win};
use crate::key_tables::SessionIdTable;

/// 巡檢間隔（毫秒）。按「交接」鈕的請求不等這個間隔
pub(crate) const TICK_MS: u64 = 30_000;

/// 通知信裡壓縮次數的上限：後台只收 1～100（Edge 的 COUNT_MAX、資料庫函式的 p_count 都是 100），送更大的數字整封信會被退回
pub(crate) const NOTICE_COUNT_MAX: u32 = 100;

/// 寫存檔的函式（檔案路徑、內容）。正式程式用 `compact::write_body`；測試可以換掉，看寫檔那一刻有沒有持著 compact 鎖、在哪個執行緒
pub(crate) type LedgerWriter = Arc<dyn Fn(&std::path::Path, &str) -> Result<(), String> + Send + Sync>;

/// 鎖內取好、放鎖後才寫的一次存檔（見 `CompactState::prepare_flush`）
/// 欄位與 `write_flush` 開到測試看得到（`pub(super)`），好直接餵「新的一版先到、舊的一版後到」驗證排隊與略過舊版的規則
pub(super) struct Flush {
    pub(super) file: PathBuf,
    pub(super) snap: compact::Snapshot,
    /// 寫檔排隊用：同一時間只有一個人在寫（暫存檔不會互相踩），裡面是已經寫進檔案的最新一版；
    /// 輪到時發現自己這一版比已寫的舊，就不寫了（寫了會把新的蓋掉）
    pub(super) io: Arc<Mutex<u64>>,
    pub(super) writer: Option<LedgerWriter>,
}

#[derive(Default)]
pub(crate) struct CompactState {
    tracker: Tracker,
    progress: SessionIdTable<Progress>,
    last_ms: u64,
    /// sid → 這個視窗被當成「用自訂設定資料夾」的來源代碼（#2409，只給 log 用，不影響判斷）
    custom_why: SessionIdTable<String>,
    /// sid → 這一輪判成讀不到額度的原因代碼（#2409，只給 log 用）
    reasons: SessionIdTable<String>,
    /// 「叫過哪一輪」的存檔位置（#2705，機器資料夾裡的 `compact-handoff.json`）；沒接上＝只記在記憶體（測試）
    store: Option<PathBuf>,
    /// 存不下來的那句話已經記過了：同一個毛病不用每輪都記
    save_warned: bool,
    /// 寫檔排隊鎖與已寫到哪一版（見 `Flush::io`）。換了一份紀錄（`set_compact_store_with`）就重新開始
    io: Arc<Mutex<u64>>,
    /// 換掉寫檔的函式（測試用）；沒換就是 `compact::write_body`
    writer: Option<LedgerWriter>,
    /// sid → （叫夥伴交接時它已壓縮幾次，作罷旗標）：只有本機發起的交接在等前任寫交接的期間才有（`run_handover` 登記、做完拿掉）。
    /// 巡檢看到這個視窗的壓縮次數比那個數字多，就把旗標立起來，等待迴圈（`wait_for_handoff`）看到而且交接檔還沒出現就作罷
    waiting: SessionIdTable<(u32, Arc<AtomicBool>)>,
    /// sid → 按了「交接」、還在等答覆的人（巡檢交給 `run_handover`，搶到或沒搶到位子時答）
    replies: SessionIdTable<Vec<compact::ManualReply>>,
}

impl CompactState {
    /// 等前任寫交接的視窗又被壓縮了（壓縮次數比叫它的時候多）：把它的作罷旗標立起來。次數一樣或沒有登記的視窗不動
    fn flag_recompressed(&self, wins: &[Win]) {
        for w in wins {
            if let Some((called_at, flag)) = self.waiting.get(&w.sid) {
                if w.count > *called_at {
                    flag.store(true, Ordering::SeqCst);
                }
            }
        }
    }

    /// 紀錄有改過就在**鎖內**取好要存的內容（沒改過、沒接存檔位置回 None）。寫檔一定要放鎖之後再做（`PartnerOps::write_flush`／`flush_ledger`）：
    /// Windows 上防毒軟體鎖著檔時，寫檔會卡好幾百毫秒、還重試好幾次，持著鎖做會擋住巡檢，在 async 函式裡做還會卡住 tokio 的工作執行緒
    fn prepare_flush(&mut self, log: &BridgeLog) -> Option<Flush> {
        let file = self.store.clone()?;
        match self.tracker.ledger_snapshot() {
            Ok(None) => None,
            Ok(Some(snap)) => Some(Flush { file, snap, io: self.io.clone(), writer: self.writer.clone() }),
            Err(e) => {
                self.warn_save(log, &e);
                None
            }
        }
    }

    /// 存不下來只記 log、不擋交接（紀錄留在記憶體，下一輪再存；只有重開 ASN 才會少了這幾筆）。同一個毛病只記一次，存成功了才重新計
    fn warn_save(&mut self, log: &BridgeLog, e: &str) {
        if !self.save_warned {
            self.save_warned = true;
            log.line(&format!("compact: 存不下「自動交接叫過哪一輪」的紀錄，重開 ASN 前先記在記憶體：{}", clean(e, 120)));
        }
    }
}

/// 本機發起用的環境：除了「允許其他設備」這一關回 true（本機自己不算別台設備），其餘全部轉給原本的環境；
/// 階段回報是給後台那筆待辦用的，本機發起沒有待辦，不回報
struct LocalEnv(Arc<dyn OpsEnv>);

impl OpsEnv for LocalEnv {
    fn os(&self) -> &dyn Os {
        self.0.os()
    }
    fn allow_remote(&self) -> bool {
        true
    }
    fn launch(&self, plan: &Plan) -> Result<(), String> {
        self.0.launch(plan)
    }
    fn launched_native(&self) -> Option<&'static str> {
        self.0.launched_native()
    }
    fn launch_parked(&self) -> bool {
        self.0.launch_parked()
    }
    fn parked_spawn_dropped(&self, session: &str) -> bool {
        self.0.parked_spawn_dropped(session)
    }
    fn relaunch_blocked(&self) -> Option<String> {
        self.0.relaunch_blocked()
    }
    fn allow_folder_hint(&self) -> &'static str {
        self.0.allow_folder_hint()
    }
    fn auto_handoff(&self) -> bool {
        self.0.auto_handoff()
    }
    fn now_ms(&self) -> u64 {
        self.0.now_ms()
    }
    fn timing(&self) -> Timing {
        self.0.timing()
    }
    fn mod_wait_ms(&self) -> u64 {
        self.0.mod_wait_ms()
    }
    fn mod_probe_ms(&self) -> u64 {
        self.0.mod_probe_ms()
    }
    fn claim_opening(&self, session: &str, who: &PartnerId) -> bool {
        self.0.claim_opening(session, who)
    }
    fn release_opening(&self, session: &str, who: &PartnerId) {
        self.0.release_opening(session, who)
    }
    fn launch_config(&self) -> Result<LaunchConfig, String> {
        self.0.launch_config()
    }
    fn known_names(&self) -> Option<crate::bridge::known::Known> {
        self.0.known_names()
    }
    fn claude_remote_control(&self) -> crate::launch::remote_control::Reopen {
        self.0.claude_remote_control()
    }
    fn tell(&self, to: &str, text: &str) -> Result<(), String> {
        self.0.tell(to, text)
    }
    fn progress(&self, _op_id: &str, _detail: &str) -> Result<(), String> { Ok(()) }
    // `handover_record` 不轉（用預設 None）：本機發起沒有待辦，重啟後沒有要回報的
    fn handover_next_dir(&self) -> Option<PathBuf> {
        self.0.handover_next_dir()
    }
    fn handoff_wait_ms(&self) -> u64 {
        self.0.handoff_wait_ms()
    }
    fn handoff_poll_ms(&self) -> u64 {
        self.0.handoff_poll_ms()
    }
    fn pi_home(&self) -> PathBuf {
        self.0.pi_home()
    }
    fn pi_wait_ms(&self) -> u64 {
        self.0.pi_wait_ms()
    }
    fn pi_sleep(&self, ms: u64) {
        self.0.pi_sleep(ms)
    }
    fn pi_agent_dir(&self) -> PathBuf {
        self.0.pi_agent_dir()
    }
    fn launch_pi_session(&self, config: &LaunchConfig, name: &str, cwd: &str, session_file: &str) -> Result<u32, String> {
        self.0.launch_pi_session(config, name, cwd, session_file)
    }
    fn launch_pi_fresh(&self, config: &LaunchConfig, name: &crate::partner::id::DisplayName, cwd: &str, session_id: &str, first_words: &str) -> Result<u32, String> {
        self.0.launch_pi_fresh(config, name, cwd, session_id, first_words)
    }
    fn pi_can_join(&self) -> Result<(), String> {
        self.0.pi_can_join()
    }
    fn session_partners(&self, session: &str) -> Vec<crate::launch::stuck_resume::PartnerRef> {
        self.0.session_partners(session)
    }
    fn screen_code(&self, partner: &PartnerId) -> Option<&'static str> {
        self.0.screen_code(partner)
    }
    fn handoff_wait_notice(&self, shown: &DisplayName, agents: Option<usize>, minutes: u64) -> Result<String, String> {
        self.0.handoff_wait_notice(shown, agents, minutes)
    }
    fn mono_ms(&self) -> u64 {
        self.0.mono_ms()
    }
    fn headless_viewable(&self) -> Option<bool> {
        self.0.headless_viewable()
    }
    fn relabel_pi_terminal(&self, old: &str, new: &str) {
        self.0.relabel_pi_terminal(old, new)
    }
    fn relabel_terminal(&self, old: &str, new: &str) {
        self.0.relabel_terminal(old, new)
    }
    fn codex_manage(&self) -> bool {
        self.0.codex_manage()
    }
    fn codex_desk(&self) -> &dyn crate::launch::codex_open::desk::Desk {
        self.0.codex_desk()
    }
}

fn window_environ(pid: u32) -> Option<Vec<u8>> {
    #[cfg(target_os = "linux")]
    {
        std::fs::read(format!("/proc/{pid}/environ")).ok()
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        None
    }
}

impl PartnerOps {
    /// 本機發起專用的副本（見檔頭）：只有程式內部的壓縮巡檢與工作管理員的「交接」鈕會用，後台佇列碰不到
    pub(crate) fn local_twin(&self) -> Arc<PartnerOps> {
        let mut twin = PartnerOps::new(self.relay.clone(), self.log.clone(), self.handoff_dir.clone(), Arc::new(LocalEnv(self.env.clone())), self.dirs.clone(), self.protect.clone());
        // 換班登記的「新對話屬於哪一位」要交到原本那份，收發橋只從那裡取（#2898）
        let own = Arc::get_mut(&mut twin).expect("剛建好的副本只有這一份參考");
        own.inherits = self.inherits.clone();
        // 「換班等前任」的清單也交到原本那份：等交接期間遠端按「關閉」照換班的規則放行（#2990；操作位由 `run_handover` 在原本那份佔）
        own.handing = self.handing.clone();
        own.acp = Mutex::new(self.acp_admin());
        if let Some(directory) = self.directory.lock().unwrap().clone() {
            twin.set_directory(directory);
        }
        twin
    }

    /// 本機發起的交接只知道對話編號：照夥伴目錄認出是哪一位（先看這段對話那扇視窗的程序，認不到再看對話編號）。
    /// 沒接目錄、認不出來回 None，交接就照「沒帶代號」失敗，不拿名字找人
    pub(crate) fn partner_of_session(&self, sid: &str) -> Option<PartnerId> {
        let directory = self.directory.lock().unwrap().clone()?;
        let os = self.env.os();
        self.session_pid(sid)
            .and_then(|pid| os.started_ms(pid).and_then(|at| directory.by_process(ProcRef(pid, at))))
            .or_else(|| directory.by_session(&sid.parse().ok()?))
    }

    /// 接上「叫過哪一輪」的存檔（收發橋建好、接上 PartnerOps 時呼叫一次）：讀回上次存的紀錄，之後每次有改就存。
    /// 沒有檔案是正常的；壞了就當沒有，把原因記進 log
    pub(crate) fn set_compact_store(&self, file: PathBuf) {
        let loaded = compact::Ledger::load(&file);
        self.set_compact_store_with(file, loaded);
    }

    /// `set_compact_store` 的本體；讀回來的結果由呼叫端給（測試用它造出「暫時讀不到」）。
    /// 暫時讀不到時，ledger 這個行程不會寫檔（見 `Ledger::save`），所以好檔不會被蓋掉
    pub(super) fn set_compact_store_with(&self, file: PathBuf, (ledger, note): (compact::Ledger, Option<String>)) {
        if let Some(note) = note {
            self.log.line(&format!("compact: {note}"));
        }
        if ledger.len() > 0 {
            self.log.line(&format!("compact: 讀回 {} 個對話的自動交接紀錄", ledger.len()));
        }
        let mut st = self.compact.lock().unwrap_or_else(|e| e.into_inner());
        st.tracker = Tracker::with_ledger(ledger);
        st.store = Some(file);
        st.io = Arc::new(Mutex::new(0));
    }

    /// 把一份存檔內容寫進檔案。**呼叫端不能持有 compact 鎖**：這裡會碰檔案系統，所以也只在 blocking 執行緒呼叫（async 的呼叫端走 `flush_ledger`）。
    /// 先排隊（同一時間只有一個人在寫），輪到時發現已經有更新的一版寫過了就不寫；寫完才進鎖記結果
    pub(super) fn write_flush(&self, f: Flush) {
        let res = {
            let mut written = f.io.lock().unwrap_or_else(|e| e.into_inner());
            if f.snap.rev <= *written {
                return;
            }
            let r = match &f.writer {
                Some(w) => w(&f.file, &f.snap.body),
                None => compact::write_body(&f.file, &f.snap.body),
            };
            if r.is_ok() {
                *written = f.snap.rev;
            }
            r
        };
        let mut st = self.compact.lock().unwrap_or_else(|e| e.into_inner());
        match res {
            Ok(()) => {
                st.tracker.ledger_saved(f.snap.rev);
                st.save_warned = false;
            }
            Err(e) => st.warn_save(&self.log, &e),
        }
    }

    /// `write_flush` 的 async 版：寫檔放進 blocking 執行緒，不卡 tokio 的工作執行緒。沒有要存的（None）什麼都不做
    async fn flush_ledger(self: &Arc<Self>, flush: Option<Flush>) {
        let Some(f) = flush else { return };
        let me = self.clone();
        if let Err(e) = tokio::task::spawn_blocking(move || me.write_flush(f)).await {
            self.log.line(&format!("compact: 寫存檔的背景工作出了意外，這一次沒存，下一輪再存：{}", clean(&e.to_string(), 120)));
        }
    }

    /// 測試用：換掉寫存檔的函式，看寫檔那一刻有沒有持著 compact 鎖、在哪個執行緒
    #[cfg(test)]
    pub(crate) fn compact_set_writer(&self, w: LedgerWriter) {
        self.compact.lock().unwrap_or_else(|e| e.into_inner()).writer = Some(w);
    }

    /// 測試用：把巡檢的限速歸零，讓測試連續巡檢好幾次（正式程式照舊每 `TICK_MS` 一次）
    #[cfg(test)]
    pub(crate) fn compact_rewind_throttle(&self) {
        self.compact.lock().unwrap_or_else(|e| e.into_inner()).last_ms = 0;
    }

    /// 測試用：狀態機現在記的各視窗狀態（不碰全程序共用的畫面快照，免得和別的測試互相干擾），以及還在等前任寫交接的視窗有幾個
    #[cfg(test)]
    pub(crate) fn compact_probe(&self) -> (SessionIdTable<compact::RowView>, usize) {
        let st = self.compact.lock().unwrap_or_else(|e| e.into_inner());
        (st.tracker.view(), st.waiting.len())
    }

    /// 掃本機活著的互動式 Claude 視窗，各自數壓縮次數（讀不到對話紀錄的略過，畫面顯示「—」）
    pub(crate) fn compact_scan(&self) -> Vec<Win> {
        let os = self.env.os();
        let table = os.processes();
        let mut wins = Vec::new();
        let mut st = self.compact.lock().unwrap_or_else(|e| e.into_inner());
        for s in console::read_sessions(&self.dirs.sessions) {
            if s.get("kind").and_then(Value::as_str).map(|k| k != "interactive").unwrap_or(false) {
                continue;
            }
            let (Some(name), Some(sid)) = (s.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()), s.get("sessionId").and_then(Value::as_str)) else { continue };
            let Some(pid) = s.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok()).filter(|p| *p != 0) else { continue };
            if !roster::valid_sid(sid) || !self.session_live(&s, &table) || !os.alive(pid) || (self.protect)(name, pid) {
                continue;
            }
            // 「這次開視窗之後」：session 記錄的開始時間與程序建立時間取晚的（接回舊對話的視窗，舊的壓縮不算）
            let since = s.get("startedAt").and_then(Value::as_u64).unwrap_or(0).max(os.started_ms(pid).unwrap_or(0));
            if !st.progress.contains_key(sid) {
                let Some((path, _)) = find_transcript(&self.dirs.projects, sid) else { continue };
                st.progress.insert(sid.to_string(), Progress::new(path));
            }
            let Some(pr) = st.progress.get_mut(sid) else { continue };
            let advanced = pr.advance(since);
            let last_compact_ms = pr.last_ms;
            // 這個視窗實際壓縮的點（最近一次自動壓縮的壓縮前 token 數）記給壓縮窗出口：下面讀用量算百分比、名單與橫幅、詳情都用校準後的窗（#2835 B）。
            // 讀不到對話紀錄時不動既有的取樣（Err 那一支）；沒有取樣（None）會把舊的清掉
            if advanced.is_ok() {
                crate::compact_window::observe(sid, pr.pre_auto);
            }
            match advanced {
                Ok(count) => {
                    // 視窗是不是可能用自訂設定資料夾：ASN 讀不到別的程序在 Windows 上的環境變數，所以保守——任何來源看得到就當讀不到
                    let mut chain = vec![pid];
                    chain.extend(switch::ancestors(&table, pid).into_iter().take(6));
                    let cmds: Vec<(usize, String)> = chain.iter().enumerate().filter_map(|(i, p)| os.cmdline(*p).map(|c| (i, c))).collect();
                    let why = compact::window_custom_reason(compact::custom_config_dir(), cmds.iter().map(|(i, c)| (*i, c.as_str())), window_environ(pid).as_deref());
                    let custom = why.is_some();
                    match why {
                        Some(w) => st.custom_why.insert(sid.to_string(), w),
                        None => st.custom_why.remove(sid),
                    };
                    let context = roster::read_mod_context(&self.dirs.status, sid, self.env.now_ms()).map(|(pct, at)| compact::Ctx { pct, at });
                    wins.push(Win { sid: sid.to_string(), name: name.to_string(), count, custom_config: custom, context, last_compact_ms, own_quota: None })
                }
                Err(e) => self.log.line(&format!("compact: 讀不到「{}」的對話紀錄：{}", clean(name, PARTNER_NAME_MAX), clean(&e.to_string(), 80))),
            }
        }
        wins.extend(self.codex_wins(&mut st.progress));
        wins.extend(self.pi_wins());
        let live: HashSet<&str> = wins.iter().map(|w| w.sid.as_str()).collect();
        st.progress.retain(|k, _| live.contains(k.as_str()));
        st.custom_why.retain(|k, _| live.contains(k.as_str()));
        crate::bridge::usage_totals::publish_custom(wins.iter().map(|w| (w.sid.clone(), w.custom_config)));
        drop(st);
        wins.extend(self.acp_admin().map(|a| a.compact_wins()).unwrap_or_default());
        wins
    }

    /// 巡檢一輪（內建收發室每個 tick 叫一次，這裡自己限速）：數次數、判斷、動手。`enabled`／`n` 是這台的設定
    pub(crate) async fn compact_tick(self: &Arc<Self>, enabled: bool, n: u32, quota_used_pct: u32) {
        self.compact_patrol(enabled, n, quota_used_pct, compact::quota_now).await
    }

    /// 定時自動觸發的唯一入口：這台不做自動交接就整輪不巡（不叫人寫交接、不寄提醒）。手機、網頁按的「換班」走遠端待辦，不經這裡
    pub(super) async fn compact_patrol(self: &Arc<Self>, enabled: bool, n: u32, quota_used_pct: u32, read_quota: fn(i64) -> (compact::Quota, Option<String>)) {
        if self.env.auto_handoff() {
            self.compact_round(enabled, n, quota_used_pct, read_quota).await
        }
    }

    /// 啟動時在 bridge.log 講一次這台不做自動交接
    pub(crate) fn note_auto_handoff(&self) {
        if !self.env.auto_handoff() {
            self.log.line("這台是沒有視窗的版本，不做「壓縮次數到上限自動交接」；要換班請從網頁或手機按「換班」");
        }
    }

    /// `compact_tick` 的本體；額度怎麼讀由呼叫端給（正式用 `compact::quota_now`，測試給固定值，不讀這台機器上真的額度）
    pub(crate) async fn compact_round(self: &Arc<Self>, enabled: bool, n: u32, quota_used_pct: u32, read_quota: fn(i64) -> (compact::Quota, Option<String>)) {
        self.compact_round_with(compact::take_manual(), enabled, n, quota_used_pct, read_quota).await
    }

    /// `compact_round` 的本體；手動交接請求由呼叫端給（測試不經全程序共用的那一列隊伍）
    pub(super) async fn compact_round_with(self: &Arc<Self>, asks: Vec<compact::ManualAsk>, enabled: bool, n: u32, quota_used_pct: u32, read_quota: fn(i64) -> (compact::Quota, Option<String>)) {
        let manual: Vec<String> = asks.iter().map(|(sid, _)| sid.clone()).collect();
        let now = self.env.now_ms();
        {
            let mut st = self.compact.lock().unwrap_or_else(|e| e.into_inner());
            if manual.is_empty() && now.saturating_sub(st.last_ms) < TICK_MS {
                return;
            }
            st.last_ms = now;
        }
        let me = self.clone();
        let patrol = tokio::task::spawn_blocking(move || {
            let wins = me.compact_scan();
            let near = |w: &Win| compact::round_of(w.count) >= n;
            let (quota, quota_why) = if wins.iter().any(|w| near(w) && w.own_quota.is_none()) { read_quota(now as i64) } else { (compact::Quota::Unknown, None) };
            let mut st = me.compact.lock().unwrap_or_else(|e| e.into_inner());
            st.flag_recompressed(&wins);
            let prev = std::mem::take(&mut st.reasons);
            for w in wins.iter().filter(|w| near(w)) {
                let why = if w.custom_config { st.custom_why.get(&w.sid).cloned() } else { quota_why.clone().filter(|_| w.own_quota.is_none()) };
                if let Some(r) = why {
                    if r == compact::REASON_WEEKLY_ONLY && prev.get(&w.sid) != Some(&r) {
                        me.log.line(&format!("compact: 額度資料沒有 5 小時窗，只看每週 window={} reason={r}", clean(&w.name, PARTNER_NAME_MAX)));
                    }
                    st.reasons.insert(w.sid.clone(), r);
                }
            }
            for m in &manual {
                // 工作管理員按「交接」帶的是那個視窗的對話編號（入口問夥伴目錄得來），照編號對
                if !wins.iter().any(|w| w.sid == *m) {
                    me.log.line(&format!("compact: 按了「交接」但找不到對話「{}」的視窗", clean(m, PARTNER_NAME_MAX)));
                }
            }
            let acts = st.tracker.step(&Input { wins: &wins, enabled, n, quota_used_pct, quota: &quota, manual: &manual, now });
            // 按了「交接」的：排到交接的交給 `run_handover` 答；已經在交接中的算在忙，其餘是沒有可交接的視窗
            for (sid, waiting) in asks {
                if acts.iter().any(|a| matches!(a, Act::Handover { sid: s, auto: false, .. } if *s == sid)) {
                    st.replies.insert(sid, waiting);
                } else {
                    let busy = st.tracker.view().get(&sid).is_some_and(|v| v.state == "handing");
                    compact::answer_manual(waiting, if busy { compact::ManualAnswer::Busy } else { compact::ManualAnswer::Gone });
                }
            }
            compact::publish_view(st.tracker.view());
            // 叫的當下就存：交接做到一半 ASN 被關掉，重開後這一輪也算叫過。內容在鎖內取好，放鎖後才寫檔，寫完才把動作交出去
            let flush = st.prepare_flush(&me.log);
            drop(st);
            if let Some(f) = flush {
                me.write_flush(f);
            }
            acts
        })
        .await;
        // 巡檢裡出了意外（panic）就吞掉、不往外傳：不讓一次意外把整個收發室的定時迴圈帶倒。不是靜默：原因寫進 log（只放 log、不上畫面）。
        // 已知限制（根治另案）：意外若發生在 `step` 之前（掃描、讀額度），狀態機什麼都沒動，下一個 30 秒照常再巡；
        // 若發生在 `step` 之後（`publish_view`、`prepare_flush`、`write_flush`），`step` 已經把視窗標成「交接中」、也記了叫過，
        // 但回傳的動作清單跟著丟了，沒人會去呼叫 `finish`，那個視窗會卡在「交接中」；同一輪被取走的手動交接請求也跟著丟了
        let acts = match patrol {
            Ok(acts) => acts,
            Err(e) => {
                self.log.line(&format!("compact: 巡檢出了意外，這一輪的動作沒有執行：{}", clean(&e.to_string(), 160)));
                return;
            }
        };
        for a in acts {
            match a {
                Act::Handover { sid, name, count, auto, ctx_pct, .. } => {
                    let me = self.clone();
                    // 這個名字只拿來寫 log 與往來記錄的顯示；要交接的是哪一位由對話編號向目錄查代號（`partner_of_session`）
                    let shown = DisplayName::new(&name);
                    tokio::spawn(async move { me.run_handover(sid, shown, count, auto, ctx_pct).await });
                }
                mail @ Act::Mail { .. } => self.send_compact_mail(&mail).await,
                hold @ Act::Hold { .. } => self.tell_hold(&hold).await,
            }
        }
    }

    /// 走現有的換班接手流程（寫交接檔 → 開新視窗 → 關舊視窗），做完回報給狀態機，自動交接再寄信
    pub(super) async fn run_handover(self: Arc<Self>, sid: String, shown: DisplayName, count: u32, auto: bool, ctx_pct: Option<u8>) {
        let who = if auto { format!("本機（壓縮 {count} 次自動交接）") } else { "本機（工作管理員按交接）".to_string() };
        let partner_id = self.partner_of_session(&sid).map(|p| p.to_string()).unwrap_or_default();
        let name = shown.to_string();
        // 按了「交接」、在等答覆的人（自動交接沒有）
        let asked = if auto { None } else { self.compact.lock().unwrap_or_else(|e| e.into_inner()).replies.remove(&sid) }.unwrap_or_default();
        // 和遠端操作搶同一個位子：搶不到就先不交接。不算失敗（不寄信）、不算叫過這一輪，自動的下一次巡檢再看
        let Some(turn) = self.turn_guard(lock_key(&partner_id)) else {
            self.log.line(&format!("compact: 「{}」正在處理另一個操作，這次先不交接", clean(&name, PARTNER_NAME_MAX)));
            let flush = {
                let mut st = self.compact.lock().unwrap_or_else(|e| e.into_inner());
                st.tracker.postpone(&sid);
                compact::publish_view(st.tracker.view());
                st.prepare_flush(&self.log)
            };
            self.flush_ledger(flush).await;
            compact::answer_manual(asked, compact::ManualAnswer::Busy);
            return;
        };
        compact::answer_manual(asked, compact::ManualAnswer::Started);
        // 登記「叫它的時候已壓縮幾次」與作罷旗標：等它寫交接的期間巡檢發現壓縮次數增加，就立旗標讓等待迴圈作罷
        let abandon = Arc::new(AtomicBool::new(false));
        self.compact.lock().unwrap_or_else(|e| e.into_inner()).waiting.insert(sid.clone(), (count, abandon.clone()));
        let op = Op { id: format!("compact-{}", clean(&sid, 40)), name: name.clone(), op: "handover".into(), new_name: String::new(), model: String::new(), effort: String::new(), session_id: String::new(), note: String::new(), by: String::new(), by_label: who, created_at: String::new(), partner_id, ask: AskFacts { who: if auto { Notifier::System } else { Notifier::User }, ctx_pct, compactions: Some(count) }, abandon: Some(abandon) };
        self.log.line(&format!("compact: 開始交接「{}」（壓縮 {count} 次，{}）", clean(&name, PARTNER_NAME_MAX), if auto { "自動" } else { "手動" }));
        let twin = self.local_twin();
        let r = tokio::task::spawn_blocking(move || {
            // 位子跟著工作走：做完、出意外、工作沒跑成都會放掉
            let _turn = turn;
            let r = twin.execute(&op);
            twin.record(&op, &r);
            r
        })
        .await
        .unwrap_or_else(|e| failed(format!("背景工作失敗：{e}")));
        // 不管怎麼結束，這個視窗都不再等了
        self.compact.lock().unwrap_or_else(|e| e.into_inner()).waiting.remove(&sid);
        // 作罷：前任寫交接時又被壓縮了、交接檔沒寫出來。不是失敗（不寄失敗信、舊視窗沒動），也不是完成；
        // 「叫過這一輪」的紀錄留著，狀態放開，之後用量再到 80% 時照常再叫
        if r.status == "abandoned" {
            self.log.line(&format!("compact: 交接「{}」作罷（{}）", clean(&name, PARTNER_NAME_MAX), clean(&r.detail, 120)));
            let flush = {
                let mut st = self.compact.lock().unwrap_or_else(|e| e.into_inner());
                st.tracker.abandon(&sid);
                compact::publish_view(st.tracker.view());
                st.prepare_flush(&self.log)
            };
            self.flush_ledger(flush).await;
            return;
        }
        // 新視窗開了但一直沒看到（unconfirmed）時舊視窗已經關了：狀態機照「這一輪做過了」收掉（沒有舊視窗可再叫），
        // 但 log 與通知信不寫成完成（#3065）
        let ok = r.status != "failed";
        let unconfirmed = r.status == "unconfirmed";
        self.log.line(&format!("compact: 交接「{}」{}（{}）", clean(&name, PARTNER_NAME_MAX), if unconfirmed { "沒確認到新視窗" } else if ok { "完成" } else { "失敗" }, clean(&r.detail, 120)));
        let (next, flush) = {
            let mut st = self.compact.lock().unwrap_or_else(|e| e.into_inner());
            let next = st.tracker.finish(&sid, ok, self.env.now_ms());
            compact::publish_view(st.tracker.view());
            let flush = st.prepare_flush(&self.log);
            if !ok && auto {
                // 每一輪只叫一次，所以失敗信每一輪最多一封（信由 `next` 帶出去）；這一行寫清楚之後怎麼走，查 log 的人不用推算
                let round = st.tracker.last_called(&sid);
                // log 不放視窗名原文，放對話編號（比照 resume_ops 的寫法）
                self.log.line(&format!("compact: 自動交接 session={} 第 {round} 輪叫了沒成功：之後用量再到 {}% 時再叫一次", clean(&sid, 80), compact::CONTEXT_CALL_PCT));
            }
            (next, flush)
        };
        // 先存完才寄信：信的 log 一出現就表示收尾存檔做完了
        self.flush_ledger(flush).await;
        if let Some(mut mail) = next {
            // 舊視窗已經關了、新視窗開不起來的失敗也寄同一封（#3065）
            if let (true, Act::Mail { kind, .. }) = (unconfirmed || super::reopen_retry::left_without_window(&r), &mut mail) {
                *kind = compact::MailKind::Unconfirmed;
            }
            self.send_compact_mail(&mail).await;
        }
    }

    async fn tell_hold(self: &Arc<Self>, act: &Act) {
        let Act::Hold { sid, name, count, why } = act else { return };
        let (me, sid, to, count, why) = (self.clone(), sid.clone(), name.clone(), *count, why.clone());
        let sent = tokio::task::spawn_blocking(move || {
            let who = me.partner_of_session(&sid);
            if who.as_ref().is_some_and(|p| me.runs_codex(p)) {
                return me.env.codex_desk().say(&sid, &super::handoff_ask::hold_notice_text(&why, count, None));
            }
            let path = who.and_then(|p| handoff_path(&me.handoff_dir, &p.to_string(), me.env.now_ms()));
            me.env.tell(&to, &super::handoff_ask::hold_notice_text(&why, count, path.as_deref()))
        })
        .await
        .unwrap_or_else(|e| Err(format!("背景工作失敗：{e}")));
        match sent {
            Ok(()) => self.log.line(&format!("compact: 已告訴「{}」這次不會自動換班，請它先寫好交接", clean(&name, PARTNER_NAME_MAX))),
            Err(e) => self.log.line(&format!("compact: 沒能告訴「{}」這次不會自動換班：{}", clean(&name, PARTNER_NAME_MAX), clean(&e, 120))),
        }
    }

    async fn send_compact_mail(&self, act: &Act) {
        let Act::Mail { sid, name, count, kind, n } = act else { return };
        let (mut k, reason, pct) = compact::mail_fields(kind);
        let why = if k == "remind_unknown" { self.compact.lock().unwrap_or_else(|e| e.into_inner()).reasons.get(sid).cloned() } else { None };
        // `count` 是實際壓縮了幾次，`n` 是設定的「壓縮 N 次自動交接」：通知裡教人取消勾選時要講設定的那個（#2705）
        // 後台（Edge 的 COUNT_MAX、資料庫函式的 p_count）只收 1～100，超過回 bad_request、信就丟掉；壓縮超過 100 次的視窗，信裡照樣寄、數字寫 100
        let mut body = json!({ "window": clean(name, PARTNER_NAME_MAX), "count": (*count).min(NOTICE_COUNT_MAX), "kind": k, "n": n });
        if let Some(r) = reason {
            body["reason"] = json!(r);
        }
        if let Some(p) = pct {
            body["pct"] = json!(p);
        }
        let mut answer = self.relay.api_status("compact_notice", body.clone()).await;
        if k == compact::REMIND_NO_BALANCE && matches!(answer, Ok((400, _))) {
            self.log.line(&format!("compact-notice: 後台還不認得 {k}，改寄 remind_unknown window={}", clean(name, PARTNER_NAME_MAX)));
            k = "remind_unknown";
            body["kind"] = json!(k);
            answer = self.relay.api_status("compact_notice", body).await;
        }
        match answer {
            Ok((200, v)) => self.log.line(&compact::notice_line(&clean(name, PARTNER_NAME_MAX), k, v.get("notify").and_then(Value::as_str).unwrap_or(""), why.as_deref())),
            Ok((status, _)) => self.log.line(&format!("compact-notice: 後台回 {status}，只記 log window={} kind={k}{}", clean(name, PARTNER_NAME_MAX), why.as_deref().map(|r| format!(" reason={r}")).unwrap_or_default())),
            Err(e) => self.log.line(&format!("compact-notice failed: {}", clean(&e, 120))),
        }
    }
}
