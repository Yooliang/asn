//! 內建通道工作者選好的模型（切換模型、開新夥伴指定型號）：工作資料夾的 acp-model-choices.json
//! （{"version":1,"models":{固定編號鍵: 模型}}）。以固定編號鍵認人（#2479）：改名不用搬，同名另開的是另一位、不沿用。
//! 啟動工作者時蓋過三種來源（agents.json、開新夥伴名冊、接手名冊）的 model；不改寫使用者手寫的 agents.json。
//! 檔案壞了就當沒有（照原設定啟動、記一行 log），工作者不會因此起不來，之後寫入時蓋掉；
//! 較新版本寫的、暫時讀不到的不覆寫。寫檔一律原子寫入。
use super::acp_config::WorkerKey;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

pub const MODELS_FILE: &str = "acp-model-choices.json";
const VERSION: u64 = 1;

/// 固定編號鍵 → 選好的模型
pub type Models = HashMap<WorkerKey, String>;

/// 列 agy 可選模型最多等這麼久
pub const AGY_MODELS_TIMEOUT: Duration = Duration::from_secs(20);

/// 模型代號只收英數與 . _ -，開頭要是英數（不會被當成旗標），最多 60 字
pub fn valid_model(m: &str) -> bool {
    let b = m.as_bytes();
    !b.is_empty() && b.len() <= 60 && b[0].is_ascii_alphanumeric() && b.iter().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'_' | b'-'))
}

/// 檔案讀到哪裡（分法同對話帳本 acp_worker/store.rs）
enum Disk {
    /// 讀成了，或沒有檔
    Usable(Models),
    /// 壞檔：當沒有，之後寫入時蓋掉
    Damaged(String),
    /// 暫時讀不到：不寫
    Unread(String),
    /// 較新版本寫的：不用、不覆寫
    Newer(String),
}

fn open(file: &Path) -> Disk {
    let damaged = |why: String| Disk::Damaged(format!("{} {why}", file.display()));
    let text = match std::fs::read_to_string(file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Disk::Usable(Models::new()),
        // 內容不是合法文字＝壞檔；其餘（被占用、權限…）是暫時讀不到
        Err(e) if e.kind() == std::io::ErrorKind::InvalidData => return damaged(format!("不是合法的文字：{e}")),
        Err(e) => return Disk::Unread(format!("讀不到 {}：{e}", file.display())),
    };
    let v: Value = match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(e) => return damaged(format!("不是合法的 JSON：{e}")),
    };
    // 先看版本再解結構：較新版本的結構可能完全不同，不能當成壞檔蓋掉
    if v.get("version").and_then(Value::as_u64).is_some_and(|n| n != VERSION) {
        return Disk::Newer(format!("{} 是較新版本寫的：不用、不覆寫", file.display()));
    }
    let Some(rows) = v.get("models").and_then(Value::as_object) else { return damaged("缺少 models".into()) };
    Disk::Usable(rows.iter().filter_map(|(k, m)| Some((WorkerKey::new(k)?, m.as_str().filter(|m| valid_model(m))?.to_string()))).collect())
}

/// 讀檔：沒有檔案＝空；壞檔、暫時讀不到、較新版本寫的回原因（呼叫端決定要不要記 log）
pub fn read(file: &Path) -> Result<Models, String> {
    match open(file) {
        Disk::Usable(m) => Ok(m),
        Disk::Damaged(e) | Disk::Unread(e) | Disk::Newer(e) => Err(e),
    }
}

/// 讀檔給啟動用：用不上就記 log、當沒有
pub fn load(file: &Path, log: &dyn Fn(String)) -> Models {
    read(file).unwrap_or_else(|e| {
        log(format!("acp: 記下的模型讀不懂，照原設定啟動：{e}"));
        Models::new()
    })
}

fn write(file: &Path, models: &Models) -> Result<(), String> {
    let mut rows: Vec<(&str, &String)> = models.iter().map(|(k, m)| (k.as_str(), m)).collect();
    rows.sort();
    let map: Map<String, Value> = rows.into_iter().map(|(k, m)| (k.to_string(), json!(m))).collect();
    crate::settings::atomic::write(file, json!({ "version": VERSION, "models": map }).to_string().as_bytes(), crate::settings::atomic::SETTINGS).map_err(|e| format!("記不下選好的模型（{}）：{e}", file.display()))
}

/// 行程內的寫入鎖：讀、改、寫整段包在裡面，兩個寫入者（切換型號、開新夥伴啟動成功後記型號、移除）同時來也不會互相蓋掉。
/// 全行程只有一把（不分檔案）：寫入很少、很短，不值得分檔案鎖。鎖被別的執行緒 panic 弄髒時照用（資料以檔案為準）
static WRITE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn lock() -> std::sync::MutexGuard<'static, ()> {
    WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn set(file: &Path, key: &WorkerKey, model: &str) -> Result<Option<String>, String> {
    let _g = lock();
    let mut m = match open(file) {
        Disk::Usable(m) => m,
        Disk::Damaged(_) => Models::new(),
        Disk::Unread(e) | Disk::Newer(e) => return Err(e),
    };
    let before = m.insert(key.clone(), model.to_string());
    write(file, &m)?;
    Ok(before)
}

