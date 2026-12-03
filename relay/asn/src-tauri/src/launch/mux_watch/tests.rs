use super::*;
use crate::launch::watch_ledger::write_state;

#[test]
fn 沒有工作資料夾_不碰目前目錄() {
    assert_eq!(state_file(Path::new("")), None, "不能組成目前目錄的路徑");
    assert_eq!(state_file(Path::new("a")), Some(Path::new("a").join(STATE_FILE)));
    let notice = std::env::current_dir().unwrap().join(NOTICE_FILE);
    let before = notice.exists();
    queue_notice(Path::new(""), 1, true, 0);
    assert_eq!(notice.exists(), before, "通知檔不能寫到目前目錄");
    let src = crate::settings::src_scan::module_source("launch/mux_watch.rs").replace("\r\n", "\n");
    let start = src.find("pub fn start(terms").unwrap();
    let (guard, spawn) = (src[start..].find("state_file(work_dir).is_none()").unwrap(), src[start..].find("spawn(move").unwrap());
    assert!(guard < spawn, "要在開監看之前擋下");
}

const M1: (u32, u64) = (100, 20_000_000);
const M2: (u32, u64) = (200, 30_000_000);

fn obs(live: Option<(u32, u64)>, names: &[&str]) -> Observed {
    Observed { live, partners: names.iter().map(|s| Member::from(*s)).collect(), stopped: None, ..Default::default() }
}

/// #2479：監看認人只看代號。改名是同一位（接回來就不再算還沒接回），同名不同代號是兩位
#[test]
fn _2479_監看認人只看代號_改名是同一位_同名不同代號是兩位() {
    let one = Member { id: "p_00000000000000000001".parse().unwrap(), label: "甲".into() };
    let renamed = Member { label: "新甲".into(), ..one.clone() };
    let twin = Member { id: "p_00000000000000000002".parse().unwrap(), label: "甲".into() };
    assert!(one == renamed && one != twin);
    let with = |mux: (u32, u64), list: Vec<Member>| Observed { live: Some(mux), partners: list, ..Default::default() };
    let mut w = Watch::default();
    w.tick(&with(M1, vec![one.clone(), twin.clone()]), 0);
    w.note_exited(std::slice::from_ref(&twin), 1);
    let inc = w.tick(&with(M2, vec![]), TICK_MS).expect("換服務算事故");
    assert_eq!(inc.partners, vec![one.clone()], "同名那一位自己結束了，不在事故名單");
    w.tick(&with(M2, vec![renamed]), 2 * TICK_MS);
    assert!(w.lost.is_empty(), "改了名字的同一位接回來了");
}

/// #1897 ③ 守門：心跳只讀不判。同一串觀察，`hb` 填任何值，`Watch::tick` 的每一輪結果都和 `hb` 預設值時一模一樣
#[test]
fn t1897_tick_對_hb_的任何值結果都不變() {
    use crate::launch::mux_heartbeat::Hb;
    let all = [Hb::NotSupported, Hb::Fresh, Hb::Stale { secs: 500 }, Hb::Unreadable];
    // 活著、停了、換成別的 mux、又回來，各種情境都走一遍
    let script: Vec<Observed> = vec![
        obs(Some(M1), &["甲", "乙"]),
        obs(Some(M1), &["甲", "乙"]),
        obs(None, &[]),
        obs(None, &[]),
        obs(Some(M2), &["甲"]),
        Observed { live: None, record: Some(M1), ..Default::default() },
        Observed { live: None, record: Some(M1), ..Default::default() },
    ];
    let run = |hb: Hb| {
        let mut w = Watch::default();
        script.iter().enumerate().map(|(i, o)| w.tick(&Observed { hb, ..o.clone() }, i as u64 * TICK_MS)).collect::<Vec<_>>()
    };
    let base = run(Hb::default());
    assert!(base.iter().any(|r| r.is_some()), "劇本要真的出過事故，不然這個守門是空的");
    for hb in all {
        assert_eq!(run(hb), base, "hb={hb:?} 不能影響判斷");
    }
}

#[test]
fn mux_不見了_連續兩輪才算_同一次事故只回一次() {
    let mut w = Watch::default();
    assert_eq!(w.tick(&obs(Some(M1), &["甲", "乙"]), 0), None);
    assert_eq!(w.tick(&obs(Some(M1), &["甲", "乙"]), TICK_MS), None);
    assert_eq!(w.tick(&obs(None, &[]), 2 * TICK_MS), None, "第一輪看不到只是懷疑（查程序偶爾會暫時失敗）");
    let inc = w.tick(&obs(None, &[]), 3 * TICK_MS).expect("第二輪還看不到才算");
    assert!(inc.resume);
    assert_eq!(inc.partners, ["甲", "乙"]);
    assert_eq!(w.tick(&obs(None, &[]), 4 * TICK_MS), None, "同一個 mux 只算一次");
    assert_eq!(w.tick(&obs(None, &[]), 5 * TICK_MS), None);
}

/// #1818 的時間線：06:34:15 ASN 開起來（mux 活著）→ 06:47:17 mux 崩潰（程序結束但 ASN 握著 handle）→
/// 06:49:16 更新把 ASN 結束 → 06:49:36 新 ASN → 06:49:49 新 mux。舊判斷下 live 一直是舊 mux，沒有任何一輪下結論；
/// 修正後 live 在崩潰後變成 None，兩輪（60 秒）內報一次，重開後不重複
#[test]
fn t1818_崩潰後兩分鐘內更新重開_舊ASN來得及報一次_新ASN不重複() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let t0 = 0u64; // 06:34:15
    let crash = t0 + (12 * 60 + 62) * 1000; // 06:47:17
    let exit_at = t0 + (14 * 60 + 61) * 1000; // 06:49:16
    let mut w = Watch::default();
    let mut reports = 0;
    let mut t = t0;
    while t < exit_at {
        // 崩潰之前活著；崩潰之後 live_pid 回 None（修正後）
        let o = if t < crash { obs(Some(M1), &["asn西川"]) } else { obs(None, &[]) };
        if let Some(inc) = w.tick(&o, t) {
            assert_eq!(inc.partners, ["asn西川"]);
            reports += 1;
        }
        write_state(&f, &mut w, t);
        t += TICK_MS;
    }
    assert_eq!(reports, 1, "新 ASN 起來之前，舊 ASN 就該報出這一次");
    // 06:49:36 新 ASN 載入狀態、06:49:49 起新 mux
    let mut w2 = Watch::load(&f, None);
    let new_start = exit_at + 20_000;
    assert_eq!(w2.tick(&obs(None, &[]), new_start), None);
    assert_eq!(w2.tick(&obs(Some(M2), &["asn西川"]), new_start + TICK_MS), None, "同一次崩潰不報第二次");
    assert_eq!(w2.tick(&obs(Some(M2), &["asn西川"]), new_start + 2 * TICK_MS), None);
}

