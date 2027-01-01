use super::codex_manage_1917::{opened, Case, T};
use super::*;
use crate::launch::codex_open::slash::Order;

fn job(c: &Case, command: &str, args: &str) -> CommandJob {
    CommandJob { mail_id: "m-1".into(), partner: c.who.clone(), window: "小寇".into(), command: command.into(), args: args.into(), from_node: "T".into(), from_agent: "u:3cda66252c34".into(), sender: "擁有者".into(), reply_from: "T-收發室".into(), seat: None }
}

#[test]
fn _1917_codex_斜線_壓縮和檢查交給它的視窗_做完就讓別的動作接著來() {
    let c = opened();
    assert_eq!(c.ops.codex_command_target(&c.who).as_deref(), Some(T));
    assert_eq!(c.ops.codex_command(&job(&c, "compact", ""), T), (true, "做完了".into()));
    assert_eq!(c.ops.codex_command(&job(&c, "review", "看登入"), T), (true, "做完了".into()));
    let did = c.desk.ordered.lock().unwrap().clone();
    assert_eq!(did.iter().map(|(_, o)| o.clone()).collect::<Vec<_>>(), [Order::Compact, Order::Review("看登入".into())]);
    assert!(did.iter().all(|(pid, _)| pid.is_some()), "要打到它自己的視窗");
    assert!(c.ops.claim(&[c.who.to_string()]), "沒有留著占用");
}

#[test]
fn _1917_codex_斜線_不支援的先擋下_講可以用哪些_什麼都不送() {
    let c = opened();
    for other in ["clear", "model", "quit", "goal"] {
        let (good, text) = c.ops.codex_command(&job(&c, other, "x"), T);
        assert!(!good && text.contains(&format!("「/{other}」在這裡不能用")) && text.contains("/compact"), "{text}");
    }
    assert!(c.desk.ordered.lock().unwrap().is_empty() && c.desk.said.lock().unwrap().is_empty());
}

#[test]
fn _1917_codex_斜線_狀態和改名_走跟按鈕同一條路() {
    let c = opened();
    c.set_look("busy");
    let (good, text) = c.ops.codex_command(&job(&c, "status", ""), T);
    assert!(good && text.contains("正在做事") && text.contains("gpt-6-sol（思考強度 high）") && text.contains("資料夾："), "{text}");
    assert!(c.ops.codex_command(&job(&c, "rename", ""), T).1.contains("/rename 小明"));
    assert!(!c.ops.codex_command(&job(&c, "rename", "小寇"), T).0, "和現在一樣");
    assert!(c.ops.codex_command(&job(&c, "rename", "新寇"), T).0);
    assert_eq!(*c.desk.renamed.lock().unwrap(), [(T.to_string(), "新寇".to_string())]);
}

#[test]
fn _1917_codex_斜線_失敗講原因_視窗關了就不送() {
    let c = opened();
    *c.desk.fails.lock().unwrap() = Some("打字框有字".into());
    assert_eq!(c.ops.codex_command(&job(&c, "compact", ""), T), (false, "沒執行 /compact：打字框有字".into()));
    c.desk.open.lock().unwrap().clear();
    assert_eq!(c.ops.codex_command_target(&c.who), None);
    assert!(c.ops.codex_command(&job(&c, "compact", ""), T).1.contains("可能已經關了"));
    assert_eq!(c.desk.ordered.lock().unwrap().len(), 1);
}

#[test]
fn _1917_codex_斜線_收發室自己的視窗不收指令() {
    let mut c = opened();
    c.who = rig_engine(&c.r, "codex", "T-收發室", Some(T), None);
    c.ops.set_directory(c.r.ops.directory.lock().unwrap().clone().unwrap());
    assert_eq!(c.ops.codex_command_target(&c.who), None);
}

#[test]
fn _1917_codex_斜線_同一位正在做別的_等不到就講明_不送() {
    let c = opened();
    assert!(c.ops.claim(&[c.who.to_string()]));
    let (good, text) = c.ops.codex_command(&job(&c, "compact", ""), T);
    assert!(!good && text.contains("視窗還在忙"), "{text}");
    assert!(c.desk.ordered.lock().unwrap().is_empty());
}
