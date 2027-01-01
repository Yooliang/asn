//! 名冊讀不到（被占用、權限）不能當成「沒有這個人／已經刪掉」：讀檔函式回錯、移除與改名講對原因、開機時記 log 並在之後再試；
//! 固定編號撞鍵時遠端管理講清楚是撞鍵。檔尾另有一組：每次啟動都寫的兩行 log 不記工作資料夾的完整路徑（#2832）。
use super::*;
use crate::bridge::engines::acp::ADOPTED_FILE;
use crate::bridge::engines::acp_admin::{try_read_adopted, KEY_SHARED, NOT_FOUND, ROSTER_UNREADABLE};

fn key(k: &str) -> WorkerKey {
    WorkerKey::new(k).unwrap()
}

fn partners_json(cwd: &Path, rows: &[(&str, &str)]) -> String {
    let c = cwd.to_string_lossy().to_string();
    let list: Vec<Value> = rows.iter().map(|(n, k)| json!({ "name": n, "profile": "grok", "cwd": c, "worker_id": k })).collect();
    json!({ "version": 1, "partners": list }).to_string()
}

/// 把這個路徑變成資料夾：檔案還在、但讀不了內容（和被占用、沒權限一樣，不是「找不到」）
fn make_unreadable(file: &Path) {
    let _ = std::fs::remove_file(file);
    std::fs::create_dir(file).unwrap();
}

#[test]
fn 名冊檔不在是空名冊_讀不到才回錯() {
    let d = tempfile::tempdir().unwrap();
    let (p, a) = (d.path().join(PARTNERS_FILE), d.path().join(ADOPTED_FILE));
    assert_eq!(try_read_partners(&p), Ok(vec![]), "沒有名冊檔＝空名冊");
    assert_eq!(try_read_adopted(&a), Ok(vec![]));
    std::fs::write(&p, "{壞").unwrap();
    assert!(try_read_partners(&p).unwrap_err().contains("記錄讀不懂"));
    make_unreadable(&p);
    make_unreadable(&a);
    assert!(try_read_partners(&p).unwrap_err().contains("記錄讀不到"));
    assert!(try_read_adopted(&a).unwrap_err().contains("接手夥伴記錄讀不到"));
    assert!(read_partners(&p).is_empty(), "沒有地方記 log 的呼叫端照舊拿到空清單");
}

#[test]
fn 從名冊刪掉一位_存檔讀不到要回錯_沒有名冊檔才算成功() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(PARTNERS_FILE);
    assert_eq!(forget(&f, &key("k1")), Ok(()), "本來就沒有名冊檔");
    std::fs::write(&f, partners_json(d.path(), &[("小格", "k1"), ("小雙", "k2")])).unwrap();
    forget(&f, &key("k1")).unwrap();
    assert_eq!(read_partners(&f).into_iter().map(|p| p.3).collect::<Vec<_>>(), vec!["k2".to_string()], "只刪那一位");
    make_unreadable(&f);
    let e = forget(&f, &key("k2")).unwrap_err();
    assert!(e.contains("記錄讀不到"), "讀不到不能回成功：{e}");
}

#[tokio::test]
async fn 移除_名冊讀不到時講讀不到_什麼都不動() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let file = work.path().join(PARTNERS_FILE);
    std::fs::write(&file, partners_json(cwd.path(), &[("小格", "k-one")])).unwrap();
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    let admin = eng.acp_admin().unwrap();
    make_unreadable(&file);
    assert_eq!(admin.remove(&key("k-one")).unwrap_err(), ROSTER_UNREADABLE, "不能講成「寫在設定檔、不能移除」");
    assert!(admin.has_worker(&key("k-one")), "什麼都沒動：工作者還在清單上");
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("移除時名冊讀不到")).count(), 1, "細節記一行");
    // 改名一樣：名冊讀不到就不能確認有沒有撞名
    assert_eq!(admin.rename(&key("k-one"), "小新").unwrap_err(), ROSTER_UNREADABLE);
    eng.stop();
}

#[tokio::test]
async fn 開機時名冊讀不到_記一行_之後每輪再試_讀到了才建回來() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let file = work.path().join(PARTNERS_FILE);
    make_unreadable(&file);
    let (eng, seen, logs) = id_engine(work.path(), &env);
    let unreadable = || logs.lock().unwrap().iter().filter(|l| l.contains("「開新夥伴」記錄讀不到")).count();
    assert_eq!(unreadable(), 1, "開機時記一行：{:?}", logs.lock().unwrap());
    assert!(eng.list().await.unwrap().is_empty() && seen.lock().unwrap().is_empty());
    for _ in 0..3 {
        eng.poll();
    }
    assert_eq!(unreadable(), 1, "還是讀不到：安靜等下一輪，不每輪重複記");
    // 名冊讀得到了：下一輪補建回來；再輪詢也不會建第二次
    std::fs::remove_dir(&file).unwrap();
    std::fs::write(&file, partners_json(cwd.path(), &[("小格", "k-late")])).unwrap();
    eng.poll();
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    eng.poll();
    eng.poll();
    let listed: Vec<Option<String>> = eng.list().await.unwrap().into_iter().map(|w| w.worker_id).collect();
    assert_eq!(listed, vec![Some("k-late".to_string())], "補建回來、只有一位：{:?}", logs.lock().unwrap());
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("名冊讀得到了")).count(), 1);
    eng.stop();
}

