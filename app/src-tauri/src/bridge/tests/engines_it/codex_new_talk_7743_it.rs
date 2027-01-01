#![cfg(target_os = "linux")]
use super::*;
use std::time::{SystemTime, UNIX_EPOCH};

const REPLY: [(&str, &str); 2] = [("IRORI_CODEX_LOCK_MODE", "real"), ("FAKE_CODEX_REPLY", "新的那段回的")];

fn thread_id(ms: u64, tail: u32) -> String {
    let h = format!("{ms:012x}");
    format!("{}-{}-7000-8000-{tail:012x}", &h[..8], &h[8..])
}

fn hold(cx: &Cx, id: &str, at: u64) -> std::fs::File {
    let f = std::fs::File::create(cx.dir.join("codex-home/thread-writer-locks").join(format!("{id}.lock"))).unwrap();
    f.lock().unwrap();
    f.set_modified(UNIX_EPOCH + std::time::Duration::from_millis(at)).unwrap();
    f
}

fn ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64
}

fn talk(id: &str, name: Value) -> Value {
    json!({"id": id, "name": name, "cwdName": "proj-a", "updatedAt": 3000})
}

fn speak(cx: &Cx, id: &str, name: Value) {
    let path = cx.dir.join(format!("rollout-{id}.jsonl"));
    std::fs::copy(std::fs::read_dir(&cx.dir).unwrap().flatten().map(|e| e.path()).find(|p| p.to_string_lossy().contains("rollout-")).unwrap(), &path).unwrap();
    if name.is_string() {
        let index = cx.dir.join("codex-home/session_index.jsonl");
        let row = json!({"id": id, "thread_name": name, "updated_at": "x"}).to_string() + "\n";
        std::fs::write(&index, std::fs::read_to_string(&index).unwrap() + &row).unwrap();
    }
    cx.set_state(|s| s["threads"].as_array_mut().unwrap().push(json!({"id": id, "name": name, "preview": "第一句話", "cwd": "/proj/a", "path": path.display().to_string(), "updatedAt": 4000, "turns": []})));
}

async fn again(h: &mut EH) -> Vec<Value> {
    h.set.refresh_all().await;
    h.core.refresh_roster(now()).await;
    h.last_roster()["agents"].as_array().unwrap().iter().filter(|a| a["engine"] == "codex").cloned().collect()
}

fn partner_of(h: &EH, session: &str) -> Option<String> {
    h.core.roster.iter().find(|w| w.session_id.as_deref() == Some(session))?.partner_id.as_ref().map(|id| id.to_string())
}

#[tokio::test]
async fn _7743_視窗裡開新對話_講過話以後_名字和夥伴編號跟著過去_信送到新的那段() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (old, new) = (thread_id(t - 9_000, 1), thread_id(t - 3_000, 2));
    let cx = codex_fx(d.path(), vec![talk(&old, json!("小寇"))], &[], true, false, &REPLY);
    let _a = hold(&cx, &old, t - 8_000);
    let mut h = codex_eh(&cx, &[]).await;
    let me = partner_of(&h, &old).expect("本來就認得");
    let told: Arc<Mutex<Vec<crate::launch::term::term_ident::TermSeen>>> = Arc::default();
    let keep = told.clone();
    h.core.set_term_noter(Arc::new(move |seen| *keep.lock().unwrap() = seen));

    let _b = hold(&cx, &new, t - 3_000);
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小寇")));
    assert_eq!(seen[0]["detail"], "視窗裡開了新對話；在那裡講第一句話之前，信還是送到原本那段");

    speak(&cx, &new, json!("第一句話"));
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str(), &seen[0]["detail"]), (1, Some("小寇"), &Value::Null));
    assert_eq!((partner_of(&h, &new), partner_of(&h, &old)), (Some(me.clone()), None));
    let row = told.lock().unwrap().iter().find(|s| s.session.as_deref() == Some(new.as_str())).cloned().expect("新的那段要交給終端認");
    assert_eq!(row.before, [old.clone()], "終端上記的還是開窗時那段");
    h.put_pull(to_agent(1, "小寇", "在嗎")).await;
    h.wait("回覆", |h| !h.fr.sent().is_empty()).await;
    assert_eq!((cx.queues()[0]["argv"][2].as_str(), h.fr.sent()[0]["body"].as_str()), (Some(new.as_str()), Some("新的那段回的")));

    let named = |cx: &Cx| cx.calls().iter().filter(|c| c["method"] == "thread/name/set").count();
    assert_eq!(named(&cx), 2, "新段套上名字，舊段改成分得出的名字");
    let cleared: Vec<Value> = cx.calls().into_iter().filter(|c| c["method"] == "thread/name/set" && c.pointer("/params/name").and_then(Value::as_str) == Some("小寇（舊）")).collect();
    assert_eq!(cleared.len(), 1);
    assert_eq!(cleared[0]["params"]["threadId"], old, "改的是舊段，不是新段");
    let index = cx.dir.join("codex-home/session_index.jsonl");
    let last_old = std::fs::read_to_string(&index).unwrap().lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).filter(|j| j["id"] == old).last().unwrap();
    assert_eq!(last_old["thread_name"], "小寇（舊）", "舊段在名字索引裡掛的是分得出的名字，不再同名");
    std::fs::write(&index, std::fs::read_to_string(&index).unwrap() + &json!({"id": new, "thread_name": "本人改的", "updated_at": "x"}).to_string() + "\n").unwrap();
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str(), named(&cx)), (1, Some("本人改的"), 2), "移過一次就不再動名字");
    assert_eq!(partner_of(&h, &new), Some(me));
}

