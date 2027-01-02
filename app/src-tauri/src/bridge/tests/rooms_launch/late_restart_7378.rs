use super::late_3815::{drain, launch, lharness, lharness_waiting, open, LATE_MS, LH, PID};
use super::*;

const WORDS: &str = "幫我看一下";
const PATIENT_MS: u64 = 5_000;

fn restart(p: &mut LH, wired: bool) {
    let (env, l, rx, hooked) = open(&p.h, p.env.base.clone(), wired, LATE_MS);
    l.resume_late();
    p.h.core.set_launcher(l.clone());
    (p.env, p.l, p.rx, p.hooked) = (env, l, rx, hooked);
}

fn file(p: &LH) -> std::path::PathBuf {
    p.h.work.path().join("late-launches.json")
}

fn kept(p: &LH) -> Vec<Value> {
    std::fs::read_to_string(file(p)).ok().map(|t| serde_json::from_str(&t).unwrap()).unwrap_or_default()
}

async fn rest(ms: u64) {
    tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
}

async fn sent(p: &mut LH) -> Launched {
    tokio::time::timeout(std::time::Duration::from_secs(10), p.rx.recv()).await.expect("10 秒內沒有交出去").unwrap()
}

async fn waiting(window_title: &str) -> LH {
    let mut p = lharness(true).await;
    launch(&mut p, window_title, json!({"partner_id": PID, "first_message": WORDS, "model": null, "command": "偷渡"})).await;
    assert_eq!(kept(&p).len(), 1, "一開始等就存下來");
    p
}

#[tokio::test]
async fn _7378_重開之後才按確認_第一句話補送一次_再重開也不再送() {
    let mut p = waiting("T-重1").await;
    let sid = p.hooked.lock().unwrap()[0].clone();
    restart(&mut p, true);
    assert_eq!(*p.hooked.lock().unwrap(), vec![sid.clone()], "重開後要再登記一次這段對話是哪位夥伴");
    rest(700).await;
    assert!(drain(&mut p.rx).is_empty(), "還沒按確認不送");
    *p.env.late.lock().unwrap() = Some(false);
    let got = sent(&mut p).await;
    let r = results(&p.h);
    assert_eq!(r.last().unwrap()["id"], json!(uid(1)));
    assert_eq!(r.last().unwrap()["status"], "ok", "{r:?}");
    assert_eq!(r.last().unwrap()["detail"], json!("T-重1 已開啟；晚按確認後開好了，第一句話已經補送"));
    assert_eq!(got, Launched { id: uid(1), requested_by: "PC1".into(), name: "T-重1".into(), first_message: Some(WORDS.into()), partner_id: Some(PID.into()) });
    assert!(p.env.asked.lock().unwrap().iter().all(|s| *s == sid), "只認預留的那段對話");
    assert!(kept(&p).is_empty(), "送出後就刪掉");
    restart(&mut p, true);
    *p.env.late.lock().unwrap() = Some(false);
    rest(800).await;
    assert!(drain(&mut p.rx).is_empty(), "送過的重開後不再送");
    assert!(p.env.asked.lock().unwrap().is_empty());
}

#[tokio::test]
async fn _7378_重開之後使用者先在視窗裡說過話_不送() {
    let mut p = waiting("T-重2").await;
    restart(&mut p, true);
    *p.env.late.lock().unwrap() = Some(true);
    assert_eq!(sent(&mut p).await.first_message, None);
    assert_eq!(results(&p.h).last().unwrap()["detail"], json!("T-重2 已開啟；晚按確認後開好了；你已經在視窗裡說過話，第一句話就不再送"));
    assert!(kept(&p).is_empty());
}

#[tokio::test]
async fn _7378_重開之前就開好送出的_重開後不再等() {
    let mut p = lharness_waiting(true, PATIENT_MS).await;
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-重3", &cwd, json!({"partner_id": PID, "first_message": WORDS})));
    p.h.core.pull("bell", T0).await;
    put_session(p.h.sessions.path(), 5055, "T-重3", "idle", T0);
    assert_eq!(sent(&mut p).await.partner_id, None, "等待期間就開好，照原本的路送出");
    assert!(kept(&p).is_empty());
    restart(&mut p, true);
    *p.env.late.lock().unwrap() = Some(false);
    rest(800).await;
    assert!(drain(&mut p.rx).is_empty());
}