/// #1837：新 ASN 啟動時讀到的上次狀態要留一行（只有程序編號與數量，不含夥伴名字）
#[test]
fn t1837_啟動時讀到的上次狀態_寫成一行_不含夥伴名字() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["機密夥伴名", "乙"]), 0);
    write_state(&f, &mut w, 0);
    // 夥伴數與還沒接回數讀終端對照表（已登記 2、暫時接不回 1），不是監看檔自己記的名單（那份記了 2 位、沒有還沒接回）
    let line = Watch::load(&f, None).startup_line(Some(Some(42)), (2, 1));
    assert!(line.contains(&format!("程序 {}", M1.0)), "{line}");
    assert!(line.contains("夥伴 3 位，還沒接回 1 位") && line.contains("42 秒前"), "{line}");
    assert!(!line.contains("機密夥伴名"), "不記名字：{line}");
    assert!(Watch::default().startup_line(None, (0, 0)).contains("無") && Watch::default().startup_line(None, (0, 0)).contains("沒有狀態檔"));
    let no_time = Watch::default().startup_line(Some(None), (0, 0));
    assert!(no_time.contains("狀態檔沒有監看寫入時間") && !no_time.contains("沒有狀態檔"), "{no_time}");
}

/// #1837：重開機丟掉狀態的情況，紀錄要講得出來
#[test]
fn t1837_開機時間變了丟掉記著的_啟動紀錄寫明() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let mut w = Watch::load(&f, Some(5_000_000));
    w.tick(&obs(Some(M1), &["甲"]), 0);
    write_state(&f, &mut w, 0);
    let line = Watch::load(&f, Some(9_999_999)).startup_line(Some(Some(1)), (0, 0));
    assert!(line.contains("開機時間變了"), "{line}");
    let same = Watch::load(&f, Some(5_000_100)).startup_line(Some(Some(1)), (0, 0));
    assert!(same.contains(&format!("程序 {}", M1.0)) && !same.contains("開機時間變了"), "{same}");
}

#[test]
fn 暫時看不到又回來_不算掛掉() {
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲"]), 0);
    assert_eq!(w.tick(&obs(None, &[]), TICK_MS), None);
    assert_eq!(w.tick(&obs(Some(M1), &["甲"]), 2 * TICK_MS), None);
    assert_eq!(w.tick(&obs(None, &[]), 3 * TICK_MS), None, "又懷疑一次，懷疑的次數重新算");
    assert_eq!(w.tick(&obs(Some(M1), &["甲"]), 4 * TICK_MS), None);
}

#[test]
fn 換成別的_mux_馬上算_舊的夥伴名單照記著的報() {
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲", "乙"]), 0);
    // 舊 mux 沒了、被下一次 ensure 起了新的；對照表那幾列已被移除
    let inc = w.tick(&obs(Some(M2), &[]), TICK_MS).expect("換了 mux 就是舊的沒了");
    assert_eq!(inc.partners, ["甲", "乙"]);
}

#[test]
fn 我們自己收的不算掛掉_記號是這個_mux_而且晚於記下的時間() {
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲"]), 10_000);
    let mut gone = obs(None, &[]);
    gone.stopped = Some((M1.0, 20_000));
    assert_eq!(w.tick(&gone, 40_000), None);
    assert_eq!(w.tick(&gone, 70_000), None, "留記號的收法不算事故");
    // 記號是別的 mux 的、或比記下的時間早很多（上一個 mux 的記號）：不能拿來放過這一次
    let mut w2 = Watch::default();
    w2.tick(&obs(Some(M1), &["甲"]), 100_000);
    let mut other = obs(None, &[]);
    other.stopped = Some((999, 120_000));
    w2.tick(&other, 130_000);
    assert!(w2.tick(&other, 160_000).is_some(), "別的 mux 的記號不算");
    let mut w3 = Watch::default();
    w3.tick(&obs(Some(M1), &["甲"]), 100_000);
    let mut old = obs(None, &[]);
    old.stopped = Some((M1.0, 10_000));
    w3.tick(&old, 130_000);
    assert!(w3.tick(&old, 160_000).is_some(), "記號早於記下的時間，是更早收掉的上一個 mux");
}

/// #1860 F：工作管理員重啟（停了、馬上換成新服務）帶著停止記號，監看不下結論、不動十分鐘冷卻的紀錄；
/// 沒有記號的同樣換服務才算事故（拿掉記號就會紅，證明測的是記號）
#[test]
fn t1860f_帶停止記號的換服務_不算事故_不動冷卻紀錄() {
    // 記下 M1 的時間 100_000；使用者重啟：記號是 M1、時間 110_000；下一輪看到的已是 M2（舊夥伴還沒接回，名單是空的）
    let mut stopped = obs(Some(M2), &[]);
    stopped.stopped = Some((M1.0, 110_000));
    let mut w = Watch::default();
    w.last_resume_at = Some(7);
    w.tick(&obs(Some(M1), &["甲", "乙"]), 100_000);
    assert_eq!(w.tick(&stopped, 130_000), None, "有記號的換服務不算事故");
    assert_eq!(w.last_resume_at, Some(7), "不動冷卻紀錄：使用者重啟不占十分鐘一次的自動接回額度");
    assert!(w.resume_quota_ok(7 + RESUME_GAP_MS), "冷卻照原本的時間算");
    // 對照：同樣的換服務、沒有記號，就是事故，而且會佔額度
    let mut w2 = Watch::default();
    w2.last_resume_at = Some(7);
    w2.tick(&obs(Some(M1), &["甲", "乙"]), 100_000);
    let inc = w2.tick(&obs(Some(M2), &[]), 130_000).expect("沒有記號就是事故");
    assert_eq!(inc.partners, ["甲", "乙"]);
}

/// 二審 1／5：重啟時 stop 寫了停止記號、新服務起不來（沒有服務了）：監看這一輪不當事故（有 notify_down 與存下的名單接手），
/// 但記號只綁舊服務：之後別的服務（M2）起來、又掛掉，要照常報事故，不能被舊記號一直放過
#[test]
fn t1860f_起新服務失敗後_舊記號只放過舊服務_之後的服務掛了照常處理() {
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲"]), 100_000);
    let mut gone = obs(None, &[]);
    gone.stopped = Some((M1.0, 110_000));
    // 起不來：之後每一輪都看不到服務
    assert_eq!(w.tick(&gone, 130_000), None);
    assert_eq!(w.tick(&gone, 160_000), None, "舊服務是我們收的，不報事故");
    assert_eq!(w.tick(&gone, 190_000), None, "一直沒有服務也不重複報");
    // 之後使用者開了視窗（或再按重啟），M2 起來；記號檔還是 M1 的
    let mut m2 = obs(Some(M2), &["甲"]);
    m2.stopped = Some((M1.0, 110_000));
    assert_eq!(w.tick(&m2, 220_000), None);
    // M2 掛了：記號是 M1 的，不能放過
    let mut gone2 = obs(None, &[]);
    gone2.stopped = Some((M1.0, 110_000));
    assert_eq!(w.tick(&gone2, 250_000), None, "第一輪只是懷疑");
    let inc = w.tick(&gone2, 280_000).expect("M2 自己掛了，舊記號不能蓋掉它");
    assert_eq!(inc.partners, ["甲"]);
}

