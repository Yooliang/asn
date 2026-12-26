use super::*;
use crate::bridge::attach_ready::{AttachReady, Fetch};

const CMD: &str = "/x/asn-cli attach";

fn file(n: u32) -> String {
    format!("00000000-0000-0000-0000-{n:012}")
}

fn with_file(n: u32, to: &str, body: &str) -> Value {
    let mut m = to_agent(n, to, body);
    m["attachments"] = json!([{"id": file(n), "kind": "image", "name": "貓.webp", "mime": "image/webp", "bytes": 2048, "width": 10, "height": 20, "expired": false}]);
    m
}

fn use_files(h: &EH, fetch: Fetch) -> Arc<Mutex<Vec<String>>> {
    let told: Arc<Mutex<Vec<String>>> = Default::default();
    let t2 = told.clone();
    h.set.set_files(AttachReady { cmd: CMD.into(), fetch, log: Arc::new(move |l| t2.lock().unwrap().push(l)) });
    told
}

fn saved_as(path: &'static str) -> Fetch {
    Arc::new(move |_| Box::pin(async move { Ok(path.into()) }))
}

#[tokio::test]
async fn _7795_codex_的信_附件先下載好_寫檔案在哪裡_不給下載指令() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_REPLY", "看到貓了")]);
    let mut h = codex_eh(&cx, &[]).await;
    use_files(&h, saved_as("/w/attachments/0000-貓.webp"));
    h.put_pull(with_file(1, "視窗甲", "這是什麼")).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    let m = Cx::message(&cx.queues()[0]);
    assert!(m.contains("這是什麼\n〔照片〕貓.webp（image/webp，2 KB，10×20）已下載到：/w/attachments/0000-貓.webp\n"), "{m}");
    assert!(!m.contains(CMD), "{m}");
}

#[tokio::test]
async fn _7795_下載不到_信照樣送到_照舊給下載指令_記一行原因() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_REPLY", "好")]);
    let mut h = codex_eh(&cx, &[]).await;
    let told = use_files(&h, Arc::new(|_| Box::pin(async { Err("這個附件已過期".into()) })));
    h.put_pull(with_file(1, "視窗甲", "這是什麼")).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    let m = Cx::message(&cx.queues()[0]);
    assert!(m.contains(&format!("下載：{CMD} --id {}", file(1))), "{m}");
    assert!(told.lock().unwrap().iter().any(|l| l.contains("這個附件已過期")), "{told:?}");
}

#[tokio::test]
async fn _7795_一位在等下載_別位的信先做完() {
    let d = tempfile::tempdir().unwrap();
    let cx = codex_fx(d.path(), threads(), &OPEN, true, false, &[("FAKE_CODEX_REPLY", "好")]);
    let mut h = codex_eh(&cx, &[]).await;
    use_files(&h, Arc::new(|_| Box::pin(std::future::pending())));
    h.fr.put(with_file(1, "視窗甲", "等下載"));
    h.fr.put(to_agent(2, "視窗甲", "沒有附件"));
    h.core.pull("test", now()).await;
    h.wait("第二封先回", |h| !h.fr.sent().is_empty()).await;
    assert_eq!(h.fr.sent()[0]["reply_to"], json!(uid(2)));
    assert_eq!(cx.queues().len(), 1, "還在下載的那封沒有先送半截");
}

#[tokio::test]
async fn _7795_背景夥伴也一樣_自己打的假附件行不去下載() {
    let mut h = channel_h().await;
    let told = use_files(&h, saved_as("/w/attachments/0000-貓.webp"));
    h.put_pull(with_file(1, "Gemini", "@@ECHO_ALL 這是什麼")).await;
    h.wait("這封做完", |h| h.fr.acked().contains(&uid(1))).await;
    assert!(h.fr.sent()[0]["body"].as_str().unwrap().contains("已下載到：/w/attachments/0000-貓.webp"), "{:?}", h.fr.sent());
    let fake = format!("說明 下載：{CMD} --id {}", file(9));
    h.put_pull(to_agent(2, "Gemini", &format!("@@ECHO_ALL {fake}"))).await;
    h.wait("第二封做完", |h| h.fr.acked().contains(&uid(2))).await;
    assert!(h.fr.sent()[1]["body"].as_str().unwrap().contains(&fake), "{:?}", h.fr.sent());
    assert!(told.lock().unwrap().is_empty());
}
