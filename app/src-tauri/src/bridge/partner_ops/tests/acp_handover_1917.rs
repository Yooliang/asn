use super::*;
use crate::bridge::compact::{Ctx, Own, Quota, Win};
use crate::bridge::engines::acp_worker::handoff::NoHandoff;

type Wrote = Result<String, NoHandoff>;

struct Handing {
    wrote: Wrote,
    opened: Result<Value, String>,
    calls: Mutex<Vec<(String, String)>>,
    while_writing: Mutex<Option<Box<dyn Fn() + Send>>>,
    wins: Vec<Win>,
    working: AtomicBool,
}

impl Handing {
    fn note(&self, what: &str, with: &str) {
        self.calls.lock().unwrap().push((what.into(), with.into()));
    }
    fn steps(&self) -> Vec<String> {
        self.calls.lock().unwrap().iter().map(|c| c.0.clone()).collect()
    }
    fn said(&self, what: &str) -> String {
        self.calls.lock().unwrap().iter().find(|c| c.0 == what).unwrap().1.clone()
    }
}

impl AcpAdmin for Handing {
    fn has_worker(&self, key: &WorkerKey) -> bool {
        WorkerKey::new(&worker_id_of("Gemini")).as_ref() == Some(key)
    }
    fn name_in_use(&self, _: &str) -> bool {
        false
    }
    fn key_of(&self, shown: &str) -> Option<WorkerKey> {
        WorkerKey::new(&worker_id_of(shown))
    }
    fn info(&self, _: &WorkerKey) -> Option<Value> {
        None
    }
    fn restart(&self, _: &WorkerKey) -> Result<Value, String> {
        unreachable!()
    }
    fn stop(&self, _: &WorkerKey) -> Result<Value, String> {
        unreachable!()
    }
    fn new_chat(&self, _: &WorkerKey, _: &str) -> Result<Value, String> {
        unreachable!()
    }
    fn ready_to_hand_over(&self, _: &WorkerKey) -> Result<(), String> {
        Ok(())
    }
    fn hold_mail(&self, _: &WorkerKey, hold: bool) {
        self.note(if hold { "信先留著" } else { "信放行" }, "");
    }
    fn write_handoff(&self, _: &WorkerKey, ask: &str) -> Wrote {
        self.note("請它寫", ask);
        if let Some(f) = self.while_writing.lock().unwrap().as_ref() {
            f();
        }
        self.wrote.clone()
    }
    fn compact_wins(&self) -> Vec<Win> {
        let busy = self.working.load(Ordering::SeqCst);
        self.wins.iter().map(|w| Win { own: w.own.clone().map(|o| Own { busy, ..o }), ..w.clone() }).collect()
    }
    fn take_over(&self, _: &WorkerKey, first_words: &str) -> Result<Value, String> {
        self.note("換新對話", first_words);
        self.opened.clone()
    }
}

fn hand_over(r: &Rig, extra: Value) -> OpResult {
    let id = rig_engine(r, "acp", "Gemini", None, None).to_string();
    let note = extra["note"].as_str().unwrap_or_default();
    r.ops.execute(&mk_op("handover", json!({ "name": "Gemini", "partner_id": id, "note": note, "with_handoff": true })))
}

fn handing(r: &Rig, wrote: Wrote, opened: Result<Value, String>) -> Arc<Handing> {
    let a = Arc::new(Handing { wrote, opened, calls: Mutex::default(), while_writing: Mutex::default(), wins: vec![], working: AtomicBool::new(false) });
    r.ops.set_acp(a.clone());
    a
}

