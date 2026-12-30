use super::*;
use crate::env_table::EnvVars;
use crate::vendor_adapter;

pub trait StartWith {
    fn config(&self) -> &LaunchConfig;
    fn model(&self) -> Option<&str> {
        None
    }
}

impl StartWith for LaunchConfig {
    fn config(&self) -> &LaunchConfig {
        self
    }
}

pub(super) struct WithModel<'a>(pub &'a LaunchConfig, pub Option<&'a str>);

impl StartWith for WithModel<'_> {
    fn config(&self) -> &LaunchConfig {
        self.0
    }
    fn model(&self) -> Option<&str> {
        self.1
    }
}

impl<R: Runner, F: Fs> TermService<R, F> {
    pub fn start(&self, profile: &str, cwd: &str, with: &dyn StartWith) -> Result<String, String> {
        if let Some(e) = super::win_term::panel_error(self.panel_service) {
            return Err(e.into());
        }
        let config = with.config();
        let command = resolve_command(profile, config)?;
        let cwd = authorize_cwd(config, cwd)?;
        let command = crate::agent_setup::agy_install::launchable(command.as_ref())?.to_string_lossy().into_owned();
        let argv = self.argv_for(profile, command, with.model())?;
        self.open(profile, cwd, &argv, None, &OpenExtra::default()).map(|(id, _)| id)
    }

    pub fn set_agy_args(&mut self, f: AgyArgs) {
        self.agy_args = Some(f);
    }

    pub(super) fn argv_for(&self, profile: &str, command: String, model: Option<&str>) -> Result<Vec<String>, String> {
        let mut argv = vec![command];
        if let (Some(vendor), Some(f)) = (vendor_adapter::for_asn_terminal(profile), &self.agy_args) {
            let extra = vendor.terminal_args(&**f);
            if !extra.iter().any(|a| a.chars().any(char::is_control)) {
                argv.extend(extra);
            }
        }
        if let Some(m) = model {
            if !crate::model_id::valid_model_id(m) {
                return Err(crate::launch::local::MODEL_BAD.into());
            }
            let flag = vendor_adapter::for_asn_terminal(profile).and_then(|v| v.terminal_model_flag()).ok_or(crate::bridge::launcher::MODEL_TERM)?;
            argv.extend([flag.to_string(), m.to_string()]);
        }
        Ok(argv)
    }

    pub fn start_pi(&self, cwd: &Path, argv: &[String], env: &EnvVars) -> Result<(String, u32), String> {
        self.start_pi_staged(cwd, argv, env).map_err(|e| match e {
            super::win_term::WinOpenError::NotStarted(m) | super::win_term::WinOpenError::Started(m) | super::win_term::WinOpenError::Exited(m) | super::win_term::WinOpenError::Parked(m) => m,
        })
    }

    /// 同 start_pi，失敗時另外說明 GUI 啟動了沒有（pi 的退路也只在還沒啟動時才走，見 pi_term）
    pub(crate) fn start_pi_staged(&self, cwd: &Path, argv: &[String], env: &EnvVars) -> Result<(String, u32), super::win_term::WinOpenError> {
        self.start_pi_with(cwd, argv, env, false)
    }

    pub(super) fn start_pi_with(&self, cwd: &Path, argv: &[String], env: &EnvVars, hidden: bool) -> Result<(String, u32), super::win_term::WinOpenError> {
        use super::win_term::WinOpenError::NotStarted;
        let Some(exe) = argv.first() else { return Err(NotStarted("沒有指定要執行的指令".into())) };
        if !crate::bridge::procscan::is_pi_process(exe, argv) {
            return Err(NotStarted("要開的程式不是 pi，已拒絕".into()));
        }
        if !cwd.is_dir() {
            return Err(NotStarted(format!("工作資料夾不存在：{}", cwd.display())));
        }
        let extra = OpenExtra { hidden, ..super::open_wait::pi_extra(env) };
        self.open_staged("pi", cwd.to_path_buf(), argv, Some(env), &extra).inspect(|(id, _)| self.note_opened(id))
    }

