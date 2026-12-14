//! #2479 S2：換模型的查詢與執行都只看入口照夥伴代號認出的那一扇視窗（程序編號），不拿名字猜。
//! 同名的兩扇視窗各管各的；入口沒認到這一位就是「找不到」，說明用白話。
//! 還原驗證：`resolve` 改回用名字挑工作階段 → 「同名兩扇視窗只認被指定那一扇」變紅。
use super::*;

/// #2479：同名的兩扇視窗，查詢只看入口認出的那一扇，不會挑到同名的另一扇、也不會因為同名回「不確定」
#[test]
fn 查詢_同名兩扇視窗只認被指定那一扇() {
    let (e, f) = env("idle");
    write_session(&e.dir, 232, "sid-232", "擁有者", "idle", e.work.to_str().unwrap());
    f.cmd.borrow_mut().insert(232, "claude.exe --model haiku".into());
    f.alive.borrow_mut().insert(232);
    let first = query_with(&f, &e.dir, &query_req(Some(220)));
    let second = query_with(&f, &e.dir, &query_req(Some(232)));
    assert_eq!((first.pid, first.model.as_deref()), (Some(220), Some("opus")));
    assert_eq!((second.pid, second.model.as_deref()), (Some(232), Some("haiku")));
}

#[test]
fn 查詢_找不到_讀不到命令列_不是claude() {
    let (e, f) = env("idle");
    assert!(!query_with(&f, &e.dir, &query_req(Some(999))).can_switch, "入口認出的程序沒有工作階段記錄");
    let none = query_with(&f, &e.dir, &query_req(None));
    assert!(none.ok && !none.can_switch, "入口沒認到這一位＝找不到，不退回拿名字猜");
    assert_eq!(none.reason.as_deref(), Some("找不到這個夥伴的 Claude 視窗"));
    f.cmd.borrow_mut().remove(&220);
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(!q.can_switch && q.reason.unwrap().contains("啟動參數"));
    f.cmd.borrow_mut().insert(220, "notepad.exe".into());
    let q = query_with(&f, &e.dir, &query_req(Some(220)));
    assert!(!q.can_switch && q.reason.unwrap().contains("不是 Claude"));
}

#[test]
fn 切換_編號或名字或pid對不上_拒絕() {
    let (e, f) = env("idle");
    let mut r = run_req();
    r.session_id = "別的編號".into();
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    let mut r = run_req();
    r.pid = 999;
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    let mut r = run_req();
    r.window = Some(Ok(231)); // 入口認出的是另一位夥伴的程序（前端帶的 220 不是這位現在的視窗）
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    let mut r = run_req();
    r.window = None; // 入口沒認到這一位
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    let mut r = run_req();
    r.model = "opus; rm -rf".into();
    assert_eq!(run_with(&f, &e.dir, &r, &|_| panic!(), &quick())["stage"], "check");
    assert!(f.terminated.borrow().is_empty());
}
