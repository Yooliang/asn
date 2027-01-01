use super::*;

fn typed_to(r: &Rig, id: PartnerId, shown: &str, line: &str) -> (bool, String) {
    let s = crate::bridge::slash::parse_body(line).unwrap();
    let job = CommandJob { mail_id: "m1".into(), partner: id, window: shown.into(), command: s.command, args: s.args, from_node: "P".into(), from_agent: "u:1".into(), sender: "擁有者".into(), reply_from: "收發室".into(), seat: None };
    r.ops.worker_command(&job)
}

fn typed(r: &Rig, line: &str) -> (bool, String) {
    typed_to(r, rig_engine(r, "acp", "Gemini", None, None), "Gemini", line)
}

#[test]
fn _1918_對背景夥伴打斜線指令_做得到的真的做() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    assert_eq!(typed(&r, "/model gemini-3.8-flash-high"), (true, "已切換模型：帶同一段對話重開了，對話保留".into()));
    assert!(typed(&r, "/new").1.starts_with("已開新對話"));
    assert!(typed(&r, "/clear").1.starts_with("已開新對話"));
    assert!(typed(&r, "/stop").1.starts_with("已停下這一輪"));
    assert_eq!(*a.calls.lock().unwrap(), ["model Gemini gemini-3.8-flash-high", "new_chat Gemini []", "new_chat Gemini []", "halt Gemini"]);
    assert_eq!(typed(&r, "/model"), (true, "看不出現在用哪個型號。要換就打 /model 型號".into()));
}

#[test]
fn _1918_對背景夥伴打斜線指令_做不到的講原因_不送給它() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    for line in ["/compact", "/new 順便做這個", "/stop 一下", "/tmp 滿了", "/name 新名字"] {
        let (good, said) = typed(&r, line);
        assert!(!good && said.starts_with(&format!("沒執行 {}：它在背景跑", line.split(' ').next().unwrap())), "{said}");
        assert!(said.contains("/model 型號") && said.contains("前面多打一個字就好"), "{said}");
    }
    assert!(a.calls.lock().unwrap().is_empty());
    assert_eq!(typed(&r, "/model grok-9"), (false, "沒執行 /model：「grok-9」不在這位背景夥伴可選的模型裡。可選：grok-4.7".into()));
}

#[test]
fn _1918_沒開遠端管理或正在做別的操作_斜線指令照樣擋_等它寫交接時停得下來() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let a = with_acp(&r, &["Gemini"]);
    assert_eq!(typed(&r, "/new"), (false, format!("沒執行 /new：{CONSENT_OFF}")));
    assert!(a.calls.lock().unwrap().is_empty());
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let id = rig_engine(&r, "acp", "Gemini", None, None);
    let key = id.to_string();
    assert!(r.ops.claim(&[key.clone()]));
    assert_eq!(typed_to(&r, id.clone(), "Gemini", "/new").1, "沒執行 /new：它正在處理上一個操作，請稍後再試");
    let _writing = handoff_wait::HandingGuard::new(&r.ops.handing, &key);
    assert!(typed_to(&r, id.clone(), "Gemini", "/stop").0);
    assert_eq!(*a.calls.lock().unwrap(), ["halt Gemini"]);
    assert!(!r.ops.claim(&[key.clone()]), "別人佔著的不能順手放掉");
    r.ops.release(&[key.clone()]);
    assert!(typed_to(&r, id, "Gemini", "/new").0 && r.ops.claim(&[key]), "自己佔的做完要放");
}

#[test]
fn _1918_背景夥伴和_pi_走這裡_claude_照原本的() {
    let r = rig(Opt::default());
    let _a = with_acp(&r, &["Gemini"]);
    assert!(r.ops.worker_takes_commands(&rig_engine(&r, "acp", "Gemini", None, None)));
    assert!(r.ops.worker_takes_commands(&rig_engine(&r, "pi", "小丙", None, None)));
    assert!(!r.ops.worker_takes_commands(&rig_engine(&r, "claude", "小丁", None, None)));
}
