//! term-server 測試：全部用真的 Unix socket（暫存資料夾）＋假後端，不碰真的 ASN 資料夾
use super::backend::fake::FakeBackend;
use super::client::{call_once, Client};
use super::proto::*;
use super::server::*;
use crate::launch::term_port::ViewMeta;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::net::UnixStream;

const T: Duration = Duration::from_secs(5);

struct Rig {
    _tmp: tempfile::TempDir,
    dir: PathBuf,
    sock: PathBuf,
    backend: Arc<FakeBackend>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Rig {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn start_with(f: impl FnOnce(&mut ServerConfig)) -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    let dir = term_dir(tmp.path());
    let listener = bind(&dir).await.unwrap();
    let backend = Arc::new(FakeBackend::default());
    let mut cfg = ServerConfig::production();
    f(&mut cfg);
    let task = tokio::spawn(serve(listener, backend.clone(), cfg));
    Rig { sock: sock_path(&dir), dir, backend, task, _tmp: tmp }
}
async fn start() -> Rig {
    start_with(|_| {}).await
}

fn list_frame() -> Vec<u8> {
    framed(&serde_json::to_vec(&Request::List).unwrap())
}
fn framed(body: &[u8]) -> Vec<u8> {
    let mut v = (body.len() as u32).to_be_bytes().to_vec();
    v.extend_from_slice(body);
    v
}
/// 讀一筆回應；對方沒回任何內容就關了＝None
async fn read_resp(s: &mut UnixStream) -> Option<Response> {
    match tokio::time::timeout(T, read_frame(s)).await.expect("等回應逾時") {
        Ok(b) => Some(serde_json::from_slice(&b).unwrap()),
        Err(FrameError::Closed) => None,
        // server 關連線時還有沒讀的請求，核心會回「連線被重設」：也是被關了
        Err(FrameError::Io(e)) if e.contains("reset") => None,
        Err(e) => panic!("讀回應失敗：{e:?}"),
    }
}
fn is_err_with(r: &Option<Response>, needle: &str) -> bool {
    matches!(r, Some(Response::Err { message }) if message.contains(needle))
}
/// 連線之後 server 要回一筆錯誤再關；回傳那筆錯誤
async fn expect_err_then_close(s: &mut UnixStream, needle: &str) {
    let r = read_resp(s).await;
    assert!(is_err_with(&r, needle), "要回含「{needle}」的錯誤，實際：{r:?}");
    assert!(read_resp(s).await.is_none(), "回完錯誤要關連線");
}
async fn still_alive(r: &Rig) {
    let resp = call_once(&r.sock, &Request::List, T).await.unwrap();
    assert!(matches!(resp, Response::Ok(Reply::Listed { .. })), "server 要還活著：{resp:?}");
}

#[tokio::test]
async fn 七個動作往返_含白話錯誤() {
    let r = start().await;
    let mut c = Client::connect(&r.sock, T).await.unwrap();
    let spec = SpawnSpec { title: "小明".into(), cwd: "/w".into(), argv: vec!["claude".into()], env: [("A".to_string(), "1".to_string())].into() };
    assert_eq!(c.call(&Request::Spawn(spec)).await.unwrap(), Response::Ok(Reply::Spawned { id: "t1".into() }));
    let Response::Ok(Reply::Listed { items }) = c.call(&Request::List).await.unwrap() else { panic!("List 要回 Listed") };
    assert_eq!((items[0].id.as_str(), items[0].pid, items[0].cwd.as_str()), ("t1", 7, "/w"));
    assert_eq!(c.call(&Request::Send { id: "t1".into(), data: "ls\r".into(), paste: true }).await.unwrap(), Response::Ok(Reply::Done));
    assert_eq!(c.call(&Request::Text { id: "t1".into() }).await.unwrap(), Response::Ok(Reply::Text { text: "hi\x1b[0m".into() }));
    assert_eq!(c.call(&Request::Meta { id: "t1".into() }).await.unwrap(), Response::Ok(Reply::Meta { meta: ViewMeta { cursor_x: 1, cursor_y: 2, cols: 80, rows: 24 } }));
    assert_eq!(c.call(&Request::Resize { id: "t1".into(), cols: 100, rows: 30 }).await.unwrap(), Response::Ok(Reply::Done));
    assert_eq!(c.call(&Request::Kill { id: "t1".into() }).await.unwrap(), Response::Ok(Reply::Done));
    // 後端的白話錯誤原樣帶回，連線還能繼續用
    assert_eq!(c.call(&Request::Text { id: "zz".into() }).await.unwrap(), Response::err("找不到終端 zz"));
    assert_eq!(c.call(&Request::Kill { id: "zz".into() }).await.unwrap(), Response::err("找不到終端 zz"));
    assert!(matches!(c.call(&Request::List).await.unwrap(), Response::Ok(Reply::Listed { .. })));
    let calls = r.backend.calls.lock().unwrap().clone();
    assert_eq!(&calls[..7], ["spawn:小明:/w:[\"claude\"]", "list", "send:t1:ls\r:true", "text:t1", "meta:t1", "resize:t1:100x30", "kill:t1"]);
}

#[test]
fn 協定的_json_長相固定() {
    assert_eq!(serde_json::to_string(&Request::Send { id: "t1".into(), data: "a".into(), paste: false }).unwrap(), r#"{"act":"send","id":"t1","data":"a","paste":false}"#);
    assert_eq!(serde_json::to_string(&Request::List).unwrap(), r#"{"act":"list"}"#);
    assert_eq!(serde_json::to_string(&Response::Ok(Reply::Done)).unwrap(), r#"{"status":"ok","data":{"kind":"done"}}"#);
    assert_eq!(serde_json::to_string(&Response::err("壞了")).unwrap(), r#"{"status":"err","data":{"message":"壞了"}}"#);
}

#[tokio::test]
async fn 超長訊框被拒_server_仍活著() {
    let r = start().await;
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    // 只送長度前綴，宣告比上限多一個位元組；server 不該等內容
    s.write_all(&((MAX_FRAME_BYTES + 1) as u32).to_be_bytes()).await.unwrap();
    expect_err_then_close(&mut s, "太大").await;
    // 剛好等於上限的長度不算超長（內容沒送完，所以是半截，不是太大）
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&(MAX_FRAME_BYTES as u32).to_be_bytes()).await.unwrap();
    s.shutdown().await.unwrap();
    expect_err_then_close(&mut s, "只收到一半").await;
    assert_eq!(r.backend.count(), 0);
    still_alive(&r).await;
}

#[tokio::test]
async fn 壞_json_半截訊框與未知動作被拒_server_仍活著() {
    let r = start().await;
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&framed(b"{not json")).await.unwrap();
    expect_err_then_close(&mut s, "不是正確的 JSON").await;

    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&framed(br#"{"act":"format_disk"}"#)).await.unwrap();
    expect_err_then_close(&mut s, "不認得的動作").await;

    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&framed(br#"{"act":"send","id":"t1"}"#)).await.unwrap(); // 缺欄位
    expect_err_then_close(&mut s, "欄位不對").await;

    // 半截：宣告 100 位元組只送 3 個就斷寫
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&100u32.to_be_bytes()).await.unwrap();
    s.write_all(b"abc").await.unwrap();
    s.shutdown().await.unwrap();
    expect_err_then_close(&mut s, "只收到一半").await;
    // 連長度前綴都只來一半
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&[0, 0]).await.unwrap();
    s.shutdown().await.unwrap();
    expect_err_then_close(&mut s, "只收到一半").await;

    assert_eq!(r.backend.count(), 0, "壞訊息一個都不能到後端");
    still_alive(&r).await;
}

#[tokio::test]
async fn 權限_term_目錄_0700_socket_0600() {
    let r = start().await;
    let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&r.dir), 0o700);
    assert_eq!(mode(&r.sock), 0o600);
    // 資料夾原本太寬鬆（0755）也會被收緊
    let tmp = tempfile::tempdir().unwrap();
    let d = term_dir(tmp.path());
    std::fs::create_dir_all(&d).unwrap();
    std::fs::set_permissions(&d, std::fs::Permissions::from_mode(0o755)).unwrap();
    let _l = bind(&d).await.unwrap();
    assert_eq!(mode(&d), 0o700);
}

#[test]
fn 身分檢查純函式_同編號通過_不同編號拒絕() {
    assert!(peer_uid_allowed(1000, 1000));
    assert!(peer_uid_allowed(0, 0));
    assert!(!peer_uid_allowed(1001, 1000));
    assert!(!peer_uid_allowed(0, 1000));
}

#[tokio::test]
async fn 接線守門_一律拒絕的檢查_連線被關_後端一次都沒被呼叫() {
    let r = start_with(|c| c.peer_check = Arc::new(|_, _| false)).await;
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&list_frame()).await.unwrap();
    assert!(read_resp(&mut s).await.is_none(), "被拒絕的連線不回任何內容");
    assert!(call_once(&r.sock, &Request::List, T).await.is_err());
    assert_eq!(r.backend.count(), 0);
}

