//! 觀測校準的取樣（#2835 B）：巡檢掃對話檔的壓縮標記時，順手記下「最近一次自動壓縮」的壓縮前 token 數。
//! 標記的形狀照真的對話紀錄：`compactMetadata` 裡有 `trigger`（auto／manual）與 `preTokens`。
use super::*;
use serde_json::json;

const T0: u64 = 1_800_000_000_000; // 開窗時間（毫秒）

/// 這張單最早查到的 13 次自動壓縮的壓縮前 token 數（取自真的對話紀錄的 compactMetadata.preTokens）
const REAL_PRE: [u64; 13] = [297_603, 368_774, 367_417, 367_353, 367_281, 367_307, 366_537, 371_723, 367_175, 368_150, 367_321, 367_843, 367_457];

fn iso(ms: u64) -> String {
    crate::quota_core::iso_secs(ms as i64).replace('Z', &format!(".{:03}Z", ms % 1000))
}

/// 真的壓縮標記的形狀（只留這支程式會看的欄位與幾個無關欄位）
fn mark(ms: u64, trigger: &str, pre: u64) -> String {
    json!({
        "type": "system", "subtype": "compact_boundary", "content": "Conversation compacted", "level": "info",
        "compactMetadata": { "trigger": trigger, "preTokens": pre, "postTokens": 36_027, "durationMs": 19, "precomputed": true },
        "timestamp": iso(ms), "sessionId": "s"
    })
    .to_string()
}

fn advance(lines: &[String], since: u64) -> Progress {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("s.jsonl");
    std::fs::write(&p, lines.join("\n") + "\n").unwrap();
    let mut pr = Progress::new(p);
    pr.advance(since).unwrap();
    pr
}

#[test]
fn 十三筆真實的自動壓縮_取最後一筆的壓縮前_token_數() {
    let lines: Vec<String> = REAL_PRE.iter().enumerate().map(|(i, n)| mark(T0 + 1000 * (i as u64 + 1), "auto", *n)).collect();
    let pr = advance(&lines, T0);
    assert_eq!(pr.count, 13);
    assert_eq!(pr.pre_auto, Some(367_457), "最近一筆自動壓縮，不是最大（371,723）也不是第一筆（297,603）");
}

#[test]
fn 手動壓縮不取代也不拉低_只有手動就沒有取樣() {
    // 手動 /compact 常在用量很低時下：壓縮前只有 4 萬
    let pr = advance(&[mark(T0 + 1000, "auto", 367_529), mark(T0 + 2000, "manual", 41_000)], T0);
    assert_eq!((pr.count, pr.pre_auto), (2, Some(367_529)), "兩次都算次數，但手動的不進取樣");
    let only_manual = advance(&[mark(T0 + 1000, "manual", 41_000)], T0);
    assert_eq!((only_manual.count, only_manual.pre_auto), (1, None));
}

#[test]
fn 視窗被縮小又放大_取最近一次_不卡在舊的大值() {
    let small_then_big = advance(&[mark(T0 + 1000, "auto", 167_000), mark(T0 + 2000, "auto", 367_000)], T0);
    assert_eq!(small_then_big.pre_auto, Some(367_000), "放大後下一次自動壓縮就跟上");
    let big_then_small = advance(&[mark(T0 + 1000, "auto", 367_000), mark(T0 + 2000, "auto", 167_000)], T0);
    assert_eq!(big_then_small.pre_auto, Some(167_000), "縮小後下一次自動壓縮就跟上（取最大會卡在 367,000）");
}

#[test]
fn 沒有這兩欄_壞值_開窗之前的標記_都沒有取樣() {
    // 舊版沒有 compactMetadata
    let old = json!({ "type": "system", "subtype": "compact_boundary", "timestamp": iso(T0 + 1000) }).to_string();
    // 欄位是壞值：0、負數、字串、小數
    let bad = |pre: Value| json!({ "type": "system", "subtype": "compact_boundary", "timestamp": iso(T0 + 1000), "compactMetadata": { "trigger": "auto", "preTokens": pre } }).to_string();
    for line in [old, bad(json!(0)), bad(json!(-5)), bad(json!("367529")), bad(json!(367529.5))] {
        let pr = advance(&[line.clone()], T0);
        assert_eq!((pr.count, pr.pre_auto), (1, None), "{line}");
    }
    // 開窗之前的壓縮（舊對話接回來）：次數不算、取樣也不算
    let before = advance(&[mark(T0 - 5000, "auto", 297_603)], T0);
    assert_eq!((before.count, before.pre_auto), (0, None));
}

#[test]
fn 只讀新增的部分_取樣跟著新增的標記走_檔案被換掉就歸零() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("s.jsonl");
    std::fs::write(&p, mark(T0 + 1000, "auto", 367_000) + "\n").unwrap();
    let mut pr = Progress::new(p.clone());
    pr.advance(T0).unwrap();
    assert_eq!(pr.pre_auto, Some(367_000));
    // 新增一筆自動壓縮：取樣換成新的
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().append(true).open(&p).unwrap();
    writeln!(f, "{}", mark(T0 + 2000, "auto", 250_000)).unwrap();
    pr.advance(T0).unwrap();
    assert_eq!(pr.pre_auto, Some(250_000));
    // 檔案被換成沒有自動壓縮的：次數與取樣一起歸零重算
    std::fs::write(&p, mark(T0 + 3000, "manual", 41_000) + "\n").unwrap();
    pr.advance(T0).unwrap();
    assert_eq!((pr.count, pr.pre_auto), (1, None));
}
