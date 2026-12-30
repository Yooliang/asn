//! 無視窗橋（asn-bridge）的主體：沒有 Tauri、沒有視窗，只跑內建收發室核心（收信、門鈴、名單回報、各引擎）。
//! 設計見 docs/design/LINUX-HEADLESS.md。執行檔 `src/bin/asn_bridge.rs` 只是呼叫這裡的 [`main_with`]。
//!
//! 資料夾：`ASN_HOME`（舊名 `IRORI_HOME`）→ `~/.asn` → 舊的 `~/.irori-relay`（規則寫在 `home.rs`）。
//! 金鑰、節點代號、anon 金鑰的讀法與電腦版同一份（`identity.rs`）：環境變數優先，其次資料夾裡的檔案；金鑰絕不進 log。
//! 結束碼：75 更新換好檔、要服務重新拉起（#2863）、0 正常結束、2 設定錯誤（找不到金鑰等）、3 另一個收信者在跑（單元檔用 `RestartPreventExitStatus=3 2` 不重啟）。

use std::io::Write;
use std::sync::Arc;

/// 解析後的命令
#[derive(Debug, PartialEq, Eq)]
pub enum Cmd {
    Help,
    Version,
    Run(RunOpts),
    /// 裝置授權登入：印短碼、等人在已登入的 ASN 核准、把金鑰存進資料夾
    Login(LoginOpts),
    /// 自我檢查：讀得到節點設定就結束碼 0（換上新版之前試跑用，#2863）
    SelfCheck,
    /// 遠端管理開關：on／off／status，以及手機可看（#2863）
    Remote(crate::headless_remote::RemoteCmd),
}

#[derive(Debug, PartialEq, Eq, Default, Clone)]
pub struct LoginOpts {
    /// 後端網址（沒給就看 ASN_RELAY_URL，再沒有用預設）
    pub url: Option<String>,
    /// 存金鑰的資料夾（沒給就看 ASN_HOME，再沒有用 ~/.asn）
    pub home: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Default, Clone)]
pub struct RunOpts {
    /// 只有引擎：不啟動 `claude -p` 收發室 worker
    pub engine_only: bool,
    /// 收件匣模式：不啟動 worker、不需 Aegis，收到的信存進 `<ASN_HOME>/inbox/inbox.jsonl`，由代理用 `asn-cli inbox` 讀、自己用 `asn-cli send` 回信
    pub inbox: bool,
    /// 自動回信模式：worker 自己當一個對外可收信的視窗（名字取 ASN_INBOX_NAME，預設節點代號），收到的信與群組訊息由它回答並寄回
    pub respond: bool,
}

const USAGE: &str = "用法：asn-bridge run [--engine-only | --inbox | --respond]\n       asn-bridge login [--url <後端網址>] [--home <資料夾>]\n       asn-bridge remote status | on | off | mobile on|off | perm on|off | handoff on|off | pair | bind | fingerprint | forget-phone <手機>\n\
  login          還沒有金鑰時用：印出短碼，請人在已登入的 ASN 輸入核准，金鑰自動存進資料夾的 <代號>.key（權限 600，不會顯示）\n\
  run            讀資料夾（ASN_HOME，預設 ~/.asn，舊的 ~/.irori-relay 也認）裡的節點金鑰，啟動內建的收發信核心（收信、門鈴、名單回報）\n\
  --engine-only  只有引擎：不啟動 claude -p 的自動回信 worker（也可設環境變數 ASN_BRIDGE_ENGINE_ONLY=1）\n\
  --inbox        收件匣模式：不啟動 worker、不需 Aegis；信先存進 <ASN_HOME>/inbox/inbox.jsonl（fsync 後才 ack），代理用 asn-cli inbox 讀、asn-cli send 回信\n\
                 （視窗名取 ASN_INBOX_NAME，預設節點代號；也可設環境變數 ASN_BRIDGE_INBOX=1）\n\
  --respond      自動回信模式：沒有互動視窗的 Linux 主機，讓內建 claude -p 自己當一個可收信的視窗（名單回報、收信、群組叫醒都由它回答並寄回；需已登入 claude）\n\
                 （視窗名取 ASN_INBOX_NAME，預設節點代號；也可設環境變數 ASN_RESPOND=1；與 --inbox、--engine-only 互斥）\n\
  remote         遠端管理開關（這台沒有設定頁，用它看現在的值）：\n\
\x20\x20\x20\x20remote status         列出遠端管理、手機可看、選項框傳到手機、自動交接現在是開還是關、怎麼改，這台的設備金鑰是否已登記為你本人，以及這台已配對的手機\n\
\x20\x20\x20\x20remote on|off         遠端管理改成全帳號，這台不能單獨改（請到手機或電腦版 ASN 的「設定 → 安全性」改）\n\
\x20\x20\x20\x20remote mobile on|off  手機可看改成全帳號，同上\n\
\x20\x20\x20\x20remote perm on|off    選項框傳到手機改成全帳號，同上\n\x20\x20\x20\x20remote handoff on|off 壓縮太多次就自動交接，只管這台；on 後面可以接壓縮次數（2～10）和總額度百分比（50～99），什麼都不接就列出現在的值；--engine-only、--inbox、--respond 不做自動交接\n\
\x20\x20\x20\x20remote pair           印出配對碼，讓手機第一次授權這台（已登記為本人時不用核對指紋；還沒登記時會印指紋請核對。請在 SSH 或本機終端執行，不要在夥伴視窗裡執行）\n\
\x20\x20\x20\x20remote bind           把這台的設備金鑰登記為你本人的設備：印出一組 8 碼短碼，請在已登入 ASN 的手機或電腦輸入核准，核准後你的電腦和手機連這台不用再核對指紋（請在 SSH 或本機終端執行，不要在夥伴視窗裡執行）\n\
\x20\x20\x20\x20remote fingerprint    只印這台的指紋（唯讀）\n\
\x20\x20\x20\x20remote forget-phone <手機>  忘記一支已配對的手機（設備名或節點代號，remote status 列得出來；或指紋前 4 碼以上，已登記為本人的手機 status 不印指紋），它之後要授權這台得重新配對\n\
  selfcheck      檢查這個執行檔在這台讀得到節點設定（更新換檔前試跑用）\n\
  --version      顯示版本\n\
  --help         顯示這段說明";