#[test]
fn 沒有夥伴的服務不見了_也算一次事故_不接回也不佔接回額度() {
    let empty = Incident { partners: vec![], resume: false };
    let mut w = Watch::default();
    assert_eq!(w.tick(&obs(Some(M1), &[]), 0), None, "第一輪只記下");
    assert_eq!(w.tick(&obs(None, &[]), TICK_MS), None, "只掉一輪不算");
    assert_eq!(w.tick(&obs(None, &[]), 2 * TICK_MS), Some(empty.clone()), "11-10 30家用：裡面沒有夥伴也要有訊號");
    // 夥伴都自己關了，之後服務不見：也是沒有夥伴的那種（結束碼 0 的由呼叫端略過，見 empty_normal_exit）
    let mut w2 = Watch::default();
    w2.tick(&obs(Some(M1), &["甲"]), 0);
    w2.tick(&obs(Some(M1), &[]), TICK_MS);
    assert_eq!(w2.tick(&obs(None, &[]), 2 * TICK_MS), None);
    assert_eq!(w2.tick(&obs(None, &[]), 3 * TICK_MS), Some(empty));
    // 沒有夥伴的事故不佔接回額度：接著有夥伴的那台掛了照樣自動接回
    let mut w3 = Watch::default();
    w3.tick(&obs(Some(M1), &[]), 0);
    w3.tick(&obs(Some(M2), &["甲"]), TICK_MS);
    w3.tick(&obs(None, &[]), 2 * TICK_MS);
    assert!(w3.tick(&obs(None, &[]), 3 * TICK_MS).unwrap().resume, "前一次沒有夥伴，不算用掉十分鐘一次的接回");
    // ASN 自己收的（有記號）照舊不算
    let mut w4 = Watch::default();
    w4.tick(&obs(Some(M1), &[]), 100_000);
    let mut gone = obs(None, &[]);
    gone.stopped = Some((M1.0, 110_000));
    w4.tick(&gone, 130_000);
    assert_eq!(w4.tick(&gone, 160_000), None);
}

#[test]
fn 監看連續看不到_十輪才算_只算一次_看得到了記恢復() {
    let mut b = Blind::default();
    for _ in 0..BLIND_ROUNDS - 1 {
        assert_eq!(b.step(false), BlindEvent::Same);
    }
    assert_eq!(b.step(false), BlindEvent::Became, "第 10 輪");
    for _ in 0..30 {
        assert_eq!(b.step(false), BlindEvent::Same, "只算一次");
    }
    assert_eq!(b.step(true), BlindEvent::Recovered);
    assert_eq!(b.step(true), BlindEvent::Same);
    // 中間看到一次就重新數
    for _ in 0..BLIND_ROUNDS - 1 {
        b.step(false);
    }
    b.step(true);
    assert_eq!(b.step(false), BlindEvent::Same);
    assert_eq!(blind_line("找不到終端服務的程式"), "看不到終端服務的狀態已經連續 10 輪（約 5 分鐘）：找不到終端服務的程式");
}

#[test]
fn 監看看不到的通知檔_寫了讀得到_壞檔當沒有() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read_blind(d.path()), None);
    queue_blind(d.path(), 42);
    assert_eq!(read_blind(d.path()), Some(42));
    clear_blind(d.path());
    assert_eq!(read_blind(d.path()), None);
    std::fs::write(d.path().join(BLIND_FILE), "壞掉").unwrap();
    assert_eq!(read_blind(d.path()), None);
    assert!(!d.path().join(BLIND_FILE).exists());
    queue_blind(Path::new(""), 1);
}

#[test]
fn 沒有夥伴而且正常結束_不算事故_被強制結束或崩潰才算() {
    let empty = Incident { partners: vec![], resume: false };
    assert!(empty_normal_exit(&empty, &exit_text(Some(0))));
    assert!(!empty_normal_exit(&empty, &exit_text(Some(1))), "被強制結束要算");
    assert!(!empty_normal_exit(&empty, &exit_text(Some(0xC000_00FD))), "崩潰（11-10 30家用 06:33 那種）要算");
    assert!(!empty_normal_exit(&empty, "結束碼不明（ASN 那時沒在看）"), "ASN 關著期間不見的也算");
    assert!(!empty_normal_exit(&Incident { partners: vec!["甲".into()], resume: true }, &exit_text(Some(0))), "有夥伴的照舊算");
    let line = incident_line(&empty, "崩潰（0xC00000FD，堆疊溢位）", None, 60, Some("事件記錄：…"));
    assert!(line.starts_with("終端服務停了：ASN 沒看到裡面有夥伴，沒有自動接回｜崩潰（0xC00000FD，堆疊溢位）"), "{line}");
}

#[test]
fn 十分鐘內又掛_只通知不接回_隔夠久又可以接() {
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲"]), 0);
    w.tick(&obs(None, &[]), TICK_MS);
    let first = w.tick(&obs(None, &[]), 2 * TICK_MS).unwrap();
    assert!(first.resume);
    // 接回後新的 mux 起來又掛（不到十分鐘）
    let t = 3 * TICK_MS;
    w.tick(&obs(Some(M2), &["甲"]), t);
    w.tick(&obs(None, &[]), t + TICK_MS);
    let second = w.tick(&obs(None, &[]), t + 2 * TICK_MS).unwrap();
    assert!(!second.resume, "十分鐘內第二次只通知");
    // 又過了十分鐘以上
    let t2 = t + 2 * TICK_MS + RESUME_GAP_MS + 1;
    let m3 = (300, 3_000);
    w.tick(&obs(Some(m3), &["甲"]), t2);
    w.tick(&obs(None, &[]), t2 + TICK_MS);
    let third = w.tick(&obs(None, &[]), t2 + 2 * TICK_MS).unwrap();
    assert!(third.resume, "隔夠久再掛又可以接回一次");
    // 只通知的那一次不更新接回時間：不會因為連續掛而一直延後
    assert_eq!(w.last_resume_at, Some(t2 + 2 * TICK_MS));
}

