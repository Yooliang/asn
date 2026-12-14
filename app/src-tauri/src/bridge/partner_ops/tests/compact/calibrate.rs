//! 觀測校準的端到端（#2835 B）：同一個視窗，名單（橫幅）、巡檢（叫交接）、視窗詳情三處拿同一個校準後的壓縮窗。
//! 登記簿是全程式共用的，所以每支測試都把視窗的對話編號換成只有這支測試用的，不和別的測試撞。
use super::*;
use crate::bridge::roster::{apply_mod_status, Window};

/// 夥伴「目標」（pid 220）的對話編號換成 `sid`；別的設定照 rig
fn calib_rig(sid: &str) -> Rig {
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    write_session(&r.sessions, 220, sid, "目標", "idle", r.work.to_str().unwrap());
    r
}

/// 對話紀錄：每個 (trigger, preTokens) 一筆開窗之後的壓縮標記；preTokens 是 None＝舊版 Claude 沒有 compactMetadata
fn put_transcript(r: &Rig, sid: &str, marks: &[(&str, Option<u64>)]) {
    let dir = r.projects.join("D--Github-工作");
    std::fs::create_dir_all(&dir).unwrap();
    let iso = |ms: u64| format!("{}.000Z", crate::quota_core::iso_secs(ms as i64).trim_end_matches('Z'));
    let mut text = json!({ "type": "user", "cwd": r.work.to_string_lossy() }).to_string() + "\n";
    for (i, (trigger, pre)) in marks.iter().enumerate() {
        let mut v = json!({ "type": "system", "subtype": "compact_boundary", "timestamp": iso(NOW + 1000 * i as u64) });
        if let Some(p) = pre {
            v["compactMetadata"] = json!({ "trigger": trigger, "preTokens": p, "postTokens": 36_027 });
        }
        text += &(v.to_string() + "\n");
    }
    std::fs::write(dir.join(format!("{sid}.jsonl")), text).unwrap();
}

/// 外掛真的寫出來的形狀：`limit` 是模型的完整視窗 100 萬、`used` 是已用 token
fn put_used(r: &Rig, sid: &str, used: u64) {
    r.status_file(sid, json!({ "sessionId": sid, "state": "idle", "at": NOW + 60_000, "ctxAt": NOW + 60_000, "model": "claude-sonnet-5-5",
        "context": { "used": used, "limit": 1_000_000, "percent": used as f64 / 10_000.0 } }));
}

/// 巡檢給的用量百分比（叫交接用的那個）
fn scan_pct(r: &Rig, sid: &str) -> Option<u8> {
    r.ops.compact_scan().into_iter().find(|w| w.sid == sid).and_then(|w| w.context).map(|c| c.pct)
}

/// 名單（紅色橫幅）給的用量百分比
fn roster_pct(r: &Rig, sid: &str) -> Option<u8> {
    let mut ws = vec![Window::claude("目標", None, "x", 220, 0, Some(sid.to_string()))];
    apply_mod_status(&mut ws, &r.status, NOW);
    ws[0].context_pct
}

/// 視窗詳情的上下文
fn detail(r: &Rig) -> Value {
    r.run("info", json!({})).result.unwrap().get("context").cloned().unwrap_or(Value::Null)
}

#[test]
fn 實際壓縮點偏小的視窗_名單與巡檢是同一個_85_詳情的窗也是校準後的() {
    // 自動壓縮在 297,603（比 ASN 的 40 萬小）：窗＝297,603＋3.3 萬＝330,603；用量 28 萬 → 85%，過 80% 的叫點
    let r = calib_rig("sid-calib-small");
    put_used(&r, "sid-calib-small", 280_000);
    put_transcript(&r, "sid-calib-small", &[("auto", Some(297_603))]);
    assert_eq!(roster_pct(&r, "sid-calib-small"), Some(70), "巡檢還沒掃過（開機後 30 秒內）：名單先用 ASN 的窗");
    assert_eq!(scan_pct(&r, "sid-calib-small"), Some(85), "巡檢（叫交接）");
    assert_eq!(roster_pct(&r, "sid-calib-small"), Some(85), "名單與橫幅：和巡檢同一個值，橫幅變紅＝ASN 會叫");
    assert_eq!(detail(&r), json!({ "used": 280_000, "limit": 330_603, "percent": 85 }), "詳情的窗也是校準後的");
}

#[test]
fn 沒有取樣_舊版標記_或只有手動壓縮_和沒有校準時一樣() {
    for (sid, marks) in [
        ("sid-calib-none", vec![("auto", None)]),                   // 舊版 Claude：標記沒有 compactMetadata
        ("sid-calib-manual", vec![("manual", Some(297_603))]),      // 只有手動壓縮：不拿來校準
        ("sid-calib-zero", vec![]),                                 // 還沒壓縮過
    ] {
        let r = calib_rig(sid);
        put_used(&r, sid, 280_000);
        put_transcript(&r, sid, &marks);
        assert_eq!(scan_pct(&r, sid), Some(70), "{sid}");
        assert_eq!(roster_pct(&r, sid), Some(70), "{sid}");
        assert_eq!(detail(&r), json!({ "used": 280_000, "limit": 400_000, "percent": 70 }), "{sid}");
    }
}

#[test]
fn 實際壓縮點比原本的窗大_不放大_照原本的窗算() {
    // 舊視窗還在用 100 萬的窗（自動壓縮在 967,000）：ASN 的窗 40 萬不放大，用量 34 萬 → 85%，照叫
    let r = calib_rig("sid-calib-big");
    put_used(&r, "sid-calib-big", 340_000);
    put_transcript(&r, "sid-calib-big", &[("auto", Some(967_000))]);
    assert_eq!(scan_pct(&r, "sid-calib-big"), Some(85));
    assert_eq!(roster_pct(&r, "sid-calib-big"), Some(85));
    assert_eq!(detail(&r), json!({ "used": 340_000, "limit": 400_000, "percent": 85 }));
}

#[test]
fn 又壓縮了一次_校準跟上最近一次_用量超過窗時名單夾在_100_詳情照實給() {
    let r = calib_rig("sid-calib-follow");
    put_used(&r, "sid-calib-follow", 280_000);
    put_transcript(&r, "sid-calib-follow", &[("auto", Some(297_603))]);
    assert_eq!(scan_pct(&r, "sid-calib-follow"), Some(85));
    // 視窗又自動壓縮一次，這次落在 36.7 萬（使用者把窗放回 40 萬）：窗跟著回到 40 萬
    put_transcript(&r, "sid-calib-follow", &[("auto", Some(297_603)), ("auto", Some(367_457))]);
    assert_eq!(scan_pct(&r, "sid-calib-follow"), Some(70), "最近一次自動壓縮 367,457 ＋3.3 萬＝400,457，取 ASN 的 40 萬");
    assert_eq!(roster_pct(&r, "sid-calib-follow"), Some(70));
    // 視窗被縮小到 16.7 萬：窗＝20 萬，28 萬已經超過；名單與巡檢夾在 100，詳情照實給 140
    put_transcript(&r, "sid-calib-follow", &[("auto", Some(297_603)), ("auto", Some(367_457)), ("auto", Some(167_000))]);
    assert_eq!(scan_pct(&r, "sid-calib-follow"), Some(100));
    assert_eq!(roster_pct(&r, "sid-calib-follow"), Some(100));
    assert_eq!(detail(&r), json!({ "used": 280_000, "limit": 200_000, "percent": 140 }));
}
