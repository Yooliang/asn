use super::*;
use std::cell::Cell;
use std::collections::BTreeMap;
use std::io;

struct Computer(tempfile::TempDir);

impl Computer {
    fn with(files: &[(&str, &str)]) -> Computer {
        let c = Computer(tempfile::tempdir().unwrap());
        files.iter().for_each(|(f, text)| c.write(f, text));
        c
    }
    fn home(&self) -> &Path {
        self.0.path()
    }
    fn write(&self, rel: &str, text: &str) {
        let p = self.home().join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }
    fn person(&self, node: &str) -> Person {
        Person::of(self.home(), node)
    }
    fn at(&self, node: &str, item: &str) -> String {
        self.person(node).place(item).strip_prefix(self.home()).unwrap().to_string_lossy().replace('\\', "/")
    }
    fn files(&self, under: &str) -> BTreeMap<String, String> {
        let (mut out, root) = (BTreeMap::new(), self.home().join(under));
        let mut dirs = vec![root.clone()];
        while let Some(d) = dirs.pop() {
            for e in fs::read_dir(&d).into_iter().flatten().flatten() {
                if e.path().is_dir() {
                    dirs.push(e.path());
                } else {
                    out.insert(e.path().strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/"), fs::read_to_string(e.path()).unwrap());
                }
            }
        }
        out
    }
    fn mails(&self, under: &str) -> BTreeMap<String, String> {
        self.files(under).into_iter().filter(|(f, _)| !passing(f) && f != MARKER).collect()
    }
}

const NOW: u64 = 1_800_000_000_000;
fn before() -> [(&'static str, &'static str); 9] {
    [
        ("node", "w01"),
        ("ledger/rooms/dm-1.jsonl", "{\"seq\":1}\n"),
        ("ledger/rooms/dm-1.state.json", "{\"end\":1}"),
        ("ledger/accounts.json", "{}"),
        ("handoff/p_1.md", "# 夥伴"),
        ("handoff/archive/p_1-20261201.md", "舊的"),
        ("inbox/inbox.jsonl", "{\"id\":\"a\"}\n"),
        ("inbox/done.jsonl", ""),
        ("machine-w02/bridge.log", "別人的"),
    ]
}

fn free() -> Option<String> {
    None
}

fn someone_else() -> std::process::Child {
    use crate::nowin::NoWindow;
    let (cmd, args): (&str, &[&str]) = if cfg!(windows) { ("cmd", &["/C", "ping -n 300 127.0.0.1 >nul"]) } else { ("sleep", &["300"]) };
    std::process::Command::new(cmd).args(args).no_window().spawn().unwrap()
}

#[test]
fn 更新上來_三樣都搬進個人資料夾_舊的一個字都沒動() {
    let c = Computer::with(&before());
    let was: Vec<_> = MOVED.iter().map(|item| c.files(item)).collect();
    assert_eq!(["ledger", "handoff", "inbox"].map(|i| c.at("w01", i)), ["ledger", "handoff", "inbox"], "還沒搬先照用舊的");
    let said = c.person("w01").move_in(NOW);
    assert_eq!(said.len(), 3, "{said:?}");
    for (item, old) in MOVED.iter().zip(was) {
        assert_eq!(c.mails(item), old, "舊位置的 {item}");
        assert_eq!(c.mails(&format!("machine-w01/{item}")), old, "新位置的 {item}");
        assert_eq!(c.at("w01", item), format!("machine-w01/{item}"));
        assert_eq!(c.person("w01").home_of(item), c.home().join("machine-w01"));
    }
    assert_eq!(c.files("machine-w02"), BTreeMap::from([("bridge.log".into(), "別人的".into())]), "別的資料夾原地不動");
    assert_eq!(c.person("w01").move_in(NOW), Vec::<String>::new(), "搬好之後不再說");
}

#[test]
fn 檔案的時間跟著過去_清舊檔的程式才不會重新起算() {
    let c = Computer::with(&before());
    let long_ago = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
    fs::File::options().write(true).open(c.home().join("handoff/p_1.md")).unwrap().set_modified(long_ago).unwrap();
    c.person("w01").move_in(NOW);
    assert_eq!(fs::metadata(c.home().join("machine-w01/handoff/p_1.md")).unwrap().modified().unwrap(), long_ago);
}

#[cfg(unix)]
#[test]
fn 搬過去的檔案和資料夾照樣只有本人讀得到() {
    use std::os::unix::fs::PermissionsExt;
    let c = Computer::with(&before());
    let mail = "handoff/p_1.md";
    private_fs::write_private(&c.home().join(mail), b"x").unwrap();
    c.person("w01").move_in(NOW);
    let mode = |f: &str| fs::metadata(c.home().join("machine-w01").join(f)).unwrap().permissions().mode() & 0o77;
    assert_eq!([mode(mail), mode("ledger"), mode("ledger/rooms"), mode("handoff/archive")], [0; 4]);
}

#[test]
fn 磁碟滿了_那一樣照用舊的_別樣照搬_下次開啟再搬一次就好() {
    let c = Computer::with(&before());
    let full = |a: &Path, b: &Path| if a.ends_with("dm-1.state.json") { Err(io::Error::new(io::ErrorKind::StorageFull, "磁碟滿了")) } else { copy_synced(a, b) };
    let said = c.person("w01").move_with(&free, &full, NOW);
    assert!(said[0].starts_with("ledger failed") && said[0].contains("磁碟滿了"), "{said:?}");
    assert_eq!(["ledger", "handoff", "inbox"].map(|i| c.at("w01", i)), ["ledger", "machine-w01/handoff", "machine-w01/inbox"]);
    assert!(!c.home().join("machine-w01/ledger.migrating").exists(), "做到一半的要清掉");
    c.write("ledger/rooms/dm-1.jsonl", "{\"seq\":1}\n{\"seq\":2}\n");
    assert_eq!(c.person("w01").move_in(NOW).len(), 1);
    assert_eq!(c.files("machine-w01/ledger")["rooms/dm-1.jsonl"], "{\"seq\":1}\n{\"seq\":2}\n", "中間新收的信也在");
}

#[cfg(unix)]
#[test]
fn 捷徑不跟著搬_記錄寫出是哪一個() {
    let c = Computer::with(&before());
    c.write("別處/筆記.md", "x");
    std::os::unix::fs::symlink(c.home().join("別處/筆記.md"), c.home().join("handoff/筆記.md")).unwrap();
    std::os::unix::fs::symlink(c.home().join("別處"), c.home().join("handoff/archive/別處")).unwrap();
    let said = c.person("w01").move_in(NOW);
    assert!(said[1].starts_with("handoff copied") && said[1].ends_with("links are not copied: archive/別處, 筆記.md"), "{said:?}");
    assert!(!said[0].contains("links") && !said[2].contains("links"), "{said:?}");
    assert_eq!(c.mails("machine-w01/handoff").len(), 2);
}

#[test]
fn 斷電留下做到一半的暫存_這次照用舊的_下次開啟清掉重搬() {
    let c = Computer::with(&before());
    c.write("machine-w01/ledger.migrating/rooms/dm-1.jsonl", "{\"se");
    c.write("machine-w01/ledger.migrating/rooms/多的.jsonl", "x");
    assert_eq!(c.at("w01", "ledger"), "ledger");
    c.person("w01").move_in(NOW);
    assert_eq!(c.mails("machine-w01/ledger"), c.mails("ledger"));
    assert!(!c.home().join("machine-w01/ledger.migrating").exists());
}

#[test]
fn 搬的時候又有新的信寫進來_就算沒搬成() {
    let c = Computer::with(&before());
    let once = Cell::new(false);
    let written = |a: &Path, b: &Path| {
        let n = copy_synced(a, b)?;
        if a.ends_with("inbox.jsonl") && !once.replace(true) {
            c.write("inbox/inbox.jsonl", "{\"id\":\"a\"}\n{\"id\":\"b\"}\n");
        }
        Ok(n)
    };
    let said = c.person("w01").move_with(&free, &written, NOW);
    assert!(said[2].starts_with("inbox failed") && said[2].contains("changed while"), "{said:?}");
    assert_eq!(c.at("w01", "inbox"), "inbox");
}

#[test]
fn 舊版還在跑就不搬() {
    let c = Computer::with(&before());
    let said = c.person("w01").move_with(&|| Some("pid 7".into()), &copy_synced, NOW);
    assert!(said.len() == 3 && said.iter().all(|l| l.contains("until the next start: pid 7")), "{said:?}");
    assert_eq!(["ledger", "handoff", "inbox"].map(|i| c.at("w01", i)), ["ledger", "handoff", "inbox"]);
}

#[test]
fn 看得出別的程式還在收信_有視窗在自己收信也算() {
    let c = Computer::with(&before());
    let w = c.person("w01");
    let mut other = someone_else();
    assert_eq!(w.in_use(NOW), None);
    heartbeat::write_heartbeat(&w.work(), "甲", other.id(), NOW).unwrap();
    assert!(w.in_use(NOW).is_some_and(|why| why.contains("its own mail")), "自己收信的視窗");
    heartbeat::write_heartbeat(&w.work(), "甲", other.id(), NOW - 10 * heartbeat::stale_ms()).unwrap();
    assert_eq!(w.in_use(NOW), None, "很久沒動靜的不算");
    fs::write(w.work().join("bridge.pid"), other.id().to_string()).unwrap();
    assert!(w.in_use(NOW).is_some_and(|why| why.contains("another ASN")), "收發室");
    other.kill().unwrap();
    other.wait().unwrap();
    assert_eq!(w.in_use(NOW), None);
}

#[test]
fn 舊帳本正被寫_帳本這次不搬_別樣照搬() {
    let c = Computer::with(&before());
    let held = file_lock::exclusive(&c.home().join("ledger/node.writer.lock")).unwrap();
    let said = c.person("w01").move_in(NOW);
    assert!(said[0].contains("another program is writing it"), "{said:?}");
    assert_eq!(["ledger", "handoff"].map(|i| c.at("w01", i)), ["ledger", "machine-w01/handoff"]);
    drop(held);
    c.person("w01").move_in(NOW);
    assert_eq!(c.at("w01", "ledger"), "machine-w01/ledger");
}

#[test]
fn 裝回舊版收到的信_再升級時接回來_搬家後才收到的和標好的都不掉() {
    let c = Computer::with(&before());
    c.person("w01").move_in(NOW);
    c.write("machine-w01/inbox/inbox.jsonl", "{\"id\":\"a\"}\n{\"id\":\"新版收的\"}\n");
    c.write("machine-w01/inbox/done.jsonl", "{\"id\":\"a\"}\n");
    c.write("inbox/inbox.jsonl", "{\"id\":\"a\"}\n{\"id\":\"舊版收的\"}\n{\"id\":\"寫到一");
    c.write("inbox/done.jsonl", "{\"id\":\"舊版收的\"}\n");
    let ids = |file: &str| crate::inbox_mode::read_jsonl(&c.home().join("machine-w01/inbox").join(file)).iter().map(|m| m["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    c.person("w01").move_with(&|| Some("舊版還在跑".into()), &copy_synced, NOW);
    assert_eq!(ids("inbox.jsonl"), ["a", "新版收的"], "舊版還在跑就先不動");
    let said = c.person("w01").move_in(NOW);
    assert!(said.iter().any(|l| l.starts_with("inbox: 2 lines")), "{said:?}");
    assert_eq!((ids("inbox.jsonl"), ids("done.jsonl")), (vec!["a".to_string(), "新版收的".into(), "舊版收的".into()], vec!["a".to_string(), "舊版收的".into()]));
    assert!(!c.person("w01").move_in(NOW).iter().any(|l| l.starts_with("inbox")), "補過的不再補");
    assert_eq!(c.person("w02").move_in(NOW), Vec::<String>::new());
    assert!(!c.home().join("machine-w02/inbox").exists(), "別人的不會補給第二個人");
}

#[test]
fn 兩個程式同時打開_後到的等先到的搬完才找位置() {
    let c = Computer::with(&before());
    let (w, home) = (c.person("w01").work(), c.home().to_path_buf());
    private_fs::create_dir_all(&w).unwrap();
    let first = file_lock::exclusive(&w.join("person-move.lock")).unwrap();
    let (tell, told) = std::sync::mpsc::channel();
    let second = std::thread::spawn(move || {
        let p = Person::of(&home, "w01");
        p.move_in(NOW);
        tell.send(p.place("inbox")).unwrap();
    });
    assert!(told.recv_timeout(std::time::Duration::from_millis(300)).is_err(), "先到的還沒搬完");
    drop(first);
    assert_eq!(told.recv_timeout(std::time::Duration::from_secs(60)).unwrap(), w.join("inbox"));
    second.join().unwrap();
}

#[test]
fn 換另一個人登入_讀不到前一個人留在舊位置的東西() {
    let c = Computer::with(&before());
    c.write("agents.json", "{}");
    c.write("launcher.json", "{}");
    c.person("w01").move_with(&|| Some("忙".into()), &copy_synced, NOW);
    let all = ["ledger", "handoff", "inbox", "agents.json", "launcher.json"];
    assert_eq!(all.map(|i| c.at("w01", i)), all, "第一個人沒搬成也照用舊的");
    assert_eq!(all.map(|i| c.at("w02", i)), all.map(|i| format!("machine-w02/{i}")));
    assert_eq!(c.person("w02").move_in(NOW), Vec::<String>::new());
    assert_eq!(c.files("machine-w02").len(), 1, "第二個人的資料夾沒有多出東西");
    c.person("w01").move_in(NOW);
    assert_eq!(c.mails("machine-w01/ledger"), c.mails("ledger"), "第一個人再登入時照樣搬給他");
}

#[test]
fn _9046_同一個人換了節點編號_往來記錄和收件匣搬過來_帳本不搬_手寫設定照用() {
    let c = Computer::with(&before());
    c.write("agents.json", "{}");
    c.write("launcher.json", "{}");
    c.person("w01").move_in(NOW);
    c.write("machine-w01/launcher.json", "他自己的");
    c.write("node", "w09");
    let all = ["ledger", "handoff", "inbox", "agents.json", "launcher.json", "pi-first"];
    assert_eq!(all.map(|i| c.at("w09", i)), all.map(|i| format!("machine-w09/{i}")), "還不知道是同一個人");
    people::note(c.home(), Some("甲"), "w01").unwrap();
    people::note(c.home(), Some("乙"), "w02").unwrap();
    people::note(c.home(), Some("甲"), "w09").unwrap();
    let own = "machine-w09";
    assert_eq!(all.map(|i| c.at("w09", i)), [format!("{own}/ledger"), "machine-w01/handoff".into(), "machine-w01/inbox".into(), "agents.json".into(), "machine-w01/launcher.json".into(), format!("{own}/pi-first")]);
    assert_eq!(all.map(|i| c.at("w02", i)), all.map(|i| format!("machine-w02/{i}")), "別人的還是看不到");

    let mut other = someone_else();
    heartbeat::write_heartbeat(&c.home().join("machine-w01"), "甲", other.id(), NOW).unwrap();
    let held = c.person("w09").move_in(NOW);
    assert!(held.len() == 2 && held.iter().all(|line| line.contains("not moved")), "舊編號的視窗還在自己收信：{held:?}");
    assert_eq!(c.at("w09", "inbox"), "machine-w01/inbox");
    other.kill().unwrap();
    other.wait().unwrap();
    assert_eq!(c.person("w09").move_in(NOW).len(), 2);
    for item in [HANDOFF, INBOX] {
        assert_eq!((c.at("w09", item), c.mails(&format!("{own}/{item}"))), (format!("{own}/{item}"), c.mails(item)));
    }
    assert!(!c.home().join(own).join(LEDGER).exists());
    assert_eq!(["agents.json", "launcher.json"].map(|i| c.at("w09", i)), ["agents.json", "machine-w01/launcher.json"], "手寫的不搬，還是讀舊的那份");
    std::thread::sleep(std::time::Duration::from_millis(20));
    c.write("machine-w09/handoff/p_2.md", "換編號以後寫的");
    c.write("machine-w01/inbox/inbox.jsonl", "{\"id\":\"a\"}\n{\"id\":\"b\"}\n");
    assert_eq!(c.person("w09").move_in(NOW).len(), 1, "自己現在這份不算舊的");
    assert!(c.mails(&format!("{own}/inbox"))["inbox.jsonl"].contains("\"b\""), "舊編號那邊後來又收到的接過來");
}

#[test]
fn _9046_換過兩次編號_用最近那個編號的_每個舊編號後來收到的信都接過來() {
    let c = Computer::with(&[("node", "w09")]);
    for (node, id) in [("w01", "a"), ("w05", "b"), ("w09", "")] {
        people::note(c.home(), Some("甲"), node).unwrap();
        if !id.is_empty() {
            c.write(&format!("machine-{node}/inbox/inbox.jsonl"), &format!("{{\"id\":\"{id}\"}}\n"));
            c.write(&format!("machine-{node}/launcher.json"), node);
        }
    }
    assert_eq!(["inbox", "launcher.json"].map(|i| c.at("w09", i)), ["machine-w05/inbox", "machine-w05/launcher.json"]);
    c.person("w09").move_in(NOW);
    assert_eq!(c.mails("machine-w09/inbox"), c.mails("machine-w05/inbox"));
    c.person("w09").move_in(NOW);
    let mails = &c.mails("machine-w09/inbox")["inbox.jsonl"];
    assert!(mails.contains("\"a\"") && mails.contains("\"b\""), "{mails}");
    assert_eq!(c.person("w09").move_in(NOW), Vec::<String>::new(), "接過了就不再接");
}

#[test]
fn _9046_舊位置還沒搬成就換了節點編號_一樣找得到() {
    let c = Computer::with(&before());
    c.write("agents.json", "{}");
    c.person("w01").move_with(&|| Some("忙".into()), &copy_synced, NOW);
    for node in ["w01", "w09"] {
        people::note(c.home(), Some("甲"), node).unwrap();
    }
    assert_eq!(["ledger", "handoff", "inbox", "agents.json"].map(|i| c.at("w09", i)), ["machine-w09/ledger", "handoff", "inbox", "agents.json"]);
    c.person("w09").move_in(NOW);
    assert_eq!(c.mails("machine-w09/handoff"), c.mails("handoff"));
}

#[test]
fn 用環境變數指定別的節點開起來_舊位置還是歸_node_檔記的那個人() {
    let c = Computer::with(&before());
    assert_eq!((c.at("w01", "ledger"), c.at("w09", "ledger")), ("ledger".into(), "machine-w09/ledger".into()), "還沒記下來之前就分得開");
    assert_eq!(c.person("w09").move_in(NOW), Vec::<String>::new());
    assert_eq!(c.files("")[OLD_FILES_OWNER], "w01\n");
    let c = Computer::with(&before()[1..]);
    assert_eq!(c.person("w09").move_in(NOW).len(), 3, "沒有 node 檔就歸現在用的這個");
}

#[test]
fn 手寫的兩個檔不複製_改舊位置那份照樣有用_個人資料夾有就用那份() {
    let c = Computer::with(&before());
    c.write("launcher.json", "一");
    c.person("w01").move_in(NOW);
    assert_eq!(c.at("w01", "launcher.json"), "launcher.json");
    assert_eq!(c.at("w01", "agents.json"), "machine-w01/agents.json", "都沒有就用個人資料夾");
    c.write("machine-w01/launcher.json", "二");
    assert_eq!(c.at("w01", "launcher.json"), "machine-w01/launcher.json");
}

#[test]
fn 新裝的電腦先記下是誰的_之後手寫在舊位置的只給他() {
    let c = Computer::with(&[("node", "w01")]);
    assert_eq!(c.person("w01").move_in(NOW), Vec::<String>::new());
    assert_eq!(c.files("")[OLD_FILES_OWNER], "w01\n");
    c.write("launcher.json", "{}");
    assert_eq!([c.at("w01", "launcher.json"), c.at("w02", "launcher.json")], ["launcher.json", "machine-w02/launcher.json"]);
}

#[test]
fn 還沒登入過_什麼都不記也不搬() {
    let c = Computer::with(&before()[1..]);
    assert_eq!(c.person("").move_in(NOW), Vec::<String>::new());
    assert!(!c.home().join(OLD_FILES_OWNER).exists());
    assert_eq!([c.at("", "ledger"), c.at("", "launcher.json")], ["ledger", "launcher.json"]);
}

#[test]
fn 記不下是誰的就不搬_照用舊的_並且講出來() {
    let c = Computer::with(&before());
    fs::create_dir(c.home().join(OLD_FILES_OWNER)).unwrap();
    let said = c.person("w01").move_in(NOW);
    assert!(said.len() == 1 && said[0].contains("whose the old ones are"), "{said:?}");
    assert_eq!(c.at("w01", "ledger"), "ledger");
}

#[test]
fn 裝回舊版時寫在舊位置的_更新上來講一聲_不蓋掉新的() {
    let c = Computer::with(&before());
    c.person("w01").move_in(NOW);
    c.write("handoff/p_1.md", "# 夥伴\n舊版寫的");
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
    fs::File::options().write(true).open(c.home().join("handoff/p_1.md")).unwrap().set_modified(later).unwrap();
    let said = c.person("w01").move_in(NOW);
    assert!(said.len() == 1 && said[0].starts_with("handoff:") && said[0].contains("not merged"), "{said:?}");
    assert_eq!(c.files("machine-w01/handoff")["p_1.md"], "# 夥伴");
}

#[test]
fn 舊位置留的那份只認得是自己的() {
    let c = Computer::with(&before());
    let now = |node: &str| c.home().join(format!("machine-{node}/ledger"));
    assert_eq!(left_behind(&now("w01")), None, "還沒記是誰的");
    c.person("w01").move_in(NOW);
    assert_eq!(left_behind(&now("w01")), Some(c.home().join("ledger")));
    assert_eq!(left_behind(&now("w02")), None);
    assert_eq!(left_behind(&c.home().join("ledger")), None, "還在用舊位置時沒有另一份");
}

#[test]
fn 電腦版開啟時_等舊程式結束_新裝判斷完才搬_搬完才有人讀寫() {
    let src = crate::settings::src_scan::prod_source(&crate::settings::src_scan::module_source("lib.rs"));
    let run = &src[src.find("pub fn run()").unwrap()..];
    let call = run.find("person::Person::of(").unwrap();
    assert!(run[..call].trim_end().ends_with("if shot.is_none() {"), "截圖模式不搬");
    for before in ["ui_log::settle_after_pid(", "own_data::at_startup(", "first_run::run_at_startup("] {
        assert!(run.find(before).unwrap() < call, "{before}");
    }
    for later in ["launch::term::set_global(", "forget_on_login_change(", "launch::auto_resume::start(", "bridge::Manager::new("] {
        assert!(call < run.find(later).unwrap(), "{later}");
    }
}