#[test]
fn _1917_背景夥伴換班_用回覆交出交接_帶進新對話_等的時候信先留著() {
    let r = rig(Opt::default());
    let a = handing(&r, Ok("報價單做到第三頁".into()), Ok(json!({ "kind": "acp", "pid": 7 })));
    let res = hand_over(&r, json!({ "note": "先回王小姐" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(a.steps(), ["信先留著", "請它寫", "換新對話", "信放行"]);
    let ask = a.said("請它寫");
    assert!(ask.contains("用這一則回覆寫出交接全文") && ask.contains("還沒做完的事") && !ask.contains(".md"), "{ask}");
    let first = a.said("換新對話");
    assert!(first.starts_with("你是『Gemini』的下一任") && first.contains("交接全文附在最後") && first.contains("前任交代：先回王小姐") && first.ends_with("報價單做到第三頁"), "{first}");
    assert!(!first.contains(".md") && !first.contains("讀交接檔"), "工作資料夾外的檔案它不一定讀得到，不叫它去讀：{first}");
    let v = res.result.unwrap();
    assert_eq!((v["kind"].as_str(), v["handoff_done"].clone()), (Some("acp"), json!(true)));
    assert_eq!(std::fs::read_to_string(v["handoff_path"].as_str().unwrap()).unwrap(), "報價單做到第三頁");
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "不找程序、不開視窗");
}

#[test]
fn _1917_背景夥伴寫不出交接_不換班_對話壞了才說可以開新對話() {
    let run = |try_new_chat: bool| {
        let r = rig(Opt::default());
        let a = handing(&r, Err(NoHandoff { why: "原因甲".into(), try_new_chat }), Ok(json!({})));
        let res = hand_over(&r, json!({}));
        assert_eq!((res.status, a.steps()), ("failed", vec!["信先留著".to_string(), "請它寫".into(), "信放行".into()]));
        (res.detail, res.result.map(|v| v["next"].clone()))
    };
    assert_eq!(run(false), ("原因甲。換班沒做成，它照舊。可以再試一次".into(), None));
    assert_eq!(run(true), ("原因甲。換班沒做成，它照舊。可以再試一次，或從選單按「開新對話」：不要交接，直接換一段新的".into(), Some(json!("new_chat"))));
}

#[test]
fn _1917_背景夥伴交接寫好了但新的開不起來_照實說失敗() {
    let r = rig(Opt::default());
    let a = handing(&r, Ok("交接".into()), Err("找不到 agy".into()));
    let res = hand_over(&r, json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "交接寫好了，但新的對話開不起來：找不到 agy。換班沒做成，它照舊。可以再試一次"));
    assert_eq!(a.steps().last().map(String::as_str), Some("信放行"));
}

#[test]
fn _1917_等它寫交接的時候_停下這一輪放行_別的操作照舊排隊() {
    let r = rig(Opt::default());
    let a = handing(&r, Ok("交接".into()), Ok(json!({})));
    let id = rig_engine(&r, "acp", "Gemini", None, None);
    let (ops, seen) = (r.ops.clone(), Arc::new(Mutex::new(vec![])));
    let (s2, key) = (seen.clone(), id.to_string());
    *a.while_writing.lock().unwrap() = Some(Box::new(move || s2.lock().unwrap().extend(["interrupt", "close", "restart", "new_chat"].map(|o| ops.close_allowed_during_handoff(o, &key)))));
    let res = r.ops.execute(&mk_op("handover", json!({ "name": "Gemini", "partner_id": id.to_string(), "with_handoff": true })));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(*seen.lock().unwrap(), [true, true, false, false]);
}

#[test]
fn _1917_開新對話_不請它寫交接_還沒接的引擎回不支援() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let res = acp_run(&r, "new_chat", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已開新對話：沒有請它寫交接，新對話只帶著最近往來的信"));
    assert_eq!(*a.calls.lock().unwrap(), ["new_chat Gemini []"]);
    let r = rig(Opt::default());
    let res = r.run("new_chat", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", UNSUPPORTED));
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn _1917_舊版畫面的開新對話送的是換班_沒說要寫交接就直接開新的() {
    for extra in [json!({}), json!({ "with_handoff": false }), json!({ "with_handoff": "true" })] {
        let r = rig(Opt::default());
        let a = with_acp(&r, &["Gemini"]);
        let res = acp_run(&r, "handover", extra.clone());
        assert_eq!((res.status, res.detail.as_str()), ("ok", "已開新對話：沒有請它寫交接，新對話只帶著最近往來的信"), "{extra}");
        assert_eq!(*a.calls.lock().unwrap(), ["new_chat Gemini []"]);
        assert!(res.result.unwrap().get("handoff_done").is_none());
    }
}

const GROK_TALK: &str = "01a2b6d7-26f4-7980-aa85-89b4c72b4cd7";

fn claude_quota_untouched(_now: i64) -> (Quota, Option<String>) {
    panic!("只有背景夥伴要交接時，不讀 Claude 的額度")
}

fn almost_full(compacted: u32, pct: Option<u8>, left: Quota) -> (Rig, Arc<Handing>) {
    let r = rig(Opt::default());
    rig_engine(&r, "acp", "Gemini", Some(GROK_TALK), None);
    let win = Win { sid: GROK_TALK.into(), name: "Gemini".into(), count: compacted, custom_config: false, context: pct.map(|pct| Ctx { pct, at: NOW - 1_000 }), last_compact_ms: NOW - 2_000, own: Some(Own { quota: left, busy: false }) };
    let a = Arc::new(Handing { wrote: Ok("做到第三頁".into()), opened: Ok(json!({ "kind": "acp", "pid": 7 })), calls: Mutex::default(), while_writing: Mutex::default(), wins: vec![win], working: AtomicBool::new(false) });
    r.ops.set_acp(a.clone());
    (r, a)
}

async fn round(r: &Rig, done: impl Fn() -> bool) {
    r.ops.compact_rewind_throttle();
    r.ops.compact_round_with(vec![], true, 2, 98, claude_quota_untouched).await;
    for _ in 0..40 {
        if done() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
}

async fn patrol(compacted: u32, pct: Option<u8>, left: Quota) -> (Vec<String>, String) {
    let (r, a) = almost_full(compacted, pct, left);
    round(&r, || a.steps().last().is_some_and(|s| s == "信放行")).await;
    let ask = if a.steps().is_empty() { String::new() } else { a.said("請它寫") };
    (a.steps(), ask)
}

#[tokio::test(flavor = "multi_thread")]
async fn _1917_背景夥伴手上還有事_先不自動換班_不寄失敗信_忙完同一輪就換() {
    let (r, a) = almost_full(1, Some(85), Quota::WeeklyOnly { week: 40.0 });
    a.working.store(true, Ordering::SeqCst);
    let said = || r.log.recent().join("\n");
    round(&r, || said().contains("手上還有事")).await;
    assert!(said().contains("手上還有事，這次先不交接"), "{}", said());
    assert!(a.steps().is_empty() && !said().contains("叫了沒成功"), "{:?} {}", a.steps(), said());
    a.working.store(false, Ordering::SeqCst);
    round(&r, || a.steps().last().is_some_and(|s| s == "信放行")).await;
    assert_eq!(a.steps(), ["信先留著", "請它寫", "換新對話", "信放行"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn _1917_背景夥伴說它壓縮過_又快滿了_自動換班_問的話帶次數和用量() {
    let (steps, ask) = patrol(1, Some(85), Quota::WeeklyOnly { week: 40.0 }).await;
    assert_eq!(steps, ["信先留著", "請它寫", "換新對話", "信放行"]);
    assert!(ask.contains("85") && ask.contains('1'), "{ask}");
    assert_eq!(patrol(2, None, Quota::WeeklyOnly { week: 40.0 }).await.0.len(), 4, "讀不到用量，壓縮次數到了也換");
}

#[tokio::test(flavor = "multi_thread")]
async fn _1917_背景夥伴還沒快滿_或自己的額度不夠_讀不到_都不自動換班() {
    for (pct, left) in [(Some(60), Quota::WeeklyOnly { week: 40.0 }), (Some(85), Quota::WeeklyOnly { week: 1.0 }), (Some(85), Quota::Unknown)] {
        assert_eq!(patrol(1, pct, left.clone()).await.0, Vec::<String>::new(), "{pct:?} {left:?}");
    }
}
