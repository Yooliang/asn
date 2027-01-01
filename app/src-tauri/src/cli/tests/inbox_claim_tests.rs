use super::inbox_tests::put;
use super::recv_ledger_tests::{written, ME};
use super::*;
use crate::bridge::tests::ledger_it::world::{events, letter_id, PAIR};
use crate::inbox_mode as im;
use crate::ledger_files::Ledger;

fn inbox(f: &Fx, how: &[&str]) -> (i32, String) {
    let args: Vec<&str> = std::iter::once("inbox").chain(how.iter().copied()).collect();
    let (code, out, _) = go(&f.env, &args, "");
    (code, out.trim_end().to_string())
}

fn busy(f: &Fx) -> Vec<Value> {
    inbox(f, &["--json"]).1.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["processing"].clone()).collect()
}

fn with_files(n: u32) -> (Fx, PathBuf) {
    let f = fx("http://127.0.0.1:1/relay", None);
    let dir = im::inbox_dir(&f.rh());
    (1..=n).for_each(|i| put(&dir, &uid(i), &format!("第{i}封"), json!({})));
    (f, dir)
}

fn claim_files(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir.join("processing")).unwrap().map(|e| e.unwrap().path()).collect()
}

#[test]
fn _9240_認領之後別人領不到_退回去就領得到_做完就收掉() {
    let (f, dir) = with_files(2);
    let id = uid(1);
    assert_eq!(busy(&f), [json!(false), json!(false)]);
    assert_eq!(inbox(&f, &["--claim", &id[..8]]).0, 1, "前綴對到兩封不給領");
    assert_eq!(inbox(&f, &["--claim", &id]), (0, format!("claimed {id}")));
    assert_eq!(inbox(&f, &["--claim", &id]), (1, format!("別人正在處理：{id}")));
    assert_eq!(busy(&f), [json!(true), json!(false)]);
    let list = inbox(&f, &[]).1;
    assert!(list.contains(&format!("[處理中] [{id}]")) && !list.contains(&format!("[處理中] [{}]", uid(2))), "{list}");
    assert_eq!(inbox(&f, &["--fail", &id, "--why", "看不懂"]), (0, format!("returned {id}")));
    let (code, said) = inbox(&f, &["--fail", &id]);
    assert!(code == 1 && said.contains("沒有人在處理"), "{said}");
    assert_eq!(inbox(&f, &["--claim", &id]).0, 0);
    assert_eq!(inbox(&f, &["--done", &id]).0, 0);
    assert!(claim_files(&dir).is_empty());
    for how in ["--claim", "--fail"] {
        assert_eq!(inbox(&f, &[how, &id]), (1, format!("這封已經處理過了：{id}")));
    }
    assert!(inbox(&f, &["--claim", "nope"]).1.contains("找不到"));
}

#[test]
fn _9240_認領超過十分鐘_別人可以接手_舊的記號會清掉() {
    let (f, dir) = with_files(2);
    [uid(1), uid(2)].iter().for_each(|id| assert_eq!(inbox(&f, &["--claim", id]).0, 0));
    let age = |mins: u64| {
        for p in claim_files(&dir) {
            std::fs::File::options().write(true).open(p).unwrap().set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(mins * 60)).unwrap();
        }
    };
    age(9);
    assert_eq!(inbox(&f, &["--claim", &uid(1)]).0, 1);
    age(11);
    assert_eq!(busy(&f), [json!(false), json!(false)]);
    assert_eq!(inbox(&f, &["--claim", &uid(1)]).0, 0);
    assert_eq!(claim_files(&dir).len(), 1);
}

#[test]
fn _9240_很多個同時搶同一封_只有一個領到() {
    let (_f, dir) = with_files(1);
    let won = std::thread::scope(|s| {
        let tries: Vec<_> = (0..16).map(|_| s.spawn(|| im::claims::claim(&dir, "同一封").unwrap())).collect();
        tries.into_iter().map(|t| t.join().unwrap()).filter(|got| *got).count()
    });
    assert_eq!(won, 1);
}

#[test]
fn _9240_帳本裡的信_認領和退信記在帳本_帶原因() {
    let f = fx("http://127.0.0.1:1/relay", None);
    im::ensure_dir(&im::inbox_dir(&f.env.person_home("inbox"))).unwrap();
    let home = f.env.person_home("ledger");
    let writer = Ledger::at(&home).writer().unwrap();
    written(&writer, 1..=2);
    let (one, two) = (letter_id(1), letter_id(2));
    assert_eq!(inbox(&f, &["--fail", &one]).0, 1, "沒認領的不用退");
    assert_eq!(inbox(&f, &["--claim", &one]), (0, format!("claimed {one}")));
    assert_eq!(inbox(&f, &["--claim", &one]), (1, format!("別人正在處理：{one}")));
    assert_eq!(busy(&f), [json!(true), json!(false)]);
    assert_eq!(inbox(&f, &["--fail", &one, "--why", "看不懂"]), (0, format!("returned {one}")));
    let (code, said) = inbox(&f, &["--claim", &one]);
    assert!(code == 1 && said.contains("還沒到可以再試的時間"), "{said}");
    assert_eq!(inbox(&f, &["--claim", &two]).0, 0);
    assert_eq!(inbox(&f, &["--done", &two]).0, 0);
    assert_eq!(inbox(&f, &["--claim", &two]), (1, format!("這封已經處理過了：{two}")));
    let steps: Vec<Value> = events(&home, PAIR).iter().map(|e| json!([e[0], e[1]])).collect();
    assert_eq!(steps, [json!(["claimed", 1]), json!(["failed", 1]), json!(["claimed", 2]), json!(["done", 2])]);
    let kept = std::fs::read_dir(home.join("ledger").join("rooms")).unwrap().map(|f| f.unwrap().path()).filter(|p| p.to_string_lossy().ends_with(".ledger.jsonl")).map(|p| std::fs::read_to_string(p).unwrap()).collect::<String>();
    assert!(kept.contains("看不懂") && kept.contains(ME), "{kept}");
}

#[test]
fn _9240_一次只做一件_少了內容要說() {
    let (f, _) = with_files(1);
    for how in [&["--claim", "a", "--done", "b"][..], &["--claim", "a", "--fail", "b"], &["--why", "x"], &["--claim", "a", "--why", "x"]] {
        let (code, _, err) = go(&f.env, &[&["inbox"], how].concat(), "");
        assert!(code == 1 && err.contains("一次用一個"), "{how:?} {err}");
    }
    for how in [&["--claim"][..], &["--fail", "--why", "x"]] {
        let (code, _, err) = go(&f.env, &[&["inbox"], how].concat(), "");
        assert!(code == 1 && err.contains("後面少了內容"), "{how:?} {err}");
    }
    assert!(inbox(&f, &["--help"]).1.contains("--claim"));
}
