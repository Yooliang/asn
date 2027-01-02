use super::*;
mod acp_tasks_1918_it;

const STOPPED: &str = "Gemini 還在背景做的事停掉了，沒有做完。要的話請再交代一次。";

fn replies(h: &EH, n: u32) -> Vec<String> {
    h.fr.sent().iter().filter(|m| m["reply_to"] == uid(n).as_str()).map(|m| m["body"].as_str().unwrap().to_string()).collect()
}

async fn grok() -> (EH, ByShown, tempfile::TempDir) {
    let h = eh(Some(json!([worker("Gemini", "acp", json!({}))])), &[], "acp", &[]).await;
    let admin = ByShown(h.set.acp_admin().unwrap());
    (h, admin, tempfile::tempdir().unwrap())
}

async fn answered(h: &mut EH, mails: &[u32]) {
    h.wait("都先回一句", |h| mails.iter().all(|n| replies(h, *n).len() == 1)).await;
}

async fn settle(h: &mut EH) {
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    h.wait("收完", |_| true).await;
}

#[tokio::test]
async fn _7988_背景工作還在跑就重開_關閉_換班_當掉_交代的人各收到一句() {
    for how in ["重開", "關閉", "換班", "當掉"] {
        let (mut h, admin, dir) = grok().await;
        let gate = dir.path().join("bg");
        let g = gate.display();
        h.put_pull(to_agent(1, "Gemini", &format!("@@BG 建置={g} @@BG 測試={g}"))).await;
        h.put_pull(mail(2, json!({"to_agent": "Gemini", "from_node": "PC9", "from_agent": "別人", "expects_reply": true, "body": format!("@@BG 下載={g}")}))).await;
        answered(&mut h, &[1, 2]).await;
        wait_not_busy(&admin, "Gemini").await;
        match how {
            "重開" => drop(admin.restart("Gemini").unwrap()),
            "關閉" => drop(admin.stop("Gemini").unwrap()),
            "換班" => drop(admin.new_chat("Gemini", "").unwrap()),
            _ => {
                let ready = dir.path().join("ready");
                std::fs::write(&ready, "crash").unwrap();
                std::fs::rename(&ready, &gate).unwrap();
            }
        }
        h.wait(how, |h| replies(h, 1).len() == 2 && replies(h, 2).len() == 2).await;
        settle(&mut h).await;
        for n in [1, 2] {
            let got = replies(&h, n);
            assert!(got.len() == 2 && got[1].ends_with(STOPPED), "{how}：同一封交代兩件也只說一次 {got:?}");
        }
    }
}