/// 說明文字（給測試核對用語）
pub fn usage() -> &'static str {
    USAGE
}

/// 解析命令列（不含程式名）。`env_engine_only`＝環境變數 ASN_BRIDGE_ENGINE_ONLY 的值
pub fn parse_args(args: &[String], env_engine_only: Option<&str>) -> Result<Cmd, String> {
    parse_args_env(args, env_engine_only, None)
}

/// 同上，另外帶環境變數 ASN_BRIDGE_INBOX 的值
pub fn parse_args_env(args: &[String], env_engine_only: Option<&str>, env_inbox: Option<&str>) -> Result<Cmd, String> {
    parse_args_envs(args, env_engine_only, env_inbox, None)
}

/// 同上，另外帶環境變數 ASN_RESPOND 的值
pub fn parse_args_envs(args: &[String], env_engine_only: Option<&str>, env_inbox: Option<&str>, env_respond: Option<&str>) -> Result<Cmd, String> {
    let mut it = args.iter();
    match it.next().map(String::as_str) {
        None | Some("-h") | Some("--help") | Some("help") => Ok(Cmd::Help),
        Some("-V") | Some("--version") | Some("version") => Ok(Cmd::Version),
        Some("login") => {
            let mut o = LoginOpts::default();
            while let Some(a) = it.next() {
                match a.as_str() {
                    "--url" => o.url = Some(it.next().ok_or("--url 後面要接網址")?.clone()),
                    "--home" => o.home = Some(it.next().ok_or("--home 後面要接資料夾")?.clone()),
                    other => return Err(format!("不認得的參數：{other}")),
                }
            }
            Ok(Cmd::Login(o))
        }
        Some("selfcheck") => Ok(Cmd::SelfCheck),
        Some("remote") => crate::headless_remote::parse(&it.cloned().collect::<Vec<_>>()).map(Cmd::Remote),
        Some("run") => {
            let mut o = RunOpts { engine_only: truthy(env_engine_only), inbox: truthy(env_inbox), respond: truthy(env_respond) };
            for a in it {
                match a.as_str() {
                    "--engine-only" => o.engine_only = true,
                    "--inbox" => o.inbox = true,
                    "--respond" => o.respond = true,
                    other => return Err(format!("不認得的參數：{other}")),
                }
            }
            if o.inbox && o.engine_only {
                return Err("--inbox 與 --engine-only 不能同時用".into());
            }
            if o.respond && (o.inbox || o.engine_only) {
                return Err("--respond 不能和 --inbox、--engine-only 同時用".into());
            }
            Ok(Cmd::Run(o))
        }
        Some(other) => Err(format!("不認得的子命令：{other}")),
    }
}

fn truthy(v: Option<&str>) -> bool {
    matches!(v.map(|s| s.trim().to_ascii_lowercase()).as_deref(), Some("1") | Some("true") | Some("yes") | Some("on"))
}

/// 資料夾解析（給測試與 `run` 共用）：base＝使用者家目錄，override_＝ASN_HOME 的值
pub fn resolve_home_at(base: &std::path::Path, override_: Option<&str>) -> crate::home::HomeInfo {
    crate::home::resolve_at(base, override_)
}

fn say(msg: &str) {
    // 標準錯誤寫不出去（例如 journal 斷線）時不能 panic 也不能一直重試：寫失敗就算了
    let _ = writeln!(std::io::stderr(), "{msg}");
}

/// 進入點：回傳結束碼
pub fn main_with(args: &[String]) -> i32 {
    let env_only = crate::envc::get("ASN_BRIDGE_ENGINE_ONLY");
    let env_inbox = crate::envc::get("ASN_BRIDGE_INBOX");
    let env_respond = crate::envc::get("ASN_RESPOND");
    match parse_args_envs(args, env_only.as_deref(), env_inbox.as_deref(), env_respond.as_deref()) {
        Ok(Cmd::Help) => {
            say(USAGE);
            0
        }
        Ok(Cmd::Version) => {
            let _ = writeln!(std::io::stdout(), "asn-bridge {}", env!("CARGO_PKG_VERSION"));
            0
        }
        Ok(Cmd::SelfCheck) => selfcheck(),
        Ok(Cmd::Run(o)) => run(o),
        Ok(Cmd::Login(o)) => login(o),
        Ok(Cmd::Remote(c)) => crate::headless_remote::run(c),
        Err(e) => {
            say(&format!("{e}\n{USAGE}"));
            2
        }
    }
}

/// `asn-bridge login`：結束碼 0 成功、1 沒成功（過期、連不上、被拒）、2 設定錯
fn login(o: LoginOpts) -> i32 {
    let url = crate::identity::base_url(o.url.or_else(|| crate::envc::get("ASN_RELAY_URL")));
    let dir = match o.home.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(h) => std::path::PathBuf::from(h),
        None => crate::home::resolve().primary,
    };
    let client = match reqwest::Client::builder().user_agent("asn-bridge-login/1").build() {
        Ok(c) => c,
        Err(_) => {
            say("asn-bridge：建不了網路連線");
            return 2;
        }
    };
    crate::rt::block_on(async move {
        match crate::device_login::login(&client, &url, &dir, &say, &crate::device_login::Keys::real()).await {
            Ok(id) => {
                say(&login_hint(&dir, &id));
                0
            }
            Err(e) => {
                say(&format!("asn-bridge login：{e}"));
                1
            }
        }
    })
}

