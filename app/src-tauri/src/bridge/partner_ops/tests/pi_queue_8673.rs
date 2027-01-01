use super::super::pi_queue::*;
use super::fake_backend::ops_on;
use super::*;
use crate::bridge::engines::pi_control;

struct Q {
    r: Rig,
    st: Arc<Mutex<Srv>>,
    who: String,
}

impl Q {
    fn new() -> Q {
        let st = Arc::new(Mutex::new(Srv::default()));
        let r = rig_with_server(Opt::default(), st.clone());
        put_pi_window_ext(&r, "小丙", 4001, "busy");
        let who = rig_engine(&r, "pi", "小丙", Some("psid"), Some(4001)).to_string();
        Q { r, st, who }
    }
    fn run(&self, op: &str, extra: Value) -> OpResult {
        let mut v = json!({ "partner_id": self.who, "name": "小丙" });
        v.as_object_mut().unwrap().extend(extra.as_object().cloned().unwrap());
        self.r.ops.execute(&mk_op(op, v))
    }
    fn queue(&self, op: &str, extra: Value) -> String {
        let before = self.requests();
        let res = self.run(op, extra);
        assert_eq!((res.status, res.result.as_ref().map(|v| (v["queued"].clone(), v["tells_failure"].clone()))), ("ok", Some((json!(true), json!(true)))), "{}", res.detail);
        self.requests().into_iter().find(|n| !before.contains(n)).unwrap()
    }
    fn dir(&self) -> PathBuf {
        pi_control::control_dir(&self.r.env.pi_home).join("psid")
    }
    fn requests(&self) -> Vec<String> {
        let list = std::fs::read_dir(self.dir()).into_iter().flatten().flatten();
        list.filter_map(|e| Some(e.file_name().to_string_lossy().strip_suffix(".json")?.to_string())).filter(|n| !n.ends_with(".result")).collect()
    }
    fn answer(&self, id: &str, mut v: Value) {
        (v["v"], v["id"]) = (json!(1), json!(id));
        std::fs::write(self.dir().join(format!("{id}.result.json")), v.to_string()).unwrap();
    }
    fn later(&self, ms: u64) {
        self.r.os().slept.fetch_add(ms, Ordering::SeqCst);
    }
    async fn tick(&self) -> Vec<String> {
        self.tick_at(NOW).await
    }
    async fn tick_at(&self, now: u64) -> Vec<String> {
        self.r.ops.pi_queue_tick(now).await;
        self.told()
    }
    fn told(&self) -> Vec<String> {
        let notes = self.st.lock().unwrap().notes.clone();
        notes.iter().map(|n| { assert_eq!(n["partner_id"], json!(self.who)); n["code"].as_str().unwrap().to_string() }).collect()
    }
    fn close_pi(&self) {
        std::fs::remove_file(self.windows().join("psid.json")).unwrap();
        self.r.os().alive.lock().unwrap().remove(&4001);
    }
    fn windows(&self) -> PathBuf {
        self.r.env.pi_home.join(".asn").join("pi-windows")
    }
    fn left(&self) -> String {
        std::fs::read_to_string(self.r.tmp.path().join(QUEUE_FILE)).unwrap_or_default()
    }
    fn relabeled(&self) -> Vec<(String, String)> {
        self.r.env.relabeled.lock().unwrap().clone()
    }
}

#[tokio::test]
async fn _8673_排隊後沒換成_告訴本人一次_原因寫進紀錄() {
    let q = Q::new();
    let id = q.queue("model", json!({ "model": "anthropic[nope]" }));
    assert!(q.tick().await.is_empty(), "還在忙，不說話");
    q.answer(&id, json!({ "ok": false, "error": "no_api_key" }));
    assert_eq!(q.tick().await, ["fail_model_no_key"]);
    assert!(q.r.log.has("沒有設定金鑰"));
    assert_eq!(q.tick().await.len(), 1, "只說一次");
    assert_eq!(q.left(), "[]");
}

#[tokio::test]
async fn _8673_改名排隊時終端標題不動_真的改成才同步_不另外通知() {
    let q = Q::new();
    let id = q.queue("rename", json!({ "new_name": "小丁" }));
    q.tick().await;
    assert!(q.relabeled().is_empty(), "還沒改名：{:?}", q.relabeled());
    q.answer(&id, json!({ "ok": true, "name": "小丁" }));
    assert!(q.tick().await.is_empty());
    assert_eq!(q.relabeled(), [("pi:小丙".to_string(), "小丁".to_string())]);

    let q = Q::new();
    let id = q.queue("rename", json!({ "new_name": "小丁" }));
    q.answer(&id, json!({ "ok": false, "error": "failed" }));
    assert_eq!(q.tick().await, ["op_failed"]);
    assert!(q.relabeled().is_empty());
}