#[test]
fn 狀態檔_ASN_關著期間掛掉_下次啟動補報_重開機不重複接() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let mut w = Watch::load(&f, Some(5_000_000));
    w.tick(&obs(Some(M1), &["甲", "乙"]), 1_000);
    write_state(&f, &mut w, 1_000);
    // ASN 關掉、mux 掛了、ASN 又開（開機時間沒變）：第一輪對照狀態檔發現 mux 不見
    let mut again = Watch::load(&f, Some(5_000_100));
    assert_eq!(again.tick(&obs(None, &[]), 900_000), None, "先懷疑一輪");
    let inc = again.tick(&obs(None, &[]), 930_000).expect("補報");
    assert_eq!(inc.partners, ["甲", "乙"]);
    // 開機時間變了（重開機）：夥伴是跟著電腦一起沒的，#788 會接，這裡丟掉記著的
    let mut rebooted = Watch::load(&f, Some(9_999_999));
    assert_eq!(rebooted.tick(&obs(None, &[]), 900_000), None);
    assert_eq!(rebooted.tick(&obs(None, &[]), 930_000), None, "重開機交給 #788，不重複接");
    // 壞檔當空的
    std::fs::write(&f, "壞掉").unwrap();
    assert_eq!(Watch::load(&f, None).tick(&obs(None, &[]), 0), None);
}

#[test]
fn 通知檔_寫了讀得到_人數夾在零到一百_刪了就沒有() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read_notice(d.path()), None);
    queue_notice(d.path(), 250, false, 42);
    assert_eq!(read_notice(d.path()), Some((100, false, 42)));
    queue_notice(d.path(), 0, false, 43);
    assert_eq!(read_notice(d.path()), Some((100, false, 42)), "有夥伴的通知還在排隊：不拿 0 蓋掉");
    clear_notice(d.path());
    queue_notice(d.path(), 0, false, 43);
    assert_eq!(read_notice(d.path()), Some((0, false, 43)), "0＝ASN 沒看到夥伴，只通知服務停了");
    queue_notice(d.path(), 2, true, 44);
    assert_eq!(read_notice(d.path()), Some((2, true, 44)), "有夥伴的可以蓋掉 0");
    clear_notice(d.path());
    assert_eq!(read_notice(d.path()), None);
    std::fs::write(d.path().join(NOTICE_FILE), "壞掉").unwrap();
    assert_eq!(read_notice(d.path()), None);
    assert!(!d.path().join(NOTICE_FILE).exists(), "壞檔要刪掉，不然每輪都讀");
}

#[test]
fn 接回丟到另一條執行緒_呼叫馬上回來_監看不會被等登入卡住() {
    let (release_tx, release_rx) = std::sync::mpsc::channel::<()>();
    let (done_tx, done_rx) = std::sync::mpsc::channel::<&'static str>();
    let t = std::time::Instant::now();
    assert!(dispatch("asn-mux-resume-test", move || {
        release_rx.recv().unwrap(); // 模擬卡在等登入
        done_tx.send("done").unwrap();
    }));
    assert!(t.elapsed() < std::time::Duration::from_secs(2), "dispatch 不能等工作做完");
    assert!(done_rx.try_recv().is_err(), "工作還在等，沒有完成");
    release_tx.send(()).unwrap();
    assert_eq!(done_rx.recv_timeout(std::time::Duration::from_secs(5)), Ok("done"));
}

#[test]
fn 使用者自己結束_忘掉記著的_mux_之後不補報() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲"]), 0);
    write_state(&f, &mut w, 0);
    assert!(f.exists());
    note_user_quit(d.path(), None);
    assert!(!f.exists());
    // 下次啟動：沒有記著的 mux，mux 不在也不算事故
    let mut w2 = Watch::load(&f, None);
    assert_eq!(w2.tick(&obs(None, &[]), TICK_MS), None);
    assert_eq!(w2.tick(&obs(None, &[]), 2 * TICK_MS), None);
}

#[test]
fn 事故後還沒接回來的夥伴記著_回來了或過十二小時就拿掉() {
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲", "乙"]), 1_000);
    // 換成新 mux、夥伴都不在
    let inc = w.tick(&obs(Some(M2), &[]), 1_000 + TICK_MS).expect("事故");
    assert_eq!(inc.partners, ["甲", "乙"]);
    assert_eq!(w.lost, ["甲", "乙"]);
    // 甲接回來了
    w.tick(&obs(Some(M2), &["甲"]), 1_000 + 2 * TICK_MS);
    assert_eq!(w.lost, ["乙"]);
    // 乙一直沒回來，過 12 小時就不留了
    w.tick(&obs(Some(M2), &["甲"]), 1_000 + TICK_MS + LOST_KEEP_MS + 1);
    assert!(w.lost.is_empty());
}

#[test]
fn 重開機後不留還沒接回來的_交給_788() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let mut w = Watch::load(&f, Some(1_000_000));
    w.tick(&obs(Some(M1), &["甲"]), 1_000);
    w.tick(&obs(Some(M2), &[]), 1_000 + TICK_MS);
    write_state(&f, &mut w, 1_000 + TICK_MS);
    assert_eq!(Watch::load(&f, Some(1_000_000)).lost, ["甲"]);
    assert!(Watch::load(&f, Some(1_000_000 + 10 * 3_600_000)).lost.is_empty());
}

#[test]
fn 自己結束的_不算還沒接回_也不算可能剛掛_同名又開起來就拿掉() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲", "乙"]), 1_000);
    w.note_exited(&["乙".into()], 1_500);
    write_state(&f, &mut w, 1_500);
    assert_eq!(pending_members(&f, 2_000), ["甲"], "乙確定結束了");
    assert_eq!(exited_members(&f, 2_000), ["乙"]);
    // 服務真的中斷：只接回甲
    let inc = w.tick(&obs(Some(M2), &[]), 1_000 + TICK_MS).unwrap();
    assert_eq!(inc.partners, ["甲"]);
    // 同名的又開起來了
    w.tick(&obs(Some(M2), &["乙"]), 1_000 + 2 * TICK_MS);
    write_state(&f, &mut w, 1_000 + 2 * TICK_MS);
    assert!(exited_members(&f, 1_000 + 2 * TICK_MS).is_empty());
    // 記太久的不算
    let mut w2 = Watch::default();
    w2.note_exited(&["丙".into()], 1_000);
    write_state(&f, &mut w2, 1_000);
    assert!(exited_members(&f, 1_000 + LOST_KEEP_MS + 1).is_empty());
}

