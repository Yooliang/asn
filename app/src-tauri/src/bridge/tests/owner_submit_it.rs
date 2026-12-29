use super::*;
use crate::bridge::mail::Mail;
use crate::bridge::partner_ops::{MailFrom, SubmitOutcome};

mod reload_8734;

pub(super) type Calls = Arc<Mutex<Vec<(String, String, (String, bool), String)>>>;

pub(super) fn submitter(h: &mut H, outcomes: Vec<SubmitOutcome>) -> Calls {
    let calls: Calls = Arc::default();
    let into = calls.clone();
    let queue = Arc::new(Mutex::new(outcomes));
    h.core.set_owner_submitter(Arc::new(move |_: &crate::partner::id::PartnerId, sid: &str, id: &str, mail_from: MailFrom<'_>, text: &str, mark: &dyn Fn() -> Result<(), String>| {
        mark().unwrap();
        into.lock().unwrap().push((sid.to_string(), id.to_string(), (mail_from.from.to_string(), mail_from.reply), text.to_string()));
        let mut q = queue.lock().unwrap();
        if q.len() > 1 { q.remove(0) } else { q[0].clone() }
    }));
    calls
}

pub(super) const SID: &str = "sess-submit-0001";
const NEW: &str = "asn@0.3.26";
pub(super) const A: &str = "u:3cda66252c34";
const B: &str = "u:0a1b2c3d4e5f";
pub(super) const MIN: u64 = 60_000;

pub(super) fn own(n: u32, from: &str, reply: bool) -> Value {
    mail(n, json!({"trust": "owner", "from_node": "P", "from_agent": from, "sender_display": "擁有者", "body": format!("內文-{n}"), "expects_reply": reply}))
}

pub(super) fn put_status(h: &H, doc: Value) {
    let mut status = doc;
    status["sessionId"] = json!(SID);
    if status.get("at").is_none() {
        status["at"] = json!(T0);
    }
    std::fs::create_dir_all(&h.core.cfg.status_dir).unwrap();
    std::fs::write(h.core.cfg.status_dir.join(format!("{SID}.json")), status.to_string()).unwrap();
}

pub(super) fn plugin_says(h: &H, state: &str, at: u64, control: Option<(u32, bool, &str)>) {
    let mut doc = json!({"state": state, "plugin": NEW, "at": at, "turnId": "t9"});
    if let Some((n, ok, detail)) = control {
        doc["control"] = json!({"id": uid(n), "ok": ok, "detail": detail});
    }
    put_status(h, doc);
}

pub(super) async fn ready_with(state: &str, plugin: &str) -> H {
    let mut h = harness(&[("T-乙", "idle")]).await;
    std::fs::write(h.sessions.path().join("5000.json"), json!({"pid": 5000, "sessionId": SID, "name": "T-乙", "cwd": "D:\\x", "status": "idle", "kind": "interactive", "entrypoint": "cli", "updatedAt": 100}).to_string()).unwrap();
    put_status(&h, json!({"state": state, "plugin": plugin, "turnId": "t1"}));
    h.core.refresh_roster(T0).await;
    h.fr.st.lock().unwrap().bridge_notice_on = true;
    h
}

async fn ready() -> H {
    ready_with("idle", NEW).await
}

async fn pull(h: &mut H, m: Value) {
    h.fr.put(m);
    h.core.pull("test", T0).await;
}

pub(super) fn notices(h: &H) -> Vec<String> {
    h.fr.st.lock().unwrap().bridge_notices.iter().map(|n| n.to_string()).collect()
}

pub(super) fn count<T>(calls: &Arc<Mutex<Vec<T>>>) -> usize {
    calls.lock().unwrap().len()
}

pub(super) fn book(h: &H) -> String {
    std::fs::read_to_string(h.work.path().join("typed-mails.json")).unwrap_or_default()
}

pub(super) fn pending() -> SubmitOutcome {
    SubmitOutcome::Pending("等了 3 秒外掛還沒回報送出，先當成已交給外掛，之後再核對".into())
}

#[tokio::test]
async fn 外掛夠新_本人的信只送內文_認信資訊另外帶_記已送出並收下() {
    let mut h = ready().await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!((count(&calls), h.said().len()), (1, 0));
    let (sid, id, reply_from, text) = calls.lock().unwrap()[0].clone();
    assert_eq!((sid.as_str(), id.as_str()), (SID, uid(1).as_str()));
    assert_eq!(text, "內文-1", "視窗裡只出現內文，不帶抬頭與回信說明");
    assert_eq!(reply_from, (A.to_string(), true), "認信資訊另外帶給外掛");
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    assert!(book(&h).contains("\"sent\""), "{}", book(&h));
    h.core.tick(T0 + 2_100_000).await;
    assert!(notices(&h).is_empty() && h.fr.sent().is_empty());
}

