use super::*;

struct Worker {
    calls: Mutex<Vec<String>>,
}

fn key() -> WorkerKey {
    WorkerKey::new("wid-Grok").unwrap()
}

impl AcpAdmin for Worker {
    fn has_worker(&self, k: &WorkerKey) -> bool {
        *k == key()
    }
    fn name_in_use(&self, shown: &str) -> bool {
        shown == "Grok"
    }
    fn key_of(&self, shown: &str) -> Option<WorkerKey> {
        self.name_in_use(shown).then(key)
    }
    fn info(&self, _: &WorkerKey) -> Option<Value> {
        None
    }
    fn restart(&self, _: &WorkerKey) -> Result<Value, String> {
        Err("不該重開".into())
    }
    fn stop(&self, _: &WorkerKey) -> Result<Value, String> {
        Err("不該停".into())
    }
    fn new_chat(&self, _: &WorkerKey, _: &str) -> Result<Value, String> {
        Err("不該換班".into())
    }
    fn set_model(&self, _: &WorkerKey, model: &str) -> Result<Value, String> {
        self.calls.lock().unwrap().push(format!("model {model}"));
        if model == "grok-9" {
            return Err("「grok-9」不在可選的模型裡".into());
        }
        Ok(json!({ "kind": "acp", "pid": 7, "model": model, "restarted": false, "saved": true }))
    }
    fn set_effort(&self, _: &WorkerKey, level: &str) -> Result<Value, String> {
        self.calls.lock().unwrap().push(format!("effort {level}"));
        match level {
            "max" => Err("目前的型號沒有「max」這一檔思考強度。可選：low、high".into()),
            _ => Ok(json!({ "kind": "acp", "pid": 7, "effort": level, "restarted": false, "effort_saved": level != "medium" })),
        }
    }
}

fn run(extra: Value) -> (OpResult, Vec<String>) {
    let r = rig(Opt::default());
    let w = Arc::new(Worker { calls: Mutex::new(vec![]) });
    r.ops.set_acp(w.clone());
    let mut v = json!({ "name": "Grok" });
    for (k, x) in extra.as_object().unwrap() {
        v[k] = x.clone();
    }
    let out = r.run("model", v);
    let calls = w.calls.lock().unwrap().clone();
    (out, calls)
}

#[test]
fn _6998_只送思考強度_不動型號_回實際變成的那一檔() {
    let (r, calls) = run(json!({ "effort": "low" }));
    assert_eq!((r.status, calls), ("ok", vec!["effort low".to_string()]), "{}", r.detail);
    assert_eq!(r.detail, "思考強度已換成「低」：沒有重開，對話保留");
    assert_eq!(r.result.unwrap()["effort"], "low");
}

#[test]
fn _6998_型號與思考強度一起送_先換型號再調強度() {
    let (r, calls) = run(json!({ "model": "grok-4.6", "effort": "high" }));
    assert_eq!((r.status, calls), ("ok", vec!["model grok-4.6".to_string(), "effort high".to_string()]), "{}", r.detail);
    assert_eq!(r.detail, "已切換模型：沒有重開，對話保留；思考強度也換成「高」了");
    let v = r.result.unwrap();
    assert_eq!((&v["model"], &v["effort"]), (&json!("grok-4.6"), &json!("high")));
}

#[test]
fn _6998_型號換了強度沒換_兩件都講_型號沒換就不動強度() {
    let (r, _) = run(json!({ "model": "grok-4.6", "effort": "max" }));
    assert_eq!((r.status, r.detail.as_str()), ("failed", "模型已換成 grok-4.6，但是目前的型號沒有「max」這一檔思考強度。可選：low、high"));
    let (r, calls) = run(json!({ "model": "grok-9", "effort": "low" }));
    assert_eq!((r.status, calls), ("failed", vec!["model grok-9".to_string()]));
}

#[test]
fn _6998_只換型號_跟原來一樣() {
    let (r, calls) = run(json!({ "model": "grok-4.6" }));
    assert_eq!((r.status, r.detail.as_str(), calls), ("ok", "已切換模型：沒有重開，對話保留", vec!["model grok-4.6".to_string()]));
    assert!(r.result.unwrap().get("effort").is_none());
}

#[test]
fn _6998_思考強度沒記下來_畫面上講得出來() {
    let (r, _) = run(json!({ "effort": "medium" }));
    assert_eq!((r.status, r.detail.as_str()), ("ok", "思考強度已換成「中」：沒有重開，對話保留；但沒能記下來，開新對話或重開後會回到預設"));
    let (r, _) = run(json!({ "model": "grok-4.6", "effort": "medium" }));
    assert_eq!(r.result.as_ref().unwrap()["effort_saved"], false);
    assert!(r.detail.ends_with("；思考強度也換成「中」了；但沒能記下來，開新對話或重開後會回到預設"), "{}", r.detail);
}
