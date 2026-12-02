use super::config::{build_spawn_spec, check_launch, load_launch_config, LaunchReq};
use super::profiles::LaunchMode;
use crate::launch::LocalLaunchReq;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use crate::nowin::NoWindow;
use std::process::{Command, Stdio};

const NO_WORK_DIR: &str = "這台電腦還沒登入，不能開背景夥伴；請先登入";

pub fn partner_launch_local(_node: &str, work_dir: &Path, data_dir: &Path, req: LocalLaunchReq) -> Result<Value, String> {
    if req.profile.is_empty() || req.name.is_empty() || req.cwd.is_empty() {
        return Err("請填寫模型、名字與工作資料夾".into());
    }
    let mut config = load_launch_config()?;
    super::cwds::grant_local_cwd(&mut config, &req.cwd, &crate::identity::home_dir(), data_dir)?;
    let mut launch_req = LaunchReq {
        profile: &req.profile,
        name: &req.name,
        cwd: req.cwd.clone(),
    };
    check_launch(&config, &mut launch_req, &[], now_ms())?;
    let prof = config.profiles.get(&req.profile).ok_or_else(|| "沒有這個啟動設定".to_string())?;
    // 經 pi 指定提供者與模型：只有 pi 的 profile 收；名稱不合法或只給一個就直接報錯
    let pi_model_args = super::pi_models::model_args(&req.pi_provider, &req.pi_model)?;
    if !pi_model_args.is_empty() && prof.engine != "pi" {
        return Err("只有經 pi 開的夥伴能指定提供者與模型".into());
    }
    let model_plan = launch_model_plan(prof.engine.as_str(), prof.mode == LaunchMode::Background, &req.model)?;
    if model_plan != ModelPlan::None && !pi_model_args.is_empty() {
        return Err("經 pi 開的夥伴請用 pi 的模型，不能另外指定型號".into());
    }
    // 開窗之前先查這台電腦上有沒有同名而且還活著的夥伴：有就沿用、切到前景，不另開第二個（issue #596）
    if prof.mode != LaunchMode::Background {
        let live = super::console::live_partner_pid(prof.engine.as_str(), &req.name);
        // 同名夥伴視窗開著、還在等本人按確認（還沒有 sessions 檔，上面查不到）：也不另開第二個（#1636）
        if live.is_none() && super::awaiting::real_holds_name(&req.name, false) {
            return Err(super::awaiting::name_taken_msg(&req.name));
        }
        if let Some(mut out) = existing_partner_reply(live, || super::console::bring_partner_to_front(prof.engine.as_str(), &req.name)) {
            // 對話框填了開場訊息：夥伴已經在跑，不會再收到開場訊息，明說沒送出
            if !req.first_message.trim().is_empty() {
                out["initial_dropped"] = json!(true);
            }
            if matches!(model_plan, ModelPlan::Open(_)) {
                out["model_note"] = json!(super::codex_open::MODEL_NOT_APPLIED_NOTE);
            }
            return Ok(out);
        }
    }
    super::pretrust::ensure_claude_cwd_trusted(prof.engine.as_str(), &launch_req.cwd);

    if prof.mode == LaunchMode::Background {
        // 還沒有節點金鑰時工作資料夾是空路徑：佇列檔會寫到目前目錄，而且沒有橋會去讀（#859）
        if work_dir.as_os_str().is_empty() {
            return Err(NO_WORK_DIR.to_string());
        }
        // 選了型號：跟著佇列項目走，工作者建起來就用它，啟動成功才記下（重開 ASN 也照這個型號）；同遠端開窗
        let model = match &model_plan {
            ModelPlan::Record(m) => Some(m.as_str()),
            _ => None,
        };
        enqueue_background(work_dir, &req.profile, &req.name, &launch_req.cwd, model)?;
        return Ok(json!({ "ok": true, "mode": "background", "queued": true }));
    }

    let display_bg = req.display == "background";
    let (command, mut args, cwd) = build_spawn_spec(&config, &launch_req)?;
    // pi：互動式，一律前台；載入收信擴充、名字環境變數、第一句話都在 pi.rs 組好（找不到擴充就報錯，不開一個不會收信的 pi）
    if prof.engine == "pi" {
        args.extend(pi_model_args);
        let files = crate::identity::relay_home().join("pi-first");
        let plan = super::pi::plan(&req.name, &args, super::pi::resolve_ext_state(), &req.first_message, &files, now_ms())?;
        // 優先開在 ASN 自帶的終端（#475，能切前景／背景）；沒有或開不起來就用原生主控台，note 是給使用者看的說明
        let opened = super::pi_term::open_pi_real(&req.name, &command, &plan.args, &cwd, super::pi::hidden_for("pi", display_bg), &plan.env)?;
        let mut out = json!({ "ok": true, "mode": "window", "pid": opened.pid, "resumed": false, "display": "foreground", "first_message_sent": !req.first_message.trim().is_empty() });
        if let Some(n) = opened.note {
            out["note"] = json!(n);
        }
        return Ok(out);
    }
    if let ModelPlan::Arg(m) = &model_plan {
        args = with_model_arg(&args, m);
    }
    // 預設接續同名夥伴上一段對話（issue #82）；沒有舊對話才新開
    let resumed = if req.fresh { None } else { super::resume::apply_resume_real(&mut args, &command, prof.engine.as_str(), &req.name, &launch_req.cwd)? };
    // Codex 沒有「新名字就開新對話」的寫法：由唯一出口先決定接舊或開新、建好對話，再用代號接續（#2485）
    // 型號（只有 Codex 視窗會有）一起交給出口：新建對話才帶給 thread/start，接舊對話不套用並回報
    let codex_model = match &model_plan {
        ModelPlan::Open(m) => Some(m.as_str()),
        _ => None,
    };
    let codex = super::codex_open::apply_codex_open_real(&mut args, &command, prof.engine.as_str(), &req.name, &launch_req.cwd, req.fresh, codex_model)?;
    let resumed = codex.resumed.or(resumed);
    // 同一位夥伴剛被別條路（開機接回、終端服務中斷接回、另一次喚醒）開了、視窗還沒上線：不開第二個（登記見 opening.rs）
    if !super::opening::claim(resumed.as_deref().unwrap_or(""), &req.name) {
        return Err(format!("{}，請稍候幾秒再看名單", super::opening::BUSY));
    }
    let opened = match start_window_noted(&req.name, &command, &args, &cwd, display_bg) {
        Ok(o) => o,
        Err(e) => {
            super::opening::release(resumed.as_deref().unwrap_or(""), &req.name);
            return Err(e);
        }
    };
    let mut out = json!({
        "ok": true,
        "mode": "window",
        "pid": opened.pid,
        "resumed": resumed.is_some(),
        "display": if display_bg { "background" } else { "foreground" }
    });
    // 選了型號卻沒有套用（接續舊對話）：開窗結果帶一句白話，畫面照既有的開窗提示顯示
    if codex.model_ignored {
        out["model_note"] = json!(super::codex_open::MODEL_NOT_APPLIED_NOTE);
    }
    // 自帶終端開不起來、改用一般視窗：只在第一次提示（見 win_term）
    if let Some(n) = opened.note {
        out["note"] = json!(n);
    }
    Ok(out)
}

/// 同名夥伴已在跑時的回覆；沒有（None）就照常開新的。
/// `live`＝同名而且還活著的夥伴 pid；`bring` 把它切到前景，回 `{ok, reason?}`。
/// 切前景失敗仍回 existing:true 並附原因，不另開一個。
pub(crate) fn existing_partner_reply(live: Option<u32>, bring: impl FnOnce() -> Value) -> Option<Value> {
    let pid = live?;
    let r = bring();
    let mut out = json!({ "ok": true, "existing": true, "mode": "window", "pid": pid });
    if r.get("ok").and_then(Value::as_bool) != Some(true) {
        let why = r.get("reason").and_then(Value::as_str).unwrap_or("無法切到前景");
        out["reason"] = json!(why);
    }
    Some(out)
}