/// login 會寫進家目錄的項目名（金鑰檔、節點代號檔），加上工作資料夾本身（空的不算舊電腦；裡面有東西另外由 data_dir 那一關擋）。
/// 判斷「全新」時這些不算「有東西」，否則先 login 再 run 的每一台新機器都會被當成舊電腦（#2863）。名單只收 login 自己寫的，其餘一律保守算舊電腦
fn login_written(node: &str) -> Vec<String> {
    let mut v = crate::device_login::saved_names(node);
    v.extend(crate::identity::work_dir(std::path::Path::new(""), node).file_name().map(|n| n.to_string_lossy().to_string()));
    v
}

fn work_written(work_dir: &std::path::Path) -> Vec<String> {
    let mut v = vec![crate::device_id::KEY_FILE.to_string(), crate::key_bind::KEY_STATE_FILE.to_string()];
    if crate::key_bind::log_is_bind_only(&work_dir.join("bridge.log")) {
        v.push("bridge.log".to_string());
    }
    v
}

fn move_person_files(home: &std::path::Path, node: &str, work_dir: &std::path::Path) {
    let said = crate::person::Person::of(home, node).move_in(crate::heartbeat::now_ms());
    let log = crate::bridge::core::BridgeLog::new(Some(work_dir.join("bridge.log")));
    for line in said {
        log.line(&line);
        say(&format!("asn-bridge：{line}"));
    }
}

fn prepare_work_dir(home: &crate::home::HomeInfo, node: &str, work_dir: &std::path::Path, now_ms: i64) -> Result<crate::first_run::Outcome, String> {
    let others: Vec<&std::path::Path> = std::iter::once(home.primary.as_path()).chain(home.fallback.as_deref()).collect();
    let o = crate::first_run::run_at_startup_ignoring(work_dir, &work_written(work_dir), &others, &login_written(node), None, now_ms);
    crate::private_fs::create_dir_all(work_dir).map_err(|e| e.to_string())?;
    let line = match &o {
        crate::first_run::Outcome::Fresh { switch: Ok(()), .. } => Some("新裝預設已套用（允許其他設備看這台的畫面與開關視窗）".to_string()),
        other => crate::first_run::log_line(other),
    };
    if let Some(line) = line {
        crate::bridge::core::BridgeLog::new(Some(work_dir.join("bridge.log"))).line(&format!("first-run: {line}"));
        say(&format!("asn-bridge：{line}"));
    }
    Ok(o)
}

fn login_hint(dir: &std::path::Path, id: &str) -> String {
    let work_dir = crate::identity::work_dir(dir, id);
    if crate::settings::account_security::known(&work_dir) != crate::settings::account_security::Known::Read {
        return "還沒從帳號讀到遠端管理的設定，橋跑起來連上後台就照帳號的值；要改請到手機或電腦版 ASN 的「設定 → 安全性」".into();
    }
    if crate::bridge::remote_management_on(&work_dir) {
        return "遠端管理已開啟（全帳號）；要關閉請到手機或電腦版 ASN 的「設定 → 安全性」改".into();
    }
    concat!("要從手機或電腦遠端管理這台，請", headless_on_hint!(), "（全帳號）").into()
}

fn selfcheck() -> i32 {
    match crate::identity::resolve_in(&crate::home::resolve()) {
        Ok(_) => 0,
        Err(e) => {
            say(&format!("asn-bridge：讀不到節點設定：{e}"));
            2
        }
    }
}