#[tokio::test]
async fn 開機時接手名冊讀不到_之後讀到了補建回來() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let c = cwd.path().to_string_lossy().to_string();
    let agents = json!({ "workers": [{ "name": "Grok", "engine": "acp", "command": "x", "protocol": "acp", "roster_engine": "grok", "worker_id": "base-key" }] });
    std::fs::write(work.path().join("agents.json"), agents.to_string()).unwrap();
    let file = work.path().join(ADOPTED_FILE);
    make_unreadable(&file);
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    assert_eq!(logs.lock().unwrap().iter().filter(|l| l.contains("接手夥伴記錄讀不到")).count(), 1, "{:?}", logs.lock().unwrap());
    std::fs::remove_dir(&file).unwrap();
    std::fs::write(&file, json!({ "version": 1, "adopted": [{ "name": "接手甲", "session_id": "sess-grok1", "cwd": c, "worker_id": "adopted-key" }] }).to_string()).unwrap();
    eng.poll();
    wait_for(|| seen.lock().unwrap().iter().any(|(_, k)| k == "adopted-key")).await;
    let mut listed: Vec<Option<String>> = eng.list().await.unwrap().into_iter().map(|w| w.worker_id).collect();
    listed.sort();
    assert_eq!(listed, vec![Some("adopted-key".to_string()), Some("base-key".to_string())]);
    eng.stop();
}

#[tokio::test]
async fn 重啟建回接手工作者時_名字已被別位用著_記一行不是靜默跳過() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let c = cwd.path().to_string_lossy().to_string();
    let agents = json!({ "workers": [{ "name": "接手甲", "engine": "acp", "command": "x", "protocol": "acp", "roster_engine": "grok", "worker_id": "cfg-key" }] });
    std::fs::write(work.path().join("agents.json"), agents.to_string()).unwrap();
    let adopted = json!({ "version": 1, "adopted": [{ "name": "接手甲", "session_id": "sess-grok1", "cwd": c, "worker_id": "adopted-key" }] });
    std::fs::write(work.path().join(ADOPTED_FILE), adopted.to_string()).unwrap();
    let (eng, seen, logs) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    let hits = logs.lock().unwrap().iter().filter(|l| l.contains("接手甲") && l.contains("已有同名的工作者")).count();
    assert_eq!(hits, 1, "{:?}", logs.lock().unwrap());
    assert_eq!(eng.list().await.unwrap().len(), 1, "只有手寫的那一位");
    assert_eq!(std::fs::read_to_string(work.path().join(ADOPTED_FILE)).unwrap(), adopted.to_string(), "名冊那筆原樣留著");
    eng.stop();
}

#[tokio::test]
async fn 固定編號撞鍵時遠端管理講撞鍵_不是找不到() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let text = json!({ "workers": [
        { "name": "甲", "engine": "acp", "command": "x", "worker_id": "same-key" },
        { "name": "乙", "engine": "acp", "command": "x", "worker_id": "same-key" },
        { "name": "丙", "engine": "acp", "command": "x", "worker_id": "solo-key" },
    ] }).to_string();
    std::fs::write(work.path().join("agents.json"), text).unwrap();
    let (eng, seen, _) = id_engine(work.path(), &env);
    wait_for(|| seen.lock().unwrap().len() >= 3).await;
    let admin = eng.acp_admin().unwrap();
    let shared = key("same-key");
    assert_eq!(admin.remove(&shared).unwrap_err(), KEY_SHARED);
    assert_eq!(admin.restart(&shared).unwrap_err(), KEY_SHARED);
    assert_eq!(admin.stop(&shared).unwrap_err(), KEY_SHARED);
    assert_eq!(admin.rename(&shared, "新名字").unwrap_err(), KEY_SHARED);
    assert_eq!(admin.remove(&key("no-such-key")).unwrap_err(), NOT_FOUND, "真的沒有這一位還是原來的說法");
    assert!(KEY_SHARED.contains("兩位背景夥伴的設定重複了") && KEY_SHARED.contains("改掉其中一位") && !KEY_SHARED.contains("編號"));
    eng.stop();
}