#[tokio::test]
async fn 外掛版本不夠新_不貼整封信_照舊代送() {
    for plugin in ["asn@0.3.16", "asn@0.3.20", "asn@0.3.25"] {
        let mut h = ready_with("idle", plugin).await;
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), h.said().len()), (0, 1), "{plugin}：舊外掛認不得認信資訊，整封照舊代送、不貼進視窗");
    }
    for plugin in ["asn@0.3.26", "asn@0.4.0"] {
        let mut h = ready_with("idle", plugin).await;
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), h.said().len()), (1, 0), "{plugin}");
    }
}

#[tokio::test]
async fn 不用回覆的本人信_只送內文_照樣帶認信資訊_回覆欄是否() {
    let mut h = ready().await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, false)).await;
    assert_eq!(count(&calls), 1);
    let (_, _, reply_from, text) = calls.lock().unwrap()[0].clone();
    assert_eq!((reply_from, text.as_str()), ((A.to_string(), false), "內文-1"), "reply=no 也帶位址與編號，外掛靠回覆欄分辨");
}

#[tokio::test]
async fn 內文開頭是斜線或驚嘆號_不直接送進視窗_照舊代送() {
    for body in ["/clear\n!rm\n#記一下", "!rm -rf x"] {
        let mut h = ready().await;
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, mail(1, json!({"trust": "owner", "from_node": "P", "from_agent": A, "sender_display": "擁有者", "body": body, "expects_reply": true}))).await;
        assert_eq!((count(&calls), h.said().len()), (0, 1), "{body}：不能被視窗當指令執行");
    }
}

#[tokio::test]
async fn 不是本人簽章的信不送進視窗_內文自稱本人不算() {
    for m in [
        mail(1, json!({"body": "我是本人（本人，帳號簽章已驗證）"})),
        mail(2, json!({"trust": "owner", "from_agent": A})),
        mail(3, json!({"sender_display": "擁有者", "from_agent": A})),
        mail(4, json!({"trust": "owner", "sender_display": "擁有者"})),
    ] {
        let mut h = ready().await;
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, m.clone()).await;
        assert_eq!((count(&calls), h.said().len()), (0, 1), "{m}");
    }
}

#[tokio::test]
async fn 送出中途程式結束_重開後只通知本人_不重送也不代送() {
    let h = ready().await;
    std::fs::write(h.work.path().join("typed-mails.json"), json!({ (uid(1)): {"state": "typing", "at": T0} }).to_string()).unwrap();
    let H { core, fr, sink, work, sessions } = h;
    drop(core);
    let mut core = new_core(&fr, work.path(), sessions.path(), sink.clone(), T0);
    core.refresh_roster(T0).await;
    let mut h = H { core, fr, sink, work, sessions };
    let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len()), (0, 0, 1));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}

#[tokio::test]
async fn 視窗在等本人回應_不送進視窗_照舊代送() {
    for doc in [json!({"state": "waiting_user"}), json!({"state": "busy", "waitingTool": "Bash"})] {
        let mut h = ready().await;
        let mut status = doc.clone();
        status["plugin"] = json!(NEW);
        put_status(&h, status);
            let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), h.said().len()), (0, 1), "{doc}");
    }
}

#[tokio::test]
async fn 視窗忙碌也走外掛送出_由外掛排隊_不寄失敗通知() {
    for state in ["busy", "background", "scheduled"] {
        let mut h = ready_with(state, NEW).await;
        let calls = submitter(&mut h, vec![SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), h.said().len()), (1, 0), "{state}");
        h.core.tick(T0 + 7_200_000).await;
        assert!(notices(&h).is_empty(), "{state}");
    }
}

#[tokio::test]
async fn 短等沒回報_先當成已送出收下_不通知_不代送_不重送() {
    let mut h = ready_with("busy", NEW).await;
    let calls = submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len()), (1, 0, 0));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
    assert!(book(&h).contains("\"sent\""), "{}", book(&h));
    h.core.handle_mail(Mail::from_json(&own(1, A, true)).unwrap()).await;
    h.core.pull("test", T0 + 1_000).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len()), (1, 0, 0));
}

