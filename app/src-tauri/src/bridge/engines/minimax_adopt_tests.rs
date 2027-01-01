use super::*;
use serde_json::json;

const SID: &str = "mvs_4e52aa9c24e94a0dac05feab4a003243";
const FINISHED: &str = include_str!("../../../tests/fixtures/mcode-acp/0.9.4/finished.jsonl");
const ASKING: &str = include_str!("../../../tests/fixtures/mcode-acp/0.9.4/asking.jsonl");

fn recorded() -> Vec<Talk> {
    let v: Value = serde_json::from_str(include_str!("../../../tests/fixtures/mcode-acp/0.9.4/session_list.json")).unwrap();
    read_talks(v["result"]["sessions"].as_array().unwrap())
}

fn facts(cwd: &str, started_ms: u64) -> Facts<'_> {
    Facts { cwd, started_ms, neighbors: 0 }
}

#[test]
fn _9237_名單條目取出程序編號_只認_minimax_的() {
    assert_eq!(["minimax #94", "minimax #94（前景）"].map(proc_pid), [Some(94), Some(94)]);
    assert_eq!(["pi · MiniMax #94（前景）", "minimax #94（背景）x", "MiniMax-專案", "minimax"].map(proc_pid), [None, Some(94), None, None]);
}

#[test]
fn _9237_真的清單_開起來以後只有一段更新過才接_零段多段都說原因() {
    let talks = recorded();
    assert_eq!(talks.len(), 4, "真的回答每一筆都讀得懂");
    let (newest, second) = (talks[0].clone(), &talks[1]);
    let at = |started| resolve(&facts(&newest.cwd, started), &talks);
    assert_eq!(at(second.updated_ms + 1), Ok(newest.clone()));
    assert_eq!(at(newest.updated_ms), Ok(newest.clone()), "剛好同一毫秒也算開起來以後");
    assert_eq!(at(newest.updated_ms + 1), Err(Unclear::Silent));
    assert_eq!(at(second.updated_ms), Err(Unclear::Many));
    assert_eq!(resolve(&facts("/別的資料夾", 0), &talks), Err(Unclear::Silent), "別的資料夾的對話不算");
    assert_eq!(resolve(&facts(&format!("{}/", newest.cwd), second.updated_ms + 1), &talks), Ok(newest.clone()), "只差尾巴的斜線是同一個資料夾");
    assert_eq!(resolve(&Facts { neighbors: 1, ..facts(&newest.cwd, second.updated_ms + 1) }, &talks), Err(Unclear::Neighbor), "旁邊還有一個在跑就不猜");
}

#[test]
fn _9237_讀不懂的那幾筆跳過_識別碼不對的不拿去當參數() {
    let good = json!({ "sessionId": SID, "cwd": "/p", "updatedAt": "2027-01-01T02:06:43.060Z" });
    let with = |k: &str, v: Value| {
        let mut r = good.clone();
        r[k] = v;
        r
    };
    let rows = [good.clone(), with("sessionId", json!("--yolo")), with("sessionId", json!("mvs_../../x1234")), with("updatedAt", json!("昨天")), with("cwd", Value::Null)];
    assert_eq!(read_talks(&rows), [Talk { session_id: SID.into(), cwd: "/p".into(), updated_ms: 1_798_769_203_060 }]);
}

fn with_book(text: &str) -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    let day = d.path().join("v2/sessions/2027/01/01");
    let other = day.join("01-54-32-032-session_bXZzXzUyZGRlNGU4YjhmZTRkNWNiNmMzMWVjZTBkNjI0YmU0");
    let mine = day.join("01-54-22-584-session_bXZzXzRlNTJhYTljMjRlOTRhMGRhYzA1ZmVhYjRhMDAzMjQz");
    for (dir, text) in [(other, ""), (mine, text)] {
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("messages.jsonl"), text).unwrap();
    }
    d
}

#[test]
fn _9237_真的對話記錄_回完才算閒著_想到一半_跑工具_等你回答都算在忙() {
    let lines: Vec<&str> = FINISHED.lines().collect();
    assert_eq!(lines.len(), 4, "一問、叫工具、工具結果、回完");
    let told: Vec<bool> = (1..=4).map(|n| busy(with_book(&lines[..n].join("\n")).path(), SID)).collect();
    assert_eq!(told, [true, true, true, false]);
    assert!(busy(with_book(ASKING).path(), SID), "停在「要不要放行」");
}

#[test]
fn _9237_記錄找不到當作閒著_最後一筆太長讀不完整就當在忙() {
    let empty = tempfile::tempdir().unwrap();
    assert!(!busy(empty.path(), SID));
    assert!(!busy(with_book("").path(), SID));
    let long = json!({ "message": { "role": "toolResult", "content": "x".repeat(100_000) } }).to_string();
    assert!(busy(with_book(&format!("{FINISHED}\n{long}")).path(), SID));
}

#[test]
fn _9237_資料夾照程式自己的設定找() {
    let home = Path::new("/home/me");
    assert_eq!(data_dir(home, None), home.join(".minimax"));
    assert_eq!(data_dir(home, Some(" ".into())), home.join(".minimax"));
    assert_eq!(data_dir(home, Some("/data/mm".into())), Path::new("/data/mm"));
}

#[test]
fn _9237_名字帶資料夾名_撞名時多帶對話的前四碼_手動接回的指令帶同一段() {
    assert_eq!(partner_name("/home/me/我的 專案", SID), ["MiniMax-我的專案", "MiniMax-我的專案-4e52"]);
    assert_eq!(partner_name("/", SID)[0], "MiniMax-接手");
    let cmd = manual_command(&Talk { session_id: SID.into(), cwd: "/p/a".into(), updated_ms: 0 });
    assert!(cmd.contains("/p/a") && cmd.ends_with(&format!("mcode --session {SID}")), "{cmd}");
}