fn run(o: RunOpts) -> i32 {
    // 要在任何換檔之前記下自己在哪裡（改名之後系統回的路徑就不是原來那個了）；剛換上的新版從這裡開始限時確認（#2863）
    let install = crate::self_update::Install::here();
    install.on_start();
    let home = crate::home::resolve();
    let id = match crate::identity::resolve_in(&home) {
        Ok(i) => i,
        Err(e) => {
            say(&format!("asn-bridge：讀不到節點設定：{e}"));
            return 2;
        }
    };
    let work_dir = crate::identity::work_dir(&id.relay_home, &id.node);
    // 新裝預設要在建工作資料夾與寫任何東西之前判斷（#2863）；run_inbox 也從這裡進來，所以兩種模式都套得到
    if let Err(e) = prepare_work_dir(&home, &id.node, &work_dir, crate::heartbeat::now_ms() as i64) {
        say(&format!("asn-bridge：建不了工作資料夾：{e}"));
        return 2;
    }
    move_person_files(&id.relay_home, &id.node, &work_dir);
    crate::bridge::directory_snapshot::log_if_work_dir_outside_home(&work_dir);
    crate::settings::atomic::sweep_stale_in_background(vec![work_dir.clone(), id.relay_home.clone()]);
    let window = crate::default_window_name(&id.node);
    let relay = Arc::new(crate::relay::Relay::new(id.base_url.clone(), id.key.clone(), id.node.clone(), window));
    relay.set_owner_dir(work_dir.clone());
    crate::claude_login::set_log_dir(&work_dir);
    crate::launch::pretrust::set_log_dir(&work_dir);
    crate::cli::note::note_here();
    let anon_url = id.anon.as_deref().and_then(|a| crate::bell::ws_url(relay.base(), a));
    if o.inbox {
        return run_inbox(&id.node, &home.primary, work_dir, relay, anon_url, install);
    }
    relay.set_presence_kind("headless");

    let mut cfg = crate::bridge::core::Config::from_env(&id.node, work_dir.clone());
    cfg.data_dir = Some(work_dir.clone());
    windowless(&o, &mut cfg);
    if o.respond {
        let name = respond_name(&id.node);
        if name == cfg.mailbox_name {
            say(&format!("asn-bridge：自動回信的視窗名「{name}」不能和內部系統信箱同名，請改設 ASN_INBOX_NAME"));
            return 2;
        }
        // 回答要比單純轉交聰明：沒特別指定模型時用 sonnet（ASN_MAILBOX_MODEL 可改）
        if crate::envc::get("ASN_MAILBOX_MODEL").map(|s| s.trim().is_empty()).unwrap_or(true) {
            cfg.model = "sonnet".into();
        }
        say(&format!("asn-bridge：自動回信模式，視窗名「{name}」，模型 {}", cfg.model));
        cfg.respond = Some(name);
    }

    say(&format!("asn-bridge {} 啟動：節點 {}，資料夾 {}（引擎專用={}）", env!("CARGO_PKG_VERSION"), id.node, home.primary.display(), o.engine_only));
    say("asn-bridge：無視窗模式，主控台切換、UI 自動化、系統匣皆關閉");

    // 內建終端服務要在橋啟動前接好（橋啟動時把夥伴目錄交給它）。收件匣模式沒有橋核心、不會開窗，所以在上面就分出去了
    #[cfg(headless_term)]
    if wants_terminal(&o) {
        connect_terminal(&work_dir);
    }

    let launch = launch_env_for(&o, &work_dir);
    let view_wake = cfg.view_wake.clone();
    let perm_wake = cfg.perm_wake.clone();
    let (view_dir, view_node, view_url) = (work_dir.clone(), id.node.clone(), anon_url.clone());
    let track_url = anon_url.clone();
    crate::rt::block_on(async move {
        let running = match crate::bridge::start_with(cfg, relay.clone(), anon_url, launch) {
            Ok(r) => r,
            Err(crate::bridge::StartError::HeldBy(pid)) => {
                say(&format!("asn-bridge：另一個收信者（pid {pid}）已在跑，退出"));
                return 3;
            }
            Err(crate::bridge::StartError::Other(m)) => {
                say(&format!("asn-bridge：啟動失敗：{m}"));
                return 2;
            }
        };
        relay.set_bridge_running(true);
        let acct_log = Arc::new(crate::bridge::core::BridgeLog::new(Some(work_dir.join("bridge.log"))));
        let link = track_url.as_ref().and_then(|_| crate::link_run::start_logged(relay.clone(), &work_dir, Default::default(), Arc::new({ let log = acct_log.clone(); move |l| log.line(l) })));
        let catch = link.is_some().then(|| {
            let (relay, log) = (relay.clone(), acct_log.clone());
            crate::rt::spawn(async move { crate::catch_up::run_headless(relay, |l| log.line(l), crate::poll_pace::RESUME_EVERY).await })
        });
        let acct = crate::rt::spawn(crate::headless_acct::run(relay.clone(), acct_log, work_dir.clone()));
        let agent = crate::self_update::Agent::new(relay.clone(), install, work_dir.clone(), running.window_busy.clone());
        let restart = agent.restart.clone();
        init_perm_switch(perm_wake.is_some(), &work_dir);
        let presence = spawn_presence(&relay, agent, &work_dir);
        let tracking = track_url.map(|url| crate::presence_run::start_quiet(relay.clone(), url, view_node.clone()));
        let view = view_wake.and_then(|wake| start_view(&relay, view_dir, view_node, view_url, wake));
        let perm = perm_wake.and_then(|wake| start_perm(&relay, work_dir.clone(), wake));
        let key = view.is_none().then(|| crate::key_bind::spawn_publish(&relay, &work_dir));
        let code = wait_for_stop_or_update(&restart).await;
        acct.abort();
        link.into_iter().chain(catch).for_each(|t| t.abort());
        key.iter().for_each(|k| k.abort());
        say("asn-bridge：收到停止訊號，收尾中");
        presence.abort();
        if let Some(t) = tracking {
            t.abort();
        }
        if code != 0 {
            running.drain(std::time::Duration::from_secs(10)).await;
        }
        if let Some(v) = view {
            v.abort();
        }
        if let Some(p) = perm {
            p.abort();
        }
        relay.set_bridge_running(false);
        running.stop();
        if !crate::bridge::orphans::wait_stopping(std::time::Duration::from_secs(8)).await {
            say("asn-bridge：有子程序在時限內沒有收完");
        }
        code
    })
}

pub(crate) fn windowless(o: &RunOpts, cfg: &mut crate::bridge::core::Config) {
    (cfg.engine_only, cfg.report_asn_window, cfg.acct_wake) = (o.engine_only, false, true);
    (cfg.view_wake, cfg.view_gate, cfg.perm_wake) = (view_wake_for(o), Some(view_gate_for(o)), perm_wake_for(o));
}

fn spawn_presence(relay: &Arc<crate::relay::Relay>, agent: Arc<crate::self_update::Agent>, work_dir: &std::path::Path) -> crate::rt::JoinHandle<()> {
    let login = crate::login_phone::Agent::new(relay.clone(), work_dir.to_path_buf());
    login.reap_stale();
    crate::relay::spawn_headless(relay.clone(), move || {
        let (update, authorize) = (agent.clone(), login.clone());
        async move {
            update.on_report().await;
            authorize.on_report().await;
        }
    })
}