/// 開新夥伴選了型號要怎麼帶（#539 之四）
#[derive(Debug, PartialEq)]
pub(crate) enum ModelPlan {
    /// 沒選（照原本的開法）
    None,
    /// Claude 視窗：啟動參數帶 `--model <代號>`
    Arg(String),
    /// 內建通道（背景）工作者：放進佇列項目，建工作者時套用，啟動成功才記下
    Record(String),
    /// Codex 視窗（#2353 第④階段）：不加 `-m` 啟動參數，型號交給 codex_open 出口，建新對話時帶給 thread/start；
    /// 接續舊對話時出口不套用，開窗結果帶一句白話說明
    Open(String),
}

/// 型號要怎麼帶：空＝不指定；代號只收英數與 . _ -（英數開頭、60 字內）；
/// 背景模式（Gemini 等內建通道）放進佇列項目；視窗：Claude 收 `--model`；Codex 型號走 codex_open 出口（建新對話時帶給 thread/start，不加 `-m`）
pub(crate) fn launch_model_plan(engine: &str, background: bool, model: &str) -> Result<ModelPlan, String> {
    let m = model.trim();
    if m.is_empty() {
        return Ok(ModelPlan::None);
    }
    // Codex 視窗的型號是直接給 thread/start 的，只驗統一規則（model_id）；其他家仍用較窄的 acp_models::valid_model
    let format_ok = if !background && engine == "codex" { crate::model_id::valid_model_id(m) } else { crate::bridge::engines::acp_models::valid_model(m) };
    if !format_ok {
        return Err("型號代號格式不對（只能用英數與 . _ -）".into());
    }
    if background {
        return Ok(ModelPlan::Record(m.to_string()));
    }
    match engine {
        // 只認明寫 "claude"：沒寫 engine 的自訂 profile 不知道是什麼程式，不補 --model
        "claude" => Ok(ModelPlan::Arg(m.to_string())),
        "codex" => Ok(ModelPlan::Open(m.to_string())),
        _ => Err("這個廠牌開新夥伴時不能指定型號".into()),
    }
}

/// 把啟動參數裡原有的 `--model <值>`／`--model=<值>` 拿掉，最後補上 `--model <代號>`（profile 自己寫了 --model 也以這次選的為準）
pub(crate) fn with_model_arg(args: &[String], model: &str) -> Vec<String> {
    let mut out = strip_model_args(args);
    out.push("--model".into());
    out.push(model.to_string());
    out
}

/// 拿掉啟動參數裡所有的 `--model <值>`／`--model=<值>`
fn strip_model_args(args: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::with_capacity(args.len() + 1);
    let mut skip = false;
    for a in args {
        if skip {
            skip = false;
            continue;
        }
        if a == "--model" {
            skip = true;
            continue;
        }
        if a.starts_with("--model=") {
            continue;
        }
        out.push(a.clone());
    }
    out
}

/// 遠端指定型號時的啟動參數（只有 Claude 視窗用）：先驗代號（統一規則，不信任後台已驗過）、再組參數。
/// profile 自己寫的 `--model` 一律拿掉，最後補單一參數 `--model=<值>`，所以整串裡只會有一個 `--model`。
/// 代號不合格、或不是明寫 claude 的 profile，一律回中文原因，不退回預設型號
pub(crate) fn remote_model_args(engine: &str, args: &[String], model: &str) -> Result<Vec<String>, String> {
    if !crate::model_id::valid_model_id(model) {
        return Err(MODEL_BAD.into());
    }
    match engine {
        "claude" => {
            let mut out = strip_model_args(args);
            out.push(format!("--model={model}"));
            Ok(out)
        }
        "" => Err(MODEL_NO_ENGINE.into()),
        _ => Err(MODEL_NO_VENDOR.into()),
    }
}

/// 遠端開窗最後要執行的啟動參數：沒指定型號＝原樣交回；有指定＝照 [`remote_model_args`] 組（先驗再組，只剩一個 `--model=<值>`）。
/// `start_remote_window` 一律經這個函式套型號（原始碼守門測試會確認）
pub(crate) fn final_remote_args(engine: &str, args: &[String], model: Option<&str>) -> Result<Vec<String>, String> {
    match model {
        Some(m) => remote_model_args(engine, args, m),
        None => Ok(args.to_vec()),
    }
}

pub(crate) const MODEL_BAD: &str = "型號代號格式不對，請重新選一次";
pub(crate) const MODEL_NO_ENGINE: &str = "這個啟動設定沒有寫明是哪一家，不能指定型號，請不要選型號再開一次";
pub(crate) const MODEL_NO_VENDOR: &str = "這個廠牌開新夥伴時不能指定型號，請不要選型號再開一次";

/// 遠端開窗怎麼開（#931）：把「放不放背景」跟「接不接續真實的對話」拆開。
/// 以前一個 hidden 兩件事一起管（背景＝測試用＝不查對話檔），正式路徑要背景開又要接續對話，所以分成三個欄位。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RemoteShow {
    /// 開在共用終端服務（自帶終端）時放背景
    pub in_term: bool,
    /// 退回原生主控台時放背景
    pub in_console: bool,
    /// 接續同名夥伴上一段對話（會查真實的對話檔）；只有測試用的隱藏視窗是 false
    pub real_resume: bool,
}

impl RemoteShow {
    /// 正式：背景與否由呼叫端照這台的設定決定（[`super::win_term::remote_hidden`]）；退回原生主控台一律前台（免得開了看不到）；一律接續對話
    pub fn real(background: bool) -> RemoteShow {
        RemoteShow { in_term: background, in_console: false, real_resume: true }
    }
    /// 測試用：整個藏起來、不查真實的對話檔
    #[allow(dead_code)]
    pub fn test_hidden() -> RemoteShow {
        RemoteShow { in_term: true, in_console: true, real_resume: false }
    }
}

