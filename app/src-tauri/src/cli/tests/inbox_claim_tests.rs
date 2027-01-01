use super::inbox_tests::put;
use super::recv_ledger_tests::{written, ME};
use super::*;
use crate::bridge::tests::ledger_it::world::{events, letter_id, World, PAIR};
use crate::inbox_mode as im;
use crate::ledger_desk::{ledger_claim, ledger_mark};
use crate::ledger_files::Ledger;

fn inbox(f: &Fx, how: &[&str]) -> (i32, String) {
    let args: Vec<&str> = std::iter::once("inbox").chain(how.iter().copied()).collect();
    let (code, out, err) = go(&f.env, &args, "");
    (code, format!("{out}{err}").trim_end().to_string())
}

fn busy(f: &Fx) -> Vec<Value> {
    go(&f.env, &["inbox", "--json"], "").1.lines().map(|l| serde_json::from_str::<Value>(l).unwrap()["processing"].clone()).collect()
}

fn booked(url: &str, letters: u64) -> (Fx, PathBuf) {
    let f = fx(url, None);
    im::ensure_dir(&im::inbox_dir(&f.env.person_home("inbox"))).unwrap();
    let home = f.env.person_home("ledger");
    written(&Ledger::at(&home).writer().unwrap(), 1..=letters);
    (f, home)
}

fn tried(home: &Path, times: i64, last_gives_up: bool) {
    let (ledger, book, now) = (Ledger::at(home), json!({ "room": PAIR }), crate::heartbeat::now_ms() as i64);
    for n in 1..=times {
        let at = now - (times - n + 1) * 7_200_000;
        assert_eq!(ledger_claim(&ledger, &book, ME, "old", at)["claimed"][0], 1);
        if n < times || last_gives_up {
            ledger_mark(&ledger, &book, ME, &json!({ "step": "failed", "by": "old", "seqs": [1], "soon": true }), at + 1);
        }
    }
}

#[test]
fn _9240_認領之後別人領不到_退回去要隔一段時間_都記在帳本() {
    let (f, home) = booked("http://127.0.0.1:1/relay", 2);
    let (one, two) = (letter_id(1), letter_id(2));
    let (code, said) = inbox(&f, &["--fail", &one]);
    assert!(code == 1 && said.contains("沒有人在處理"), "{said}");
    assert_eq!(busy(&f), [json!(false), json!(false)]);
    assert_eq!(inbox(&f, &["--claim", &one]), (0, format!("claimed {one}")));
    assert_eq!(inbox(&f, &["--claim", &one]), (1, format!("別人正在處理：{one}")));
    assert_eq!(busy(&f), [json!(true), json!(false)]);
    let list = inbox(&f, &[]).1;
    assert!(list.contains(&format!("[處理中] [{one}]")) && !list.contains(&format!("[處理中] [{two}]")), "{list}");
    assert_eq!(inbox(&f, &["--fail", &one, "--why", "--看不懂"]), (0, format!("failed {one}")));
    let (code, said) = inbox(&f, &["--claim", &one]);
    assert!(code == 1 && said.contains("還沒到可以再試的時間"), "{said}");
    assert_eq!(inbox(&f, &["--claim", &two]).0, 0);
    assert_eq!(inbox(&f, &["--done", &two]).0, 0);
    for how in ["--claim", "--fail"] {
        assert_eq!(inbox(&f, &[how, &two]), (1, format!("這封已經處理過了：{two}")));
    }
    let steps: Vec<Value> = events(&home, PAIR).iter().map(|e| json!([e[0], e[1]])).collect();
    assert_eq!(steps, [json!(["claimed", 1]), json!(["failed", 1]), json!(["claimed", 2]), json!(["done", 2])]);
    let kept = std::fs::read_dir(home.join("ledger").join("rooms")).unwrap().map(|f| f.unwrap().path()).filter(|p| p.to_string_lossy().ends_with(".ledger.jsonl")).map(|p| std::fs::read_to_string(p).unwrap()).collect::<String>();
    assert!(kept.contains("--看不懂"), "{kept}");
}