/// 遠端開窗、關閉、喚醒、詳情要用的本機環境（#2863 3c）：接內建終端服務的模式才給，和 [`connect_terminal`] 同一個判斷；
/// 給了橋核心才會建遠端開窗與夥伴遠端操作。`data_dir`＝橋的工作資料夾（bridge.json、啟動偏好都在這裡），與 `Config::data_dir` 同一個
fn launch_env_for(o: &RunOpts, data_dir: &std::path::Path) -> Option<Arc<dyn crate::bridge::launcher::LaunchEnv>> {
    (cfg!(headless_term) && wants_terminal(o)).then(|| Arc::new(crate::bridge::launcher::SystemEnv::new(data_dir.to_path_buf())) as Arc<dyn crate::bridge::launcher::LaunchEnv>)
}

/// 要不要輪詢別台的看畫面要求：和接內建終端同一個判斷（沒有內建終端就沒有看得到的東西）。回輪詢的叫醒鈴
fn view_wake_for(o: &RunOpts) -> Option<Arc<tokio::sync::Notify>> {
    (cfg!(headless_term) && wants_terminal(o)).then(Default::default)
}

/// 名單回報用的「能不能被看」：沒有輪詢的模式一律不能，其餘與電腦版同一個判斷
fn view_gate_for(o: &RunOpts) -> fn(&std::path::Path) -> bool {
    if view_wake_for(o).is_some() {
        crate::headless_view::headless_view_gate::can_be_viewed_headless
    } else {
        |_| false
    }
}

fn perm_wake_for(o: &RunOpts) -> Option<Arc<tokio::sync::Notify>> {
    (cfg!(headless_term) && wants_terminal(o)).then(Default::default)
}

pub(crate) fn perm_off(dir: &std::path::Path) -> bool {
    crate::bridge::perm_phone_off(dir, true)
}

#[cfg(headless_term)]
fn init_perm_switch(wanted: bool, dir: &std::path::Path) {
    crate::bridge::perm_needs_management();
    if wanted {
        crate::perm_remote::set_user_off(perm_off(dir));
    }
}

#[cfg(not(headless_term))]
fn init_perm_switch(_wanted: bool, _dir: &std::path::Path) { crate::bridge::perm_needs_management(); }

#[cfg(headless_term)]
fn start_perm(relay: &Arc<crate::relay::Relay>, work_dir: std::path::PathBuf, wake: Arc<tokio::sync::Notify>) -> Option<crate::rt::JoinHandle<()>> {
    let log = crate::bridge::core::BridgeLog::new(Some(work_dir.join("bridge.log")));
    let Some(terms) = crate::launch::term::global() else {
        log.line("perm: 內建終端沒有接上，這次不能把夥伴的選項框傳到手機");
        return None;
    };
    relay.set_caps_source(crate::perm_remote::ASK_SERVE_CAP, Arc::new(crate::perm_remote::serve_caps));
    let relay = relay.clone();
    Some(crate::rt::spawn(async move {
        let dir = work_dir.clone();
        crate::perm_remote::run_poller(relay, terms, work_dir, wake, move || {
            crate::perm_remote::set_user_off(perm_off(&dir));
            true
        })
        .await;
    }))
}

#[cfg(not(headless_term))]
fn start_perm(_relay: &Arc<crate::relay::Relay>, _work_dir: std::path::PathBuf, _wake: Arc<tokio::sync::Notify>) -> Option<crate::rt::JoinHandle<()>> {
    None
}

fn start_view(relay: &Arc<crate::relay::Relay>, data_dir: std::path::PathBuf, node: String, url: Option<String>, wake: Arc<tokio::sync::Notify>) -> Option<crate::rt::JoinHandle<()>> {
    let log = Arc::new(crate::bridge::core::BridgeLog::new(Some(data_dir.join("bridge.log"))));
    let Some(terms) = crate::launch::term::global() else {
        log.line("view: 內建終端沒有接上，這次不能讓別台看畫面或打字");
        return None;
    };
    let relay = relay.clone();
    Some(crate::rt::spawn(async move {
        let host = Arc::new(crate::headless_view::HeadlessPollHost { log, rt: tokio::runtime::Handle::current(), relay: relay.clone(), terms, data_dir: data_dir.clone(), net: url, key: crate::device_id::live::key, gate_note: Default::default() });
        crate::headless_view::serve(host, relay, data_dir, node, wake, crate::headless_view::headless_view_gate::verdict).await;
    }))
}

/// 自動回信模式給沒有互動視窗的主機用：不接終端服務，也就不會下載終端程式（#2863）
pub(crate) fn wants_terminal(o: &RunOpts) -> bool {
    !o.respond
}

/// 接上內建終端服務（#2863）。先試拿收信鎖：另一個收信者在跑時不去動它的終端對照表（拿不到就照舊由 `start_with` 回報）
#[cfg(headless_term)]
fn connect_terminal(work_dir: &std::path::Path) {
    connect_terminal_with(work_dir, crate::launch::term::start_headless);
}

/// [`connect_terminal`] 的本體，「接上」那一步由呼叫端給（測試看有沒有被叫到）
#[cfg(headless_term)]
pub(crate) fn connect_terminal_with(work_dir: &std::path::Path, start: impl FnOnce(&std::path::Path)) {
    use crate::bridge::lock::BridgeLock;
    match BridgeLock::take(work_dir) {
        Ok(lock) => {
            start(work_dir);
            lock.release();
        }
        Err(_) => elog!("asn-bridge：拿不到收信鎖，這次不接內建終端服務"),
    }
}

/// 自動回信模式的視窗名：ASN_INBOX_NAME（與收件匣模式同一個變數），沒設用節點代號
pub fn respond_name(node: &str) -> String {
    crate::envc::get("ASN_INBOX_NAME").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| node.to_string())
}

/// 收件匣模式啟動時寫進 bridge.log 的一行（#2832）。只收節點、視窗名、已知的信數：收件匣資料夾是完整路徑、含使用者的家目錄名，
/// 每次啟動都會寫，而記錄檔寫入時只遮 email；函式不收路徑，之後也就不會有人順手把它放進去
fn inbox_start_line(node: &str, label: &str, known: usize) -> String {
    format!("inbox mode starting node={node} window={label} known={known}")
}

