use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Default)]
struct Sink {
    sent: Mutex<Vec<String>>,
}
impl Backend for Arc<Sink> {
    fn send<'a>(&'a self, _kind: &'a str, payload: &'a Value) -> BoxFut<'a, Result<bool, SendErr>> {
        Box::pin(async move {
            self.sent.lock().unwrap().push(payload["text"].as_str().unwrap_or("").to_string());
            Ok(true)
        })
    }
    fn get<'a>(&'a self, _kind: &'a str, _nodes: &'a [String]) -> BoxFut<'a, Result<Value, String>> {
        Box::pin(async move { Ok(json!({"ok": true, "reports": []})) })
    }
}

fn rig() -> (Reporter, Arc<Sink>, Arc<AtomicU64>) {
    let sink = Arc::new(Sink::default());
    let now = Arc::new(AtomicU64::new(1_000_000));
    let n2 = now.clone();
    let r = Reporter::new(Arc::new(sink.clone()), Arc::new(move || n2.load(Ordering::SeqCst)), Arc::new(|_| {}));
    (r, sink, now)
}

async fn say(r: &Reporter, t: &str) {
    r.report("echo", json!({ "text": t })).await.unwrap();
}

#[tokio::test]
async fn 手機進背景後停止送_回前景補送一次最新值() {
    let (r, sink, now) = rig();
    say(&r, "a").await;
    follow_foreground(&r, true, false).await;
    now.fetch_add(10_000, Ordering::SeqCst);
    say(&r, "b").await;
    now.fetch_add(10_000, Ordering::SeqCst);
    say(&r, "c").await;
    r.tick().await;
    assert_eq!(*sink.sent.lock().unwrap(), ["a"], "背景不送");
    follow_foreground(&r, true, true).await;
    assert_eq!(*sink.sent.lock().unwrap(), ["a", "c"], "回前景只補送最新值一次");
}

#[tokio::test]
async fn 電腦版呼叫前景告知_不會把回報設成不活躍() {
    let (r, sink, now) = rig();
    say(&r, "a").await;
    follow_foreground(&r, false, false).await;
    now.fetch_add(10_000, Ordering::SeqCst);
    say(&r, "b").await;
    assert_eq!(*sink.sent.lock().unwrap(), ["a", "b"], "電腦版縮到系統匣照樣送");
}

#[test]
fn 守門_set_foreground_指令把前景告知接到回報出口() {
    let src = include_str!("../../lib/settings_cmds.rs").replace("\r\n", "\n");
    let body = src.split("async fn set_foreground(").nth(1).expect("找不到 set_foreground").split("\n}\n").next().unwrap();
    assert!(body.contains("report::follow_foreground("), "set_foreground 沒有呼叫 follow_foreground");
    assert!(body.contains("relay.reports_foreground()"), "要用 Relay 的旗標判斷是不是手機版");
}
