//! #3232：子程序結束後，讀管線不能無限等。用「讀到資料之後就卡住」的假管線，不需要真的子程序。
use super::child_pipes::*;
use std::io::Read;
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};

/// 先給一段資料，之後一直卡著（像孫程序握著管線的寫入端）；`hold` 的另一端放掉才會結束（回 0＝讀完）
struct Held {
    first: Option<Vec<u8>>,
    hold: Receiver<()>,
}

impl Read for Held {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if let Some(d) = self.first.take() {
            buf[..d.len()].copy_from_slice(&d);
            return Ok(d.len());
        }
        let _ = self.hold.recv();
        Ok(0)
    }
}

fn held(first: &str) -> (Held, std::sync::mpsc::Sender<()>) {
    let (tx, rx) = channel();
    (Held { first: Some(first.as_bytes().to_vec()), hold: rx }, tx)
}

#[test]
fn 管線正常讀完_回完整的輸出_不用等滿時限() {
    let t0 = Instant::now();
    let p = ChildPipes::from_readers(Some(&b"out line\n"[..]), Some(&b"err line\n"[..]));
    let got = p.finish(Duration::from_secs(5));
    assert_eq!(got.out, b"out line\n");
    assert_eq!(got.err, b"err line\n");
    assert!(got.complete, "兩條都讀到結束，是完整的");
    assert!(t0.elapsed() < Duration::from_secs(2), "讀得完就馬上回，不能等滿時限");
}

#[test]
fn 管線被握著不放_最多等到時限_拿目前讀到的_標示沒讀完() {
    let (out, _keep_out) = held("已經讀到的");
    let (err, _keep_err) = held("");
    let t0 = Instant::now();
    let got = ChildPipes::from_readers(Some(out), Some(err)).finish(Duration::from_millis(300));
    let took = t0.elapsed();
    assert!(took >= Duration::from_millis(300) && took < Duration::from_secs(3), "等滿時限就放手，不無限等：{took:?}");
    assert_eq!(got.out, "已經讀到的".as_bytes(), "已經讀到的要拿到");
    assert!(!got.complete, "管線還被握著，不能說是完整的");
}

#[test]
fn 只有一條被握著_也算沒讀完() {
    let (out, _keep) = held("a");
    let got = ChildPipes::from_readers(Some(out), Some(&b"b"[..])).finish(Duration::from_millis(200));
    assert!(!got.complete);
    assert_eq!(got.err, b"b");
}

#[test]
fn 沒接管線的那條當作空的_不卡住() {
    let got = ChildPipes::from_readers(None::<&[u8]>, Some(&b"x"[..])).finish(Duration::from_secs(5));
    assert!(got.out.is_empty() && got.complete);
    assert_eq!(got.err, b"x");
}

/// #3234：`run_capture` 要求輸出最多留 8192 位元組；超過的要讀掉丟棄（不是停止讀），子程序才不會卡在寫入
#[test]
fn 設了上限_只留前面_超過的照樣讀掉_每一條各自算() {
    let big: Vec<u8> = (0..20_000u32).map(|i| b'a' + (i % 26) as u8).collect();
    let small = b"short".to_vec();
    let got = ChildPipes::from_readers_capped(Some(std::io::Cursor::new(big.clone())), Some(std::io::Cursor::new(small)), 8192).finish(Duration::from_secs(5));
    assert_eq!(got.out, &big[..8192], "只留前 8192 位元組");
    assert_eq!(got.err, b"short", "沒超過的那條完整留著");
    assert!(got.complete, "超過上限的部分讀掉了，讀到結束＝完整（是刻意截短，不是沒讀完）");
}

#[test]
fn 時限內管線放掉了_就是完整的() {
    let (out, keep) = held("一半");
    let p = ChildPipes::from_readers(Some(out), None::<&[u8]>);
    // 孫程序在時限內結束、放掉管線：讀取結束，算讀完
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        drop(keep);
    });
    let got = p.finish(Duration::from_secs(5));
    assert!(got.complete);
    assert_eq!(got.out, "一半".as_bytes());
}