#[test]
fn _8673_剛改成名字就又改一次_終端標題跟得上() {
    let q = Q::new();
    let id = q.queue("rename", json!({ "new_name": "小丁" }));
    q.answer(&id, json!({ "ok": true, "name": "小丁" }));
    put_pi_window_ext(&q.r, "小丁", 4001, "idle");
    *q.r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "name": "小戊" }));
    assert_eq!(q.run("rename", json!({ "new_name": "小戊" })).status, "ok");
    assert_eq!(q.relabeled(), [("pi:小丙".to_string(), "小丁".to_string()), ("pi:小丁".to_string(), "小戊".to_string())]);
}

#[tokio::test]
async fn _8673_還沒輪到_pi_就關了_收回請求再說沒換_中間_asn_重開也一樣() {
    let mut q = Q::new();
    q.queue("model", json!({ "model": "m" }));
    q.close_pi();
    q.tick().await;
    q.later(GONE_MS - 1);
    q.tick().await;
    assert_eq!(q.requests().len(), 1, "剛關不急著下結論");
    q.r.ops = ops_on(&q.r, q.st.clone());
    q.tick().await;
    q.later(GONE_MS);
    assert!(q.tick().await.is_empty());
    assert!(q.requests().is_empty(), "請求要先收回，之後再開 pi 才不會生效");
    q.r.ops = ops_on(&q.r, q.st.clone());
    q.tick().await;
    q.later(CONFIRM_MS);
    assert_eq!(q.tick().await, ["fail_pi_gone"]);
    assert_eq!(q.left(), "[]");
}

#[tokio::test]
async fn _8673_視窗換成別段對話_說等待期間換了() {
    let q = Q::new();
    q.queue("rename", json!({ "new_name": "小丁" }));
    let old = q.windows().join("psid.json");
    let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&old).unwrap()).unwrap();
    v["sessionId"] = json!("other");
    std::fs::write(q.windows().join("other.json"), v.to_string()).unwrap();
    std::fs::remove_file(old).unwrap();
    q.tick().await;
    q.later(GONE_MS);
    q.tick().await;
    q.later(CONFIRM_MS);
    assert_eq!(q.tick().await, ["fail_window_changed"]);
    assert!(q.requests().is_empty());
}

#[tokio::test]
async fn _8673_閒下來卻一直沒回_收回後說沒成功_收回那一刻才做完的照實算成功() {
    for late in [false, true] {
        let q = Q::new();
        let id = q.queue("model", json!({ "model": "m" }));
        q.later(SILENT_MS * 2);
        q.tick().await;
        put_pi_window_ext(&q.r, "小丙", 4001, "idle");
        q.tick().await;
        q.later(SILENT_MS - 1);
        q.tick().await;
        assert_eq!(q.requests(), [id.clone()], "忙的時間不算進沒回應");
        q.later(1);
        q.tick().await;
        assert!(q.requests().is_empty());
        assert!(q.tick().await.is_empty(), "剛收回，先等一下看有沒有剛好做完");
        if late {
            q.answer(&id, json!({ "ok": true, "model": "m" }));
        }
        q.later(CONFIRM_MS);
        let want: &[&str] = if late { &[] } else { &["op_failed"] };
        assert_eq!(q.tick().await, want, "late={late}");
        assert_eq!(q.left(), "[]");
    }
}

#[tokio::test]
async fn _8673_一直忙到上限_收回並說沒成功() {
    let q = Q::new();
    q.queue("model", json!({ "model": "m" }));
    let beat = |at: u64| {
        let f = q.windows().join("psid.json");
        let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        v["at"] = json!(at);
        std::fs::write(f, v.to_string()).unwrap();
    };
    beat(NOW + LIMIT_MS);
    q.tick_at(NOW + LIMIT_MS - 1).await;
    assert_eq!(q.requests().len(), 1);
    q.tick_at(NOW + LIMIT_MS).await;
    assert!(q.requests().is_empty());
    q.later(CONFIRM_MS);
    assert_eq!(q.tick_at(NOW + LIMIT_MS).await, ["op_failed"]);
    assert!(q.r.log.has("等了 3 小時"));
}