/// 遠端開視窗（內建收發室橋）用：驗證（profile、名字、白名單、上限）都已在呼叫端做完，
/// 這裡只做「自動信任資料夾 → 依本機設定組命令 → 開視窗」。指令只來自本機的 profile，遠端只決定 profile 名、名字與資料夾。
/// show＝顯示方式與要不要接續對話（見 [`RemoteShow`]）。回傳視窗的 PID（自帶終端＝GUI；退路主控台＝承載的 PowerShell）。
/// pi_args＝經 pi 的 --provider／--model（呼叫端已驗過格式與這台 pi 列得出來；只有 pi 的 profile 收）
/// model＝遠端指定的型號（沒指定＝None）：只有 Claude 視窗收，組成單一參數 `--model=<值>`（見 [`remote_model_args`]）；與 pi 的參數不並存
pub fn start_remote_window(config: &super::config::LaunchConfig, profile: &str, name: &str, cwd: &str, show: RemoteShow, pi_args: &[String], model: Option<&str>) -> Result<u32, String> {
    let prof = config.profiles.get(profile).ok_or_else(|| "沒有這個啟動設定".to_string())?;
    if !pi_args.is_empty() && prof.engine != "pi" {
        return Err("只有經 pi 開的夥伴能指定提供者與模型".into());
    }
    if let Some(m) = model {
        if prof.engine == "pi" || !pi_args.is_empty() {
            return Err("經 pi 開的夥伴請用 pi 的提供者與模型，不能另外指定型號".into());
        }
        // 先驗再開：型號用不上就整個不開（不先去信任資料夾）
        remote_model_args(&prof.engine, &[], m)?;
    }
    // 沒寫 engine 的自訂 profile 與 Node 橋相同，視為 Claude（空 engine 的判斷在 pretrust 裡）
    super::pretrust::ensure_claude_cwd_trusted(&prof.engine, cwd);
    let req = LaunchReq { profile, name, cwd: cwd.to_string() };
    let (command, mut args, cwd) = build_spawn_spec(config, &req)?;
    // pi：同本機開窗，載入收信擴充、帶名字環境變數（找不到擴充就報錯，不開一個不會收信的 pi）。第一句話由橋在視窗出現後經收發室送進去
    if prof.engine == "pi" {
        args.extend(pi_args.iter().cloned());
        let files = crate::identity::relay_home().join("pi-first");
        let plan = super::pi::plan(name, &args, super::pi::resolve_ext_state(), "", &files, now_ms())?;
        return super::pi_term::open_pi_real(name, &command, &plan.args, &cwd, false, &plan.env).map(|o| o.pid);
    }
    args = final_remote_args(&prof.engine, &args, model)?;
    // 同本機開窗：預設接續同名夥伴上一段對話（背景開也一樣）；只有測試用的隱藏視窗不查真實的對話檔
    if show.real_resume {
        super::resume::apply_resume_real(&mut args, &command, if prof.engine.is_empty() { "claude" } else { prof.engine.as_str() }, name, &cwd.to_string_lossy())?;
        // Codex：同本機開窗，由唯一出口先決定接舊或開新、建好對話再用代號接續（#2485）
        // 遠端這一版不開放 Codex 指定型號（remote_model_args 會先擋掉），這裡一律不帶
        super::codex_open::apply_codex_open_real(&mut args, &command, prof.engine.as_str(), name, &cwd.to_string_lossy(), false, None)?;
    }
    start_window_split(name, &command, &args, &cwd, show.in_term, show.in_console)
}

/// 重開機後自動接回一位 Claude 夥伴（#767）：用本機的 Claude 視窗 profile，換上它原本的權限旗標，指定對話編號接回。
/// 資料夾要在允許清單內；不走開新夥伴的每小時上限（這是本機的開機流程，不是遠端要求，一次要接回的可能超過上限）。回視窗 PID
///
/// 回 (視窗 PID, 實際用的名字)：名字問 `resume_name` 出口（對話現名優先，#2493），可能和 `name`（存檔名）不同；
/// 視窗標題、「正在開」登記、等上線都要用回的名字
pub fn start_resumed_window(config: &super::config::LaunchConfig, work_dir: &Path, name: &str, cwd: &str, session: &str, perm: &[String], hidden: bool) -> Result<(u32, String), String> {
    let plan = plan_resumed_window(config, None, name, cwd, session, perm)?;
    let used = plan.rn.name.clone();
    // 現名可能和存檔名不同：開之前用現名再查一次，被另一段對話的活視窗用著就不開第二個同名視窗。
    // 名單顯示開關打開之後，活視窗的 ASN 用的名字也算佔用（`live_seen_as`；存檔 `work_dir` 只在開關開著時才讀，關著只比現名）
    let show = crate::bridge::name_gate::display_effective();
    let known = show.then(|| crate::bridge::known::Known::load(&work_dir.join(crate::bridge::known::KNOWN_FILE), crate::heartbeat::now_ms()));
    let live = super::resume_name::live_seen_as(super::resume_name::live_windows_real(), &used, show, |sid| known.as_ref().and_then(|k| k.last_good_for(sid)));
    super::resume_name::ensure_name_free(&live, &used, session)?;
    let req = &plan;
    super::pretrust::ensure_claude_cwd_trusted("claude", &req.cwd);
    // 別條路（本人喚醒、開機接回、終端服務中斷接回）剛開了同一位、還沒上線：不開第二個。開失敗要解除，不然本人之後手動喚醒會被擋
    if !super::opening::claim(session, &used) {
        return Err(super::opening::BUSY.to_string());
    }
    let opened = start_window(&used, &plan.command, &plan.args, &plan.spawn_cwd, hidden);
    if opened.is_err() {
        super::opening::release(session, &used);
    }
    opened.map(|pid| (pid, used))
}

/// 接回要開的視窗（還沒開）：指令、啟動參數、資料夾與名字結果
pub(crate) struct ResumedPlan {
    pub command: String,
    pub args: Vec<String>,
    pub spawn_cwd: PathBuf,
    /// 要信任的資料夾（去掉 \\?\ 前綴）；`spawn_cwd` 是開窗用的
    pub cwd: String,
    pub rn: super::resume_name::ResumeName,
}

/// 接回前的檢查與組參數（不開視窗，測試走到最後的啟動參數）。`projects_root`＝None 用真實的 Claude 設定資料夾
pub(crate) fn plan_resumed_window(config: &super::config::LaunchConfig, projects_root: Option<&Path>, name: &str, cwd: &str, session: &str, perm: &[String]) -> Result<ResumedPlan, String> {
    // canonical_launch_cwd 遇到不存在的路徑會原樣交回（不報錯），所以要另外確認資料夾還在
    let canon = super::config::canonical_launch_cwd(cwd).ok().filter(|p| p.is_dir()).ok_or_else(|| format!("原本的工作資料夾（{cwd}）已經不存在或不能用"))?;
    if !config.cwd_allow.contains(&canon) {
        return Err(format!("原本的工作資料夾（{cwd}）不在允許清單內"));
    }
    let profile = super::auto_resume::claude_profile(config).ok_or("這台電腦沒有可用的 Claude 啟動設定")?;
    let req = LaunchReq { profile: &profile, name, cwd: strip_verbatim_prefix(&canon.to_string_lossy()) };
    let (command, args, spawn_cwd) = build_spawn_spec(config, &req)?;
    // 名字與帶不帶 -n 由唯一出口決定（resumed_args 內問 resume_name），這裡不再用存檔名組 -n
    let (args, rn) = super::auto_resume::resumed_args(&command, &args, session, perm, projects_root, &req.cwd, name)?;
    Ok(ResumedPlan { command, args, spawn_cwd, cwd: req.cwd, rn })
}

/// 接手使用者自己開的 pi（0.2 A5）：用本機 pi 的啟動設定、載入收信擴充、帶名字，在原本的資料夾用 --session 接回同一段對話。
/// 驗證（名字、白名單、上限）由呼叫端做完；指令只來自本機的 pi profile。回外層視窗的 PID
pub fn start_pi_session(config: &super::config::LaunchConfig, name: &str, cwd: &str, session_file: &str) -> Result<u32, String> {
    let req = LaunchReq { profile: "pi", name, cwd: cwd.to_string() };
    let (command, mut args, cwd) = build_spawn_spec(config, &req)?;
    args.extend(["--session".to_string(), session_file.to_string()]);
    let files = crate::identity::relay_home().join("pi-first");
    let plan = super::pi::plan(name, &args, super::pi::resolve_ext_state(), "", &files, now_ms())?;
    super::pi_term::open_pi_real(name, &command, &plan.args, &cwd, false, &plan.env).map(|o| o.pid)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 排進背景夥伴的佇列。model＝遠端指定的型號（沒指定＝None，佇列項目就沒有這個鍵）：型號跟著項目走，工作者建立時優先採用
pub(crate) fn enqueue_background(work_dir: &Path, profile: &str, name: &str, cwd: &str, model: Option<&str>) -> Result<(), String> {
    let file = work_dir.join("partner-queue.jsonl");
    if let Some(p) = file.parent() {
        std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
    }
    let mut item = json!({ "profile": profile, "name": name, "cwd": cwd });
    if let Some(m) = model {
        item["model"] = json!(m);
    }
    let line = serde_json::to_string(&item).map_err(|e| e.to_string())?;
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&file)
        .map_err(|e| e.to_string())?;
    writeln!(f, "{line}").map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg_attr(windows, allow(dead_code))]