#[tokio::test]
async fn _7743_在視窗裡接回別的舊對話_不把名字套過去_子代理不算換對話() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (mine, older, child) = (thread_id(t - 9_000, 3), thread_id(t - 90_000, 4), thread_id(t - 1_000, 5));
    let mut kid = talk(&child, Value::Null);
    kid["parentThreadId"] = json!(mine);
    let cx = codex_fx(d.path(), vec![talk(&mine, json!("小寇")), talk(&older, json!("老寇")), kid], &[], true, false, &REPLY);
    let _a = hold(&cx, &mine, t - 8_000);
    let _k = hold(&cx, &child, t - 1_000);
    let mut h = codex_eh(&cx, &[]).await;
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str(), &seen[0]["detail"]), (1, Some("小寇"), &Value::Null));

    let _b = hold(&cx, &older, t - 500);
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("老寇")), "視窗上現在是老寇");
    assert!(cx.calls().iter().all(|c| c["method"] != "thread/name/set"));
    let (theirs, still) = (partner_of(&h, &older), partner_of(&h, &mine));
    assert!(theirs.is_some() && still.is_none(), "{theirs:?} {still:?}");
}

#[tokio::test]
async fn _7743_連開兩次新對話_中間那段沒套過名字_名字還是跟到最後那段() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (old, mid, new) = (thread_id(t - 9_000, 6), thread_id(t - 5_000, 7), thread_id(t - 3_000, 8));
    let cx = codex_fx(d.path(), vec![talk(&old, json!("小寇"))], &[], true, false, &REPLY);
    let _a = hold(&cx, &old, t - 8_000);
    let mut h = codex_eh(&cx, &[]).await;
    let me = partner_of(&h, &old).expect("本來就認得");
    let _b = hold(&cx, &mid, t - 5_000);
    let _c = hold(&cx, &new, t - 3_000);
    speak(&cx, &mid, Value::Null);
    speak(&cx, &new, Value::Null);
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小寇")));
    assert_eq!(partner_of(&h, &new), Some(me));
}

#[tokio::test]
async fn _7743_接回一段沒名字的舊對話_原本那位還在名單上_不會整個不見() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (mine, older) = (thread_id(t - 9_000, 9), thread_id(t - 90_000, 10));
    let cx = codex_fx(d.path(), vec![talk(&mine, json!("小寇")), talk(&older, Value::Null)], &[], true, false, &REPLY);
    let _a = hold(&cx, &mine, t - 8_000);
    let mut h = codex_eh(&cx, &[]).await;
    let _b = hold(&cx, &older, t - 500);
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen.first().and_then(|w| w["name"].as_str())), (1, Some("小寇")));
    assert!(partner_of(&h, &mine).is_some());
    assert!(cx.calls().iter().all(|c| c["method"] != "thread/name/set"), "不把名字套到舊對話");
}

#[tokio::test]
async fn _7743_接回視窗開著以後別處才建立的對話_不改它的名字_也不併成同一位() {
    for (name, shown) in [(json!("老寇"), "老寇"), (Value::Null, "小寇")] {
        let d = tempfile::tempdir().unwrap();
        let t = ms();
        let (mine, other) = (thread_id(t - 9_000, 11), thread_id(t - 3_000, 12));
        let cx = codex_fx(d.path(), vec![talk(&mine, json!("小寇")), talk(&other, name)], &[], true, false, &REPLY);
        let _a = hold(&cx, &mine, t - 8_000);
        let mut h = codex_eh(&cx, &[]).await;
        let me = partner_of(&h, &mine).expect("本來就認得");
        let _b = hold(&cx, &other, t - 500);
        let seen = again(&mut h).await;
        assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some(shown)));
        assert!(cx.calls().iter().all(|c| c["method"] != "thread/name/set"));
        assert_ne!(partner_of(&h, &other), Some(me));
    }
}