#[tokio::test]
async fn 接線守門_一律通過的檢查_請求到得了後端_檢查收到真的對端編號() {
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let s2 = seen.clone();
    let r = start_with(move |c| c.peer_check = Arc::new(move |p, m| { s2.lock().unwrap().push((p, m)); true })).await;
    still_alive(&r).await;
    assert_eq!(r.backend.count(), 1);
    // 對端是這個測試行程自己：內核回報的編號就是自己的有效編號
    assert_eq!(seen.lock().unwrap()[0], (my_uid(), my_uid()));
}

#[tokio::test]
async fn 接線守門_預設檢查用真的對端編號比對() {
    // 自己的編號被設成「別人」：同一個行程連進來，真的 SO_PEERCRED 與它不符，要被關
    let r = start_with(|c| c.my_uid = my_uid().wrapping_add(1)).await;
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&list_frame()).await.unwrap();
    assert!(read_resp(&mut s).await.is_none());
    assert_eq!(r.backend.count(), 0);
    // 正式設定：編號相符，通過
    let ok = start().await;
    still_alive(&ok).await;
}

#[tokio::test]
async fn 連線數上限_超過回連線太多_放掉一條後又能連() {
    let r = start_with(|c| c.max_conns = 2).await;
    let mut a = Client::connect(&r.sock, T).await.unwrap();
    let mut b = Client::connect(&r.sock, T).await.unwrap();
    a.call(&Request::List).await.unwrap();
    b.call(&Request::List).await.unwrap(); // 兩條都確實被收下了
    let mut c = UnixStream::connect(&r.sock).await.unwrap();
    expect_err_then_close(&mut c, TOO_MANY).await;
    drop(a);
    // 名額在 server 偵測到斷線之後才釋放：重試到成功為止
    let mut ok = false;
    for _ in 0..50 {
        if matches!(call_once(&r.sock, &Request::List, T).await, Ok(Response::Ok(_))) {
            ok = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(ok, "放掉一條之後要能再連");
    assert!(matches!(b.call(&Request::List).await.unwrap(), Response::Ok(_)), "原本的連線不受影響");
}

#[tokio::test]
async fn 讀取逾時_沒收到完整訊框就關() {
    let r = start_with(|c| c.read_timeout = Duration::from_millis(200)).await;
    // 什麼都不送
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    expect_err_then_close(&mut s, "太久沒有收到").await;
    // 送了一半的前綴就停住
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&[0, 0]).await.unwrap();
    expect_err_then_close(&mut s, "太久沒有收到").await;
    // 逾時的連線不占名額、server 還活著
    still_alive(&r).await;
}

#[tokio::test]
async fn client_斷線後_server_仍活著且能接新連線() {
    let r = start().await;
    let mut s = UnixStream::connect(&r.sock).await.unwrap();
    s.write_all(&100u32.to_be_bytes()).await.unwrap();
    drop(s); // 訊框送一半就掉線
    let mut c = Client::connect(&r.sock, T).await.unwrap();
    c.call(&Request::List).await.unwrap();
    drop(c); // 請求之間掉線
    still_alive(&r).await;
}

#[tokio::test]
async fn 殘留的_socket_沒人聽就清掉重建_有人在聽就回已有_term_server() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = term_dir(tmp.path());
    std::fs::create_dir_all(&dir).unwrap();
    // 上次殘留：檔案在、沒有行程在聽
    drop(std::os::unix::net::UnixListener::bind(sock_path(&dir)).unwrap());
    assert!(sock_path(&dir).exists());
    let l = bind(&dir).await.expect("殘留的要被清掉重建");
    let task = tokio::spawn(serve(l, Arc::new(FakeBackend::default()), ServerConfig::production()));
    assert!(matches!(call_once(&sock_path(&dir), &Request::List, T).await, Ok(Response::Ok(_))), "重建的 socket 連得上");
    // 有人在聽：不刪、不搶
    let e = bind(&dir).await.unwrap_err();
    assert_eq!(e, ALREADY_RUNNING);
    assert!(matches!(call_once(&sock_path(&dir), &Request::List, T).await, Ok(Response::Ok(_))), "原本那個不受影響");
    task.abort();
}