#[tokio::test]
async fn _8673_又排了一次_前一次收回_只對最後那次下結論() {
    let q = Q::new();
    let a = q.queue("model", json!({ "model": "a" }));
    let named = q.queue("rename", json!({ "new_name": "小丁" }));
    let b = q.queue("model", json!({ "model": "b" }));
    let mut left = q.requests();
    left.sort();
    assert_eq!(left, [b.clone(), named.clone()], "切換模型的前一次收回，改名那筆不受影響");
    q.answer(&a, json!({ "ok": false, "error": "not_found" }));
    assert!(q.tick().await.is_empty(), "被取代的不說");
    q.answer(&named, json!({ "ok": true, "name": "小丁" }));
    q.answer(&b, json!({ "ok": false, "error": "not_found" }));
    assert_eq!(q.tick().await, ["fail_model_not_found"]);

    let q = Q::new();
    let a = q.queue("model", json!({ "model": "a" }));
    put_pi_window_ext(&q.r, "小丙", 4001, "idle");
    *q.r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "model": "b" }));
    let res = q.run("model", json!({ "model": "b" }));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已切換模型"));
    q.answer(&a, json!({ "ok": false, "error": "not_found" }));
    assert!(q.tick().await.is_empty(), "後一次當場就成了，不再說前一次沒成功");
    assert_eq!(q.left(), "[]");
}

#[tokio::test]
async fn _8673_第二次沒送成_前一次照樣排著() {
    let q = Q::new();
    let a = q.queue("model", json!({ "model": "a" }));
    assert_eq!(q.run("model", json!({ "model": "不合法 名稱" })).status, "failed");
    assert_eq!(q.requests(), [a]);
}

#[tokio::test]
async fn _8673_後台一時收不下_隔一分鐘再說_一小時還不行就放棄() {
    let q = Q::new();
    q.st.lock().unwrap().note_full = true;
    let id = q.queue("model", json!({ "model": "m" }));
    q.answer(&id, json!({ "ok": false, "error": "failed" }));
    q.tick().await;
    q.st.lock().unwrap().note_full = false;
    assert!(q.tick().await.is_empty(), "一分鐘內不再試");
    q.later(TELL_AGAIN_MS);
    assert_eq!(q.tick().await, ["op_failed"]);

    let q = Q::new();
    q.st.lock().unwrap().no_chat_note = true;
    let id = q.queue("model", json!({ "model": "m" }));
    q.answer(&id, json!({ "ok": false, "error": "failed" }));
    q.tick().await;
    q.later(TELL_AGAIN_MS);
    q.tick_at(NOW + TELL_FOR_MS - 1).await;
    assert_ne!(q.left(), "[]");
    q.later(TELL_AGAIN_MS);
    q.tick_at(NOW + TELL_FOR_MS).await;
    assert_eq!(q.left(), "[]");
}

#[tokio::test]
async fn _8673_記不下來的_不說之後會通知() {
    let q = Q::new();
    std::fs::create_dir(q.r.tmp.path().join(QUEUE_FILE)).unwrap();
    let res = q.run("model", json!({ "model": "m" }));
    assert_eq!(res.result.unwrap()["tells_failure"], json!(false));
}

const REASONS: [(&str, &str); 3] = [("not_found", "fail_model_not_found"), ("no_api_key", "fail_model_no_key"), ("ambiguous", "fail_model_ambiguous")];

#[tokio::test]
async fn _8686_排隊後沒換成_三種原因各寫各的_別的照舊只說沒成功() {
    let golden: Value = serde_json::from_str(include_str!("../../../../../test/golden/op-note-3163.json")).unwrap();
    let listed: Vec<(&str, &str)> = golden["queued"].as_array().unwrap().iter().map(|c| (c["error"].as_str().unwrap(), c["code"].as_str().unwrap())).collect();
    assert_eq!(listed, REASONS, "和畫面、後台同一份清單");
    for (error, code) in REASONS.into_iter().chain([("failed", "op_failed")]) {
        let q = Q::new();
        let id = q.queue("model", json!({ "model": "m" }));
        q.answer(&id, json!({ "ok": false, "error": error, "providers": ["a", "b"] }));
        assert_eq!(q.tick().await, [code], "{error}");
        assert_eq!(q.tick().await.len(), 1, "只說一次");
    }
    let q = Q::new();
    let id = q.queue("rename", json!({ "new_name": "小丁" }));
    q.answer(&id, json!({ "ok": false, "error": "not_found" }));
    assert_eq!(q.tick().await, ["op_failed"], "改名不會說找不到模型");
}