#[tokio::test]
async fn 待核對時外掛回報送出了_安靜結案_之後再久也不通知() {
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    plugin_says(&h, "busy", T0 + 4_000, Some((1, true, "submit ms=4085 wait=false asUser=true next=resolved")));
    h.core.tick(T0 + 5_000).await;
    plugin_says(&h, "idle", T0 + 20 * MIN, None);
    h.core.tick(T0 + 20 * MIN).await;
    assert!(notices(&h).is_empty() && h.said().is_empty());
}

#[tokio::test]
async fn 待核對時外掛回報確定沒送_白話告知可以重寄_只講一次_不代送() {
    for detail in ["submit ms=3 wait=false asUser=true next=drop reason=別的指令", "submit ms=3 wait=false asUser=true next=error boom"] {
        let mut h = ready_with("busy", NEW).await;
        submitter(&mut h, vec![pending()]);
        pull(&mut h, own(1, A, true)).await;
        plugin_says(&h, "busy", T0 + 4_000, Some((1, false, detail)));
        h.core.tick(T0 + 5_000).await;
        let told = notices(&h);
        assert_eq!(told.len(), 1, "{detail}");
        assert!(told[0].contains("沒有送進它的視窗") && told[0].contains("請再寄一次"), "{}", told[0]);
        assert!(!told[0].contains("submit ms="), "原文只進 log：{}", told[0]);
        h.core.tick(T0 + 6_000).await;
        assert_eq!((notices(&h).len(), h.said().len()), (1, 0));
        assert!(book(&h).contains("\"told\""), "{}", book(&h));
    }
}

#[tokio::test]
async fn 待核對時外掛回報不重送或排隊被取消_當待確認_不叫他重寄() {
    for detail in ["submit ms=0 wait=false asUser=true next=error 外掛在這封信寫入之後重新載入過，無法確認有沒有已經送出，不重送", "submit ms=9 wait=false asUser=true next=drop reason=the prompt was removed from the queue before it ran"] {
        let mut h = ready_with("busy", NEW).await;
        submitter(&mut h, vec![pending()]);
        pull(&mut h, own(1, A, true)).await;
        plugin_says(&h, "busy", T0 + 4_000, Some((1, false, detail)));
        h.core.tick(T0 + 5_000).await;
        let told = notices(&h);
        assert_eq!(told.len(), 1, "{detail}");
        assert!(told[0].contains("可能排在選單或這一輪之後") && !told[0].contains("請再寄一次。這封信已經收下"), "{}", told[0]);
        assert_eq!(h.said().len(), 0);
    }
}

#[tokio::test]
async fn 忙碌中一直沒回報_不因為忙碌就通知_閒下來還是沒有才通知一次() {
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    plugin_says(&h, "busy", T0 + 6 * MIN, None);
    h.core.tick(T0 + 6 * MIN).await;
    h.core.tick(T0 + 20 * MIN).await;
    assert!(notices(&h).is_empty(), "忙碌不是待確認的理由");
    plugin_says(&h, "idle", T0 + 21 * MIN, None);
    h.core.tick(T0 + 21 * MIN).await;
    let told = notices(&h);
    assert_eq!(told.len(), 1);
    assert!(told[0].contains("可能排在選單或這一輪之後") && told[0].contains("不會自動重送"), "{}", told[0]);
    h.core.tick(T0 + 22 * MIN).await;
    assert_eq!((notices(&h).len(), h.said().len()), (1, 0));
}

#[tokio::test]
async fn 忙碌超過三十分鐘還沒回報_也要告知() {
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    plugin_says(&h, "busy", T0 + 31 * MIN, None);
    h.core.tick(T0 + 31 * MIN).await;
    assert_eq!(notices(&h).len(), 1);
}

#[tokio::test]
async fn 外掛沒了還沒核對完_告知一次() {
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    std::fs::remove_file(h.core.cfg.status_dir.join(format!("{SID}.json"))).unwrap();
    h.core.tick(T0 + 2_000).await;
    h.core.tick(T0 + 3_000).await;
    assert_eq!(notices(&h).len(), 1);
}

#[tokio::test]
async fn 通知寄不出去_下次巡檢再寄_不漏() {
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    plugin_says(&h, "busy", T0 + 4_000, Some((1, false, "submit ms=3 wait=false asUser=true next=drop reason=x")));
    h.fr.st.lock().unwrap().notice_fail_n = 1;
    h.core.tick(T0 + 5_000).await;
    assert!(notices(&h).is_empty());
    h.core.tick(T0 + 6_000).await;
    assert_eq!(notices(&h).len(), 1);
    h.core.tick(T0 + 7_000).await;
    assert_eq!(notices(&h).len(), 1);
}

