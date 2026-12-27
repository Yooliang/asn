//! 開視窗時模型參數的處理：要不要帶、帶哪個、遠端開窗的模型參數與錯誤代碼。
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

pub(crate) fn with_model_arg(args: &[String], model: &str) -> Vec<String> {
    let mut out = strip_model_args(args);
    crate::launch::remote_control::add_options(&mut out, ["--model".to_string(), model.to_string()]);
    out
}

/// 拿掉啟動參數裡所有的 `--model <值>`／`--model=<值>`
pub(super) fn strip_model_args(args: &[String]) -> Vec<String> {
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
            crate::launch::remote_control::add_options(&mut out, [format!("--model={model}")]);
            Ok(out)
        }
        "" => Err(MODEL_NO_ENGINE.into()),
        e if crate::launch::codex_open::desk::opens_remotely(e) => Ok(args.to_vec()),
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