#[tokio::test]
async fn _7378_還在等視窗出現時就重開_也接著等() {
    let mut p = lharness_waiting(true, PATIENT_MS).await;
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches.push(lreq(1, "T-重0", &cwd, json!({"partner_id": PID, "first_message": WORDS})));
    p.h.core.pull("bell", T0).await;
    wait_until(|| kept(&p).len() == 1).await;
    assert!(results(&p.h).iter().all(|r| r["detail"] != json!("已停止等待，視窗仍開著；第一句話還沒送出，按確認、視窗開好後會自動補送")), "還沒放棄等待就已經存好");
    restart(&mut p, true);
    *p.env.late.lock().unwrap() = Some(false);
    assert_eq!(sent(&mut p).await.first_message.as_deref(), Some(WORDS));
}

#[tokio::test]
async fn _7378_結果還沒回報就重開_後台再給同一筆時回報還在等_不再開一扇也不說失敗() {
    let mut old = waiting("T-重11").await;
    old.h.fr.st.lock().unwrap().launches.clear();
    let mut p = lharness(true).await;
    std::fs::copy(file(&old), file(&p)).unwrap();
    p.l.resume_late();
    let cwd = p.proj.path().to_path_buf();
    for _ in 0..2 {
        p.h.fr.st.lock().unwrap().launches = vec![lreq(1, "T-重11", &cwd, json!({"partner_id": PID, "first_message": WORDS, "again": true, "taken_sec": 9_000, "age_sec": 9_010}))];
        p.l.pull().await;
    }
    let r = results(&p.h);
    assert_eq!(r.len(), 1, "{r:?}");
    assert_eq!(r[0]["status"], "unconfirmed", "失敗的那筆，之後開好也改不回來");
    assert!(r[0]["detail"].as_str().unwrap().contains("會自動補送"), "{r:?}");
    assert!(p.env.base.started.lock().unwrap().is_empty(), "不再開一扇");
    *p.env.late.lock().unwrap() = Some(false);
    assert_eq!(sent(&mut p).await.first_message.as_deref(), Some(WORDS));
    assert_eq!(results(&p.h).last().unwrap()["status"], "ok");
    assert!(drain(&mut old.rx).is_empty());
}

async fn given_again(p: &LH, title: &str) -> Vec<Value> {
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches = vec![lreq(1, title, &cwd, json!({"partner_id": PID, "first_message": WORDS, "again": true, "taken_sec": 9_000, "age_sec": 9_010}))];
    p.l.pull().await;
    results(&p.h)
}

async fn restarted_elsewhere(old: &LH, change: impl Fn(&mut Vec<Value>)) -> LH {
    let mut rows = kept(old);
    change(&mut rows);
    let p = lharness(true).await;
    std::fs::write(file(&p), json!(rows).to_string()).unwrap();
    p.l.resume_late();
    p
}

#[tokio::test]
async fn _7378_已經不等了_後台再給同一筆時不說還在等() {
    let old = waiting("T-重12").await;
    old.h.fr.st.lock().unwrap().launches.clear();
    for when in ["重開時就過了期限", "等的途中到期", "取消了"] {
        let until = crate::heartbeat::now_ms();
        let p = restarted_elsewhere(&old, |rows| match when {
            "重開時就過了期限" => rows[0]["until"] = json!(until - 1),
            "等的途中到期" => rows[0]["until"] = json!(until + 400),
            _ => {}
        })
        .await;
        if when == "取消了" {
            p.l.cancel_unmatched(json!({"id": uid(1), "requested_by": "PC1"})).await;
        }
        wait_until(|| kept(&p).is_empty()).await;
        assert!(kept(&p).is_empty(), "{when}");
        let r = given_again(&p, "T-重12").await;
        assert!(r.iter().all(|x| x["status"] != "unconfirmed"), "{when}：{r:?}");
        assert!(p.env.base.started.lock().unwrap().is_empty(), "{when}：不再開一扇");
    }
}

#[tokio::test]
async fn _7378_兩位都在等確認_重開後兩位的第一句話都補送() {
    let mut p = waiting("T-重13").await;
    let cwd = p.proj.path().to_path_buf();
    p.h.fr.st.lock().unwrap().launches = vec![lreq(2, "T-重14", &cwd, json!({"partner_id": "p_ffffffffffffffffffff", "first_message": "第二位的話"}))];
    p.l.pull().await;
    rest(600).await;
    assert_eq!(kept(&p).len(), 2, "存第二位時，第一位還在");
    restart(&mut p, true);
    *p.env.late.lock().unwrap() = Some(false);
    let mut words = vec![sent(&mut p).await.first_message.unwrap(), sent(&mut p).await.first_message.unwrap()];
    words.sort();
    let mut want = vec![WORDS.to_string(), "第二位的話".to_string()];
    want.sort();
    assert_eq!(words, want);
    assert!(kept(&p).is_empty());
}

