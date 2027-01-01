use super::client::{RoomLimits, ROOM_LIMITS};
use super::*;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Instant;

static AGAIN: [u64; 3] = [5, 5, 5];

fn at(scheme: &str, l: &TcpListener) -> Relay {
    Relay::new(format!("{scheme}://127.0.0.1:{}/relay", l.local_addr().unwrap().port()), "k".into(), "n".into(), "w".into()).with_connect_retry(&AGAIN)
}

fn local() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").unwrap()
}

fn to_be_closed() -> TcpListener {
    TcpListener::bind(("127.0.0.1", closed_port())).unwrap()
}

fn words() -> Value {
    json!({"room": "g", "body": "y", "client_id": "11111111-2222-4333-8444-555555555555"})
}

fn read_request(c: &mut TcpStream) -> String {
    let mut buf = vec![0u8; 65_536];
    let n = c.read(&mut buf).unwrap_or(0);
    String::from_utf8_lossy(&buf[..n]).into_owned()
}

fn say_ok(c: &mut TcpStream) {
    c.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 9\r\n\r\n{\"seq\":1}").unwrap();
}

#[tokio::test]
async fn 連上了線但加密那一步沒有回音_算沒送到_不在原地重試() {
    let l = local();
    let t = Instant::now();
    let e = at("https", &l).post_room_tell_unsent(words()).await.unwrap_err();
    assert!(never_sent(&e), "{e}");
    assert!(t.elapsed() >= Duration::from_millis(900) && t.elapsed() < Duration::from_secs(3), "{:?}", t.elapsed());
}

#[tokio::test]
async fn 送出去了才沒有回音_不算沒送到() {
    let l = local();
    let r = at("http", &l);
    let got = std::thread::spawn(move || {
        let mut open = vec![];
        for _ in 0..4 {
            let mut c = l.accept().unwrap().0;
            assert!(read_request(&mut c).contains("room_post"));
            open.push(c);
        }
        open
    });
    let e = r.with_room_limits(RoomLimits { connect: Duration::from_secs(1), total: Duration::from_millis(400) }).post_room_tell_unsent(words()).await.unwrap_err();
    assert!(!never_sent(&e) && e.contains(crate::err_code::TIMED_OUT), "{e}");
    assert_eq!(got.join().unwrap().len(), 4, "同一個編號照舊在原地再試");
}

#[tokio::test]
async fn 第一次送出去了_再試時才連不上_不算沒送到() {
    for back in [&b""[..], b"HTTP/1.1 502 Bad Gateway\r\ncontent-length: 0\r\n\r\n"] {
        let l = to_be_closed();
        let r = at("http", &l);
        let first = std::thread::spawn(move || {
            let mut c = l.accept().unwrap().0;
            stop_listening(l);
            let q = read_request(&mut c);
            c.write_all(back).unwrap();
            q
        });
        let e = r.post_room_tell_unsent(words()).await.unwrap_err();
        assert!(first.join().unwrap().contains("room_post"));
        assert!(e.contains("連線階段") && !never_sent(&e), "{e}");
        assert!(is_transient_api_err(&e), "{e}");
    }
}

#[cfg(target_os = "linux")]
#[test]
fn _9463_假後台停聽以後_就算有剛開的程式還帶著那個埠_也連不上() {
    let l = to_be_closed();
    let to = l.local_addr().unwrap();
    let carried = l.try_clone().unwrap();
    assert!(TcpStream::connect(to).is_ok());
    stop_listening(l);
    assert!(TcpStream::connect(to).is_err());
    drop(carried);
}

#[tokio::test]
async fn 之前開著的連線斷了也不會拿來送_所以分得出沒送到() {
    let l = to_be_closed();
    let r = at("http", &l);
    let old = std::thread::spawn(move || {
        let mut c = l.accept().unwrap().0;
        read_request(&mut c);
        stop_listening(l);
        say_ok(&mut c);
        read_request(&mut c)
    });
    r.post_room_tell_unsent(words()).await.unwrap();
    let e = r.post_room_tell_unsent(words()).await.unwrap_err();
    assert!(never_sent(&e), "{e}");
    drop(r);
    assert_eq!(tokio::task::spawn_blocking(move || old.join().unwrap()).await.unwrap(), "");
}

#[tokio::test]
async fn 其他動作的等待時間不變_不受群組發言的連線時限影響() {
    let l = local();
    let t = Instant::now();
    let e = at("https", &l).with_connect_retry(&[]).api_with("roster", Some(json!({})), Duration::from_millis(1_800)).await.unwrap_err();
    assert!(t.elapsed() >= Duration::from_millis(1_700), "{:?}", t.elapsed());
    assert!(e.contains(crate::err_code::TIMED_OUT) && !never_sent(&e), "{e}");
}

#[cfg(target_os = "linux")]
fn full_door() -> (TcpListener, Vec<std::net::TcpStream>) {
    let s = tokio::net::TcpSocket::new_v4().unwrap();
    s.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let l = s.listen(1).unwrap().into_std().unwrap();
    l.set_nonblocking(false).unwrap();
    let to = l.local_addr().unwrap();
    let held = std::iter::from_fn(|| TcpStream::connect_timeout(&to, Duration::from_millis(200)).ok()).take(10).collect::<Vec<_>>();
    assert!(held.len() < 10, "排隊沒有滿");
    (l, held)
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn 送出去的東西完全沒有回音_算沒送到() {
    let (l, _held) = full_door();
    let e = at("http", &l).post_room_tell_unsent(words()).await.unwrap_err();
    assert!(never_sent(&e), "{e}");
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn 網路慢_過了一陣子才接通_照正式的時限貼得出去() {
    let (l, held) = full_door();
    let r = at("http", &l).with_room_limits(ROOM_LIMITS);
    let n = held.len();
    let server = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1_500));
        for _ in 0..n {
            l.accept().unwrap();
        }
        let mut c = l.accept().unwrap().0;
        let q = read_request(&mut c);
        say_ok(&mut c);
        q
    });
    let t = Instant::now();
    r.post_room_tell_unsent(words()).await.unwrap();
    assert!(t.elapsed() >= Duration::from_millis(1_500), "{:?}", t.elapsed());
    assert!(server.join().unwrap().contains("room_post"));
}

#[test]
fn 連線時限留得下慢網路_也留時間送出() {
    assert!(ROOM_LIMITS.connect >= Duration::from_secs(15) && ROOM_LIMITS.connect + Duration::from_secs(5) <= ROOM_LIMITS.total);
}