fn let_go(cx: &Cx, id: &str, held: std::fs::File) {
    drop(held);
    std::fs::remove_file(cx.dir.join("codex-home/thread-writer-locks").join(format!("{id}.lock"))).unwrap();
}

#[tokio::test]
async fn _7743_還沒講話時_codex_先放掉原本那段_那位還在名單上_講了話照樣跟過去() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (old, new) = (thread_id(t - 90_000, 13), thread_id(t - 70_000, 14));
    let cx = codex_fx(d.path(), vec![talk(&old, json!("小寇"))], &[], true, false, &REPLY);
    let a = hold(&cx, &old, t - 89_000);
    let mut h = codex_eh(&cx, &[]).await;
    let me = partner_of(&h, &old).expect("本來就認得");
    let _b = hold(&cx, &new, t - 70_000);
    let_go(&cx, &old, a);
    for _ in 0..2 {
        let seen = again(&mut h).await;
        assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小寇")));
        assert_eq!(seen[0]["detail"], "視窗裡開了新對話；在那裡講第一句話之前，收不到信");
        assert_eq!(partner_of(&h, &old), Some(me.clone()));
        let open: Vec<(u32, String)> = h.set.open_windows().into_iter().map(|w| (w.pid, w.name)).collect();
        assert_eq!(open, [(std::process::id(), "小寇".to_string())], "同一扇視窗不能再被當成沒列進來的程序，工作管理員也寫得出是哪一位");
    }
    h.put_pull(to_agent(1, "小寇", "在嗎")).await;
    h.wait("退信", |h| !h.fr.sent().is_empty()).await;
    assert!(h.fr.sent()[0]["body"].as_str().unwrap().contains("還沒講第一句話"), "{:?}", h.fr.sent());
    assert!(cx.queues().is_empty());

    speak(&cx, &new, json!("第一句話"));
    cx.set_state(|s| s["nameFails"] = json!(true));
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小寇")), "名字這一輪改不成，下一輪再試");
    assert_eq!(partner_of(&h, &old), Some(me.clone()));
    cx.set_state(|s| s["nameFails"] = json!(false));
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str(), &seen[0]["detail"]), (1, Some("小寇"), &Value::Null));
    assert_eq!((partner_of(&h, &new), partner_of(&h, &old)), (Some(me), None));
}

#[tokio::test]
async fn _7743_新對話裡自己取了名字_編號跟過去_名字照本人的() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (old, new) = (thread_id(t - 9_000, 15), thread_id(t - 3_000, 16));
    let cx = codex_fx(d.path(), vec![talk(&old, json!("小寇"))], &[], true, false, &REPLY);
    let _a = hold(&cx, &old, t - 8_000);
    let mut h = codex_eh(&cx, &[]).await;
    let me = partner_of(&h, &old).expect("本來就認得");
    let _b = hold(&cx, &new, t - 3_000);
    speak(&cx, &new, json!("小美"));
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小美")));
    assert!(cx.calls().iter().all(|c| c["method"] != "thread/name/set"));
    assert_eq!(partner_of(&h, &new), Some(me));
}

#[tokio::test]
async fn _7743_名字改不成時先留在原本那段_不會出現兩位() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (old, new) = (thread_id(t - 9_000, 17), thread_id(t - 3_000, 18));
    let cx = codex_fx(d.path(), vec![talk(&old, json!("小寇"))], &[], true, false, &REPLY);
    let _a = hold(&cx, &old, t - 8_000);
    let mut h = codex_eh(&cx, &[]).await;
    let _b = hold(&cx, &new, t - 3_000);
    speak(&cx, &new, json!("第一句話"));
    cx.set_state(|s| s["nameFails"] = json!(true));
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小寇")));
    assert!(partner_of(&h, &old).is_some() && partner_of(&h, &new).is_none());
    assert!(cx.calls().iter().all(|c| c.pointer("/params/name").and_then(Value::as_str) != Some("小寇（舊）")), "名字還沒跟過去之前，不改舊段");
}