#[tokio::test]
async fn _7988_做完的_自己等到的_不用回的_定時的_重開都不多寄_說過一次的再重開也不說() {
    let (mut h, admin, dir) = grok().await;
    let (done, never) = (dir.path().join("done"), dir.path().join("never"));
    std::fs::write(&done, "").unwrap();
    h.put_pull(to_agent(1, "Gemini", &format!("@@BG 建置={}", done.display()))).await;
    h.wait("結果寄回", |h| replies(h, 1).len() == 2).await;
    h.put_pull(to_agent(2, "Gemini", "@@WAITED 檢查")).await;
    h.put_pull(mail(3, json!({"to_agent": "Gemini", "expects_reply": false, "body": format!("@@BG 悄悄={}", never.display())}))).await;
    h.put_pull(to_agent(4, "Gemini", "@@TIMER 每日")).await;
    h.put_pull(to_agent(5, "Gemini", &format!("@@BG 還在跑={}", never.display()))).await;
    answered(&mut h, &[2, 4, 5]).await;
    wait_not_busy(&admin, "Gemini").await;
    let pid = wait_pid(&admin, "Gemini", |_| true).await;
    admin.restart("Gemini").unwrap();
    h.wait("還在跑的那件說一聲", |h| replies(h, 5).len() == 2).await;
    wait_pid(&admin, "Gemini", |p| p != pid).await;
    wait_not_busy(&admin, "Gemini").await;
    admin.restart("Gemini").unwrap();
    settle(&mut h).await;
    assert_eq!([1, 2, 3, 4, 5].map(|n| replies(&h, n).len()), [2, 1, 0, 1, 2], "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _7988_這一輪中途換程式重試成功_沒重做的補一句_有重做的不說() {
    let (mut h, _admin, dir) = grok().await;
    let never = dir.path().join("never");
    let mark = dir.path().join("a");
    h.put_pull(to_agent(1, "Gemini", &format!("@@WAITED 檢查 @@AUTH_ONCE {} 建置={}", mark.display(), never.display()))).await;
    h.wait("回覆之後補一句", |h| replies(h, 1).len() == 2).await;
    let got = replies(&h, 1);
    assert!(got[0].contains("收到：") && got[1].ends_with(STOPPED), "{got:?}");

    let (mut h, _admin, dir) = grok().await;
    let (never, mark) = (dir.path().join("never"), dir.path().join("b"));
    h.put_pull(to_agent(2, "Gemini", &format!("@@BG 建置={} @@AUTH_ONCE {}", never.display(), mark.display()))).await;
    answered(&mut h, &[2]).await;
    settle(&mut h).await;
    assert!(mark.exists() && replies(&h, 2).len() == 1, "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _7988_正在處理的那封中途當掉_只收到沒有做完() {
    let (mut h, _admin, dir) = grok().await;
    let (gate, never) = (dir.path().join("bg"), dir.path().join("never"));
    h.put_pull(to_agent(1, "Gemini", &format!("@@BG 建置={} @@GATE {}", gate.display(), never.display()))).await;
    let ready = dir.path().join("ready");
    std::fs::write(&ready, "crash").unwrap();
    std::fs::rename(&ready, &gate).unwrap();
    h.wait("說沒有做完", |h| h.bodies().iter().any(|b| b.contains("沒有做完"))).await;
    settle(&mut h).await;
    assert!(!h.bodies().iter().any(|b| b.contains("還在背景做的事停掉了")), "{:?}", h.bodies());
}

#[tokio::test]
async fn _7988_結果當輪就讀過_閒下來重開不多寄() {
    let (mut h, admin, _dir) = grok().await;
    h.put_pull(to_agent(1, "Gemini", "@@TOOK 分身")).await;
    answered(&mut h, &[1]).await;
    wait_not_busy(&admin, "Gemini").await;
    admin.restart("Gemini").unwrap();
    settle(&mut h).await;
    assert_eq!(replies(&h, 1).len(), 1, "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _7988_上一封的做完了還沒說_處理下一封時出錯換程式或當掉_上一封收到一句() {
    for how in ["@@AUTH_ONCE", "@@CRASH"] {
        let (mut h, admin, dir) = grok().await;
        let (never, mark) = (dir.path().join("never"), dir.path().join("mark"));
        h.put_pull(to_agent(1, "Gemini", &format!("@@BG 建置={}", never.display()))).await;
        answered(&mut h, &[1]).await;
        wait_not_busy(&admin, "Gemini").await;
        h.put_pull(to_agent(2, "Gemini", &format!("@@DONE 建置 {how} {}", mark.display()))).await;
        h.wait(how, |h| replies(h, 1).len() == 2).await;
        settle(&mut h).await;
        let got = replies(&h, 1);
        assert!(got.len() == 2 && got[1].ends_with(STOPPED), "{how}：{got:?}");
    }
}

fn noted(h: &EH) -> Vec<Value> {
    read_json(h, "pending.json")["background"].as_array().cloned().unwrap_or_default()
}

fn kept(h: &EH) -> usize {
    noted(h).len()
}

async fn still_running() -> (EH, ByShown, tempfile::TempDir) {
    let (mut h, admin, dir) = grok().await;
    h.put_pull(to_agent(1, "Gemini", &format!("@@BG 建置={}", dir.path().join("never").display()))).await;
    answered(&mut h, &[1]).await;
    wait_not_busy(&admin, "Gemini").await;
    settle(&mut h).await;
    assert_eq!(kept(&h), 1);
    (h, admin, dir)
}

#[tokio::test]
async fn _8936_asn_自己重開_還在跑的開好後各說一句_其他的不說_再重開不重複() {
    let (mut h, admin, dir) = grok().await;
    let (done, never) = (dir.path().join("done"), dir.path().join("never"));
    std::fs::write(&done, "").unwrap();
    h.put_pull(to_agent(1, "Gemini", &format!("@@BG 建置={0} @@BG 測試={0}", never.display()))).await;
    h.put_pull(to_agent(2, "Gemini", &format!("@@BG 很快={}", done.display()))).await;
    h.wait("結果寄回", |h| replies(h, 2).len() == 2).await;
    h.put_pull(to_agent(3, "Gemini", "@@WAITED 檢查")).await;
    h.put_pull(mail(4, json!({"to_agent": "Gemini", "expects_reply": false, "body": format!("@@BG 悄悄={}", never.display())}))).await;
    h.put_pull(to_agent(5, "Gemini", "@@TIMER 每日")).await;
    h.put_pull(to_agent(6, "Gemini", "@@TOOK 分身")).await;
    room_for(&h, vec![(2, &format!("@@BG 群組的={}", never.display()))]);
    h.core.pull_rooms(now()).await;
    answered(&mut h, &[1, 3, 5, 6]).await;
    h.wait("群組先貼一句", |h| room_bodies(h).len() == 1).await;
    wait_not_busy(&admin, "Gemini").await;
    settle(&mut h).await;
    assert_eq!(kept(&h), 2, "只記一對一與群組各一封");

    h.restart().await;
    assert_eq!((replies(&h, 1).len(), room_bodies(&h).len()), (1, 1), "關掉時沒有人寄");
    h.core.tick(now()).await;
    h.wait("開好後各說一句", |h| replies(h, 1).len() == 2 && room_bodies(h).len() == 2).await;
    assert!(replies(&h, 1)[1].ends_with(STOPPED) && room_bodies(&h)[1].ends_with(STOPPED), "{:?}", h.fr.sent());
    assert_eq!(kept(&h), 0);

    h.restart().await;
    h.core.tick(now()).await;
    settle(&mut h).await;
    assert_eq!([1, 2, 3, 4, 5, 6].map(|n| replies(&h, n).len()), [2, 2, 1, 0, 1, 1], "{:?}", h.fr.sent());
    assert_eq!(room_bodies(&h).len(), 2);
}

#[tokio::test]
async fn _8936_asn_重開時正在處理的那封_會重新做_不說停掉() {
    let (mut h, _admin, dir) = grok().await;
    let (never, gate) = (dir.path().join("never"), dir.path().join("gate"));
    h.put_pull(to_agent(1, "Gemini", &format!("@@BG 建置={} @@GATE {}", never.display(), gate.display()))).await;
    h.wait("記下來了", |h| kept(h) == 1).await;
    h.restart().await;
    std::fs::write(&gate, "").unwrap();
    h.core.tick(now()).await;
    h.core.pull("test", now()).await;
    answered(&mut h, &[1]).await;
    settle(&mut h).await;
    assert!(replies(&h, 1).len() == 1 && !replies(&h, 1)[0].contains("停掉了"), "{:?}", h.fr.sent());
}

#[tokio::test]
async fn _8936_asn_重開後_用夥伴現在的名字說_名單上找不到才用信上記的名字() {
    for (listed, shown) in [(true, "小寶"), (false, "Gemini")] {
        let (mut h, admin, _dir) = still_running().await;
        rename_blocking(&admin, "Gemini", "小寶").await.unwrap();
        h.restart().await;
        assert!(!h.core.roster.is_empty());
        if !listed {
            h.core.roster.clear();
        }
        h.core.tick(now()).await;
        h.wait("說一句", |h| replies(h, 1).len() == 2).await;
        let want = STOPPED.replace("Gemini", shown);
        assert!(replies(&h, 1)[1].ends_with(&want), "{shown}：{:?}", replies(&h, 1));
    }
}

#[tokio::test]
async fn _8936_存下來的只有信的資料_沒有內文_滿了丟最舊的要寫記錄() {
    let (mut h, _admin, _dir) = grok().await;
    for n in 0..201 {
        let mut p = crate::bridge::pending::Pending::new(&format!("m{n}"), "PC9", "別人", "Gemini", now(), false);
        p.redo = Some("信的內文".into());
        h.core.pending.push(p);
        h.core.on_engine_event(EngineEvent::Background { id: format!("m{n}"), on: true }, now()).await;
    }
    let got = noted(&h);
    assert_eq!((got.len(), &got[0]["task"]), (200, &json!("m1")));
    let allowed = ["id", "from_node", "from_agent", "target", "target_id", "state", "t0", "t", "noReply", "replied", "notifiedAt", "nudged", "channel", "room", "letter", "chased"];
    for r in &got {
        assert!(r.as_object().unwrap().keys().all(|k| ["task", "mail"].contains(&k.as_str())), "{r}");
        assert!(r["mail"].as_object().unwrap().keys().all(|k| allowed.contains(&k.as_str())), "{r}");
    }
    assert!(!json!(got).to_string().contains("信的內文"));
    assert!(h.core.log.recent().iter().any(|l| l.contains("background work id=m0 not kept any more")), "{:?}", h.core.log.recent());
}

#[tokio::test]
async fn _8936_開著時停掉_先說停掉了再劃掉() {
    let (mut h, admin, _dir) = still_running().await;
    admin.restart("Gemini").unwrap();
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    let mut order = vec![];
    while let Ok(ev) = h.rx.try_recv() {
        match ev {
            EngineEvent::Later { .. } => order.push("說"),
            EngineEvent::Background { on, .. } => order.push(if on { "記" } else { "劃掉" }),
            _ => {}
        }
    }
    assert_eq!(order, ["說", "劃掉"]);
}

#[tokio::test]
async fn _8936_劃掉送不到收發室_要寫記錄() {
    let (mut h, admin, _dir) = still_running().await;
    h.rx = tokio::sync::mpsc::unbounded_channel().1;
    admin.restart("Gemini").unwrap();
    h.wait("寫了記錄", |h| h.log_text().contains("unfinished background work was not noted down") && h.log_text().contains("on=false")).await;
}

#[tokio::test]
async fn _8936_當輪讀過結果_後面沒有別的信_也要劃掉() {
    let (mut h, admin, _dir) = grok().await;
    h.put_pull(to_agent(1, "Gemini", "@@TOOK 分身")).await;
    answered(&mut h, &[1]).await;
    wait_not_busy(&admin, "Gemini").await;
    settle(&mut h).await;
    assert_eq!(kept(&h), 0, "{:?}", noted(&h));
}
