//! #2702：畫面要求「補上編號」到橋做完放結果的交接（Manager→Core）：正常交接、連按、舊結果不被別次取走、沒有引擎。
use super::engines_it::{eh, worker};
use super::*;

/// 一位缺編號的手寫工作者（其餘照一般設定）
fn keyless_worker(label: &str) -> Value {
    let mut w = worker(label, "acp", json!({}));
    w.as_object_mut().unwrap().remove("worker_id");
    w
}

fn pause() -> impl std::future::Future<Output = ()> {
    tokio::time::sleep(std::time::Duration::from_millis(250))
}

// 還原驗證：把 take_fill_ticket／put_fill_result 的結果放進 done 這一步拿掉，等待者拿不到結果而紅
#[tokio::test]
async fn _2702_補編號要求到結果的交接_橋做完才回_沒有缺的回零() {
    let h = eh(Some(json!([worker("Gemini", "acp", json!({})), keyless_worker("舊的")])), &[], "acp", &[]).await;
    let state = h.core.keyless_state();
    let st = state.clone();
    let ask = tokio::spawn(async move { st.ask_fill(50).await });
    pause().await;
    assert!(state.fill.lock().unwrap().asked, "要求已立，橋還沒取走");
    h.core.keyless_tick();
    assert_eq!(ask.await.unwrap(), Ok(1), "橋補了 1 位，等待者拿到的就是這個數字");
    {
        let f = state.fill.lock().unwrap();
        assert!(!f.asked && !f.running && f.done.is_none(), "做完收乾淨");
    }
    assert!(state.snapshot().0.config.is_empty(), "清單已經是新的");
    let st = state.clone();
    let again = tokio::spawn(async move { st.ask_fill(50).await });
    pause().await;
    h.core.keyless_tick();
    assert_eq!(again.await.unwrap(), Ok(0), "沒有缺的回 0");
    h.set.stop();
}

// 還原驗證：把 ask_fill 開頭的「asked 或 running 就回請稍候」拿掉，連按會開出第二個要求而紅；
// 把等待者取結果時比對序號（s == my）拿掉，B 會拿到 A 留下的舊結果 9 而紅；把逾時時的 running 判斷拿掉不影響本支（asked 在 running 時本來就是 false），由「running 中不收新要求」那段看守
#[tokio::test]
async fn _2702_連按只收一次_舊結果不被別次取走_逾時後仍在做不收新要求() {
    let h = eh(Some(json!([worker("Gemini", "acp", json!({})), keyless_worker("舊的")])), &[], "acp", &[]).await;
    let state = h.core.keyless_state();
    // 連按：A 已立要求、橋還沒取走時 B 立刻回請稍候
    let st = state.clone();
    let a = tokio::spawn(async move { st.ask_fill(50).await });
    pause().await;
    assert_eq!(state.ask_fill(50).await, Err("正在補設定，請稍候".to_string()));
    h.core.keyless_tick();
    assert_eq!(a.await.unwrap(), Ok(1));
    // 逾時：橋取走了還在做（running），等待者逾時回「還沒做完」，不清進行中旗標、新要求照樣被擋
    let st = state.clone();
    let slow = tokio::spawn(async move { st.ask_fill(8).await });
    pause().await;
    {
        let mut f = state.fill.lock().unwrap();
        assert!(f.asked, "前提：要求已立");
        f.asked = false;
        f.running = true;
    }
    // slow 等滿 800 毫秒逾時
    let r = slow.await.unwrap();
    assert!(r.unwrap_err().contains("還沒有做完"));
    assert!(state.fill.lock().unwrap().running, "逾時不能把進行中旗標清掉");
    assert_eq!(state.ask_fill(50).await, Err("正在補設定，請稍候".to_string()), "還在做就不收新要求");
    // 那一次做完（結果事後才寫）：之後的新要求不會拿到它的舊結果
    {
        let mut f = state.fill.lock().unwrap();
        f.running = false;
        f.done = Some((f.seq, Ok(9)));
    }
    let st = state.clone();
    let b = tokio::spawn(async move { st.ask_fill(50).await });
    pause().await;
    // 要求進來後又有人塞了別次的舊結果：也不能被 B 取走
    state.fill.lock().unwrap().done = Some((1, Ok(9)));
    pause().await;
    assert!(!b.is_finished(), "B 不能拿別次的結果");
    h.core.keyless_tick();
    assert_eq!(b.await.unwrap(), Ok(0), "B 只拿自己這一次的結果（設定已補完，這次回 0）");
    h.set.stop();
}

// 還原驗證：把 keyless_tick 沒有引擎分支裡放結果的那行拿掉，等待者只能逾時而紅
#[tokio::test]
async fn _2702_沒有引擎時回白話原因_不卡住() {
    let fr = FakeRelay::start();
    let (work, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), crate::heartbeat::now_ms());
    let state = core.keyless_state();
    let st = state.clone();
    let ask = tokio::spawn(async move { st.ask_fill(50).await });
    pause().await;
    core.keyless_tick();
    let e = ask.await.unwrap().unwrap_err();
    assert!(e.contains("沒有引擎在運作"), "{e}");
    assert!(!state.fill.lock().unwrap().running);
}

#[tokio::test]
async fn _3530_橋還沒查過時回還沒查_查過沒有舊筆時回查過了且清單空() {
    let h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let state = h.core.keyless_state();
    assert_eq!(state.snapshot(), (crate::bridge::engines::KeylessList::default(), false), "第一次定時檢查之前：清單空，但不能說查過了");
    h.core.keyless_tick();
    assert_eq!(state.snapshot(), (crate::bridge::engines::KeylessList::default(), true), "查過了、沒有舊筆");
    h.set.stop();
}

#[tokio::test]
async fn _3530_沒有引擎時不算查過() {
    let fr = FakeRelay::start();
    let (work, sessions) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = new_core(&fr, work.path(), sessions.path(), Arc::new(FakeSink::default()), crate::heartbeat::now_ms());
    core.keyless_tick();
    assert_eq!(core.keyless_state().snapshot(), (crate::bridge::engines::KeylessList::default(), false));
}

#[test]
fn _3530_橋沒在跑時狀態回還沒查過() {
    let (work, data) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let m = crate::bridge::Manager::new(None, None, "T".into(), work.path().to_path_buf(), data.path().to_path_buf());
    let s = m.status();
    assert!(!s.running && !s.keyless_checked && s.keyless == crate::bridge::engines::KeylessList::default(), "{s:?}");
}