fn quote_arg(a: &str) -> String {
    if !a.is_empty() && !a.chars().any(|c| c.is_whitespace() || c == '"') {
        return a.to_string();
    }
    format!("\"{}\"", a.replace('\\', "\\\\").replace('"', "\\\""))
}

/// 開夥伴視窗的唯一入口（0.2.0 第 1 階段，設計 1.1）：開新夥伴（本機／遠端）、接回對話、換模型重開、改名退路、接班換手都經這裡。
/// Windows：先開在 ASN 自帶的 WezTerm（寫進對照表），找不到或開不起來才開原生主控台。參數照呼叫端給的，一個字都不改。
pub(super) fn start_window(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool) -> Result<u32, String> {
    start_window_noted(title, command, args, cwd, hidden).map(|o| o.pid)
}

/// 同 [`start_window`]，另外帶回「改用一般視窗」的提示（只有第一次有，給開新夥伴的畫面顯示）
pub(super) fn start_window_noted(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool) -> Result<super::win_term::Opened, String> {
    #[cfg(windows)]
    {
        start_window_windows(title, command, args, cwd, hidden, hidden)
    }
    #[cfg(not(windows))]
    {
        let _ = title;
        start_window_unix(command, args, cwd, &[]).map(|pid| super::win_term::Opened { pid, note: None })
    }
}

/// 同 [`start_window`]，但自帶終端與退路主控台的顯示方式分開給（遠端開新夥伴用，見 [`RemoteShow`]）
pub(super) fn start_window_split(title: &str, command: &str, args: &[String], cwd: &Path, in_term: bool, in_console: bool) -> Result<u32, String> {
    #[cfg(windows)]
    {
        start_window_windows(title, command, args, cwd, in_term, in_console).map(|o| o.pid)
    }
    #[cfg(not(windows))]
    {
        let _ = (title, in_term, in_console);
        start_window_unix(command, args, cwd, &[])
    }
}

/// 直接開原生主控台（不試自帶終端），另外在視窗裡先設好額外的環境變數（pi 的 ASN_PI_NAME）。
/// 只給經 pi 的退路用：pi_term 已經先試過自帶終端了（見 pi_term）
pub(super) fn start_console_window_env(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool, env: &[(String, String)]) -> Result<u32, String> {
    #[cfg(windows)]
    {
        start_console_window_windows(title, command, args, cwd, hidden, env)
    }
    #[cfg(not(windows))]
    {
        let _ = (title, hidden);
        start_window_unix(command, args, cwd, env)
    }
}

/// Windows 開窗點：環境先過 child_env（金鑰類變數、繼承來的 CLAUDE* 都不帶進視窗），交給自帶終端；退路開原生主控台（同樣 env_clear＋child_env）
#[cfg(windows)]
/// hidden＝開在自帶終端時要不要放背景；console_hidden＝退回原生主控台時要不要放背景（重開時兩者不同，見 [`start_window_relaunch`]）
fn start_window_windows(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool, console_hidden: bool) -> Result<super::win_term::Opened, String> {
    let env = super::win_term::term_env(super::config::child_env(), &[]);
    let spec = super::win_term::spec_for(title, command, args, hidden, env);
    let dir = std::path::PathBuf::from(strip_verbatim_prefix(&cwd.to_string_lossy()));
    super::win_term::open_window_real(&dir, &spec, &|| start_console_window_windows(title, command, args, cwd, console_hidden, &[]))
}

/// 收發室重開／接回的視窗（喚醒、換模型重開、改名的退路、換班接手都經 switch::real_launch 進來，#906）：
/// 這次執行在用共用終端服務，就開在背景（要看畫面從 ASN 的終端圖示看）；沒有服務、或退回原生主控台，一律前台，免得開了看不到
pub(super) fn start_window_relaunch(title: &str, command: &str, args: &[String], cwd: &Path) -> Result<u32, String> {
    // 重開的是原本那段對話的資料夾；Claude 才需要先標成已信任（codex 等其他引擎的指令不是 claude，會略過）
    super::pretrust::ensure_claude_command_cwd_trusted(command, cwd);
    #[cfg(windows)]
    {
        // ASN 剛啟動時終端設定還在載：先等它載好（有上限，在這個背景執行緒睡），不然會把「還沒載入」當成「關掉」直接開原生主控台（#1698）
        super::win_term::clear_native_why();
        super::win_term::wait_term_config_real();
        let (in_term, in_console) = super::win_term::relaunch_hidden(super::win_term::term_server_active());
        start_window_windows(title, command, args, cwd, in_term, in_console).map(|o| o.pid)
    }
    #[cfg(not(windows))]
    {
        start_window(title, command, args, cwd, false)
    }
}

/// PowerShell 單引號字串（內部單引號加倍），整串都是字面值，不會展開 $ 或反引號。
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn ps_quote(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('\'');
    for c in s.chars() {
        out.push(c);
        // PowerShell 把彎單引號 U+2018、U+2019、U+201A、U+201B 也當單引號：路徑或訊息裡有它們也要加倍，否則字串會提前結束
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            out.push(c);
        }
    }
    out.push('\'');
    out
}