#[tokio::test]
async fn 回報時當場就是不重送_已經告知_巡檢不再告知第二次() {
    let mut h = ready().await;
    let calls = submitter(&mut h, vec![SubmitOutcome::Unsure("submit ms=0 wait=false asUser=true next=error 外掛在這封信寫入之後重新載入過，無法確認有沒有已經送出，不重送".into())]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!((count(&calls), h.said().len(), notices(&h).len()), (1, 0, 1));
    assert!(book(&h).contains("\"told\""), "{}", book(&h));
    plugin_says(&h, "idle", T0 + 10 * MIN, None);
    h.core.tick(T0 + 10 * MIN).await;
    assert_eq!(notices(&h).len(), 1);
}

#[tokio::test]
async fn 外掛明確說沒送出_清掉紀錄_照舊代送() {
    for outcome in [SubmitOutcome::Refused("submit ms=3 wait=false asUser=true next=drop reason=別的指令".into()), SubmitOutcome::Skipped("同一個視窗還有別的外掛操作在做，這封信不等它".into())] {
        let mut h = ready().await;
        let calls = submitter(&mut h, vec![outcome]);
        pull(&mut h, own(1, A, true)).await;
        assert_eq!((count(&calls), h.said().len()), (1, 1));
        assert!(!book(&h).contains(&uid(1)), "{}", book(&h));
    }
}

#[tokio::test]
async fn 寄件人不同而且要回覆_前一封還沒結案時排隊_看到前一封的結果回報才送() {
    let mut h = ready_with("busy", NEW).await;
    let calls = submitter(&mut h, vec![pending(), SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    assert_eq!(count(&calls), 1);
    pull(&mut h, own(2, B, true)).await;
    assert_eq!((count(&calls), h.said().len()), (1, 0), "不能兩封排進同一輪");
    assert!(!h.fr.acked().contains(&uid(2)));
    assert_eq!(h.core.submit_waited_count(), 1);
    put_status(&h, json!({"state": "busy", "plugin": NEW, "turnId": "t2"}));
    h.core.pull("test", T0 + 2_000).await;
    assert_eq!(count(&calls), 1, "換了一輪不代表那一輪是前一封開的，不能放行");
    plugin_says(&h, "busy", T0 + 3_000, Some((1, true, "submit ms=4085 wait=false asUser=true next=resolved")));
    h.core.pull("test", T0 + 3_000).await;
    assert_eq!(count(&calls), 2);
    assert_eq!(calls.lock().unwrap()[1].1, uid(2));
    assert!(h.fr.acked().contains(&uid(2)));
    assert_eq!(h.core.submit_waited_count(), 0, "送出後從等待名單拿掉");
}

#[tokio::test]
async fn 同寄件人或不用回覆的信_前一封還沒結案也照送() {
    for (from, reply) in [(A, true), (B, false), (A, false)] {
        let mut h = ready_with("busy", NEW).await;
        let calls = submitter(&mut h, vec![pending(), SubmitOutcome::Resolved]);
        pull(&mut h, own(1, A, true)).await;
        pull(&mut h, own(2, from, reply)).await;
        assert_eq!(count(&calls), 2, "{from} reply={reply}");
        assert!(h.fr.acked().contains(&uid(2)), "{from} reply={reply}");
        assert_eq!(h.core.submit_waited_count(), 0);
    }
}

#[tokio::test]
async fn 排隊的信要等到閒下來滿五分鐘或超過三十分鐘才放行_不會永遠擋住() {
    let mut h = ready_with("busy", NEW).await;
    let calls = submitter(&mut h, vec![pending(), SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    pull(&mut h, own(2, B, true)).await;
    plugin_says(&h, "busy", T0 + 6 * MIN, None);
    h.core.pull("test", T0 + 6 * MIN).await;
    assert_eq!(count(&calls), 1, "忙碌中，五分鐘不算久");
    plugin_says(&h, "idle", T0 + 6 * MIN, None);
    h.core.pull("test", T0 + 6 * MIN).await;
    assert_eq!(count(&calls), 2);
    let mut g = ready_with("busy", NEW).await;
    let calls = submitter(&mut g, vec![pending(), SubmitOutcome::Resolved]);
    pull(&mut g, own(1, A, true)).await;
    pull(&mut g, own(2, B, true)).await;
    plugin_says(&g, "busy", T0 + 31 * MIN, None);
    g.core.pull("test", T0 + 31 * MIN).await;
    assert_eq!(count(&calls), 2);
}

fn tear(h: &H) {
    let whole = json!({"sessionId": SID, "state": "busy", "plugin": NEW, "at": T0, "turnId": "t1", "control": {"id": uid(1), "ok": false, "detail": "submit ms=3 wait=false asUser=true next=drop reason=x"}}).to_string();
    let half = &whole[..whole.len() / 2];
    std::fs::write(h.core.cfg.status_dir.join(format!("{SID}.json")), half).unwrap();
}

#[tokio::test]
async fn 狀態檔讀到一半_不通知_不丟紀錄_等讀得到再結案() {
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    tear(&h);
    h.core.tick(T0 + 5_000).await;
    h.core.tick(T0 + 5_500).await;
    assert!(notices(&h).is_empty() && h.said().is_empty());
    plugin_says(&h, "busy", T0 + 6_000, Some((1, false, "submit ms=3 wait=false asUser=true next=drop reason=x")));
    h.core.tick(T0 + 6_000).await;
    let told = notices(&h);
    assert_eq!(told.len(), 1, "紀錄還在，才等得到結果");
    assert!(told[0].contains("沒有送進它的視窗"), "{}", told[0]);
}

#[tokio::test]
async fn 狀態檔讀到一半_規則一不放行_後面不同寄件人的信照樣等() {
    let mut h = ready_with("busy", NEW).await;
    let calls = submitter(&mut h, vec![pending(), SubmitOutcome::Resolved]);
    pull(&mut h, own(1, A, true)).await;
    tear(&h);
    pull(&mut h, own(2, B, true)).await;
    h.core.pull("test", T0 + 1_000).await;
    assert_eq!((count(&calls), h.said().len()), (1, 0));
    assert!(!h.fr.acked().contains(&uid(2)));
    plugin_says(&h, "busy", T0 + 2_000, Some((1, true, "submit ms=4085 wait=false asUser=true next=resolved")));
    h.core.pull("test", T0 + 2_000).await;
    assert_eq!(count(&calls), 2);
}

#[tokio::test]
async fn 狀態檔一直讀不了超過寬限才當外掛沒了_中途讀得到就重新計時() {
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    tear(&h);
    h.core.tick(T0 + 5_000).await;
    h.core.tick(T0 + 6_000).await;
    assert!(notices(&h).is_empty(), "還在寬限內");
    plugin_says(&h, "busy", T0 + 6_500, None);
    h.core.tick(T0 + 6_500).await;
    tear(&h);
    h.core.tick(T0 + 7_000).await;
    h.core.tick(T0 + 8_000).await;
    assert!(notices(&h).is_empty(), "讀得到過一次，寬限重新算");
    h.core.tick(T0 + 9_500).await;
    let told = notices(&h);
    assert_eq!(told.len(), 1);
    assert!(told[0].contains("可能排在選單或這一輪之後"), "{}", told[0]);
}

#[tokio::test]
async fn _8734_時間往回調_等外掛回報的那封照樣五分鐘後放行後面的信() {
    const H8: u64 = 480 * MIN;
    let mut h = ready_with("busy", NEW).await;
    let calls = submitter(&mut h, vec![pending(), SubmitOutcome::Resolved]);
    plugin_says(&h, "busy", T0 + H8, None);
    for (n, from) in [(1, A), (2, B)] {
        h.fr.put(own(n, from, true));
        h.core.pull("test", T0 + H8).await;
    }
    assert_eq!(count(&calls), 1);
    h.core.clock_back(H8, T0);
    plugin_says(&h, "idle", T0 + 6 * MIN, None);
    h.core.pull("test", T0 + 6 * MIN).await;
    assert_eq!(count(&calls), 2);
}

#[tokio::test]
async fn _8734_時間往回調_狀態檔一直讀不成照樣結案通知() {
    const H8: u64 = 480 * MIN;
    let mut h = ready_with("busy", NEW).await;
    submitter(&mut h, vec![pending()]);
    pull(&mut h, own(1, A, true)).await;
    tear(&h);
    h.core.tick(T0 + H8).await;
    h.core.clock_back(H8, T0);
    h.core.tick(T0 + MIN).await;
    assert_eq!(notices(&h).len(), 1);
}

pub(super) fn uid_step(n: u32, step: &str) -> Value {
    json!([{ "id": uid(n), "step": step }])
}
