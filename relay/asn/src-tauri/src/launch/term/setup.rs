//! TermService 的建構、設定與測試用的注入點。
use super::*;

impl<R: Runner, F: Fs> TermService<R, F> {
    pub fn fixed(dir: WezTermDir, config_file: PathBuf, store: PathBuf, home: PathBuf, runner: R, fs: F) -> Self {
        Self {
            source: Source::Fixed(dir),
            config_file,
            store,
            home,
            runner,
            fs,
            status_gap: STATUS_GAP,
            agy_args: None,
            use_mux: false,
            hold_config: false,
            partner_shell: default_partner_shell(),
            session_names: default_session_names(),
            asn_name_of: default_asn_name_of(),
            session_pids: term_ident::default_session_pids(),
            mux_base: super::super::mux::default_base(),
            watch_ledger: std::sync::Arc::new(super::super::watch_ledger::WatchLedger::memory()),
            view_meta_cache: Mutex::new(BTreeMap::new()),
            #[cfg(test)]
            test_clock_offset: Mutex::new(Duration::ZERO),
            inner: Mutex::new(Inner {
                next: 0,
                sessions: Vec::new(),
                adopted: Vec::new(),
                exited: Vec::new(),
                crashed: Vec::new(),
                missing_once: Default::default(),
                last_live: None,
                probed: BTreeMap::new(),
                last_sweep: None,
                hb: Default::default(),
                parked: Vec::new(),
                parked_info: BTreeMap::new(),
                viewers: Vec::new(),
                kept_view: Default::default(),
                viewable: Vec::new(),
            }),
            #[cfg(test)]
            test_launch_config: Mutex::new(None),
        }
    }