/// 去掉 Windows 的長路徑前綴（canonicalize 會加）；不少 CLI 對它處理不一致，工作資料夾也會被當成不同的專案路徑。
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn strip_verbatim_prefix(p: &str) -> String {
    if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    p.strip_prefix(r"\\?\").unwrap_or(p).to_string()
}

/// 視窗裡實際執行的腳本：設標題、跑指令、指令結束後印出結束碼並停住，讓錯誤訊息看得到而不是視窗一閃就沒。
/// 啟動失敗（找不到檔案等）也會把錯誤原文印在視窗裡。
#[cfg_attr(not(windows), allow(dead_code))]
fn build_window_script(title: &str, command: &str, args: &[String]) -> String {
    build_window_script_env(title, command, args, &[])
}

/// 環境變數名只收大寫英數與底線（不合的丟掉，避免被塞進腳本）
#[cfg_attr(not(windows), allow(dead_code))]
fn env_lines(env: &[(String, String)]) -> String {
    env.iter()
        .filter(|(k, _)| !k.is_empty() && k.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_'))
        .map(|(k, v)| format!("$env:{k} = {}\n", ps_quote(v)))
        .collect()
}

/// 程式結束後把終端機的特殊模式關掉：滑鼠追蹤（1000／1002／1003）、滑鼠座標格式（1005／1006／1015）、焦點事件（1004）、
/// 貼上括號（2004），再把游標顯示回來。pi 這類全螢幕程式被「關閉」直接結束時來不及自己還原，
/// 不關的話之後移動滑鼠，PowerShell 會一直印出「[555;102;30M」這種字。
#[cfg_attr(not(windows), allow(dead_code))]
const TERMINAL_RESET_PS: &str = "$esc = [char]27; [Console]::Write((@('?1000l', '?1002l', '?1003l', '?1005l', '?1006l', '?1015l', '?1004l', '?2004l', '?25h') | ForEach-Object { $esc + '[' + $_ }) -join '')";

#[cfg_attr(not(windows), allow(dead_code))]
fn build_window_script_env(title: &str, command: &str, args: &[String], env: &[(String, String)]) -> String {
    build_window_script_marked(title, command, args, env, None)
}

/// 退路主控台程式結束時留給 ASN 看的結束標記：`marker`（檔案路徑）與 `nonce` 都給了，腳本在程式結束後（印「程式已結束」之前）
/// 把 `[asn-exit <暗號> <結束碼>]` 寫進那個檔案（格式與 mux 窗格的 [`exit_marker`] 相同，ASN 用同一個解析讀）。
/// 原生主控台沒有重導向，拿不到程式的輸出原文，只有結束碼；寫不進去（路徑不能寫）就算了，不影響視窗
#[cfg_attr(not(windows), allow(dead_code))]
fn build_window_script_marked(title: &str, command: &str, args: &[String], env: &[(String, String)], marker: Option<(&Path, &str)>) -> String {
    let marker_line = match marker {
        Some((path, nonce)) => {
            let nonce: String = nonce.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
            format!("try {{ [IO.File]::WriteAllText({}, ('[asn-exit {nonce} ' + $code + ']')) }} catch {{}}\n", ps_quote(&path.to_string_lossy()))
        }
        None => String::new(),
    };
    let env_set = env_lines(env);
    let mut call = format!("& {}", ps_quote(command));
    for a in args {
        call.push(' ');
        call.push_str(&ps_quote(a));
    }
    format!(
        "try {{ $Host.UI.RawUI.WindowTitle = {title} }} catch {{}}\n\
         {env_set}\
         $code = 0\n\
         try {{\n\
         {call}\n\
         $code = $LASTEXITCODE\n\
         }} catch {{\n\
         Write-Host ('[ASN] 無法啟動：' + $_.Exception.Message) -ForegroundColor Red\n\
         $code = -1\n\
         }}\n\
         {marker_line}\
         {reset}\n\
         Write-Host ''\n\
         Write-Host ('[ASN] 程式已結束（結束碼 ' + $code + '）。上面如果有錯誤訊息請截圖回報；關閉這個視窗即可。') -ForegroundColor Yellow\n",
        title = ps_quote(title),
        env_set = env_set,
        call = call,
        marker_line = marker_line,
        reset = TERMINAL_RESET_PS
    )
}

/// -EncodedCommand 要的格式：UTF-16LE 的 Base64，中文、空白與引號都不必再跳脫。
#[cfg_attr(not(windows), allow(dead_code))]
fn encode_ps_command(script: &str) -> String {
    use base64::Engine;
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// mux 窗格裡的結束標記：夥伴程式結束後印這一行（`nonce` 是開窗時隨機產生、記在對照表那一列的）。
/// WezTerm 的 Hold 不會把「程式結束」寫進 mux 的畫面緩衝（實測 get-text 只有程式自己的輸出），所以由 ASN 自己留標記。
pub(crate) fn exit_marker(nonce: &str, code: i32) -> String {
    format!("[asn-exit {nonce} {code}]")
}

/// 照 Windows 的命令列規則（CommandLineToArgvW）組一個參數：空字串 → `""`；不含空白與 `"` 的原樣；
/// 其餘用雙引號包住，`"` 前面的反斜線數量乘 2 再加 1（再接 `"`），結尾的反斜線乘 2，其他反斜線照原樣。
pub(crate) fn win_cmdline_arg(a: &str) -> String {
    if a.is_empty() {
        return "\"\"".into();
    }
    if !a.chars().any(|c| matches!(c, ' ' | '\t' | '\n' | '\u{b}' | '"')) {
        return a.to_string();
    }
    let mut out = String::with_capacity(a.len() + 2);
    out.push('"');
    let mut slashes = 0usize;
    for c in a.chars() {
        match c {
            '\\' => slashes += 1,
            '"' => {
                out.extend(std::iter::repeat('\\').take(slashes * 2 + 1));
                out.push('"');
                slashes = 0;
            }
            _ => {
                out.extend(std::iter::repeat('\\').take(slashes));
                out.push(c);
                slashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat('\\').take(slashes * 2));
    out.push('"');
    out
}

/// 多個參數接成一條命令列（不含程式本身）
pub(crate) fn win_cmdline(args: &[String]) -> String {
    args.iter().map(|a| win_cmdline_arg(a)).collect::<Vec<_>>().join(" ")
}

/// 命令列第 0 個是不是 cmd（只看檔名）、第 1 個是不是 /c 或 /k
fn is_cmd_switch(argv: &[String]) -> bool {
    let stem = argv.first().map(|p| p.rsplit(['\\', '/']).next().unwrap_or(p).to_ascii_lowercase());
    matches!(stem.as_deref(), Some("cmd") | Some("cmd.exe")) && argv.get(1).is_some_and(|a| a.eq_ignore_ascii_case("/c") || a.eq_ignore_ascii_case("/k"))
}

/// 要交給 ProcessStartInfo 的命令列（不含程式本身）。
/// 一般程式照 [`win_cmdline`]。`cmd /c <程式> <參數…>` 要特別處理：cmd 對 /c 後面的字串有自己的去引號規則
/// （第一個字元是引號時，除非「剛好兩個引號、中間沒有 &<>()@^| 特殊字元、有空白、而且是個存在的執行檔」，
/// 否則會把第一個和最後一個引號拿掉），路徑含空白或括號（Program Files (x86)）又帶別的引號參數就會被拆錯。
/// 所以整串外面再包一層引號，cmd 拿掉的就是這一層，裡面原樣。
pub(crate) fn mux_cmdline(argv: &[String]) -> String {
    if is_cmd_switch(argv) {
        let inner = win_cmdline(&argv[2..]);
        return if inner.is_empty() { argv[1].clone() } else { format!("{} \"{}\"", argv[1], inner) };
    }
    if argv.len() > 1 { win_cmdline(&argv[1..]) } else { String::new() }
}

/// 交給包裝殼之前先把指令解析好：ProcessStartInfo 不像 `&` 會找 PATHEXT，也不能直接跑 .ps1。
/// 裸名（沒有路徑、沒有副檔名）照 `path`（窗格的 PATH）與 .exe／.cmd／.bat／.ps1 的順序找；找不到就原樣交出去，由包裝殼明確回無法啟動。
/// .ps1 改由 PowerShell 跑。其他照舊
pub(crate) fn resolve_for_wrap(argv: &[String], path: Option<&str>, is_file: &dyn Fn(&Path) -> bool) -> Vec<String> {
    let Some(first) = argv.first() else { return Vec::new() };
    let bare = !first.contains(['\\', '/']) && Path::new(first).extension().is_none();
    let mut prog = first.clone();
    if bare {
        let hit = path.unwrap_or("").split(';').filter(|d| !d.is_empty()).find_map(|d| {
            ["exe", "cmd", "bat", "ps1"].iter().map(|e| Path::new(d.trim_matches('"')).join(format!("{first}.{e}"))).find(|p| is_file(p))
        });
        if let Some(p) = hit {
            prog = p.to_string_lossy().into_owned();
        }
    }
    let rest = argv[1..].iter().cloned();
    if prog.to_ascii_lowercase().ends_with(".ps1") {
        return ["powershell.exe", "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"].iter().map(|s| s.to_string()).chain(std::iter::once(prog)).chain(rest).collect();
    }
    std::iter::once(prog).chain(rest).collect()
}

/// 開在 mux 窗格裡的夥伴：外面包一層 PowerShell，跑完原指令後印 [`exit_marker`]。
/// 全部走 -EncodedCommand（UTF-16LE Base64），中文路徑與引號不必跳脫。
/// 原指令不用 `&` 呼叫：PowerShell 5.1 傳原生參數會壞（雙引號、空字串、結尾反斜線，順序也亂）。
/// 改用 ProcessStartInfo，命令列由這裡照 Windows 規則（[`mux_cmdline`]）組好；程式路徑與命令列都放成單引號字面值。
/// 沒有重導向，子程序沿用窗格的主控台。不用 -NoExit：程式結束、標記印完後承載就結束，窗格靠 exit_behavior=Hold 留著。
///
/// 印標記那段放在 `finally`：夥伴和包裝殼共用同一個主控台，按 Ctrl+C 時 PowerShell 會停掉管線，
/// `WaitForExit()` 之後的語句不會跑，catch 也接不到；`$code` 先設成 STATUS_CONTROL_C_EXIT（-1073741510，被中斷），
/// finally 裡程序已結束拿得到 ExitCode 才覆蓋。
///
/// 環境：包裝殼自己是 `powershell -ExecutionPolicy Bypass`，PowerShell 啟動時會在自己的環境裡加 PSExecutionPolicyPreference 與
/// 擴充 PSModulePath，子程序會繼承到。PSExecutionPolicyPreference 一律移除；PSModulePath 還原成窗格開窗時給的值
/// （`ps_module_path`，沒給就移除），夥伴看到的環境跟沒包裝時一樣。
pub(crate) fn mux_wrapped_argv(argv: &[String], nonce: &str, ps_module_path: Option<&str>) -> Vec<String> {
    mux_wrapped_argv_env(argv, nonce, ps_module_path, &[])
}

/// 同上，另外從夥伴的環境移除 `remove` 這些名字（WezTerm 從使用者環境變數帶進窗格、原生主控台不會給的，見 mux::wrapper_removals）。只用名字，不碰值
pub(crate) fn mux_wrapped_argv_env(argv: &[String], nonce: &str, ps_module_path: Option<&str>, remove: &[String]) -> Vec<String> {
    let prog = argv.first().map(String::as_str).unwrap_or("");
    let rest = mux_cmdline(argv);
    let module_line = match ps_module_path {
        Some(v) => format!("$psi.EnvironmentVariables['PSModulePath'] = {}", ps_quote(v)),
        None => "$psi.EnvironmentVariables.Remove('PSModulePath')".to_string(),
    };
    let remove_lines: String = remove.iter().map(|n| format!("$psi.EnvironmentVariables.Remove({})\n", ps_quote(n))).collect();
    let script = format!(
        "$code = -1073741510\n\
         $p = $null\n\
         try {{\n\
         $psi = New-Object Diagnostics.ProcessStartInfo {prog}, {rest}\n\
         $psi.UseShellExecute = $false\n\
         $psi.EnvironmentVariables.Remove('PSExecutionPolicyPreference')\n\
         {module_line}\n\
         {remove_lines}\
         $p = [Diagnostics.Process]::Start($psi)\n\
         $p.WaitForExit()\n\
         $code = $p.ExitCode\n\
         }} catch {{\n\
         Write-Host ('[ASN] 無法啟動：' + $_.Exception.Message) -ForegroundColor Red\n\
         $code = -1\n\
         }} finally {{\n\
         try {{ if ($null -ne $p -and $p.HasExited) {{ $code = $p.ExitCode }} }} catch {{}}\n\
         {reset}\n\
         Write-Host ''\n\
         Write-Host ('[ASN] 程式已結束（結束碼 ' + $code + '）') -ForegroundColor DarkGray\n\
         Write-Host ('[asn-exit {nonce} ' + $code + ']') -ForegroundColor Black -BackgroundColor Black\n\
         }}\n",
        prog = ps_quote(prog),
        rest = ps_quote(&rest),
        reset = TERMINAL_RESET_PS
    );
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    vec![format!(r"{root}\System32\WindowsPowerShell\v1.0\powershell.exe"), "-NoLogo".into(), "-NoProfile".into(), "-ExecutionPolicy".into(), "Bypass".into(), "-EncodedCommand".into(), encode_ps_command(&script)]
}

/// Linux／macOS 的夥伴窗格包裝殼（對應上面 Windows 的 PowerShell 版）：用 `/bin/sh`，程式結束後印 [`exit_marker`] 與結束碼。
/// 原指令**不進腳本文字**，而是當 `sh -c` 的位置參數（`"$@"`）原樣傳進去，所以空白、單引號、`$`、反引號、換行都不需要跳脫，也不可能被當成 shell 語法。
/// `trap : INT`：按 Ctrl+C 時夥伴自己（預設處理）被中斷，殼不跟著死，照樣印標記（對應 Windows 版的 finally）。
/// `remove`：從夥伴環境拿掉的變數名（只收合法的 shell 變數名，其他略過）。結束碼：被信號結束是 128+信號，找不到指令是 127
pub(crate) fn mux_wrapped_argv_sh(argv: &[String], nonce: &str, remove: &[String]) -> Vec<String> {
    let nonce: String = nonce.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let valid = |n: &&String| !n.is_empty() && !n.starts_with(|c: char| c.is_ascii_digit()) && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    let unset: String = remove.iter().filter(valid).map(|n| format!("unset {n}\n")).collect();
    let reset = r"printf '\033[?1000l\033[?1002l\033[?1003l\033[?1005l\033[?1006l\033[?1015l\033[?1004l\033[?2004l\033[?25h'";
    let script = format!(
        "trap : INT\n{unset}\"$@\"\ncode=$?\n{reset}\nprintf '\\n[ASN] 程式已結束（結束碼 %s）\\n' \"$code\"\nprintf '[asn-exit {nonce} %s]\\n' \"$code\"\nexit \"$code\"\n"
    );
    ["/bin/sh".to_string(), "-c".to_string(), script, "asn-wrap".to_string()].into_iter().chain(argv.iter().cloned()).collect()
}

/// 外層 PowerShell（承載視窗）的參數字串：-NoExit 讓視窗留著。
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn window_launcher_args(title: &str, command: &str, args: &[String]) -> String {
    window_launcher_args_env(title, command, args, &[])
}

#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn window_launcher_args_env(title: &str, command: &str, args: &[String], env: &[(String, String)]) -> String {
    window_launcher_args_marked(title, command, args, env, None)
}

/// 同上，另外讓視窗在程式結束時寫結束標記（見 [`build_window_script_marked`]）
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn window_launcher_args_marked(title: &str, command: &str, args: &[String], env: &[(String, String)], marker: Option<(&Path, &str)>) -> String {
    let enc = encode_ps_command(&build_window_script_marked(title, command, args, env, marker));
    format!("-NoLogo -NoProfile -NoExit -ExecutionPolicy Bypass -EncodedCommand {enc}")
}

/// 結束標記檔超過這麼久還在 temp 裡就清掉（開窗後 ASN 只盯 5 秒，之後使用者結束程式時包裝殼照樣會寫，ASN 已不在看）
#[cfg_attr(not(windows), allow(dead_code))]
const EXIT_MARKER_MAX_AGE: std::time::Duration = std::time::Duration::from_secs(24 * 3600);

/// 是不是 ASN 自己留的標記檔名：`asn-exit-<32 位小寫十六進位暗號>.txt`，其他一律不是
#[cfg_attr(not(windows), allow(dead_code))]
fn is_exit_marker_name(name: &str) -> bool {
    name.strip_prefix("asn-exit-")
        .and_then(|r| r.strip_suffix(".txt"))
        .is_some_and(|n| n.len() == 32 && n.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c)))
}

/// 清掉 `dir` 裡檔名符合 [`is_exit_marker_name`]、修改時間比 `now` 早超過 `max_age` 的標記檔（純函式：目錄與現在時間由外面給）。
/// 只動符合檔名的一般檔案；刪不掉就略過。回（刪掉幾個, 失敗的說明各一行給 log）。不擋開窗
#[cfg_attr(not(windows), allow(dead_code))]
fn sweep_old_exit_markers(dir: &Path, now: std::time::SystemTime, max_age: std::time::Duration) -> (usize, Vec<String>) {
    let (mut removed, mut failed) = (0, Vec::new());
    let Ok(rd) = std::fs::read_dir(dir) else { return (0, failed) };
    for ent in rd.flatten() {
        let name = ent.file_name().to_string_lossy().into_owned();
        if !is_exit_marker_name(&name) {
            continue;
        }
        let Ok(meta) = ent.metadata() else { continue };
        let old = meta.is_file() && meta.modified().ok().and_then(|m| now.duration_since(m).ok()).is_some_and(|age| age > max_age);
        if !old {
            continue;
        }
        match std::fs::remove_file(ent.path()) {
            Ok(()) => removed += 1,
            Err(e) => failed.push(format!("清舊的結束標記檔 {name} 失敗：{e}")),
        }
    }
    (removed, failed)
}

/// 退路主控台開窗後盯結束標記檔：[`EARLY_EXIT_WATCH`](super::term::EARLY_EXIT_WATCH) 內讀到 `[asn-exit <暗號> <碼>]` 就回結束碼；
/// `started` 回 true（夥伴已寫工作階段記錄）就提早放行。等待與讀檔都由外面傳入（測試用假時鐘與假檔案）。
/// 包裝殼在程式結束後仍把視窗留著，所以「程序消失」不能當訊號，要看這個標記
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) fn watch_console_exit(nonce: &str, sleep: &dyn Fn(std::time::Duration), read: &dyn Fn() -> Option<String>, started: &dyn Fn() -> bool) -> Option<i32> {
    let polls = super::term::EARLY_EXIT_WATCH.as_millis() / super::term::EARLY_EXIT_POLL.as_millis();
    for _ in 0..polls {
        sleep(super::term::EARLY_EXIT_POLL);
        if let Some(code) = read().and_then(|t| super::wezterm::pane_exit_from_screen(&t, nonce)) {
            return Some(code);
        }
        if started() {
            return None;
        }
    }
    None
}

/// 解析啟動器的 stdout／stderr，得到外層視窗的 PID；失敗時把原文帶進錯誤。
#[cfg_attr(not(windows), allow(dead_code))]
fn parse_launcher_output(stdout: &str, stderr: &str, success: bool) -> Result<u32, String> {
    if let Ok(pid) = stdout.trim().parse::<u32>() {
        if pid > 0 {
            return Ok(pid);
        }
    }
    let detail = [stderr.trim(), stdout.trim()]
        .iter()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect::<Vec<_>>()
        .join("\n");
    let detail: String = detail.chars().take(600).collect();
    let head = if success { "Start-Process 沒有回傳 PID" } else { "開不起來" };
    if detail.is_empty() {
        Err(head.to_string())
    } else {
        Err(format!("{head}：{detail}"))
    }
}

/// 退路：原生主控台（#476 的開法；0.2.0 起只在自帶終端找不到或開不起來時用）。
/// 回傳的 PID 是「承載視窗的 PowerShell」，不是 claude 本身（claude 是它的子程序、共用同一個主控台）。
/// 主控台顯示／隱藏另外靠 ~/.claude/sessions 依名字找 claude 的 PID，不依賴這個值。
#[cfg(windows)]
fn start_console_window_windows(title: &str, command: &str, args: &[String], cwd: &Path, hidden: bool, env: &[(String, String)]) -> Result<u32, String> {
    // 退路一律用 Windows 原生主控台開（#476）：明確交給 conhost.exe，不管這台的預設終端機是什麼。
    // Windows Terminal 的所有視窗共用同一個程序，只要使用者開著別的 WT 視窗，ASN 開的夥伴就無法單獨切前景／背景；
    // 原生主控台一個程序一扇視窗，現有的切換本來就支援。
    // 失敗要大聲：舊版 Start-Process 出錯時 PowerShell 仍以結束碼 0 離開、stdout 空白、stderr 被丟掉，
    // 使用者只看到「沒有回傳 PID」。這裡 Stop + catch，錯誤原文走 stderr 並以結束碼 1 回報。
    let script = r#"
$ErrorActionPreference = 'Stop'
$a = $env:ASN_LAUNCH_ARGS; $d = $env:ASN_LAUNCH_DIR; $w = $env:ASN_LAUNCH_STYLE
Remove-Item env:ASN_LAUNCH_ARGS, env:ASN_LAUNCH_DIR, env:ASN_LAUNCH_STYLE, env:IRORI_LAUNCH_ARGS, env:IRORI_LAUNCH_DIR, env:IRORI_LAUNCH_STYLE -ErrorAction SilentlyContinue
if (-not $w) { $w = 'Normal' }
try {
  $c = $env:SystemRoot + '\System32\conhost.exe'
  $ps = $env:SystemRoot + '\System32\WindowsPowerShell\v1.0\powershell.exe'
  $p = Start-Process -FilePath $c -ArgumentList ('"' + $ps + '" ' + $a) -WorkingDirectory $d -WindowStyle $w -PassThru
  # 回傳承載視窗的 PowerShell（conhost 的子程序），跟以前一樣；等不到就回 conhost 自己
  $id = $p.Id
  for ($i = 0; $i -lt 30; $i++) {
    $k = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.Id) and Name='powershell.exe'" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($k) { $id = $k.ProcessId; break }
    Start-Sleep -Milliseconds 100
  }
  if ($id -eq $p.Id) { [Console]::Error.WriteLine('等不到 conhost 底下的 powershell，回傳 conhost 的 PID') }
  [Console]::Out.Write($id)
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
"#;
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let ps = format!("{root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    let cwd_s = strip_verbatim_prefix(&cwd.to_string_lossy());
    let style = if hidden { "Hidden" } else { "Normal" };
    // 結束標記檔：視窗裡的包裝殼在程式結束時寫進去（暗號隨機、開窗當下才產生），開窗後 ASN 在短時間內看它有沒有出現
    // 先清掉以前留下的（正常開著的視窗日後結束時才會寫標記，ASN 那時已不在看）；刪不掉只記 log，不擋開窗
    for line in sweep_old_exit_markers(&std::env::temp_dir(), std::time::SystemTime::now(), EXIT_MARKER_MAX_AGE).1 {
        super::term::view_log(&line);
    }
    let nonce = super::term::new_nonce();
    let marker = std::env::temp_dir().join(format!("asn-exit-{nonce}.txt"));
    let launcher = window_launcher_args_marked(title, command, args, env, Some((&marker, &nonce)));
    let spawned_ms = crate::heartbeat::now_ms();
    let mut cmd = Command::new(&ps);
    cmd.no_window()
        .env_clear()
        .envs(super::config::child_env())
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
        .env("ASN_LAUNCH_ARGS", &launcher)
        .env("ASN_LAUNCH_DIR", &cwd_s)
        .env("ASN_LAUNCH_STYLE", style)
        .env("IRORI_LAUNCH_ARGS", &launcher)
        .env("IRORI_LAUNCH_DIR", &cwd_s)
        .env("IRORI_LAUNCH_STYLE", style)
        .current_dir(&cwd_s)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let out = cmd.output().map_err(|e| format!("開不起來：{e}"))?;
    let (stdout, stderr) = (String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    let r = parse_launcher_output(&stdout, &stderr, out.status.success());
    // 開起來了但有話要說（例如等不到 powershell、回傳的是 conhost 的 PID）：記一行，不當成失敗
    if r.is_ok() && !stderr.trim().is_empty() {
        elog!("開夥伴視窗：{}", stderr.trim());
    }
    if r.is_err() {
        return r;
    }
    // 包裝殼在程式結束後會把視窗留著，所以不能看程序還在不在；改看結束標記檔。
    // 短時間內就結束＝一開就結束：回白話的失敗，不當成開成功（視窗留著，使用者看得到原文；ASN 這邊拿不到原文，log 只記結束碼）
    let code = watch_console_exit(
        &nonce,
        &|d| std::thread::sleep(d),
        &|| std::fs::read_to_string(&marker).ok(),
        &|| super::term::partner_session_started(title, spawned_ms),
    );
    let _ = std::fs::remove_file(&marker);
    judge_console_open(r, code, title)
}

/// 退路主控台開窗的最後判斷（純函式）：視窗開起來了（`opened` 是 Ok）但短時間內就看到結束標記＝一開就結束，回白話的失敗，不回開成功。
/// 這條路徑沒有重導向，拿不到程式輸出的原文，log 只記結束碼；原文只在留著的視窗畫面上
#[cfg_attr(not(windows), allow(dead_code))]
fn judge_console_open(opened: Result<u32, String>, exit_code: Option<i32>, title: &str) -> Result<u32, String> {
    match (opened.is_ok(), exit_code) {
        (true, Some(code)) => {
            super::term::view_log(&format!("開「{title}」：原生主控台裡的程式一開就結束（結束碼 {code}）；這條路徑拿不到程式輸出的原文，原文只在視窗畫面上"));
            Err(super::term::early_exit_text(title, code))
        }
        _ => opened,
    }
}

#[cfg(not(windows))]
fn start_window_unix(command: &str, args: &[String], cwd: &Path, env: &[(String, String)]) -> Result<u32, String> {
    let joined = std::iter::once(command)
        .chain(args.iter().map(String::as_str))
        .map(quote_arg)
        .collect::<Vec<_>>()
        .join(" ");
    if let Some(term) = pick_linux_terminal() {
        let mut cmd = Command::new(&term.binary);
        cmd.env_clear().envs(super::config::child_env()).envs(env.iter().map(|(k, v)| (k, v)));
        cmd.args(&term.args_prefix)
            .args(&term.args_suffix)
            .arg(&joined)
            .current_dir(cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let child = cmd.spawn().map_err(|e| format!("開不起來：{e}"))?;
        return Ok(child.id());
    }
    let mut cmd = Command::new(command);
    cmd.env_clear().envs(super::config::child_env()).envs(env.iter().map(|(k, v)| (k, v)));
    cmd.args(args).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let child = cmd.spawn().map_err(|e| format!("開不起來：{e}"))?;
    Ok(child.id())
}

#[cfg(not(windows))]
struct Term {
    binary: String,
    args_prefix: Vec<String>,
    args_suffix: Vec<String>,
}

#[cfg(not(windows))]
fn pick_linux_terminal() -> Option<Term> {
    let path = std::env::var("PATH").unwrap_or_default();
    let tries: &[(&str, &[&str], &[&str])] = &[
        ("gnome-terminal", &[] as &[&str], &["--", "bash", "-lc"]),
        ("konsole", &[], &["-e", "bash", "-lc"]),
        ("xfce4-terminal", &[], &["-e", "bash", "-lc"]),
        ("xterm", &[], &["-e", "bash", "-lc"]),
    ];
    for dir in path.split(':').filter(|d| !d.is_empty()) {
        for (name, pre, suf) in tries {
            let p = format!("{dir}/{name}");
            if std::path::Path::new(&p).is_file() {
                return Some(Term {
                    binary: p,
                    args_prefix: pre.iter().map(|s| s.to_string()).collect(),
                    args_suffix: suf.iter().map(|s| s.to_string()).collect(),
                });
            }
        }
    }
    None
}

#[cfg(test)]
mod tests;

#[cfg(all(test, unix))]
mod sh_wrap_tests {
    use super::*;

    fn run(argv: &[&str], nonce: &str, remove: &[String]) -> (String, i32) {
        let argv: Vec<String> = argv.iter().map(|s| s.to_string()).collect();
        let w = mux_wrapped_argv_sh(&argv, nonce, remove);
        let o = Command::new(&w[0]).args(&w[1..]).env("ASN_TEST_SECRET", "x").stdin(Stdio::null()).output().unwrap();
        (String::from_utf8_lossy(&o.stdout).into_owned(), o.status.code().unwrap_or(-1))
    }

    #[test]
    fn sh_包殼_參數含空白_單引號_錢字號_反引號_換行_原樣傳進去() {
        let args = ["a b", "it's", "$HOME", "`id`", "x\ny", "", "\"q\"", "a;b&c|d"];
        let mut argv = vec!["printf", "[%s]"];
        argv.extend(args);
        let (out, code) = run(&argv, "n0nce", &[]);
        assert_eq!(code, 0);
        let want: String = args.iter().map(|a| format!("[{a}]")).collect();
        assert!(out.starts_with(&want), "{out:?}");
        assert!(out.contains("[asn-exit n0nce 0]"), "{out:?}");
    }

    #[test]
    fn sh_包殼_腳本文字不含原指令_沒辦法被注入() {
        let w = mux_wrapped_argv_sh(&["echo".to_string(), "$(touch /tmp/asn-x)'; rm -rf /; '".to_string()], "abc", &[]);
        assert_eq!(&w[..2], ["/bin/sh", "-c"]);
        assert!(!w[2].contains("touch") && !w[2].contains("rm -rf"), "{}", w[2]);
        assert_eq!(&w[3..5], ["asn-wrap", "echo"]);
        assert!(w[5].contains("rm -rf"), "原指令在位置參數裡，原樣");
    }

    #[test]
    fn sh_包殼_結束碼印在標記裡_解析程式認得() {
        for (cmd, want) in [(vec!["sh", "-c", "exit 3"], 3), (vec!["true"], 0), (vec!["sh", "-c", "exit 255"], 255), (vec!["/no/such/prog"], 127)] {
            let (out, code) = run(&cmd, "f00d", &[]);
            assert_eq!(code, want, "{cmd:?}");
            assert_eq!(crate::launch::wezterm::pane_exit_from_screen(&out, "f00d"), Some(want), "{cmd:?} {out:?}");
            assert_eq!(crate::launch::wezterm::pane_exit_from_screen(&out, "other"), None, "暗號不符不算");
        }
    }

    #[test]
    fn sh_包殼_程式被信號結束_結束碼是_128_加信號() {
        let (out, _) = run(&["sh", "-c", "kill -TERM $$"], "abc1", &[]);
        assert_eq!(crate::launch::wezterm::pane_exit_from_screen(&out, "abc1"), Some(143), "{out:?}");
    }

    #[test]
    fn sh_包殼_要移除的環境變數拿掉_名字不合法的略過() {
        let remove = vec!["ASN_TEST_SECRET".to_string(), "bad name; echo pwn".to_string(), "1X".to_string(), String::new()];
        let (out, _) = run(&["sh", "-c", "printf 'v=[%s]' \"${ASN_TEST_SECRET-unset}\""], "abc2", &remove);
        assert!(out.contains("v=[unset]"), "{out:?}");
        assert!(!out.contains("pwn"), "{out:?}");
    }

    #[test]
    fn sh_包殼_暗號只留英數字() {
        let w = mux_wrapped_argv_sh(&["true".to_string()], "a'b;c d", &[]);
        assert!(w[2].contains("[asn-exit abcd %s]"), "{}", w[2]);
    }
}
