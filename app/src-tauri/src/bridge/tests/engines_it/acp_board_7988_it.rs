use super::*;

fn replies_to(h: &EH, n: u32) -> Vec<String> {
    h.fr.sent().iter().filter(|m| m["reply_to"] == uid(n).as_str()).map(|m| m["body"].as_str().unwrap().to_string()).collect()
}

async fn shown(h: &mut EH) -> (Option<String>, Option<String>) {
    h.set.refresh_all().await;
    h.set.windows().pop().map(|w| (w.status, w.detail)).unwrap()
}

fn owing_kept(h: &EH) -> bool {
    std::fs::read_to_string(h.work.path().join("pending.json")).unwrap_or_default().contains("owing")
}

async fn grok_with(tasks: &[(u32, &str, bool)]) -> (EH, ByShown, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let mut h = eh(Some(json!([worker("小格", "acp", json!({ "roster_engine": "grok" }))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    for (i, (n, what, reply)) in tasks.iter().enumerate() {
        let body = format!("@@BG {what}={}", dir.path().join(what).display());
        h.put_pull(mail(*n, json!({"to_agent": "小格", "from_node": "PC9", "from_agent": "別人", "expects_reply": reply, "body": body}))).await;
        let want = format!("背景工作 {} 件", i + 1);
        for _ in 0..100 {
            if shown(&mut h).await == (Some("busy".into()), Some(want.clone())) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
        assert_eq!(shown(&mut h).await.1, Some(want));
    }
    (h, admin, dir)
}

#[tokio::test]
async fn _7988_背景工作還在跑時重開_交代的人各收到一句_不用回的不寄_名單上的件數歸零() {
    let (mut h, admin, _dir) = grok_with(&[(1, "建置", true), (2, "打包", true), (3, "悄悄", false)]).await;
    let a = admin.clone();
    tokio::task::spawn_blocking(move || a.restart("小格")).await.unwrap().unwrap();
    h.wait("兩封各一句", |h| replies_to(h, 1).len() == 2 && replies_to(h, 2).len() == 2).await;
    assert_eq!(replies_to(&h, 1)[1], "小格 的背景工作停了，結果不會寄回來：「建置」。要的話請再交代一次。");
    assert!(replies_to(&h, 2)[1].contains("「打包」") && replies_to(&h, 3).is_empty(), "{:?}", h.fr.sent());
    assert_eq!(shown(&mut h).await, (Some("idle".into()), None));
}

#[tokio::test]
async fn _7988_做完而且結果寄回了_再關掉不多寄() {
    let (mut h, admin, dir) = grok_with(&[(1, "建置", true)]).await;
    std::fs::write(dir.path().join("建置"), "").unwrap();
    h.wait("結果寄回", |h| replies_to(h, 1).len() == 2).await;
    assert_eq!(shown(&mut h).await, (Some("idle".into()), None));
    let a = admin.clone();
    tokio::task::spawn_blocking(move || a.stop("小格")).await.unwrap().unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(2_000)).await;
    h.wait("收完", |_| true).await;
    assert_eq!(replies_to(&h, 1).len(), 2, "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _7988_asn_自己重開_重開前還在跑的_開好之後告訴交代的人_只說一次() {
    let (mut h, _admin, _dir) = grok_with(&[(1, "建置", true), (2, "悄悄", false)]).await;
    h.wait("記到檔案", owing_kept).await;
    h.restart().await;
    shown(&mut h).await;
    h.core.refresh_roster(crate::heartbeat::now_ms()).await;
    h.wait("開好後說一句", |h| replies_to(h, 1).len() == 2).await;
    assert_eq!(replies_to(&h, 1)[1], "小格 的背景工作停了，結果不會寄回來：「建置」。要的話請再交代一次。");
    h.restart().await;
    shown(&mut h).await;
    h.core.refresh_roster(crate::heartbeat::now_ms()).await;
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    assert_eq!((replies_to(&h, 1).len(), replies_to(&h, 2).len()), (2, 0), "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _7988_做完寄回了才重開_asn_不多寄() {
    let (mut h, _admin, dir) = grok_with(&[(1, "建置", true)]).await;
    h.wait("記到檔案", owing_kept).await;
    std::fs::write(dir.path().join("建置"), "").unwrap();
    h.wait("結果寄回", |h| replies_to(h, 1).len() == 2).await;
    h.wait("做完就不記", |h| !owing_kept(h)).await;
    h.restart().await;
    shown(&mut h).await;
    h.core.refresh_roster(crate::heartbeat::now_ms()).await;
    assert_eq!(replies_to(&h, 1).len(), 2, "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _1917_背景工作還在跑_就還不能自動換班_做完才可以() {
    let (mut h, admin, dir) = grok_with(&[(1, "建置", true)]).await;
    let talk = session_of(&h, "wid-小格");
    wait_not_busy(&admin, "小格").await;
    assert!(admin.0.ready_to_hand_over(&admin.0.key_of("小格").unwrap()).is_ok(), "人按的照舊可以換");
    assert!(admin.0.in_the_middle(&talk));
    std::fs::write(dir.path().join("建置"), "").unwrap();
    h.wait("結果寄回", |h| replies_to(h, 1).len() == 2).await;
    for _ in 0..100 {
        if !admin.0.in_the_middle(&talk) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(30)).await;
    }
    assert!(!admin.0.in_the_middle(&talk) && !admin.0.in_the_middle("別段對話"));
}