    pub(super) fn from_env(config_file: PathBuf, store: PathBuf, home: PathBuf, runner: R, fs: F) -> Self {
        Self {
            source: Source::FromEnv,
            config_file,
            store,
            home,
            runner,
            fs,
            status_gap: STATUS_GAP,
            agy_args: None,
            use_mux: false,
            hold_config: false,
            partner_shell: default_partner_shell(),
            session_names: default_session_names(),
            asn_name_of: default_asn_name_of(),
            session_pids: term_ident::default_session_pids(),
            mux_base: super::super::mux::default_base(),
            watch_ledger: std::sync::Arc::new(super::super::watch_ledger::WatchLedger::memory()),
            view_meta_cache: Mutex::new(BTreeMap::new()),
            #[cfg(test)]
            test_clock_offset: Mutex::new(Duration::ZERO),
            inner: Mutex::new(Inner {
                next: 0,
                sessions: Vec::new(),
                adopted: Vec::new(),
                exited: Vec::new(),
                crashed: Vec::new(),
                missing_once: Default::default(),
                last_live: None,
                probed: BTreeMap::new(),
                last_sweep: None,
                hb: Default::default(),
                parked: Vec::new(),
                parked_info: BTreeMap::new(),
                viewers: Vec::new(),
                kept_view: Default::default(),
                viewable: Vec::new(),
            }),
            #[cfg(test)]
            test_launch_config: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub(super) fn without_wezterm(store: PathBuf, home: PathBuf, runner: R, fs: F) -> Self {
        Self {
            source: Source::Absent,
            config_file: PathBuf::from("cfg.lua"),
            store,
            home,
            runner,
            fs,
            status_gap: STATUS_GAP,
            agy_args: None,
            use_mux: false,
            hold_config: false,
            partner_shell: default_partner_shell(),
            session_names: default_session_names(),
            asn_name_of: default_asn_name_of(),
            session_pids: term_ident::default_session_pids(),
            mux_base: super::super::mux::default_base(),
            watch_ledger: std::sync::Arc::new(super::super::watch_ledger::WatchLedger::memory()),
            view_meta_cache: Mutex::new(BTreeMap::new()),
            #[cfg(test)]
            test_clock_offset: Mutex::new(Duration::ZERO),
            inner: Mutex::new(Inner {
                next: 0,
                sessions: Vec::new(),
                adopted: Vec::new(),
                exited: Vec::new(),
                crashed: Vec::new(),
                missing_once: Default::default(),
                last_live: None,
                probed: BTreeMap::new(),
                last_sweep: None,
                hb: Default::default(),
                parked: Vec::new(),
                parked_info: BTreeMap::new(),
                viewers: Vec::new(),
                kept_view: Default::default(),
                viewable: Vec::new(),
            }),
            #[cfg(test)]
            test_launch_config: Mutex::new(None),
        }
    }

    /// 和監看共用的那一本紀錄（#2578 P1a-2）：監看掛同一個，本人結束 ASN 時封存它
    pub fn watch_ledger(&self) -> std::sync::Arc<super::super::watch_ledger::WatchLedger> {
        self.watch_ledger.clone()
    }

    pub fn set_watch_ledger(&mut self, ledger: std::sync::Arc<super::super::watch_ledger::WatchLedger>) {
        self.watch_ledger = ledger;
    }

    pub(super) fn launch_config_for_adopt(&self) -> Result<LaunchConfig, String> {
        #[cfg(test)]
        if let Some(c) = self.test_launch_config.lock().unwrap().clone() {
            return Ok(c);
        }
        super::super::config::load_launch_config()
    }

    /// 開／關 B2b 的 mux 模式。正式只由 live() 依 ASN_TERM_MUX 設一次
    pub fn set_hold_config(&mut self, on: bool) {
        self.hold_config = on;
    }

    #[cfg(test)]
    pub(crate) fn use_mux_for_test(&self) -> bool {
        self.use_mux
    }

    /// 換掉「對話現在叫什麼名字」的來源（測試用；正式讀本機的 sessions 檔）
    #[cfg(test)]
    pub(crate) fn set_session_names(&mut self, f: SessionNames) {
        self.session_names = f;
    }

    /// 換掉「現名換 ASN 用的名字」的算法（測試用，模擬名單顯示打開）
    #[cfg(test)]
    pub(crate) fn set_asn_name_of(&mut self, f: AsnNameOf) {
        self.asn_name_of = f;
    }

    #[cfg(test)]
    pub(crate) fn set_partner_shell(&mut self, shell: PartnerShell) {
        self.partner_shell = shell;
    }

    pub fn set_use_mux(&mut self, on: bool) {
        self.use_mux = on;
    }

    /// 這台是不是用終端服務（工作管理員再依存下的名單與上次重啟的失敗記號，決定要不要在服務沒在跑時列佔位，見 `mux_restart::placeholder_wanted`）
    pub fn mux_expected(&self) -> bool {
        self.use_mux
    }

    /// 測試注入 mux 檔案的位置（不碰真的 %LOCALAPPDATA%）
    #[cfg(test)]
    pub(super) fn set_mux_base(&mut self, base: PathBuf) {
        self.mux_base = Some(base);
    }

    /// 測試用：替還沒有代號的列照標題上的名字記一個（正式由收發橋認出後寫入，見 `term_ident`），和監看測試的 `Member::from` 同一份
    #[cfg(test)]
    pub(super) fn test_tag_rows(&self) {
        for s in self.inner.lock().unwrap().sessions.iter_mut().filter(|s| s.partner_id.is_none()) {
            s.partner_id = partner_label(&s.id, &s.title).map(|l| super::super::mux_watch::Member::from(l).id);
        }
        self.persist().unwrap();
    }

    /// 測試注入兩次取樣的間隔。正式路徑用 STATUS_GAP，不呼叫這個。
    #[cfg(test)]
    pub(super) fn set_status_gap(&mut self, gap: Duration) {
        self.status_gap = gap;
    }

    pub(super) fn dir(&self) -> Result<WezTermDir, String> {
        match &self.source {
            Source::Fixed(d) => Ok(d.clone()),
            Source::FromEnv => wezterm::locate(&self.fs),
            #[cfg(test)]
            Source::Absent => Err("找不到 WezTerm，請設定 ASN_WEZTERM_DIR（原型階段只用開發機上的隔離副本）".into()),
        }
    }

    pub(super) fn wez(&self, dir: &WezTermDir) -> WezTerm<'_> {
        WezTerm::new(dir.clone(), self.config_file.clone(), self.home.clone(), &self.runner, &self.fs)
    }

    /// 隔離用的 WezTerm 設定。沒有才寫一份（避免吃到使用者的 `~/.wezterm.lua`）；舊版寫的空設定與 ASN 以前各版寫的隔離設定（一字不差才算，含 0.2.105 以前那版）升級成現在的；
    /// 其他已存在的內容不覆蓋（避免改到實驗中途寫過的內容）。
    #[cfg_attr(not(any(feature = "gui", test)), allow(dead_code))]
    pub(super) fn ensure_config(&self) -> Result<(), String> {
        if self.config_file.is_file() {
            // 開關關著（hold_config=false）＝0.1.113 的空設定：已存在的不升級；
            // 唯一例外（#611）：內容剛好等於 ASN 寫過的任一版隔離設定（一個字不差）才改回空設定，其他內容（使用者改過的）一律不動
            // 開關開著：空設定或舊版隔離設定（含 0.2.105 以前那版）升級成現在的 ISOLATED_CONFIG
            let old = std::fs::read_to_string(&self.config_file).unwrap_or_default();
            let ours_to_rewrite = if self.hold_config {
                old.trim() == OLD_DEFAULT_CONFIG || old == PREV_ISOLATED_CONFIG || old == PREV2_ISOLATED_CONFIG
            } else {
                old == ISOLATED_CONFIG || old == PREV_ISOLATED_CONFIG || old == PREV2_ISOLATED_CONFIG
            };
            if !ours_to_rewrite {
                return Ok(());
            }
        }
        if let Some(parent) = self.config_file.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| format!("無法建立終端設定資料夾：{e}"))?;
            }
        }
        let content = if self.hold_config { ISOLATED_CONFIG } else { LEGACY_CONFIG };
        std::fs::write(&self.config_file, content).map_err(|e| format!("無法建立隔離的 WezTerm 設定：{e}"))
    }

    /// 備援用的設定檔（#595）：跟隔離設定同一份內容再加 `front_end = "WebGpu"`，放在同資料夾、檔名加 `-webgpu`。
    /// 這份是 ASN 自己的備援，每次都照現在的開關重寫；使用者的設定檔不動。回它的路徑
    pub(super) fn ensure_webgpu_config(&self) -> Result<PathBuf, String> {
        let name = self.config_file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "wezterm".into());
        let path = self.config_file.with_file_name(format!("{name}-webgpu.lua"));
        let content = with_webgpu(if self.hold_config { ISOLATED_CONFIG } else { LEGACY_CONFIG });
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            std::fs::create_dir_all(parent).map_err(|e| format!("無法建立終端設定資料夾：{e}"))?;
        }
        std::fs::write(&path, &content).map_err(|e| format!("無法建立備援的 WezTerm 設定：{e}"))?;
        Ok(path)
    }
}
