use super::*;

async fn handover_blocking(admin: &ByShown, who: &str) {
    let (a, w) = (admin.clone(), who.to_string());
    tokio::task::spawn_blocking(move || a.new_chat(&w, "")).await.unwrap().unwrap();
}

async fn ask(h: &mut EH, n: usize, who: &str) -> String {
    ask_text(h, n, who, "信").await
}

async fn ask_text(h: &mut EH, n: usize, who: &str, text: &str) -> String {
    roster_now(h).await;
    h.put_pull(to_agent(n as u32, who, text)).await;
    h.wait("回覆", |h| h.fr.sent().len() == n).await;
    h.bodies()[n - 1].clone()
}

#[tokio::test]
async fn _7824_接手來的_grok_換班以後收得到信_用新對話_重開_asn_不回到舊對話() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, who) = rename_rig(&state, vec![]).await;
    let first = ask(&mut h, 1, &who).await;
    assert!(first.contains("[第3輪"), "接在原本兩輪後面：{first}");
    wait_not_busy(&admin, &who).await;
    let pid = wait_pid(&admin, &who, |_| true).await;
    handover_blocking(&admin, &who).await;
    wait_pid(&admin, &who, |p| p != pid).await;
    let second = ask(&mut h, 2, &who).await;
    assert!(second.contains("[第1輪 含說明 接班"), "新對話，第一則是接班說明：{second}");
    let key = adopted_key(&h);
    assert_ne!(session_of(&h, &key), "sess-grok1");
    wait_not_busy(&admin, &who).await;
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, &who, |_| true).await;
    let third = ask(&mut h, 3, &who).await;
    assert!(third.contains("[第2輪"), "接回換班後的那一段：{third}");
    h.set.stop();
}

#[tokio::test]
async fn _7824_換班後還沒收過信就重開_asn_開新的_不回到舊對話() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, who) = rename_rig(&state, vec![]).await;
    let pid = wait_pid(&admin, &who, |_| true).await;
    handover_blocking(&admin, &who).await;
    wait_pid(&admin, &who, |p| p != pid).await;
    h.restart().await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    wait_pid(&admin, &who, |_| true).await;
    let got = ask(&mut h, 1, &who).await;
    assert!(got.contains("[第1輪"), "{got}");
    h.set.stop();
}

#[tokio::test]
async fn _7824_沒換班的_指定的對話載不進來_照舊說失敗_不開新的() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, who) = rename_rig(&state, vec![]).await;
    wait_pid(&admin, &who, |_| true).await;
    std::fs::remove_file(state.path().join("sess-grok1.json")).unwrap();
    h.restart().await;
    let got = ask(&mut h, 1, &who).await;
    assert!(got.contains("載入那段對話失敗"), "{got}");
    assert_eq!(session_of(&h, &adopted_key(&h)), "sess-grok1");
    h.set.stop();
}

#[tokio::test]
async fn _7824_沒換班的_對話帳本不見了_重開_asn_照名冊接回原本那一段() {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, who) = rename_rig(&state, vec![]).await;
    wait_pid(&admin, &who, |_| true).await;
    std::fs::remove_file(h.work.path().join(engines::acp_worker::SESSIONS_FILE)).unwrap();
    h.restart().await;
    let got = ask(&mut h, 1, &who).await;
    assert!(got.contains("[第3輪"), "{got}");
    assert_eq!(session_of(&h, &adopted_key(&h)), "sess-grok1");
    h.set.stop();
}

async fn handover_after_rename(old_file: Option<&str>) -> String {
    let state = tempfile::tempdir().unwrap();
    let (mut h, admin, who) = rename_rig(&state, vec![]).await;
    roster_now(&mut h).await;
    h.put_pull(to_agent(1, &who, "預算表放在 D 槽")).await;
    h.wait("回覆1", |h| h.fr.sent().len() == 1).await;
    wait_not_busy(&admin, &who).await;
    let pid = wait_pid(&admin, &who, |_| true).await;
    rename_blocking(&admin, &who, "小葛").await.unwrap();
    let pid = wait_pid(&admin, "小葛", |p| p != pid).await;
    if let Some(text) = old_file {
        std::fs::write(h.work.path().join("handoff").join("小葛.md"), text).unwrap();
    }
    handover_blocking(&admin, "小葛").await;
    wait_pid(&admin, "小葛", |p| p != pid).await;
    let got = ask_text(&mut h, 2, "小葛", "@@ECHO_ALL").await;
    h.set.stop();
    got
}

#[tokio::test]
async fn _8734_改名後還沒收新信就換班_接手的收得到先前的往來記錄() {
    let got = handover_after_rename(None).await;
    assert!(got.contains("下一任") && got.contains("預算表放在 D 槽"), "{got}");
}

#[tokio::test]
async fn _8734_新名字剛好有一份舊版留下的同名檔_換班不拿那一份() {
    let got = handover_after_rename(Some("▌ 2026-10-28 09:00 收到｜擁有者 → 小葛｜id=a1\n別人的舊信\n\n")).await;
    assert!(got.contains("下一任") && got.contains("預算表放在 D 槽"), "{got}");
    assert!(!got.contains("別人的舊信"), "{got}");
}