pub fn take_back(file: &Path, key: &WorkerKey, model: &str, before: Option<&str>) -> Result<bool, String> {
    let _g = lock();
    let mut m = match open(file) {
        Disk::Usable(m) => m,
        Disk::Damaged(_) | Disk::Newer(_) => return Ok(false),
        Disk::Unread(e) => return Err(e),
    };
    if m.get(key).map(String::as_str) != Some(model) {
        return Ok(false);
    }
    match before {
        Some(b) => m.insert(key.clone(), b.to_string()),
        None => m.remove(key),
    };
    write(file, &m)?;
    Ok(true)
}

pub fn remove(file: &Path, key: &WorkerKey) -> Result<(), String> {
    let _g = lock();
    let mut m = match open(file) {
        Disk::Usable(m) => m,
        Disk::Damaged(_) | Disk::Newer(_) => return Ok(()),
        Disk::Unread(e) => return Err(e),
    };
    if m.remove(key).is_none() {
        return Ok(());
    }
    write(file, &m)
}

/// `agy models` 的輸出（stdout；開頭的「Fetching available models...」在 stderr）：一行一個「模型代號<Tab>顯示名稱」，取第一欄。
/// 空行與沒有 Tab 的行（說明文字等）一律略過
pub fn parse_agy_models(stdout: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for line in stdout.lines() {
        let Some((id, _)) = line.split_once('\t') else { continue };
        let id = id.trim();
        if valid_model(id) && !out.iter().any(|x| x == id) {
            out.push(id.to_string());
        }
    }
    out
}

/// 跑 `<agy> models` 列出可選的模型（agy 原生通道用）。指令與前置參數照工作者設定，環境照工作者的白名單；逾時就結束它
pub async fn agy_models(cfg: &super::acp_config::WorkerCfg, env: &[(String, String)]) -> Result<Vec<String>, String> {
    // 執行交給統一的型號探測模組（#2353）：指令、前置參數、工作資料夾、環境白名單照工作者設定；逾時照切換驗證的 20 秒
    use crate::agent_tools::models::{run, RunFail, Spawn};
    let mut args = cfg.args.clone();
    args.push("models".into());
    let spec = Spawn { program: std::path::PathBuf::from(&cfg.command), args, cwd: Some(cfg.cwd.clone()), env: super::acp_clean_env(env, &cfg.env_pass), merge_stderr: false };
    let text = run(spec, AGY_MODELS_TIMEOUT).await.map_err(|e| match e {
        RunFail::Timeout => "列可選模型太久沒有回應".to_string(),
        RunFail::Spawn(m) => format!("列不出可選的模型：{m}"),
        RunFail::TooLarge => "列不出可選的模型：輸出太大".to_string(),
        RunFail::Io(m) => format!("列不出可選的模型：讀輸出時出錯（{m}）"),
        RunFail::Exit(_) => "列不出可選的模型（可能要先在這台電腦登入 agy）".to_string(),
    })?;
    let list = parse_agy_models(&text);
    if list.is_empty() {
        return Err("這個工作者沒有列出可選的模型".into());
    }
    Ok(list)
}