#[test]
fn 橋接核心讀的名單_事故後的加上最近還看得到的_狀態檔太舊就只看事故後的() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    assert!(pending_members(&f, 5_000).is_empty());
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲", "乙"]), 1_000);
    write_state(&f, &mut w, 1_000);
    assert_eq!(pending_members(&f, 2_000), ["甲", "乙"], "最近還看得到的（可能剛掛）");
    assert!(pending_split(&f, 2_000).0.is_empty(), "還沒確定中斷");
    w.tick(&obs(Some(M2), &[]), 1_000 + TICK_MS);
    write_state(&f, &mut w, 1_000 + TICK_MS);
    assert_eq!(pending_members(&f, 1_000 + TICK_MS), ["甲", "乙"], "事故後還沒接回來的");
    let (lost, recent) = pending_split(&f, 1_000 + TICK_MS);
    assert_eq!((lost.len(), recent.len()), (2, 0), "事故後的才算確定中斷");
    assert!(pending_members(&f, 1_000 + TICK_MS + LOST_KEEP_MS + 1).is_empty(), "過 12 小時不留");
    // 監看很久沒寫狀態檔：監看沒在跑，不拿「還看得到的夥伴」當依據
    let mut w2 = Watch::default();
    w2.tick(&obs(Some(M1), &["丙"]), 1_000);
    write_state(&f, &mut w2, 1_000);
    assert!(pending_members(&f, 1_000 + 600_000).is_empty());
}

/// 把檔案時間往前調（用來證明判斷不看它）
fn age_file(f: &Path, secs: u64) {
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(secs);
    std::fs::File::options().write(true).open(f).unwrap().set_modified(old).unwrap();
}

/// 缺欄位的狀態檔：沒有 `watch_at`、沒有 `seen.parked`
const OLD_STATE: &str = r#"{"seen":{"mux":[100,20000000],"partners":[{"id":"p_00000000000000000001","label":"甲"}],"at":0},"last_resume_at":7,"lost":[{"id":"p_00000000000000000002","label":"乙"}],"lost_at":1000,"exited":[]}"#;

#[test]
fn _2578_p1_新鮮看寫入時間_不看檔案時間_兩個方向() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let now = 10_000_000u64;
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["丙"]), now);
    // 檔案時間舊、寫入時間新＝新鮮
    write_state(&f, &mut w, now);
    age_file(&f, 600);
    assert_eq!(pending_split(&f, now), (vec![], vec!["丙".into()]));
    // 檔案時間新（剛寫完）、寫入時間舊＝不新鮮
    write_state(&f, &mut w, now - 600_000);
    assert!(pending_split(&f, now).1.is_empty());
    // 邊界與時鐘倒退：差多少看絕對值
    write_state(&f, &mut w, now);
    for (at, fresh) in [(now + STATE_FRESH_MS, true), (now + STATE_FRESH_MS + 1, false), (now - STATE_FRESH_MS, true), (now - STATE_FRESH_MS - 1, false)] {
        assert_eq!(!pending_split(&f, at).1.is_empty(), fresh, "現在時刻 {at}");
    }
}

#[test]
fn _2578_p1_沒有寫入時間不算新鮮_監看寫過一次就有() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    std::fs::write(&f, OLD_STATE).unwrap();
    // 現在時刻給很小的值：缺這一欄如果被當成 0，就會變成新鮮
    let (lost, recent) = pending_split(&f, 2_000);
    assert!(recent.is_empty(), "檔案剛寫的也不算");
    assert_eq!(lost, ["乙"], "還沒接回的照舊讀得到");
    let mut w = Watch::load(&f, None);
    write_state(&f, &mut w, 2_000);
    assert_eq!(pending_split(&f, 2_000).1, ["甲"]);
}

#[test]
fn _2578_p1_啟動紀錄年齡看寫入時間_分得出沒有檔與沒有時間() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let none = Watch::load(&f, None);
    assert_eq!(none.written_age(&f, 5_000), None, "沒有狀態檔");
    // 舊版寫的：有檔、沒有監看寫入時間
    std::fs::write(&f, OLD_STATE).unwrap();
    let old = Watch::load(&f, None);
    assert_eq!(old.written_age(&f, 5_000), Some(None));
    // 檔案時間是十分鐘前，監看寫入是 42 秒前：照監看寫入算
    let mut w = Watch::default();
    write_state(&f, &mut w, 1_000_000);
    age_file(&f, 600);
    let loaded = Watch::load(&f, None);
    let age = loaded.written_age(&f, 1_042_000);
    assert_eq!(age, Some(Some(42)));
    assert!(loaded.startup_line(age, (0, 0)).contains("狀態檔 42 秒前寫入"));
    // 接線：啟動紀錄的年齡在 load 之後用它算，監看正式碼不再讀檔案時間
    let src = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/mux_watch.rs").replace("\r\n", "\n"));
    let load = src.find("let mut w = Watch::load(&file, ").expect("啟動讀狀態檔");
    let age = src.find("let age = w.written_age(&file, crate::heartbeat::now_ms());").expect("啟動紀錄年齡");
    assert!(load < age);
    assert!(!src.contains(concat!("modified", "()")), "不看檔案時間");
}

#[test]
fn _2578_p1_parked_寫進狀態檔_事故名單照舊() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    let with_parked = |who: &str| Observed { parked: vec![who.into()], ..obs(Some(M1), &["甲"]) };
    let saved = || serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&f).unwrap()).unwrap();
    let mut w = Watch::default();
    w.tick(&with_parked("丁"), 0);
    write_state(&f, &mut w, 0);
    assert_eq!(saved()["seen"]["parked"], serde_json::json!([Member::from("丁")]));
    // 同一個服務的下一輪照這一輪看到的更新
    w.tick(&with_parked("戊"), TICK_MS);
    write_state(&f, &mut w, TICK_MS);
    assert_eq!((saved()["seen"]["parked"].clone(), saved()["seen"]["partners"].clone()), (serde_json::json!([Member::from("戊")]), serde_json::json!([Member::from("甲")])));
    assert_eq!(pending_split(&f, TICK_MS).1, ["甲"], "收發室的名單不含 parked");
    // 重開讀回來後換了服務：事故與接回的名單只看原本那份
    let mut again = Watch::load(&f, None);
    assert_eq!(again.seen.as_ref().map(|s| s.parked.clone()), Some(vec!["戊".into()]));
    let inc = again.tick(&obs(Some(M2), &[]), 2 * TICK_MS).expect("換服務算事故");
    assert_eq!(inc.partners, ["甲"]);
    assert_eq!(again.lost, ["甲"]);
    // 空的不寫出
    write_state(&f, &mut again, 2 * TICK_MS);
    assert!(saved()["seen"].is_object() && saved()["seen"].get("parked").is_none(), "{}", saved());
}