#[tokio::test]
async fn _7378_重開之前取消的不送_重開之後也取消得了() {
    let mut p = waiting("T-重4").await;
    p.l.cancel_unmatched(json!({"id": uid(1), "requested_by": "PC1"})).await;
    assert!(kept(&p).is_empty(), "取消就刪掉");
    restart(&mut p, true);
    *p.env.late.lock().unwrap() = Some(false);
    rest(800).await;
    assert!(drain(&mut p.rx).is_empty());

    let mut p = waiting("T-重5").await;
    restart(&mut p, true);
    p.l.cancel_unmatched(json!({"id": uid(1), "requested_by": "PC1"})).await;
    assert_eq!(p.h.fr.st.lock().unwrap().launch_cancel_results.last().unwrap()["outcome"], "closed", "重開後還認得是哪一扇");
    *p.env.late.lock().unwrap() = Some(false);
    rest(800).await;
    assert!(drain(&mut p.rx).is_empty(), "取消後不再等");
    assert!(kept(&p).is_empty());
}

#[tokio::test]
async fn _7378_期限從第一次等算起_過了就不送_檔案裡也找不到那句話() {
    let mut p = waiting("T-重6").await;
    let until = kept(&p)[0]["until"].as_u64().unwrap();
    let now = crate::heartbeat::now_ms();
    assert!(until <= now + 24 * 3_600_000 && until > now + 24 * 3_600_000 - 5_000, "最多 24 小時");
    restart(&mut p, true);
    assert_eq!(kept(&p)[0]["until"].as_u64(), Some(until), "重開不會重新計時");
    let mut rows = kept(&p);
    rows[0]["until"] = json!(now - 1);
    std::fs::write(file(&p), json!(rows).to_string()).unwrap();
    restart(&mut p, true);
    *p.env.late.lock().unwrap() = Some(false);
    rest(800).await;
    assert!(drain(&mut p.rx).is_empty());
    wait_until(|| !std::fs::read_to_string(file(&p)).unwrap().contains(WORDS)).await;

    let mut p = waiting("T-重7").await;
    let mut rows = kept(&p);
    rows[0]["until"] = json!(crate::heartbeat::now_ms() + 400);
    std::fs::write(file(&p), json!(rows).to_string()).unwrap();
    restart(&mut p, true);
    wait_until(|| kept(&p).is_empty()).await;
    assert!(kept(&p).is_empty(), "等的途中到期也要刪掉");
}

#[tokio::test]
async fn _7378_沒有對話編號的不存_行為不變() {
    let mut p = lharness(false).await;
    launch(&mut p, "T-重8", json!({"partner_id": PID, "first_message": WORDS})).await;
    assert!(!file(&p).exists());
    restart(&mut p, true);
    *p.env.late.lock().unwrap() = Some(false);
    rest(800).await;
    assert!(drain(&mut p.rx).is_empty());
}

#[tokio::test]
async fn _7378_檔案壞掉或讀不到_寫一行記錄_開新夥伴照常() {
    for locked in [false, true] {
        let mut p = lharness(true).await;
        if locked { std::fs::create_dir(file(&p)).unwrap() } else { std::fs::write(file(&p), "{ 壞掉").unwrap() }
        restart(&mut p, true);
        assert_eq!(p.h.core.log.count(if locked { "late-launches.json unreadable" } else { "late-launches.json broken" }), 1);
        launch(&mut p, "T-重9", json!({"partner_id": PID, "first_message": WORDS})).await;
        assert_eq!(results(&p.h).last().unwrap()["status"], "unconfirmed");
        if !locked { assert_eq!(kept(&p).len(), 1, "壞掉的檔換成新的") }
        *p.env.late.lock().unwrap() = Some(false);
        assert_eq!(sent(&mut p).await.first_message.as_deref(), Some(WORDS), "這次開著的期間照樣補送");
    }
}

#[tokio::test]
async fn _7378_只存要用的欄位_第一句話不進記錄檔_只有本人讀得到() {
    let p = waiting("T-重10").await;
    assert!(!std::fs::read_to_string(file(&p)).unwrap().contains("偷渡"), "請求夾帶的其他欄位不存");
    assert!(!std::fs::read_to_string(p.h.work.path().join("launch.log")).unwrap().contains(WORDS));
    assert_eq!(p.h.core.log.count(WORDS), 0);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(file(&p)).unwrap().permissions().mode() & 0o077, 0);
    }
}

#[test]
fn _7378_守門_收發橋啟動時接回還在等的_而且在接好登記入口之後() {
    let s = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("bridge/mod/start_run.rs")).to_string();
    let (hook, paired, resume) = (s.find("l.set_inherit(").unwrap(), s.find("l.set_paired(").unwrap(), s.find("l.resume_late();").expect("啟動時要讀回還在等的"));
    assert!(hook < resume && paired < resume);
}