#[tokio::test]
async fn _8686_舊後台不收新代號_當場改寫沒成功_只寫一次() {
    for (error, code) in REASONS {
        let q = Q::new();
        q.st.lock().unwrap().refused_codes = vec![code];
        let id = q.queue("model", json!({ "model": "m" }));
        q.answer(&id, json!({ "ok": false, "error": error }));
        assert_eq!(q.tick().await, ["op_failed"], "{error}");
        q.later(TELL_AGAIN_MS);
        assert_eq!(q.tick().await.len(), 1);
        assert_eq!((q.st.lock().unwrap().refused, q.left().as_str()), (1, "[]"));
    }
}

#[tokio::test]
async fn _8686_不是後台不認得的_不改寫_晚點用原本的原因再寄() {
    let q = Q::new();
    q.st.lock().unwrap().refused_codes = vec!["fail_model_not_found"];
    q.st.lock().unwrap().refuse_with = 500;
    let id = q.queue("model", json!({ "model": "m" }));
    q.answer(&id, json!({ "ok": false, "error": "not_found" }));
    assert!(q.tick().await.is_empty(), "後台一時出錯，不要把原因丟掉");
    q.st.lock().unwrap().refused_codes.clear();
    q.later(TELL_AGAIN_MS);
    assert_eq!(q.tick().await, ["fail_model_not_found"]);
}

#[tokio::test]
async fn _8686_兩種都不收_不連打_一小時後放棄() {
    for (error, tries) in [("not_found", 2), ("failed", 1)] {
        let q = Q::new();
        q.st.lock().unwrap().refused_codes = vec!["fail_model_not_found", "op_failed"];
        let id = q.queue("model", json!({ "model": "m" }));
        q.answer(&id, json!({ "ok": false, "error": error }));
        q.tick().await;
        q.tick().await;
        assert_eq!(q.st.lock().unwrap().refused, tries, "一分鐘內只試一輪：{error}");
        q.later(TELL_AGAIN_MS);
        assert!(q.tick_at(NOW + TELL_FOR_MS).await.is_empty());
        assert_eq!(q.left(), "[]");
    }
}

#[tokio::test]
async fn _6999_排隊切換_思考強度沒換成也算沒有成功_換成了不出聲() {
    for (reply, told) in [(json!({ "thinkingError": "failed" }), vec!["op_failed"]), (json!({ "thinking": "high" }), vec![])] {
        let q = Q::new();
        let file = q.windows().join("psid.json");
        let mut window: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        window["ext"] = json!(pi_control::THINKING_EXT);
        std::fs::write(&file, window.to_string()).unwrap();
        let id = q.queue("model", json!({ "model": "openai[gpt-6]", "effort": "high" }));
        let mut v = json!({ "ok": true, "model": "gpt-6", "provider": "openai" });
        v.as_object_mut().unwrap().extend(reply.as_object().cloned().unwrap());
        q.answer(&id, v);
        assert_eq!(q.tick().await, told);
    }
}

#[tokio::test]
async fn _8809_時間往回調_一直忙的照樣三小時收回_寄不出說明的照樣一小時放棄() {
    let q = Q::new();
    q.queue("model", json!({ "model": "m" }));
    let back = NOW - 8 * 3_600_000;
    let beat = |at: u64| {
        let f = q.windows().join("psid.json");
        let mut v: Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        v["at"] = json!(at);
        std::fs::write(f, v.to_string()).unwrap();
    };
    beat(back);
    q.tick_at(back).await;
    beat(back + LIMIT_MS);
    q.tick_at(back + LIMIT_MS - 1).await;
    assert_eq!(q.requests().len(), 1);
    q.tick_at(back + LIMIT_MS).await;
    assert!(q.requests().is_empty());

    let q = Q::new();
    q.st.lock().unwrap().no_chat_note = true;
    let id = q.queue("model", json!({ "model": "m" }));
    q.answer(&id, json!({ "ok": false, "error": "failed" }));
    q.tick().await;
    q.later(TELL_AGAIN_MS);
    q.tick_at(back).await;
    q.later(TELL_AGAIN_MS);
    q.tick_at(back + TELL_FOR_MS - 1).await;
    assert_ne!(q.left(), "[]");
    q.later(TELL_AGAIN_MS);
    q.tick_at(back + TELL_FOR_MS).await;
    assert_eq!(q.left(), "[]");
}