#[test]
fn _9240_認領過期別人可以接手_第四次退回就結束_並通知寄件人() {
    let w = World::start();
    let (f, home) = booked(&w.fake.url(), 1);
    let one = letter_id(1);
    tried(&home, 3, false);
    assert_eq!(busy(&f), [json!(false)], "過了十分鐘就不算在處理");
    assert_eq!(inbox(&f, &["--claim", &one]).0, 0);
    assert!(w.bodies("bridge_notice").is_empty());
    assert_eq!(inbox(&f, &["--fail", &one]), (0, format!("failed {one}")));
    assert_eq!(w.bodies("bridge_notice").len(), 1);
    for how in ["--claim", "--fail"] {
        let (code, said) = inbox(&f, &[how, &one]);
        assert!(code == 1 && said.contains("四次都沒做完"), "{how} {said}");
    }
    assert_eq!(w.bodies("bridge_notice").len(), 1);
}

#[test]
fn _9240_第四次領了沒做完就過期_再領要說試了四次() {
    let (f, home) = booked("http://127.0.0.1:1/relay", 1);
    tried(&home, 4, false);
    let (code, said) = inbox(&f, &["--claim", &letter_id(1)]);
    assert!(code == 1 && said.contains("四次都沒做完"), "{said}");
}

#[test]
fn _9240_舊方式存的信_照做就好_說明記不住誰在處理() {
    let f = fx("http://127.0.0.1:1/relay", None);
    let (dir, id) = (im::inbox_dir(&f.rh()), uid(1));
    put(&dir, &id, "第一封", json!({}));
    let files = || std::fs::read_dir(&dir).unwrap().count();
    let before = files();
    for (how, did) in [("--claim", "claimed"), ("--fail", "failed")] {
        let (code, out, err) = go(&f.env, &["inbox", how, &id], "");
        assert_eq!((code, out.trim()), (0, format!("{did} {id}").as_str()));
        assert!(err.contains("記不住誰在處理"), "{err}");
    }
    assert_eq!(files(), before, "退場中的存放不再加新檔");
    assert_eq!(inbox(&f, &["--done", &id]).0, 0);
    assert_eq!(inbox(&f, &["--claim", &id]), (1, format!("這封已經處理過了：{id}")));
}

#[test]
fn _9240_找不到信時_帳本讀不到也要說() {
    let (f, home) = booked("http://127.0.0.1:1/relay", 1);
    assert_eq!(inbox(&f, &["--claim", "nope-nope"]), (1, "找不到這封信：nope-nope".to_string()));
    let state = std::fs::read_dir(home.join("ledger").join("rooms")).unwrap().map(|e| e.unwrap().path()).find(|p| p.to_string_lossy().ends_with(".state.json")).unwrap();
    std::fs::write(state, "壞掉").unwrap();
    let (code, said) = inbox(&f, &["--claim", &letter_id(1)]);
    assert!(code == 1 && said.contains("收信帳本讀不到"), "{said}");
}

#[test]
fn _9240_一次只做一件_少了內容要說() {
    let f = fx("http://127.0.0.1:1/relay", None);
    for how in [&["--claim", "a", "--done", "b"][..], &["--claim", "a", "--fail", "b"], &["--why", "x"], &["--claim", "a", "--why", "x"]] {
        let (code, said) = inbox(&f, how);
        assert!(code == 1 && said.contains("一次用一個"), "{how:?} {said}");
    }
    for how in [&["--claim"][..], &["--fail", "--why", "x"], &["--fail", "a", "--why"]] {
        let (code, said) = inbox(&f, how);
        assert!(code == 1 && said.contains("後面少了內容"), "{how:?} {said}");
    }
    assert!(inbox(&f, &["--help"]).1.contains("--claim"));
}