/// 收件匣模式：不啟動 worker 與引擎，只收信存檔、回報名單。結束碼沿用：2 設定錯、3 另一個收信者在跑
fn run_inbox(node: &str, relay_home: &std::path::Path, work_dir: std::path::PathBuf, relay: Arc<crate::relay::Relay>, anon_url: Option<String>, install: crate::self_update::Install) -> i32 {
    use crate::bridge::{core::BridgeLog, lock};
    let base = crate::bridge::core::Config::from_env(node, work_dir.clone());
    let cfg = crate::inbox_mode::InboxCfg::from_env(node, relay_home, &base);
    let store = match crate::inbox_mode::InboxStore::open(&cfg.dir) {
        Ok(s) => s,
        Err(e) => {
            say(&format!("asn-bridge：建不了收件匣資料夾 {}：{e}", cfg.dir.display()));
            return 2;
        }
    };
    let lock = match lock::BridgeLock::take(&work_dir) {
        Ok(l) => l,
        Err(lock::LockError::HeldBy(pid)) => {
            say(&format!("asn-bridge：另一個收信者（pid {pid}）已在跑，退出"));
            return 3;
        }
        Err(lock::LockError::Io(m)) => {
            say(&format!("asn-bridge：拿不到收信鎖：{m}"));
            return 2;
        }
    };
    let log = Arc::new(BridgeLog::new(Some(work_dir.join("bridge.log"))));
    log.line(&inbox_start_line(node, &cfg.name, store.len()));
    say(&format!("asn-bridge {} 啟動（收件匣模式）：節點 {node}，視窗名 {}，信存在 {}", env!("CARGO_PKG_VERSION"), cfg.name, cfg.dir.display()));
    crate::rt::block_on(async move {
        let (wake, shutdown) = (Arc::new(tokio::sync::Notify::new()), Arc::new(tokio::sync::Notify::new()));
        let link = crate::inbox_mode::link::start_link(relay.clone(), &work_dir, cfg.inflow.clone(), log.clone());
        let bell = match anon_url {
            Some(url) => Some(crate::inbox_mode::spawn_bell(relay.clone(), url, wake.clone(), log.clone())),
            None => {
                log.line("no anon key: doorbell off, polling only");
                None
            }
        };
        // 在線與版本回報（#2865）：與電腦版同一個迴圈；更新請求自己更新（#2863），安裝請求回報「不能」
        let agent = crate::self_update::Agent::new(relay.clone(), install, work_dir.clone(), Arc::new(|| false));
        let restart = agent.restart.clone();
        let presence = spawn_presence(&relay, agent, &work_dir);
        let main = crate::rt::spawn(crate::inbox_mode::run_loop(relay.clone(), store, cfg, log.clone(), wake, shutdown.clone()));
        let acct = crate::rt::spawn(crate::headless_acct::run(relay.clone(), log.clone(), work_dir.clone()));
        let key = crate::key_bind::spawn_publish(&relay, &work_dir);
        let code = wait_for_stop_or_update(&restart).await;
        say("asn-bridge：收到停止訊號，收尾中");
        shutdown.notify_one();
        let _ = tokio::time::timeout(std::time::Duration::from_secs(3), main).await;
        acct.abort();
        key.abort();
        presence.abort();
        [bell, link].into_iter().flatten().for_each(|task| task.abort());
        lock.release();
        code
    })
}

/// 等停止訊號（回 0），或更新換好檔要重啟（回會被服務重新拉起的結束碼）
async fn wait_for_stop_or_update(restart: &tokio::sync::Notify) -> i32 {
    tokio::select! {
        _ = wait_for_stop() => 0,
        _ = restart.notified() => crate::self_update::RESTART_CODE,
    }
}

async fn wait_for_stop() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        match signal(SignalKind::terminate()) {
            Ok(mut term) => {
                tokio::select! {
                    _ = tokio::signal::ctrl_c() => {}
                    _ = term.recv() => {}
                }
            }
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
            }
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

