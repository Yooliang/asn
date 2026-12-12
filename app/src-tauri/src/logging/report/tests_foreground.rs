use super::*;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Default)]
struct Sink {
    sent: Mutex<Vec<String>>,
    script: Mutex<VecDeque<Result<bool, SendErr>>>,
}
impl Backend for Arc<Sink> {
    fn send<'a>(&'a self, _kind: &'a str, payload: &'a Value) -> BoxFut<'a, Result<bool, SendErr>> {
        Box::pin(async move {
            let next = self.script.lock().unwrap().pop_front().unwrap_or(Ok(true));
            if next.is_ok() {
                self.sent.lock().unwrap().push(payload["text"].as_str().unwrap_or("").to_string());
            }
            next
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

async fn tell(r: &Reporter, mobile: bool, fg: bool) {
    if follow_foreground(r, mobile, fg) {
        r.tick().await;
    }
}

fn sent(s: &Sink) -> Vec<String> {
    s.sent.lock().unwrap().clone()
}

#[tokio::test]
async fn 手機進背景後停止送_回前景補送一次最新值() {
    let (r, sink, now) = rig();
    say(&r, "a").await;
    tell(&r, true, false).await;
    now.fetch_add(10_000, Ordering::SeqCst);
    say(&r, "b").await;
    now.fetch_add(10_000, Ordering::SeqCst);
    say(&r, "c").await;
    r.tick().await;
    assert_eq!(sent(&sink), ["a"], "背景不送");
    tell(&r, true, true).await;
    assert_eq!(sent(&sink), ["a", "c"], "回前景只補送最新值一次");
}

#[tokio::test]
async fn 電腦版呼叫前景告知_不會把回報設成不活躍() {
    let (r, sink, now) = rig();
    say(&r, "a").await;
    tell(&r, false, false).await;
    now.fetch_add(10_000, Ordering::SeqCst);
    say(&r, "b").await;
    assert_eq!(sent(&sink), ["a", "b"], "電腦版縮到系統匣照樣送");
}

#[tokio::test]
async fn 剛啟動就在背景_第一次回報也不送_回前景才補送() {
    let (r, sink, _) = rig();
    tell(&r, true, false).await;
    say(&r, "a").await;
    r.tick().await;
    assert!(sent(&sink).is_empty(), "啟動時就是背景，不能因為預設活躍而送出");
    tell(&r, true, true).await;
    assert_eq!(sent(&sink), ["a"]);
}

#[tokio::test]
async fn 離線又在背景_回前景那次送不出去_連線後照退避補上一次() {
    let (r, sink, now) = rig();
    sink.script.lock().unwrap().push_back(Err(SendErr::Network));
    tell(&r, true, false).await;
    say(&r, "a").await;
    tell(&r, true, true).await;
    assert!(sent(&sink).is_empty(), "離線時這一次送不出去");
    now.fetch_add(10_000, Ordering::SeqCst);
    r.tick().await;
    assert_eq!(sent(&sink), ["a"], "連線後照退避補上，只一次");
    now.fetch_add(10_000, Ordering::SeqCst);
    r.tick().await;
    assert_eq!(sent(&sink), ["a"]);
}

#[tokio::test]
async fn 多次切換前景背景_每次回前景只在有待送值時補一次() {
    let (r, sink, now) = rig();
    say(&r, "a").await;
    tell(&r, true, false).await;
    now.fetch_add(10_000, Ordering::SeqCst);
    say(&r, "b").await;
    tell(&r, true, true).await;
    tell(&r, true, true).await;
    tell(&r, true, true).await;
    assert_eq!(sent(&sink), ["a", "b"], "連續的前景告知（續命）不重複補送");
    tell(&r, true, false).await;
    tell(&r, true, true).await;
    assert_eq!(sent(&sink), ["a", "b"], "沒有新值，切回前景不重送");
}

#[tokio::test]
async fn 連續送失敗進入退避後回前景_立刻補送_不必等退避結束() {
    let (r, sink, now) = rig();
    sink.script.lock().unwrap().extend((0..5).map(|_| Err(SendErr::Network)));
    say(&r, "a").await;
    for _ in 0..4 {
        now.fetch_add(10_000, Ordering::SeqCst);
        r.tick().await;
    }
    assert!(sent(&sink).is_empty(), "連續失敗，退避中");
    tell(&r, true, false).await;
    now.fetch_add(6_000, Ordering::SeqCst);
    r.tick().await;
    assert!(sent(&sink).is_empty(), "背景不送、退避也還沒過");
    tell(&r, true, true).await;
    assert_eq!(sent(&sink), ["a"], "回前景立刻補送，不等退避");
}

#[tokio::test]
async fn 限流的等待不會因為回前景被清掉() {
    let (r, sink, now) = rig();
    sink.script.lock().unwrap().push_back(Err(SendErr::Rate { retry_after_ms: 30_000, node: false }));
    say(&r, "a").await;
    tell(&r, true, false).await;
    tell(&r, true, true).await;
    assert!(sent(&sink).is_empty(), "限流中不送");
    now.fetch_add(10_000, Ordering::SeqCst);
    tell(&r, true, false).await;
    tell(&r, true, true).await;
    assert!(sent(&sink).is_empty(), "限流等待沒到，回前景也不能硬送");
    now.fetch_add(30_000, Ordering::SeqCst);
    r.tick().await;
    assert_eq!(sent(&sink), ["a"]);
}

#[test]
fn 守門_set_foreground_指令把前景告知接到回報出口() {
    let src = include_str!("../../lib/settings_cmds.rs").replace("\r\n", "\n");
    let body = src.split("fn set_foreground(").nth(1).expect("找不到 set_foreground").split("\n}\n").next().unwrap();
    assert!(body.contains("report::follow_foreground("), "set_foreground 沒有呼叫 follow_foreground");
    assert!(body.contains("relay.reports_foreground()"), "要用 Relay 的旗標判斷是不是手機版");
    assert!(!body.contains("async fn"), "指令要同步更新狀態，快速切換才不會亂序");
}

#[test]
fn 守門_全域回報出口建立時依目前前景設初值() {
    let src = include_str!("../report.rs").replace("\r\n", "\n");
    let body = src.split("pub fn global(").nth(1).expect("找不到 global").split("\n}\n").next().unwrap();
    assert!(body.contains("relay.is_foreground()"), "建立時要讀目前前景狀態");
    assert!(body.contains("follow_foreground(&r, reports, fg)"), "建立時要套用初值");
}