/// 驗證用：移除做到一半失敗（程序已結束、工作者已從清單拿掉，最後一步記下的模型讀不到），再按一次移除會回什麼
/// 這支紅了＝重按不再是死路，要回頭看 `REMOVE_HALF_*` 與前端 `NO_RETRY_HEADS`
#[tokio::test]
async fn _2702_移除半途失敗後重按_第二次回找不到這個工作者_是死路() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    std::fs::write(work.path().join(PARTNERS_FILE), partners_json(cwd.path(), &[("小格", "k-half")])).unwrap();
    make_unreadable(&work.path().join(crate::bridge::engines::acp_models::MODELS_FILE));
    let (eng, seen, _) = id_engine(work.path(), &env);
    wait_for(|| !seen.lock().unwrap().is_empty()).await;
    let admin = eng.acp_admin().unwrap();
    let k = key("k-half");
    let mut first = admin.remove(&k).unwrap_err();
    for _ in 0..100 {
        if !first.contains("啟動") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        first = admin.remove(&k).unwrap_err();
    }
    assert!(first.starts_with("這位已經停掉了"), "前提：第一次是半途失敗：{first}");
    assert!(!admin.has_worker(&k), "工作者已經從清單拿掉");
    assert_eq!(admin.remove(&k).unwrap_err(), NOT_FOUND, "第二次實際回的句子");
    eng.stop();
}

// ---- #2832：每次啟動都寫的兩行 log（開機建回、動態開新夥伴）不記工作資料夾的完整路徑 ----
// 路徑含使用者的家目錄名，而記錄檔寫入時只遮 email。只看這兩種「啟動」行；失敗時那幾行為了除錯本來就寫原文，不在這裡管。
// 還原驗證：把 acp.rs 兩行啟動 log 的 cwd 放回去，下面兩支都會紅

/// 兩種啟動行：開機建回「工作者 X 啟動（protocol=…」、動態開新夥伴「動態啟動工作者 X（protocol=…」
fn start_lines(logs: &Arc<Mutex<Vec<String>>>) -> Vec<String> {
    logs.lock().unwrap().iter().filter(|l| l.contains("啟動（protocol=") || l.contains("動態啟動工作者")).cloned().collect()
}

/// 行裡沒有任何一個資料夾的本名（暫存資料夾的名字每次不同）、沒有路徑分隔字元
fn assert_no_path(lines: &[String], dirs: &[&Path]) {
    for l in lines {
        for d in dirs {
            let leaf = d.file_name().unwrap().to_string_lossy().to_string();
            assert!(!l.contains(&leaf), "log 不能有資料夾「{leaf}」：{l}");
        }
        assert!(!l.contains('/') && !l.contains('\\'), "log 不能有路徑分隔字元：{l}");
    }
}

#[tokio::test]
async fn _2832_開機建回夥伴那行_只寫名字與權限_不寫工作資料夾的完整路徑() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let c = cwd.path().to_string_lossy().to_string();
    let agents = json!({ "workers": [{ "name": "甲", "engine": "acp", "command": "x", "protocol": "acp", "worker_id": "key-a", "cwd": c }] });
    std::fs::write(work.path().join("agents.json"), agents.to_string()).unwrap();
    let (eng, _, logs) = id_engine(work.path(), &env);
    wait_for(|| !start_lines(&logs).is_empty()).await;
    let lines = start_lines(&logs);
    assert_eq!(lines.len(), 1, "前提：開機建回一位、記一行：{:?}", logs.lock().unwrap());
    assert!(lines[0].contains("甲") && lines[0].contains("protocol=acp") && lines[0].contains("權限 read="), "名字、協定、權限還在：{}", lines[0]);
    assert_no_path(&lines, &[work.path(), cwd.path()]);
    eng.stop();
}

#[tokio::test]
async fn _2832_動態開新夥伴那行_只寫名字與協定_不寫工作資料夾的完整路徑() {
    let (work, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let env = env_for(cwd.path());
    let (eng, _, logs) = id_engine(work.path(), &env);
    std::fs::write(work.path().join(QUEUE_FILE), format!("{}\n", queue_line("gemini", "小雙", cwd.path()))).unwrap();
    eng.poll();
    wait_for(|| !start_lines(&logs).is_empty()).await;
    let lines = start_lines(&logs);
    assert_eq!(lines.len(), 1, "前提：開一位、記一行：{:?}", logs.lock().unwrap());
    assert!(lines[0].contains("動態啟動工作者 小雙") && lines[0].contains("protocol="), "名字與協定還在：{}", lines[0]);
    assert_no_path(&lines, &[work.path(), cwd.path()]);
    eng.stop();
}