#[tokio::test]
async fn 路徑上不是_socket_就不動它() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = term_dir(tmp.path());
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(sock_path(&dir), "我的筆記").unwrap();
    assert!(bind(&dir).await.unwrap_err().contains("不是 socket"));
    assert_eq!(std::fs::read_to_string(sock_path(&dir)).unwrap(), "我的筆記");
}

#[tokio::test]
async fn 回應太大時改回白話錯誤_不送出超過上限的訊框() {
    let big = Response::Ok(Reply::Text { text: "x".repeat(MAX_FRAME_BYTES) });
    let b = encode_response(&big);
    assert!(b.len() <= MAX_FRAME_BYTES);
    assert!(matches!(serde_json::from_slice::<Response>(&b).unwrap(), Response::Err { message } if message.contains("太大")));
    // 帶顏色的畫面：上限內最大的文字（128 KiB，全是 Esc）跳脫後約 6 倍，仍要傳得過
    let esc = "\x1b".repeat(128 * 1024);
    let b = encode_response(&Response::Ok(Reply::Text { text: esc.clone() }));
    assert!(matches!(serde_json::from_slice::<Response>(&b).unwrap(), Response::Ok(Reply::Text { text }) if text == esc));
    let mut buf = Vec::new();
    assert!(write_frame(&mut buf, &vec![0u8; MAX_FRAME_BYTES + 1]).await.is_err());
    let mut rd: &[u8] = &[];
    assert_eq!(read_frame(&mut rd).await, Err(FrameError::Closed));
}
