use super::env::Env;
use super::{Fail, Io, R};
use crate::bridge::worker::respond_gate;
use std::io::Read;

const USAGE: &str = "用法：asn respond-gate --dir <worker 資料夾> < hook 輸入
自動回信的 Claude 動手前先核對要讀寫的位置。可以就不印東西，不行印出 deny 的 JSON。";

pub async fn main(args: &[String], _env: &Env, io: &mut Io<'_>) -> R<i32> {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        io.outln(USAGE);
        return Ok(0);
    }
    let dir = args.iter().position(|a| a == "--dir").and_then(|i| args.get(i + 1)).ok_or_else(|| Fail::new(1, USAGE))?;
    let mut buf = Vec::new();
    io.stdin.read_to_end(&mut buf).map_err(|e| Fail::new(1, format!("讀不到 hook 輸入：{e}")))?;
    let env: Vec<(String, String)> = crate::appimage::vars().into_iter().collect();
    if let Some(why) = respond_gate::refusal(std::path::Path::new(dir), &String::from_utf8_lossy(&buf), &env, crate::identity::home_dir()) {
        io.errln(&why);
        io.outln(&respond_gate::answer(&why));
    }
    Ok(0)
}