    /// 開窗點（local::start_window）開夥伴視窗（0.2.0 第 1 階段，設計 1.1～1.2）。指令與參數由呼叫端照本機啟動設定組好，這裡不改一個字；
    /// 只再確認種類、資料夾存在。env＝已照 child_env 濾掉金鑰類變數的環境。寫進對照表（kind、session_id），回（終端編號, GUI 的程序編號）
    /// 失敗分兩種（見 win_term::WinOpenError）：GUI 還沒啟動（NotStarted，上層可改用原生主控台）、已經啟動之後才失敗（Started，上層不能再開一份）
    pub(crate) fn start_window(&self, cwd: &Path, spec: &super::win_term::WinSpec) -> Result<(String, u32), super::win_term::WinOpenError> {
        use super::win_term::WinOpenError::NotStarted;
        if spec.argv.is_empty() {
            return Err(NotStarted("沒有指定要執行的指令".into()));
        }
        if spec.kind != super::win_term::KIND_CLAUDE && spec.kind != super::win_term::KIND_WINDOW {
            return Err(NotStarted("不認得的視窗種類".into()));
        }
        if !cwd.is_dir() {
            return Err(NotStarted(format!("工作資料夾不存在：{}", cwd.display())));
        }
        let extra = OpenExtra { kind: spec.kind.to_string(), engine: spec.engine.to_string(), session_id: spec.session_id.clone(), label: normalize_title(&spec.title).ok(), hidden: spec.hidden };
        self.open_staged(spec.kind, cwd.to_path_buf(), &spec.argv, Some(&spec.env), &extra).inspect(|(id, _)| self.note_opened(id))
    }

    /// 開窗前會做、做不成就開不了窗的兩步先做掉：終端設定、共用終端服務（和 `open_mux` 同一支 `ensure`）
    #[cfg_attr(not(headless_term), allow(dead_code))]
    pub(crate) fn ensure_ready(&self) -> Result<(), String> {
        self.ensure_config()?;
        if !self.use_mux {
            return Ok(());
        }
        let m = self.mux_handle(&self.dir()?, mux_base_env())?;
        let _open = m.open_lock()?;
        m.ensure().map(|_| ())
    }

    /// ASN 自己開的終端（不含接手的窗格）的（GUI 程序編號, 開的時候量到的建立時間）：判斷「ASN 開的」要兩個都對（設計 1.2）
    pub fn own_gui_windows(&self) -> Vec<(u32, u64)> {
        self.inner.lock().unwrap().sessions.iter().filter(|s| !s.window.mux).filter_map(|s| s.window.started_ms.map(|t| (s.window.gui_pid, t))).collect()
    }

    /// 關夥伴視窗的最後一步（設計 1.3）：claude 那棵已經結束後，收掉承載它的 GUI。
    /// 只動對照表裡的那一個，交給 wezterm::stop 核對建立時間（對不上就不動、留在表上）；不認得的 GUI 一律不關
    pub fn stop_gui(&self, gui_pid: u32) -> Result<(), String> {
        let (id, window) = {
            let g = self.inner.lock().unwrap();
            let s = g.sessions.iter().find(|s| !s.window.mux && s.window.gui_pid == gui_pid).ok_or_else(|| "這個視窗不是 ASN 開的，不關".to_string())?;
            (s.id.clone(), s.window.clone())
        };
        let dir = self.dir()?;
        self.wez(&dir).stop(&window)?;
        let removed = {
            let mut g = self.inner.lock().unwrap();
            let removed = doomed_rows(&g.sessions, |x| x == id);
            g.sessions.retain(|s| s.id != id);
            removed
        };
        log_rows_removed(&removed, "收到關閉要求，承載它的視窗已收掉");
        self.persist()
    }