/// 「不在清單裡」的說明：附上可選的（最多列 20 個）
pub fn not_listed(model: &str, list: &[String]) -> String {
    let shown: Vec<&str> = list.iter().take(20).map(String::as_str).collect();
    let more = if list.len() > shown.len() { format!(" 等 {} 個", list.len()) } else { String::new() };
    format!("「{model}」不在這個工作者可選的模型裡。可選：{}{more}", shown.join("、"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(k: &str) -> WorkerKey {
        WorkerKey::new(k).unwrap()
    }

    #[test]
    fn _2479_舊檔留在原地_不讀不寫() {
        let d = tempfile::tempdir().unwrap();
        let old = d.path().join("acp-models.json");
        let text = r#"{"version":1,"models":{"k1":"m-old"}}"#;
        std::fs::write(&old, text).unwrap();
        let f = d.path().join(MODELS_FILE);
        assert!(read(&f).unwrap().is_empty());
        set(&f, &key("k1"), "m1").unwrap();
        remove(&f, &key("k1")).unwrap();
        assert_eq!(std::fs::read_to_string(&old).unwrap(), text);
    }

    #[test]
    fn _2479_版本不認得就不用也不覆寫() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(MODELS_FILE);
        let newer = r#"{"version":2,"models":{"k1":"m-new"}}"#;
        std::fs::write(&f, newer).unwrap();
        assert!(read(&f).unwrap_err().contains("較新版本"));
        assert!(set(&f, &key("k2"), "m2").is_err());
        remove(&f, &key("k1")).unwrap();
        assert_eq!(std::fs::read_to_string(&f).unwrap(), newer);
    }

    #[test]
    fn _2479_暫時讀不到就不寫_回原因() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(MODELS_FILE);
        std::fs::create_dir_all(&f).unwrap(); // 同名資料夾：讀不到、但不是沒有檔
        assert!(read(&f).is_err());
        assert!(set(&f, &key("k1"), "m1").unwrap_err().contains("讀不到"));
        assert!(remove(&f, &key("k1")).unwrap_err().contains("讀不到"));
        assert!(f.is_dir());
    }

    #[test]
    fn 並行寫入_不同的鍵同時記_每一筆都在() {
        // 沒有鎖時，讀改寫會互相蓋掉：32 條執行緒 × 每條 8 把鍵、各自同時開跑，最後一定掉資料
        const THREADS: usize = 32;
        const PER: usize = 8;
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(MODELS_FILE);
        let go = std::sync::Arc::new(std::sync::Barrier::new(THREADS));
        let hs: Vec<_> = (0..THREADS)
            .map(|t| {
                let (f, go) = (f.clone(), go.clone());
                std::thread::spawn(move || {
                    go.wait();
                    for i in 0..PER {
                        set(&f, &key(&format!("k{t}-{i}")), &format!("m-{t}-{i}")).unwrap();
                    }
                })
            })
            .collect();
        for h in hs {
            h.join().unwrap();
        }
        let m = read(&f).unwrap();
        assert_eq!(m.len(), THREADS * PER, "有資料被蓋掉了");
        for t in 0..THREADS {
            for i in 0..PER {
                assert_eq!(m[&key(&format!("k{t}-{i}"))], format!("m-{t}-{i}"));
            }
        }
    }

    #[test]
    fn 模型代號_只收英數與點底線連字號_開頭不能是符號() {
        for ok in ["grok-4.7", "gemini-3.8-flash-high", "a", "x_1"] {
            assert!(valid_model(ok), "{ok}");
        }
        for bad in ["", "-x", ".x", "a b", "a/b", "a[b]", "a;rm", &"a".repeat(61)] {
            assert!(!valid_model(bad), "{bad}");
        }
    }

    #[test]
    fn 記下_讀回_移除_原子寫入() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(MODELS_FILE);
        assert!(read(&f).unwrap().is_empty(), "沒有檔案＝空");
        let (a, b) = (key("k-a"), key("k-b"));
        set(&f, &a, "gemini-4-argon-high").unwrap();
        set(&f, &b, "grok-4.6").unwrap();
        let m = read(&f).unwrap();
        assert_eq!((m[&a].as_str(), m[&b].as_str()), ("gemini-4-argon-high", "grok-4.6"));
        remove(&f, &a).unwrap();
        assert_eq!(read(&f).unwrap().len(), 1);
        remove(&f, &key("沒有這個")).unwrap();
        let leftovers: Vec<_> = std::fs::read_dir(d.path()).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
        assert_eq!(leftovers.len(), 1, "沒有留下暫存檔：{leftovers:?}");
    }

    #[test]
    fn 檔案壞了_讀檔回原因_啟動用的當沒有並記log_再記一筆會重寫成好的() {
        let d = tempfile::tempdir().unwrap();
        let f = d.path().join(MODELS_FILE);
        std::fs::write(&f, "{壞").unwrap();
        assert!(read(&f).is_err());
        let logs = std::sync::Mutex::new(vec![]);
        assert!(load(&f, &|m| logs.lock().unwrap().push(m)).is_empty());
        assert!(logs.lock().unwrap()[0].contains("照原設定啟動"));
        set(&f, &key("A"), "m1").unwrap();
        assert_eq!(read(&f).unwrap()[&key("A")], "m1");
        // 內容不是合法文字也是壞檔
        std::fs::write(&f, [0xff_u8, 0xfe, 0x00]).unwrap();
        assert!(read(&f).is_err());
        set(&f, &key("A"), "m2").unwrap();
        assert_eq!(read(&f).unwrap()[&key("A")], "m2");
        // 不合法的值與空的鍵被略過
        std::fs::write(&f, r#"{"version":1,"models":{"A":"-x","B":"ok-1","C":3,"":"ok-2"}}"#).unwrap();
        assert_eq!(read(&f).unwrap().into_iter().collect::<Vec<_>>(), vec![(key("B"), "ok-1".to_string())]);
    }

    #[test]
    fn agy_models_取第一欄_略過空行與重複() {
        let out = "gemini-4-argon-medium\tGemini 4 Argon (Medium)\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\r\n\nclaude-opus-5-5-low\tClaude Opus 5.5 (Low)\ngemini-4-argon-medium\tdup\n";
        assert_eq!(parse_agy_models(out), vec!["gemini-4-argon-medium", "gemini-3.8-flash-high", "claude-opus-5-5-low"]);
        assert!(parse_agy_models("Fetching available models...\n").is_empty(), "說明文字不是模型");
        assert!(parse_agy_models("gemini-4-argon-high\n  \nNote: sign in first\n").is_empty(), "沒有 Tab 的行一律略過，就算長得像代號");
        assert_eq!(parse_agy_models("bad id\tX\n-x\tY\nok-1\tZ\n"), vec!["ok-1"], "第一欄不合法的略過");
    }
}
