use super::*;
use crate::bridge::engines::codex::mail_hold;

#[tokio::test]
async fn _1917_codex_換班中進來的信先留著_換好後送到新的那段對話_不送進舊的() {
    let d = tempfile::tempdir().unwrap();
    let (old, new) = ("00000000-0000-7000-8000-00000000aa01", "00000000-0000-7000-8000-00000000aa02");
    let seats = vec![json!({"id": old, "name": "換班的", "updatedAt": 3000})];
    let cx = codex_fx(d.path(), seats, &[old], true, false, &[("FAKE_CODEX_REPLY", "接手的回")]);
    let mut h = codex_eh(&cx, &[]).await;
    mail_hold::set(old, true);
    h.put_pull(to_agent(1, "換班的", "等一下再看")).await;
    tokio::time::sleep(std::time::Duration::from_millis(700)).await;
    assert!(cx.queues().is_empty() && h.fr.acked().is_empty(), "換班中不送、也不算收下");

    let home = d.path().join("codex-home");
    let locks = home.join("thread-writer-locks");
    std::fs::remove_file(locks.join(format!("{old}.lock"))).unwrap();
    std::fs::write(locks.join(format!("{new}.lock")), "").unwrap();
    let row = json!({"id": new, "thread_name": "換班的", "updated_at": "x"}).to_string() + "\n";
    let index = home.join("session_index.jsonl");
    std::fs::write(&index, std::fs::read_to_string(&index).unwrap() + &row).unwrap();
    let path = d.path().join(format!("rollout-{old}.jsonl")).display().to_string();
    cx.set_state(|s| s["threads"].as_array_mut().unwrap().push(json!({"id": new, "name": "換班的", "cwd": "C:\\proj\\demo", "path": path, "updatedAt": 4000, "turns": []})));
    mail_hold::set(old, false);
    h.wait("新的那段回覆", |h| !h.fr.sent().is_empty()).await;
    let q = cx.queues();
    assert_eq!((q.len(), q[0]["argv"][2].as_str()), (1, Some(new)));
    assert_eq!(h.fr.acked(), vec![uid(1)]);
}