    /// ASN 自己開的終端（不含接手的窗格）各自的 GUI 程序編號：切前景／背景只認這些（#475）
    pub fn own_gui_pids(&self) -> Vec<u32> {
        self.inner.lock().unwrap().sessions.iter().filter(|s| !s.window.mux).map(|s| s.window.gui_pid).collect()
    }

    /// 開一個終端並記進對照表：視窗帶 workspace `asn-{編號}`、分頁標題 `ASN:{編號}`；標題設不下去就結束剛開的視窗，不留沒有標記的孤兒。
    /// env 有給＝GUI 只拿到這些環境變數（經 pi）；沒給＝照舊繼承（agy／grok）
    pub(super) fn open(&self, profile: &str, cwd: PathBuf, command: &[String], env: Option<&EnvVars>, extra: &OpenExtra) -> Result<(String, u32), String> {
        self.open_staged(profile, cwd, command, env, extra).map_err(|e| match e {
            super::win_term::WinOpenError::NotStarted(m) | super::win_term::WinOpenError::Started(m) | super::win_term::WinOpenError::Exited(m) | super::win_term::WinOpenError::Parked(m) => m,
        })
    }

    /// 同 open，失敗時另外說明 GUI 啟動了沒有：spawn 之前（找資料夾、配編號、啟動執行檔）失敗＝NotStarted；
    /// spawn 之後（等通訊檔、list、設標題、寫對照表）失敗＝Started，這時已嘗試結束剛開的視窗（只動建立時間相符的那個），但不保證已經不在
    pub(super) fn open_staged(&self, profile: &str, cwd: PathBuf, command: &[String], env: Option<&EnvVars>, extra: &OpenExtra) -> Result<(String, u32), super::win_term::WinOpenError> {
        use super::win_term::WinOpenError::{NotStarted, Started};
        let dir = self.dir().map_err(NotStarted)?;
        let id = self.alloc_id().map_err(NotStarted)?;
        let workspace = format!("asn-{id}");
        // 夥伴視窗在編號後面接名字（認領只看前面的 ASN:編號）
        let title = match &extra.label {
            Some(l) => format!("ASN:{id} {l}"),
            None => format!("ASN:{id}"),
        };
        if self.use_mux {
            return self.open_mux(&dir, profile, cwd, command, env, id, workspace, title, extra);
        }
        let w = self.wez(&dir);
        // 夥伴視窗跟 mux 一樣包一層（見 local::mux_wrapped_argv）：.cmd 的路徑有空白或中文也跑得起來、
        // 開不起來看得出來（結束標記）、結束畫面是中文
        let exit_nonce = (env.is_some() && super::open_wait::is_partner_window(profile, &extra.kind)).then(new_nonce);
        let spawned_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let shell = if extra.kind.is_empty() { self.partner_shell } else { PartnerShell::PowerShell };
        let wrapped: Vec<String> = match (&exit_nonce, env) {
            (Some(n), Some(e)) => wrap_opened(command, n, e, shell, &extra.kind),
            _ => command.to_vec(),
        };
        let command: &[String] = &wrapped;
        let win = match env {
            Some(e) => {
                let gui = w.spawn_in_workspace_clean(&cwd, &workspace, command, e).map_err(NotStarted)?;
                match w.wait_sock_classified(gui) {
                    Ok(win) => win,
                    Err(wezterm::SockFail::Other(m)) => return Err(Started(m)),
                    // 建不起視窗（#595）：GUI 已退出、沒有視窗。換成 WebGpu 顯示方式再開一次；還是不行就當沒啟動，呼叫端退到原生主控台
                    Err(wezterm::SockFail::NoWindow(_)) => {
                        elog!("WezTerm 建不起視窗，改用 WebGpu 顯示方式再開一次");
                        let alt_cfg = self.ensure_webgpu_config().map_err(NotStarted)?;
                        let w2 = WezTerm::new(dir.clone(), alt_cfg, self.home.clone(), &self.runner, &self.fs);
                        let gui2 = w2.spawn_in_workspace_clean(&cwd, &workspace, command, e).map_err(NotStarted)?;
                        match w2.wait_sock_classified(gui2) {
                            Ok(win) => win,
                            Err(wezterm::SockFail::NoWindow(m)) => return Err(NotStarted(m)),
                            Err(wezterm::SockFail::Other(m)) => return Err(Started(m)),
                        }
                    }
                }
            }
            // agy／grok（終端面板）：不經開窗點、沒有退路，失敗一律當已啟動（保守）
            None => w.start_in_workspace(&cwd, &workspace, command).map_err(Started)?,
        };
        #[cfg(term_host)]
        if extra.hidden {
            self.runner.hide_window(win.gui_pid, hide_gui);
        }
        let panes = match w.list(&win.sock) {
            Ok(p) if !p.is_empty() => p,
            Ok(_) => return fail_close(&w, &win, "WezTerm 視窗裡沒有可操作的窗格".into()).map_err(Started),
            Err(e) => return fail_close(&w, &win, e).map_err(Started),
        };
        let pane_id = panes.iter().find(|p| p.is_active).map(|p| p.pane_id).unwrap_or(panes[0].pane_id);
        if let Err(e) = w.set_tab_title(&win.sock, pane_id, &title) {
            return fail_close(&w, &win, format!("無法設定終端標題：{e}")).map_err(Started);
        }
        // 夥伴一開就結束（指令不存在等）：畫面留著不算開成功，關掉視窗、回失敗與原因
        if let Some(n) = &exit_nonce {
            let name = extra.label.clone().unwrap_or_default();
            if let Some((code, screen)) = self.early_exit(&w, &win.sock, pane_id, n, &|| partner_session_started(&name, spawned_ms)) {
                // 不是「登記不了視窗」：用 Exited，畫面講白話、窗格最後的畫面進 ui.log
                let why = early_exit_failure(&DisplayName::new(&name), code, &screen, n);
                return fail_close(&w, &win, why).map_err(super::win_term::WinOpenError::Exited);
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            g.sessions.push(Session {
                id: id.clone(),
                profile: profile.to_string(),
                window: win.clone(),
                pane_id,
                workspace,
                title,
                cwd: cwd.to_string_lossy().into_owned(),
                send_granted: true,
                kind: extra.kind.clone(),
                engine: extra.engine.clone(),
                session_id: extra.session_id.clone(),
                exit_nonce: exit_nonce.clone(),
                partner_id: None,
            });
        }
        if let Err(e) = self.persist() {
            let _ = w.stop(&win);
            let removed = {
                let mut g = self.inner.lock().unwrap();
                let removed = doomed_rows(&g.sessions, |x| x == id);
                g.sessions.retain(|s| s.id != id);
                removed
            };
            log_rows_removed(&removed, "開視窗後對照表寫入失敗，撤回剛登記的列");
            let _ = self.persist();
            return Err(Started(format!("終端已啟動但對照表寫入失敗，已嘗試結束視窗：{e}")));
        }
        Ok((id, win.gui_pid))
    }

    /// 設定頁關掉共用的終端服務、重開 ASN 之後：服務還在跑、裡面的夥伴也還在，但 ASN 這次不管它們（#868）。
    /// 回這種「在背景跑、使用者看不到也關不掉」的夥伴人數：`NONE` 沒有服務或沒有夥伴；`n` 人；`UNKNOWN` 服務在跑但數不出人數。
    /// ASN 這次有在用服務（use_mux）＝它們都看得到，不算背景，回 NONE。只讀，不動任何東西
    pub fn background_partners(&self) -> i64 {
        if self.use_mux {
            return BG_NONE;
        }
        let Ok(dir) = self.dir() else { return BG_NONE };
        let Ok(m) = self.mux_handle(&dir, BTreeMap::new()) else { return BG_NONE };
        if m.live_pid().is_none() {
            return BG_NONE;
        }
        match m.pane_count() {
            Ok(n) => n as i64,
            Err(_) => BG_UNKNOWN,
        }
    }

    /// 這個使用者的 mux（wezterm.exe 與 wezterm-mux-server.exe 放在同一個資料夾；檔案放在 mux_base\ASN\m）
    pub(super) fn mux_handle(&self, dir: &WezTermDir, base_env: EnvVars) -> Result<super::mux::Mux<'_>, String> {
        let base = self.mux_base.as_ref().ok_or_else(|| (if cfg!(windows) { "找不到使用者的本機資料夾（LOCALAPPDATA），無法使用終端服務" } else { "找不到使用者的資料夾（HOME），無法使用終端服務" }).to_string())?;
        let paths = super::mux::paths(base)?;
        Ok(super::mux::Mux { runner: &self.runner, cli: dir.cli.clone(), server: dir.cli.with_file_name(super::mux::MUX_EXE), paths, base_env })
    }

