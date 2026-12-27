use super::*;

fn typed(r: &Rig, shown: &str, line: &str) -> (bool, String) {
    typed_to(r, rig_engine(r, "acp", shown, None, None), shown, line)
}

fn typed_to(r: &Rig, id: PartnerId, shown: &str, line: &str) -> (bool, String) {
    let s = crate::bridge::slash::parse_body(line).unwrap();
    let job = CommandJob { mail_id: "m1".into(), partner: id, window: shown.into(), command: s.command, args: s.args, from_node: "P".into(), from_agent: "u:1".into(), sender: "擁有者".into(), reply_from: "收發室".into() };
    r.ops.worker_command(&job)
}

#[test]
fn _1917_對背景夥伴打斜線指令_做得到的真的做() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    assert_eq!(typed(&r, "Gemini", "/model gemini-3.8-flash-high"), (true, "已切換模型：工作者帶同一段對話重開了，對話保留".into()));
    assert!(typed(&r, "Gemini", "/new").1.starts_with("已開新對話"));
    assert!(typed(&r, "Gemini", "/clear").1.starts_with("已開新對話"));
    assert!(typed(&r, "Gemini", "/stop").1.starts_with("已停下這一輪"));
    assert_eq!(*a.calls.lock().unwrap(), ["model Gemini gemini-3.8-flash-high", "new_chat Gemini []", "new_chat Gemini []", "halt Gemini"]);
    assert_eq!(typed(&r, "Gemini", "/model"), (true, "看不出現在用哪個型號。要換就打 /model 型號".into()));
}

#[test]
fn _1917_對背景夥伴打斜線指令_做不到的講原因_不送給它() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    for line in ["/compact", "/new 順便做這個", "/tmp 滿了"] {
        let (good, said) = typed(&r, "Gemini", line);
        assert!(!good && said.starts_with(&format!("沒執行 {}：它在背景跑", line.split(' ').next().unwrap())), "{said}");
        assert!(said.contains("/model 型號") && said.contains("前面多打一個字就好"), "{said}");
    }
    assert!(a.calls.lock().unwrap().is_empty());
    assert_eq!(typed(&r, "Gemini", "/model grok-9"), (false, "沒執行 /model：「grok-9」不在這個工作者可選的模型裡。可選：grok-4.7".into()));
}

#[test]
fn _1917_沒開遠端管理或正在做別的操作_斜線指令照樣擋_等它寫交接時停得下來() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let a = with_acp(&r, &["Gemini"]);
    assert_eq!(typed(&r, "Gemini", "/new"), (false, format!("沒執行 /new：{CONSENT_OFF}")));
    assert!(a.calls.lock().unwrap().is_empty());
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let id = rig_engine(&r, "acp", "Gemini", None, None);
    let key = id.to_string();
    assert!(r.ops.claim(&[key.clone()]));
    assert_eq!(typed_to(&r, id.clone(), "Gemini", "/new").1, "沒執行 /new：它正在處理上一個操作，請稍後再試");
    let _writing = handoff_wait::HandingGuard::new(&r.ops.handing, &key);
    assert!(typed_to(&r, id, "Gemini", "/stop").0);
    assert_eq!(*a.calls.lock().unwrap(), ["halt Gemini"]);
}