#[tokio::test]
async fn _7743_改舊段名字失敗_人留在新段_下一輪再改() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (old, new) = (thread_id(t - 9_000, 24), thread_id(t - 3_000, 25));
    let cx = codex_fx(d.path(), vec![talk(&old, json!("小寇"))], &[], true, false, &REPLY);
    let _a = hold(&cx, &old, t - 8_000);
    let mut h = codex_eh(&cx, &[]).await;
    let me = partner_of(&h, &old).expect("本來就認得");
    let _b = hold(&cx, &new, t - 3_000);
    speak(&cx, &new, json!("第一句話"));
    cx.set_state(|s| s["clearFails"] = json!(true));
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小寇")));
    assert_eq!((partner_of(&h, &new), partner_of(&h, &old)), (Some(me.clone()), None), "改名失敗不退回舊段");
    cx.set_state(|s| s["clearFails"] = json!(false));
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小寇")));
    assert_eq!((partner_of(&h, &new), partner_of(&h, &old)), (Some(me), None), "舊段改成小寇（舊）後名單仍只有一位，不認成另一位");
    let cleared = cx.calls().iter().filter(|c| c["method"] == "thread/name/set" && c.pointer("/params/name").and_then(Value::as_str) == Some("小寇（舊）")).count();
    assert_eq!(cleared, 2, "失敗那次加成功那次，之後不再清");
    again(&mut h).await;
    assert_eq!(cx.calls().iter().filter(|c| c["method"] == "thread/name/set" && c.pointer("/params/name").and_then(Value::as_str) == Some("小寇（舊）")).count(), 2);
}

#[tokio::test]
async fn _7743_換過一次又改了名_再開新對話_帶的是最近那個名字() {
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (old, mid, new) = (thread_id(t - 9_000, 19), thread_id(t - 5_000, 20), thread_id(t - 3_000, 21));
    let cx = codex_fx(d.path(), vec![talk(&old, json!("小寇"))], &[], true, false, &REPLY);
    let _a = hold(&cx, &old, t - 8_000);
    let mut h = codex_eh(&cx, &[]).await;
    let me = partner_of(&h, &old).expect("本來就認得");
    let _b = hold(&cx, &mid, t - 5_000);
    speak(&cx, &mid, json!("第一句話"));
    again(&mut h).await;
    let index = cx.dir.join("codex-home/session_index.jsonl");
    std::fs::write(&index, std::fs::read_to_string(&index).unwrap() + &json!({"id": mid, "thread_name": "小花", "updated_at": "x"}).to_string() + "\n").unwrap();
    let _c = hold(&cx, &new, t - 3_000);
    speak(&cx, &new, json!("第一句話"));
    let seen = again(&mut h).await;
    assert_eq!((seen.len(), seen[0]["name"].as_str()), (1, Some("小花")));
    assert_eq!(partner_of(&h, &new), Some(me));
}

#[test]
fn _7743_替測試握著兩段對話的共用程序() {
    let Some(dir) = std::env::var_os("FAKE_CODEX_HOLD_LOCKS") else { return };
    let files: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().map(|e| std::fs::File::open(e.path()).unwrap()).collect();
    files.iter().for_each(|f| f.lock().unwrap());
    println!("held");
    std::io::stdin().read_line(&mut String::new()).unwrap();
}

#[tokio::test]
async fn _7743_共用的背景服務握著好幾段_不當成同一扇視窗換對話() {
    use crate::nowin::NoWindow;
    use std::io::{BufRead, BufReader};
    let d = tempfile::tempdir().unwrap();
    let t = ms();
    let (one, two) = (thread_id(t - 9_000, 22), thread_id(t - 3_000, 23));
    let cx = codex_fx(d.path(), vec![talk(&one, json!("小寇")), talk(&two, json!("小乙"))], &[], true, false, &REPLY);
    drop((hold(&cx, &one, t - 8_000), hold(&cx, &two, t - 3_000)));
    let me = "bridge::tests::engines_it::codex_new_talk_7743_it::_7743_替測試握著兩段對話的共用程序";
    let mut shared = std::process::Command::new(std::env::current_exe().unwrap())
        .no_window()
        .args([me, "app-server", "--nocapture"])
        .env("FAKE_CODEX_HOLD_LOCKS", cx.dir.join("codex-home/thread-writer-locks"))
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut said = BufReader::new(shared.stdout.take().unwrap()).lines().map_while(Result::ok);
    assert!(said.any(|l| l.contains("held")));
    let mut h = codex_eh(&cx, &[]).await;
    let mut names: Vec<_> = again(&mut h).await.iter().map(|a| a["name"].as_str().unwrap().to_string()).collect();
    names.sort();
    assert_eq!(names, ["小乙", "小寇"]);
    drop(shared.stdin.take());
    said.for_each(drop);
    shared.wait().unwrap();
}