    /// B2b：開在共用的 mux 裡（只在 use_mux 時由 open_staged 呼叫）。一條 `cli spawn --new-window` 開出窗格並印出窗格編號，
    /// 沒有 GUI、沒有等通訊檔。失敗分段同 open_staged：窗格還沒建立（找 mux、起 mux、spawn、解析編號）＝NotStarted；
    /// 建立之後（設標題、寫對照表）失敗＝Started，這時只關那一個窗格（kill-pane），絕不結束 mux 程序。
    /// 環境：下 cli 的程序先清空再只放白名單（run_clean，設計 11.2-5）。env 有給（夥伴視窗、pi）＝用給的；沒給（終端面板的 agy／grok）
    /// 在 mux 模式也只拿 child_env 白名單（決定：第 1 階段是繼承 ASN 的環境，mux 的窗格本來就拿不到 ASN 的環境，這裡明確收斂成白名單）
    #[allow(clippy::too_many_arguments)]
    pub(super) fn open_mux(&self, dir: &WezTermDir, profile: &str, cwd: PathBuf, command: &[String], env: Option<&EnvVars>, id: String, workspace: String, title: String, extra: &OpenExtra) -> Result<(String, u32), super::win_term::WinOpenError> {
        use super::mux;
        use super::win_term::WinOpenError::{NotStarted, Started};
        if command.is_empty() {
            return Err(NotStarted("沒有指定要執行的指令".into()));
        }
        if !wezterm::workspace_name_ok(&workspace) {
            return Err(NotStarted("workspace 名稱不合法".into()));
        }
        let base_env = mux_base_env();
        let m = self.mux_handle(dir, base_env.clone()).map_err(NotStarted)?;
        let paths = m.paths.clone();
        // 從確認 mux 活著到窗格開好，收空 mux 都不能動手
        let open_guard = m.open_lock().map_err(NotStarted)?;
        m.ensure().map_err(NotStarted)?;
        let Some((mux_pid, mux_at)) = m.live_pid() else {
            return Err(NotStarted("找不到終端服務的 pid 紀錄（不是 ASN 起的？），不在這個服務裡開窗格".into()));
        };
        let pane_env = env.cloned().unwrap_or_else(|| base_env.clone());
        // 登錄檔使用者變數（11.2-6）：只看名字。登錄檔的值會蓋過下 cli 時給的（B0 實測），所以這個窗格自己的變數（跟共用白名單不同的）
        // 若同名，夥伴會拿到錯的值：寧可不在 mux 裡開（NotStarted，呼叫端可退到原生主控台），也不悄悄給錯的。
        let reg = registry_env_names();
        let (_, secret_like) = mux::registry_conflicts(&reg, &pane_env);
        if let Some(n) = mux::pane_collisions(&reg, &pane_env, &base_env).first() {
            env_log(&format!("終端服務：使用者環境變數裡有 {n}，會蓋過這個窗格自己的設定，不在共用終端裡開"));
            return Err(NotStarted(format!("使用者環境變數裡已經有「{n}」，會蓋過這個夥伴自己的設定，所以沒有在共用終端裡開；請把它從使用者環境變數移除")));
        }
        if extra.kind.is_empty() && !secret_like.is_empty() {
            env_log(&format!("終端服務：使用者環境變數的 {} 會被帶進這個窗格（這種窗格不移除變數）", secret_like.join("、")));
        }
        let cwd_s = cwd.to_string_lossy().into_owned();
        let partner = super::open_wait::is_partner_window(profile, &extra.kind);
        let exit_nonce = super::open_wait::wraps_exit(profile, &extra.kind).then(new_nonce);
        let spawned_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
        let wrapped: Vec<String> = match &exit_nonce {
            Some(n) => wrap_opened(command, n, &pane_env, self.partner_shell, &extra.kind),
            None => command.to_vec(),
        };
        let mut sub: Vec<&str> = vec!["spawn", "--new-window", "--workspace", &workspace, "--cwd", &cwd_s, "--"];
        sub.extend(wrapped.iter().map(String::as_str));
        // 連 wezterm.exe 都起不來（RealRunner 回「無法執行…」）＝窗格一定沒開，可以退到原生主控台；
        // 逾時或回的不是窗格編號：窗格可能其實已經開了，當作已啟動（不讓呼叫端再開一份）
        let ran = self.runner.run_clean(&dir.cli, &mux::spawn_args(&sub), &mux::cli_env(&pane_env, &paths.sock), wezterm::CLI_TIMEOUT);
        // 逾時：窗格可能還在開，放掉鎖之前記下來，收空 mux 才不會關到它
        // 排隊等不到位子（cli_gate）時指令根本沒送出，跟執行檔起不來一樣：窗格一定沒開
        let unsure = matches!(&ran, Err(e) if !super::cli_gate::not_sent(e)) || matches!(&ran, Ok(o) if o.success && o.stdout.trim().parse::<u64>().is_err());
        if unsure {
            m.note_spawn_unsure();
        }
        let w = self.wez(dir);
        let recovered = if unsure { Some(spawn_recover::find_spawned(&w, &paths.sock, &id, exit_nonce.as_deref().filter(|_| partner))) } else { None };
        drop(open_guard);
        let was_recovered = matches!(recovered, Some(spawn_recover::Found::One(_)));
        let pane_id: u64 = match recovered {
            Some(spawn_recover::Found::One(p)) => {
                view_log(&format!("終端服務：開窗格回應不確定，用工作區找回窗格 {p}（編號 {id}）"));
                p
            }
            Some(other) => {
                let why = ran.err().unwrap_or_else(|| "回的不是窗格編號".into());
                let row = StoreTerm {
                    id: id.clone(),
                    profile: profile.to_string(),
                    pid: mux_pid,
                    started_ms: Some(mux_at),
                    pane_id: 0,
                    workspace: workspace.clone(),
                    title: title.clone(),
                    cwd: cwd_s.clone(),
                    send_granted: true,
                    kind: extra.kind.clone(),
                    engine: extra.engine.clone(),
                    session_id: extra.session_id.clone(),
                    mux: true,
                    exit_nonce: exit_nonce.clone(),
                    partner_id: None,
                };
                return Err(self.settle_unsure_spawn(other, row, &why));
            }
            None => {
                let out = ran.map_err(|e| if super::cli_gate::not_sent(&e) { NotStarted(e) } else { Started(e) })?;
                if !out.success {
                    return Err(NotStarted(format!("終端服務開不出窗格：{}", out.stderr.trim())));
                }
                out.stdout.trim().parse().map_err(|_| Started(format!("無法解析新窗格編號：{}", out.stdout.trim())))?
            }
        };
        let win = Window { gui_pid: mux_pid, sock: paths.sock, started_ms: Some(mux_at), mux: true };
        // 窗格已經開了：後面任何一步失敗都只關這一個窗格
        let close_pane = |why: String| -> super::win_term::WinOpenError {
            let r = match w.kill_pane(&win.sock, pane_id) {
                Ok(()) => Started(why),
                Err(e) => Started(format!("{why}（關閉剛開的窗格也失敗：{e}）")),
            };
            // 這可能是唯一一個窗格（夥伴一開就結束）：不留下空的 mux
            m.stop_if_empty("開窗失敗後沒有夥伴");
            r
        };
        if let Err(e) = w.set_tab_title(&win.sock, pane_id, &title) {
            if was_recovered {
                // 剛逾時的服務最容易在這一步再逾時：好不容易找回來的窗格不能因為標題沒設成就關掉。
                // 照常登記（對照表記著標題，之後接回時用記下的標題），原因只進 log
                view_log(&format!("終端服務：找回的窗格 {pane_id} 沒設成標題，照常登記（編號 {id}）：{e}"));
            } else {
                return Err(close_pane(format!("無法設定終端標題：{e}")));
            }
        }
        if let Some(n) = exit_nonce.as_ref().filter(|_| partner) {
            let name = extra.label.clone().unwrap_or_default();
            if let Some((code, screen)) = self.early_exit(&w, &win.sock, pane_id, n, &|| partner_session_started(&name, spawned_ms)) {
                let why = early_exit_failure(&DisplayName::new(&name), code, &screen, n);
                // close_pane 一律回 Started（關窗失敗的說明接在後面）；程式自己結束要換成 Exited，才不會套上「沒能記下這扇視窗」那句
                return Err(match close_pane(why) {
                    Started(m) => super::win_term::WinOpenError::Exited(m),
                    other => other,
                });
            }
        }
        {
            let mut g = self.inner.lock().unwrap();
            g.sessions.push(Session {
                id: id.clone(),
                profile: profile.to_string(),
                window: win.clone(),
                pane_id,
                workspace,
                title,
                cwd: cwd_s,
                send_granted: true,
                kind: extra.kind.clone(),
                engine: extra.engine.clone(),
                session_id: extra.session_id.clone(),
                exit_nonce: exit_nonce.clone(),
                partner_id: None,
            });
        }
        if let Err(e) = self.persist() {
            let removed = {
                let mut g = self.inner.lock().unwrap();
                let removed = doomed_rows(&g.sessions, |x| x == id);
                g.sessions.retain(|s| s.id != id);
                removed
            };
            log_rows_removed(&removed, "開窗格後對照表寫入失敗，撤回剛登記的列");
            let _ = self.persist();
            return Err(close_pane(format!("終端已啟動但對照表寫入失敗，已嘗試關閉窗格：{e}")));
        }
        Ok((id, win.gui_pid))
    }

    /// 剛開的夥伴窗格在 [`EARLY_EXIT_WATCH`] 內有沒有結束；有就回結束碼（見 [`wezterm::pane_exit_from_screen`]）。等待走 runner.sleep
    /// `started` 回 true＝這個夥伴已經確定起來了（claude 寫了工作階段記錄），不必再等滿時間。
    /// 一併回讀到結束碼時的整段畫面（窗格一收就沒了，Codex 等自己的錯誤句只在這裡；呼叫端寫進 ui.log，不放畫面）
    pub(super) fn early_exit(&self, w: &WezTerm<'_>, sock: &Path, pane_id: u64, nonce: &str, started: &dyn Fn() -> bool) -> Option<(i32, String)> {
        let polls = EARLY_EXIT_WATCH.as_millis() / EARLY_EXIT_POLL.as_millis();
        for _ in 0..polls {
            self.runner.sleep(EARLY_EXIT_POLL);
            if let Some(hit) = w.pane_exit_screen(sock, pane_id, Some(nonce)) {
                return Some(hit);
            }
            if started() {
                return None;
            }
        }
        None
    }
}

#[cfg(test)]
#[path = "on_model_tests.rs"]
mod on_model_tests;