#[cfg(test)]
#[path = "shell/headless_first_run_tests.rs"]
mod first_run_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn a(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[tokio::test]
    async fn _2863_更新換好檔_離開用會被服務拉起的結束碼() {
        let restart = tokio::sync::Notify::new();
        restart.notify_one();
        let code = wait_for_stop_or_update(&restart).await;
        assert_eq!(code, 75);
        assert!(![0, 2, 3].contains(&code), "2、3 是服務設定裡不重啟的結束碼");
        assert_eq!(parse_args(&a(&["selfcheck"]), None).unwrap(), Cmd::SelfCheck);
        assert!(usage().contains("selfcheck"), "搬安裝位置的腳本靠說明裡這個字判斷能不能自己更新");
    }

    #[test]
    fn 沒給參數或問說明就顯示說明() {
        assert_eq!(parse_args(&a(&[]), None).unwrap(), Cmd::Help);
        assert_eq!(parse_args(&a(&["--help"]), None).unwrap(), Cmd::Help);
        assert_eq!(parse_args(&a(&["-h"]), None).unwrap(), Cmd::Help);
    }

    /// 看畫面輪詢只在有內建終端的模式起；自動回信不起、名單上也照實報不能看。收件匣模式在 run() 更早就分出去了
    #[test]
    fn _2863_4_自動回信不輪詢看畫面_也不回報能看() {
        let respond = RunOpts { respond: true, ..Default::default() };
        assert!(view_wake_for(&respond).is_none(), "--respond 不啟動輪詢");
        assert!(perm_wake_for(&respond).is_none(), "--respond 不傳選項框");
        assert_eq!(perm_wake_for(&RunOpts::default()).is_some(), cfg!(headless_term), "run");
        assert_eq!(view_wake_for(&RunOpts::default()).is_some(), cfg!(headless_term), "run");
        assert_eq!(view_wake_for(&RunOpts { engine_only: true, ..Default::default() }).is_some(), cfg!(headless_term), "--engine-only");
        let d = tempfile::tempdir().unwrap();
        assert!(!view_gate_for(&respond)(d.path()));
        let prod = &crate::settings::src_scan::prod_source(include_str!("headless.rs"));
        assert!(prod.contains("windowless(&o, &mut cfg);") && prod.contains("view_wake.and_then(|wake| start_view("));
        assert_eq!(prod.matches("start_view(").count(), 2, "定義一次、呼叫一次");
        #[cfg(all(unix, headless_term))]
        {
            let ready = tempfile::tempdir().unwrap();
            std::fs::set_permissions(ready.path(), std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
            crate::device_id::load_or_create(ready.path(), &crate::auth::PlainFile).unwrap();
            crate::settings::account_security::put(ready.path(), "remote_launch", true).unwrap();
            assert!(view_gate_for(&RunOpts::default())(ready.path()), "條件齊備：名單回報可被看");
            crate::settings::account_security::put(ready.path(), "remote_launch", false).unwrap();
            assert!(!view_gate_for(&RunOpts::default())(ready.path()), "遠端管理關：名單回報不能被看");
        }
    }

    #[test]
    fn _2862_輪詢啟動那一行傳的是無視窗專用的判斷_不是電腦版的() {
        let prod = &crate::settings::src_scan::prod_source(include_str!("headless.rs"));
        let start = prod.split("fn start_view(").nth(1).unwrap().split("\n}\n").next().unwrap();
        assert!(start.contains("serve(") && start.contains("headless_view_gate::verdict"), "{start}");
        assert!(!start.contains("can_be_viewed_here"), "輪詢啟動不能改回電腦版的判斷");
    }

    #[test]
    fn _2863_3c_接終端的模式才接遠端開窗_自動回信不接() {
        crate::test_guard::isolate_launcher_file(); // 會建 SystemEnv，不能解析到本機真的啟動設定檔
        let d = tempfile::tempdir().unwrap();
        let of = |o: RunOpts| launch_env_for(&o, d.path()).is_some();
        assert_eq!(of(RunOpts::default()), cfg!(headless_term), "run");
        assert_eq!(of(RunOpts { engine_only: true, ..Default::default() }), cfg!(headless_term), "--engine-only");
        assert!(!of(RunOpts { respond: true, ..Default::default() }), "--respond 沒有終端");
        // 接線：run() 交給橋核心的就是這一份，不是寫死的 None
        let src = include_str!("headless.rs");
        assert!(src.contains(concat!("start_with(cfg, relay.clone(), anon_url, ", "launch)")) && src.contains(concat!("let launch = ", "launch_env_for(&o, &work_dir);")));
    }

    #[test]
    fn 版本() {
        assert_eq!(parse_args(&a(&["--version"]), None).unwrap(), Cmd::Version);
    }

    // #2832：收件匣模式每次啟動都寫這一行，只留節點、視窗名、已知信數；收件匣資料夾的完整路徑不進 bridge.log。
    // 接線（run_inbox 真的呼叫它、沒有另外把路徑寫進 log）由 test/rust/log-no-path-2832.test.mjs 守
    #[test]
    fn 收件匣模式啟動那行_只有節點視窗名信數() {
        assert_eq!(inbox_start_line("w02", "asn雯", 3), "inbox mode starting node=w02 window=asn雯 known=3");
    }

    #[test]
    fn run_預設會開收發室_worker() {
        assert_eq!(parse_args(&a(&["run"]), None).unwrap(), Cmd::Run(RunOpts::default()));
    }

    #[test]
    fn 旗標與環境變數都能開只有引擎() {
        assert_eq!(parse_args(&a(&["run", "--engine-only"]), None).unwrap(), Cmd::Run(RunOpts { engine_only: true, ..Default::default() }));
        assert_eq!(parse_args(&a(&["run"]), Some("1")).unwrap(), Cmd::Run(RunOpts { engine_only: true, ..Default::default() }));
        assert_eq!(parse_args(&a(&["run"]), Some("true")).unwrap(), Cmd::Run(RunOpts { engine_only: true, ..Default::default() }));
        assert_eq!(parse_args(&a(&["run"]), Some("0")).unwrap(), Cmd::Run(RunOpts::default()));
        assert_eq!(parse_args(&a(&["run"]), Some("")).unwrap(), Cmd::Run(RunOpts::default()));
    }

    #[test]
    fn 收件匣旗標與環境變數() {
        let inbox = RunOpts { inbox: true, ..Default::default() };
        assert_eq!(parse_args(&a(&["run", "--inbox"]), None).unwrap(), Cmd::Run(inbox.clone()));
        assert_eq!(parse_args_env(&a(&["run"]), None, Some("1")).unwrap(), Cmd::Run(inbox));
        assert_eq!(parse_args_env(&a(&["run"]), None, Some("0")).unwrap(), Cmd::Run(RunOpts::default()));
        assert!(parse_args(&a(&["run", "--inbox", "--engine-only"]), None).is_err());
    }

    #[test]
    fn 自動回信旗標與環境變數_與其他模式互斥() {
        let respond = RunOpts { respond: true, ..Default::default() };
        assert_eq!(parse_args(&a(&["run", "--respond"]), None).unwrap(), Cmd::Run(respond.clone()));
        assert_eq!(parse_args_envs(&a(&["run"]), None, None, Some("1")).unwrap(), Cmd::Run(respond));
        assert_eq!(parse_args_envs(&a(&["run"]), None, None, Some("0")).unwrap(), Cmd::Run(RunOpts::default()));
        assert!(parse_args(&a(&["run", "--respond", "--inbox"]), None).is_err());
        assert!(parse_args(&a(&["run", "--respond", "--engine-only"]), None).is_err());
        assert!(parse_args_envs(&a(&["run", "--inbox"]), None, None, Some("1")).is_err());
        assert!(parse_args_envs(&a(&["run"]), Some("1"), None, Some("1")).is_err());
        assert!(USAGE.contains("--respond"));
    }

    #[test]
    fn login_子命令與參數() {
        assert_eq!(parse_args(&a(&["login"]), None).unwrap(), Cmd::Login(LoginOpts::default()));
        assert_eq!(
            parse_args(&a(&["login", "--url", "http://x/relay", "--home", "/h"]), None).unwrap(),
            Cmd::Login(LoginOpts { url: Some("http://x/relay".into()), home: Some("/h".into()) })
        );
        assert!(parse_args(&a(&["login", "--url"]), None).is_err());
        assert!(parse_args(&a(&["login", "--bogus"]), None).is_err());
        assert!(USAGE.contains("asn-bridge login"));
    }

    #[test]
    fn 不認得的參數會報錯() {
        assert!(parse_args(&a(&["run", "--bogus"]), None).is_err());
        assert!(parse_args(&a(&["fly"]), None).is_err());
    }

    #[test]
    fn 資料夾_環境變數指定優先且不看舊位置() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(crate::home::LEGACY_NAME)).unwrap();
        std::fs::write(d.path().join(crate::home::LEGACY_NAME).join("x"), "1").unwrap();
        let h = resolve_home_at(d.path(), Some("/custom/dir"));
        assert_eq!(h.primary, PathBuf::from("/custom/dir"));
        assert!(h.fallback.is_none());
    }

    #[test]
    fn 資料夾_只有舊位置就用舊的() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(crate::home::LEGACY_NAME)).unwrap();
        let h = resolve_home_at(d.path(), None);
        assert_eq!(h.primary, d.path().join(crate::home::LEGACY_NAME));
    }

    #[test]
    fn 資料夾_都沒有就用新位置() {
        let d = tempfile::tempdir().unwrap();
        let h = resolve_home_at(d.path(), None);
        assert_eq!(h.primary, d.path().join(".asn"));
        let h2 = resolve_home_at(d.path(), Some("   "));
        assert_eq!(h2.primary, d.path().join(".asn"));
    }

    #[test]
    fn 資料夾_新舊都有而舊的有內容_用舊的新的當後備() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join(".asn")).unwrap();
        std::fs::create_dir_all(d.path().join(crate::home::LEGACY_NAME)).unwrap();
        std::fs::write(d.path().join(crate::home::LEGACY_NAME).join("aegis.key"), "x").unwrap();
        let h = resolve_home_at(d.path(), None);
        assert_eq!(h.primary, d.path().join(crate::home::LEGACY_NAME));
        assert_eq!(h.fallback, Some(d.path().join(".asn")));
    }

    #[test]
    fn 核心模組不得直接用_tauri() {
        const GUI_ONLY: &[&str] = &[
            "presence.rs", "input_consent.rs", "lib.rs", "main.rs", "rt.rs", "headless.rs", "account.rs", "ads.rs", "tray.rs", "updater.rs", "wins.rs", "shot.rs", "tts.rs", "stt.rs", "usage.rs", "cloud_invite.rs", "android.rs",
            "claude_mod.rs", "claude_accounts.rs", "codex_accounts.rs", "dialog.rs", "desktop.rs", "tests.rs", "claude_auth.rs", "projects.rs", "web_idle.rs", "account_security.rs",
            "relaunch.rs", "fp_show.rs", "account_switch.rs", "guard.rs",
            "ask_local.rs", "webview_watch.rs", "ui_scale_cmds.rs", "fixed.rs", "desk_note.rs", "fit_screen.rs",
        ];
        fn walk(dir: &std::path::Path, out: &mut Vec<PathBuf>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(&p, out);
                } else if p.extension().map(|x| x == "rs").unwrap_or(false) {
                    out.push(p);
                }
            }
        }
        let mut files = vec![];
        walk(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src"), &mut files);
        assert!(files.len() > 40, "掃到的檔案太少，路徑可能不對");
        let mut bad = vec![];
        for f in &files {
            let name = f.file_name().unwrap().to_string_lossy().to_string();
            // 子資料夾裡的 tests.rs 等測試檔、agent_tools 的指令包裝（cfg_attr）也不算
            let in_tests = f.components().any(|c| c.as_os_str() == "tests");
            // lib/ 底下是 lib.rs 切出來的子模組（命令與視窗版的東西），跟 lib.rs 一樣算視窗版專屬
            let in_lib_parts = f.components().any(|c| c.as_os_str() == "lib");
            if GUI_ONLY.contains(&name.as_str()) || in_tests || in_lib_parts {
                continue;
            }
            let text = std::fs::read_to_string(f).unwrap();
            for (n, line) in text.lines().enumerate() {
                let t = line.trim_start();
                if t.starts_with("//") {
                    continue;
                }
                let code = t.split("//").next().unwrap_or("");
                let uses = code.contains("tauri::") || code.contains("use tauri") || code.contains("tauri_plugin");
                let gated = code.contains("cfg_attr(feature = \"gui\"");
                if uses && !gated {
                    bad.push(format!("{}:{}", f.display(), n + 1));
                }
            }
        }
        assert!(bad.is_empty(), "核心模組不得直接用 tauri（改用 crate::rt）：{bad:?}");
    }
}