/// 寫不進去只在變壞的那一次記一行、恢復時再記一行；記的內容沒有夥伴名與路徑
#[test]
fn _2578_p1_狀態檔寫不進去記一次_連續失敗不重複_恢復再記一次() {
    let d = tempfile::tempdir().unwrap();
    // 上一層是一般檔案：建不出資料夾，一定寫不進去
    let blocker = d.path().join("blocker");
    std::fs::write(&blocker, "x").unwrap();
    let f = blocker.join(STATE_FILE);
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["機密夥伴名"]), 0);
    let first = write_state(&f, &mut w, 0).expect("第一次寫不進去要記");
    assert!(!f.exists(), "前提：真的沒寫進去");
    assert!(first.contains("寫不進去") && first.contains("系統代碼"), "{first}");
    assert!(!first.contains("機密夥伴名") && !first.contains("blocker") && !first.contains(STATE_FILE), "只放原因：{first}");
    assert_eq!(write_state(&f, &mut w, TICK_MS), None, "連續失敗不重複記");
    assert_eq!(write_state(&f, &mut w, 2 * TICK_MS), None);
    std::fs::remove_file(&blocker).unwrap();
    let back = write_state(&f, &mut w, 3 * TICK_MS).expect("恢復要記");
    assert!(f.exists() && back.contains("已恢復"), "{back}");
    assert_eq!(write_state(&f, &mut w, 4 * TICK_MS), None, "正常寫入不記");
    // 又壞了：再記一次
    std::fs::remove_dir_all(&blocker).unwrap();
    std::fs::write(&blocker, "x").unwrap();
    assert!(write_state(&f, &mut w, 5 * TICK_MS).is_some_and(|l| l.contains("寫不進去")));
    // 回傳的那一行確實寫進紀錄
    let src = crate::settings::src_scan::prod_source(include_str!("../watch_ledger.rs").replace("\r\n", "\n"));
    let body = src.split("fn put(").nth(1).unwrap().split("\n}\n").next().unwrap();
    assert!(body.contains("if let Some(l) = &line {") && body.contains("elog!(\"{l}\");"), "{body}");
}

/// #2578 S0：哪些結束碼算當掉
#[test]
fn _2578_當掉類結束碼的範圍() {
    for c in [0xC000_0000u32, 0xC000_0005, 0xC000_00FD, 0xC000_0409, 0xCFFF_FFFF, 0x4001_0004] {
        assert!(crash_exit_code(c as i32), "0x{c:08X} 是當掉類");
    }
    for c in [0u32, 1, 259, 0x4001_0003, 0x4001_0005, 0xBFFF_FFFF, 0xC000_013A, 0xD000_0000, 0xFFFF_FFFF] {
        assert!(!crash_exit_code(c as i32), "0x{c:08X} 照舊當自己結束");
    }
}

/// #2578 S0：ui.log 那一行要有編號、十進位與十六進位的結束碼、判成哪一種
#[test]
fn _2578_結束碼那一行_十進位與十六進位() {
    let crash = partner_exit_line("7", -1_073_740_791, false);
    assert_eq!(crash, "終端：夥伴程式的結束碼（編號 7）：-1073740791（0xC0000409），判成當掉");
    assert_eq!(partner_exit_line("7", 0, false), "終端：夥伴程式的結束碼（編號 7）：0（0x00000000），判成自己結束");
    assert!(partner_exit_line("8", -1, false).contains("-1（0xFFFFFFFF），判成自己結束"));
    assert!(partner_exit_line("9", -1_073_740_791, true).contains("判成當掉類（這條路只記錄，照舊收掉）"));
    assert_eq!(partner_exit_line("9", 1, true), partner_exit_line("9", 1, false), "不是當掉類的兩條路寫法一樣");
    let two: [(Member, i32); 3] = [("甲".into(), -1_073_740_791), ("乙".into(), -1_073_740_791), ("丙".into(), 0x4001_0004)];
    assert_eq!(crash_reason(&two), "夥伴程式異常結束（結束碼 0xC0000409、0x40010004）");
}

