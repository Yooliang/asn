use super::{disable_task, task_absent, task_name};
use crate::nowin::NoWindow;
use std::process::{Command, Output};

fn schtasks(args: &[&str]) -> Output {
    Command::new("schtasks").no_window().args(args).output().expect("schtasks 跑不起來")
}

fn exists(task: &str) -> bool {
    schtasks(&["/Query", "/TN", task]).status.success()
}

fn disabled(task: &str) -> bool {
    let out = schtasks(&["/Query", "/TN", task, "/XML"]);
    assert!(out.status.success(), "讀不到臨時排程 {task} 的內容");
    let xml: Vec<u8> = out.stdout.into_iter().filter(|b| *b != 0).collect();
    String::from_utf8_lossy(&xml).contains("<Enabled>false</Enabled>")
}

struct TempTask(String);

impl TempTask {
    fn create(node: &str) -> TempTask {
        let task = TempTask(task_name(&format!("test-6878-{node}-{}", std::process::id())));
        let out = schtasks(&["/Create", "/TN", &task.0, "/SC", "ONCE", "/ST", "00:00", "/TR", "cmd /c exit 0", "/F"]);
        assert!(out.status.success(), "建不了臨時排程 {}：{}", task.0, String::from_utf8_lossy(&out.stderr));
        task
    }

    fn delete(&self) -> bool {
        schtasks(&["/Delete", "/TN", &self.0, "/F"]).status.success()
    }
}

impl Drop for TempTask {
    fn drop(&mut self) {
        if exists(&self.0) && !self.delete() {
            eprintln!("臨時排程 {} 沒刪掉", self.0);
        }
    }
}

fn disable_then_delete(task: &TempTask) {
    assert!(exists(&task.0), "剛建好的排程要查得到");
    assert!(!disabled(&task.0), "剛建好的排程是啟用的");
    assert_eq!(disable_task(&task.0), Ok(()));
    assert!(disabled(&task.0), "停用回成功，排程就要真的停用");
    assert!(task.delete(), "刪不掉臨時排程");
    assert!(!exists(&task.0), "刪掉之後要查不到");
    assert!(task_absent(&task.0), "刪掉之後要判定不存在");
    assert_eq!(disable_task(&task.0), Ok(()), "本來就不存在的排程，停用算完成");
}

#[test]
#[ignore]
fn 真的排程_查得到_停用成功_刪掉後判定不存在() {
    let task = TempTask::create("H");
    assert!(!task_absent(&task.0), "排程還在，不能判定不存在");
    disable_then_delete(&task);
}

#[test]
#[ignore]
fn 真的排程_中文名稱_停用成功_刪掉後判定不存在() {
    disable_then_delete(&TempTask::create("測試機"));
}

#[test]
#[ignore]
fn 臨時排程_中途失敗也會清掉() {
    let mut name = String::new();
    let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let task = TempTask::create("cleanup");
        name = task.0.clone();
        panic!("故意失敗");
    }));
    assert!(failed.is_err());
    assert!(!exists(&name), "測試失敗也不能留下臨時排程");
}
