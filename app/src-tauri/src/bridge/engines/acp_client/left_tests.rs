use super::Left;
use crate::bridge::engines::acp_aside::Aside;
use serde_json::json;
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

#[test]
fn _8936_兩邊同時算還有哪些_後算的不會被先算的蓋掉() {
    let told: Arc<Mutex<Vec<Aside>>> = Default::default();
    let (entered, first_in) = mpsc::channel();
    let (entered, told2) = (Mutex::new(entered), told.clone());
    let one = Aside::Left(vec!["甲".into()]);
    let slow = one.clone();
    let left = Left {
        chunks: Default::default(),
        said: Default::default(),
        tell: Arc::new(move |a| {
            if a == slow {
                entered.lock().unwrap().send(()).unwrap();
                std::thread::sleep(Duration::from_millis(500));
            }
            told2.lock().unwrap().push(a);
        }),
    };
    let start = |task: &str| {
        left.chunks.lock().unwrap().entry("s".into()).or_default().note("x.ai/task_backgrounded", &json!({ "update": { "sessionUpdate": "task_backgrounded", "task_id": task } }));
    };
    start("甲");
    let other = left.clone();
    let first = std::thread::spawn(move || other.check());
    first_in.recv_timeout(Duration::from_secs(10)).unwrap();
    start("乙");
    left.check();
    first.join().unwrap();
    assert_eq!(*told.lock().unwrap(), [one, Aside::Left(vec!["甲".into(), "乙".into()])]);
}