/// #2578 S0：舊版寫的狀態檔沒有當掉接回的時間欄，照樣讀得進
#[test]
fn _2578_舊狀態檔沒有當掉接回欄_照樣讀得進() {
    let d = tempfile::tempdir().unwrap();
    let f = d.path().join(STATE_FILE);
    std::fs::write(&f, r#"{"seen":{"mux":[100,20000000],"partners":[{"id":"p_00000000000000000001","label":"甲"}],"at":0},"last_resume_at":7,"lost":[],"lost_at":0,"exited":[]}"#).unwrap();
    let w = Watch::load(&f, None);
    assert_eq!((w.last_resume_at, w.last_crash_resume_at), (Some(7), None));
    assert!(w.seen_mux_is(M1));
}

#[test]
fn 結束碼白話對照() {
    assert_eq!(exit_text(Some(259)), "還在但連不上");
    assert_eq!(exit_text(Some(0)), "正常結束（結束碼 0）");
    assert_eq!(exit_text(Some(1)), "結束碼 1（可能是被強制結束）");
    assert_eq!(exit_text(Some(0xC00000FD)), "崩潰（0xC00000FD，堆疊溢位）");
    assert_eq!(exit_text(Some(0xC0000005)), "崩潰（0xC0000005，存取違規）");
    assert_eq!(exit_text(Some(0xC0000409)), "崩潰（0xC0000409，堆疊緩衝區溢位／快速失敗）");
    assert_eq!(exit_text(Some(0xC0000374)), "崩潰（0xC0000374）");
    assert_eq!(exit_text(Some(42)), "結束碼 42");
    assert_eq!(exit_text(Some(0x40010004)), "結束碼 1073807364（0x40010004）");
    assert_eq!(exit_text(None), "結束碼不明（讀不到）");
}

#[test]
fn 事故那一行_格式與時間() {
    let inc = Incident { partners: vec!["甲".into(), "乙".into()], resume: true };
    // 2026-11-09 02:00:41 UTC ＝ 台北 10:00:41
    let utc = 1_794_189_641_000u64 - 1_794_189_641_000 % 86_400_000 + (2 * 3600 + 41) * 1000;
    assert_eq!(taipei_hms(utc), "10:00:41");
    let line = incident_line(&inc, "崩潰（0xC00000FD，堆疊溢位）", Some(utc), 6 * 3600 + 45 * 60 + 9, None);
    assert_eq!(line, "終端服務中斷：2 位夥伴（甲、乙），自動接回｜崩潰（0xC00000FD，堆疊溢位）｜最後看到它活著是 10:00:41（台北）｜這台 ASN 已經跑了 6 小時 45 分");
    let cool = incident_line(&Incident { partners: vec!["甲".into()], resume: false }, "x", None, 59, None);
    assert_eq!(cool, "終端服務中斷：1 位夥伴（甲），十分鐘內又中斷，只通知不接回｜x｜最後看到它活著的時間不明｜這台 ASN 已經跑了 0 小時 0 分");
}

struct Fake {
    code: Option<u32>,
    closed: std::rc::Rc<std::cell::RefCell<Vec<u32>>>,
    pid: u32,
}
impl ProcHandle for Fake {
    fn exit_code(&self) -> Option<u32> {
        self.code
    }
}
impl Drop for Fake {
    fn drop(&mut self) {
        self.closed.borrow_mut().push(self.pid);
    }
}

#[test]
fn 控制代碼_第一次看到就開_換了就關舊的_事故讀結束碼後關掉() {
    let closed = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let opened = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
    let (c2, o2) = (closed.clone(), opened.clone());
    let open = move |pid: u32| -> Option<Box<dyn ProcHandle>> {
        o2.borrow_mut().push(pid);
        Some(Box::new(Fake { code: Some(0xC00000FD), closed: c2.clone(), pid }))
    };
    let mut t = Tracker::new(true);
    t.observe(&obs(Some(M1), &["甲"]), 1_000, &open);
    t.observe(&obs(Some(M1), &["甲"]), 2_000, &open);
    assert_eq!(*opened.borrow(), [100], "同一個 mux 只開一次");
    assert_eq!(t.last_alive_ms, Some(2_000));
    t.observe(&obs(None, &[]), 3_000, &open);
    assert_eq!(t.last_alive_ms, Some(2_000), "看不到時不更新");
    assert_eq!(t.take_reason(), "崩潰（0xC00000FD，堆疊溢位）");
    assert_eq!(*closed.borrow(), [100], "讀完就關");
    // 換成別的 mux：舊的關掉、開新的
    t.observe(&obs(Some(M1), &["甲"]), 4_000, &open);
    t.observe(&obs(Some(M2), &["甲"]), 5_000, &open);
    assert_eq!(*opened.borrow(), [100, 100, 200]);
    assert_eq!(*closed.borrow(), [100, 100]);
    drop(t);
    assert_eq!(*closed.borrow(), [100, 100, 200]);
}

#[test]
fn 沒有控制代碼_說不明() {
    let none = |_pid: u32| -> Option<Box<dyn ProcHandle>> { None };
    let mut t = Tracker::new(true);
    assert_eq!(t.take_reason(), "結束碼不明（ASN 那時沒在看）");
    t.observe(&obs(Some(M1), &["甲"]), 1_000, &none);
    assert_eq!(t.take_reason(), "結束碼不明（拿不到程序控制代碼）");
    let mut other = Tracker::new(false);
    other.observe(&obs(Some(M1), &["甲"]), 1_000, &none);
    assert_eq!(other.take_reason(), "這個平台讀不到結束碼");
    assert_eq!(other.last_alive_ms, Some(1_000));
}

#[test]
fn 記著的終端服務是重開機前的_新起的終端服務不算事故_同一次開機換掉才算() {
    let mut w = Watch { boot: Some(1_000_000), ..Default::default() };
    // 重開機前記下的 mux（建立時間早於這次開機）：開機時間沒能讓 load 丟掉它
    w.seen = Some(Seen { mux: (10, 500_000), partners: vec!["甲".into(), "乙".into()], at: 600_000, ..Default::default() });
    let fresh = Observed { live: Some((20, 1_100_000)), partners: vec![], stopped: None, ..Default::default() };
    assert_eq!(w.tick(&fresh, 1_200_000), None, "新起的 mux 不是這次開機的事故，交給開機接回");
    assert!(w.lost.is_empty(), "也不算還沒接回");
    assert_eq!(w.seen.as_ref().map(|s| s.mux), Some((20, 1_100_000)), "改記新的");
    // 這次開機的 mux 之後被換掉，才是真的事故
    w.seen = Some(Seen { mux: (20, 1_100_000), partners: vec!["丙".into()], at: 1_150_000, ..Default::default() });
    let newer = Observed { live: Some((30, 1_300_000)), partners: vec![], stopped: None, ..Default::default() };
    let inc = w.tick(&newer, 1_400_000).expect("同一次開機換掉 mux 要算事故");
    assert_eq!(inc.partners, ["丙"]);
}

#[test]
fn 開機時間讀不到_照原本的判斷() {
    let mut w = Watch::default();
    w.seen = Some(Seen { mux: (10, 500_000), partners: vec!["甲".into()], at: 600_000, ..Default::default() });
    let fresh = Observed { live: Some((20, 1_100_000)), partners: vec![], stopped: None, ..Default::default() };
    assert!(w.tick(&fresh, 1_200_000).is_some(), "沒有開機時間就不能斷定是重開機前的紀錄");
}

fn ev(app: &str, pid: &str, at_ms: u64) -> CrashEvent {
    CrashEvent { app: app.into(), module: "ntdll.dll".into(), code: "0xC00000FD".into(), offset: "0x0000000000032CC6".into(), pid: pid.into(), at_ms }
}

struct FakeLog(Option<Vec<CrashEvent>>);
impl EventSource for FakeLog {
    fn crashes(&self) -> Option<Vec<CrashEvent>> {
        self.0.clone()
    }
}

#[test]
fn 事件記錄_十六進位與程序編號整理() {
    assert_eq!(hex_text("0xC00000FD").as_deref(), Some("0xc00000fd"));
    assert_eq!(hex_text("0x0000000000032CC6").as_deref(), Some("0x32cc6"));
    assert_eq!(hex_text("0x0").as_deref(), Some("0x0"));
    assert_eq!(hex_text("不是數字"), None);
    assert_eq!(hex_text(""), None);
    assert_eq!(parse_pid("0x1a2c"), Some(0x1a2c));
    assert_eq!(parse_pid("6700"), Some(6700));
    assert_eq!(parse_pid("亂"), None);
}

#[test]
fn 事件記錄_挑對的那一筆_讀不到與沒紀錄各有說法() {
    let utc = 1_794_189_641_000u64 - 1_794_189_641_000 % 86_400_000 + (2 * 3600 + 46) * 1000;
    let events = vec![ev("wezterm-mux-server.exe", "0x1a2c", utc), ev("wezterm-mux-server.exe", "0x9999", utc + 5), ev("other.exe", "0x1a2c", utc + 9)];
    let pick = pick_event(&events, Some(0x1a2c)).unwrap();
    assert_eq!((pick.app.as_str(), pick.at_ms), ("wezterm-mux-server.exe", utc), "程式名稱要完全相符、程序編號要一樣");
    assert!(pick_event(&events, Some(1)).is_none());
    assert!(pick_event(&events, None).is_some(), "沒握著 mux 就不比對編號");
    let found = lookup_crash_text(&FakeLog(Some(events)), Some(0x1a2c));
    assert_eq!(found, "事件記錄：wezterm-mux-server.exe 崩潰，出錯模組 ntdll.dll，例外碼 0xc00000fd，偏移 0x32cc6，10:00:46（台北）");
    assert_eq!(lookup_crash_text(&FakeLog(Some(vec![])), Some(1)), "事件記錄沒有這次的紀錄");
    assert_eq!(lookup_crash_text(&FakeLog(None), Some(1)), "事件記錄讀不到");
    // 完整的一行
    let inc = Incident { partners: vec!["甲".into(), "乙".into()], resume: true };
    let last = utc - 5_000;
    let line = incident_line(&inc, "崩潰（0xC00000FD，堆疊溢位）", Some(last), 6 * 3600 + 45 * 60, Some(&found));
    assert_eq!(
        line,
        "終端服務中斷：2 位夥伴（甲、乙），自動接回｜崩潰（0xC00000FD，堆疊溢位）｜最後看到它活著是 10:00:41（台北）｜這台 ASN 已經跑了 6 小時 45 分｜事件記錄：wezterm-mux-server.exe 崩潰，出錯模組 ntdll.dll，例外碼 0xc00000fd，偏移 0x32cc6，10:00:46（台北）"
    );
    println!("{line}");
}

#[test]
fn 事件記錄_不開別的程式_只讀六個欄位() {
    let all = crate::settings::src_scan::module_source("launch/mux_watch.rs").replace("\r\n", "\n");
    let src = &crate::settings::src_scan::prod_source(all);
    for bad in [concat!("Command", "::new"), concat!("power", "shell"), concat!("wevt", "util"), concat!("std::", "process")] {
        assert!(!src.contains(bad), "不能出現 {bad}");
    }
    assert_eq!(
        EVENT_FIELDS,
        ["Event/EventData/Data[@Name='AppName']", "Event/EventData/Data[@Name='ModuleName']", "Event/EventData/Data[@Name='ExceptionCode']", "Event/EventData/Data[@Name='FaultingOffset']", "Event/EventData/Data[@Name='ProcessId']", "Event/System/TimeCreated/@SystemTime"]
    );
    assert_eq!(src.matches("\"Event/").count(), 6, "原始碼裡只有這六條路徑");
    assert!(EVENT_QUERY.contains("EventID=1000") && EVENT_QUERY.contains("Data[@Name='AppName']='wezterm-mux-server.exe'") && EVENT_QUERY.contains("timediff(@SystemTime) <= 300000"));
    assert_eq!(src.matches("wide(\"Application\")").count(), 1, "只查 Application");
}

#[test]
fn 只用唯讀權限開控制代碼_不呼叫結束程序() {
    let all = crate::settings::src_scan::module_source("launch/mux_watch.rs").replace("\r\n", "\n");
    let src = &crate::settings::src_scan::prod_source(all);
    assert!(!src.contains(concat!("Terminate", "Process")));
    assert!(!src.contains(concat!("PROCESS_", "TERMINATE")));
    assert!(!src.contains(concat!("PROCESS_", "ALL_ACCESS")));
    let calls: Vec<String> = src.match_indices(concat!("OpenProcess", "(")).map(|(i, _)| src[i..].chars().take(80).collect()).collect();
    assert_eq!(calls.len(), 1);
    assert!(calls[0].starts_with("OpenProcess(SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)"));
}

#[test]
fn t1887_等下一輪_有人要求就提早結束_沒有就等滿() {
    use std::cell::Cell;
    let slept = Cell::new(0u64);
    let sleep = |ms: u64| slept.set(slept.get() + ms);
    assert!(!wait_tick(30_000, 1_000, &sleep, &|| false), "沒人要求，等滿");
    assert_eq!(slept.get(), 30_000);
    slept.set(0);
    let polls = Cell::new(0);
    let take = || {
        polls.set(polls.get() + 1);
        polls.get() > 3
    };
    assert!(wait_tick(30_000, 1_000, &sleep, &take), "第四次問到要求，提早結束");
    assert_eq!(slept.get(), 3_000, "只等了三秒，不是三十秒");
}

/// 服務卡住但程序還在：監看只看程序在不在，自己看不出事。兩扇視窗同時讀不到畫面，就要把等待叫醒、馬上重看
#[test]
fn t1887_服務卡住_程序還在_兩扇視窗讀畫面失敗_要叫醒監看重看() {
    use crate::launch::screen_watch::{Pace, Schedule};
    let mut w = Watch::default();
    // 程序一直在：每一輪都是同一個 mux，沒有事故（只看程序的監看看不出來）
    assert_eq!(w.tick(&obs(Some(M1), &["甲", "乙"]), 0), None);
    assert_eq!(w.tick(&obs(Some(M1), &["甲", "乙"]), TICK_MS), None);
    let mut s = Schedule::default();
    let wins = [("甲".to_string(), Pace::Frequent), ("乙".to_string(), Pace::Frequent)];
    s.due(TICK_MS, &wins, Some(u64::MAX));
    s.done("甲", Pace::Frequent, false, TICK_MS);
    assert!(!s.take_wake(TICK_MS), "一扇失敗不叫");
    let _ = take_recheck();
    let slept = std::cell::Cell::new(0u64);
    let woke_one = wait_tick(TICK_MS, 1_000, &|ms| slept.set(slept.get() + ms), &take_recheck);
    assert!(!woke_one && slept.get() == TICK_MS, "只有一扇失敗，等待照常等滿");
    s.done("乙", Pace::Frequent, false, TICK_MS + 5_000);
    // 和 term.rs 的讀畫面迴圈同一步：兩扇都失敗 → 要求監看重看
    if s.take_wake(TICK_MS + 5_000) {
        request_recheck();
    }
    let slept = std::cell::Cell::new(0u64);
    let woke = wait_tick(TICK_MS, 1_000, &|ms| slept.set(slept.get() + ms), &take_recheck);
    assert!(woke, "兩扇都失敗，等待要被叫醒");
    assert_eq!(slept.get(), 0, "馬上就重看，不用再等");
}

/// mux 看不到、但記錄檔記的已經不是我們在看的那個：不等第二輪，馬上算事故
#[test]
fn t1887_pid_跟記錄對不上_馬上算事故_記錄檔沒變就還是等兩輪() {
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲"]), 0);
    let moved = Observed { live: None, record: Some(M2), ..Default::default() };
    let inc = w.tick(&moved, TICK_MS).expect("記錄換成別的 mux 了，第一輪就下結論");
    assert_eq!(inc.partners, ["甲"]);
    // 記錄檔還是同一筆（程序暫時查不到）：照舊要連續兩輪
    let mut w = Watch::default();
    w.tick(&obs(Some(M1), &["甲"]), 0);
    let same = Observed { live: None, record: Some(M1), ..Default::default() };
    assert_eq!(w.tick(&same, TICK_MS), None);
    assert!(w.tick(&same, 2 * TICK_MS).is_some());
}
