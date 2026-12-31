use super::*;
use crate::bridge::corrlog::{pid_file_of, CorrLog, Dir, Entry};
use crate::bridge::handover_next;
use crate::bridge::partner_ops::PartnerOps;
use crate::bridge::usage_totals::{self, Book};
use std::path::PathBuf;
use std::time::Duration;

const MIN: u64 = 60_000;
const OLD_TALK: &str = "sess-8941-old0";
const LEFT_FILE: &str = "id-moves.json";

struct Move {
    rig: Rig,
    data: tempfile::TempDir,
    core: Core,
    temp: PartnerId,
}

fn letter<'a>(ts_ms: u64, id: &'a str, body: &'a str) -> Entry<'a> {
    Entry { ts_ms, dir: Dir::Received, from: "W/甲", to: "T-乙", id, body, attachments: &[] }
}

fn usage_file(dir: &std::path::Path) -> PathBuf {
    usage_totals::save(dir, &Book::default()).unwrap();
    let made = std::fs::read_dir(dir).unwrap().next().expect("用量帳本存在這裡").unwrap().path();
    std::fs::remove_file(&made).unwrap();
    made
}

fn soon(what: &str, ok: impl Fn() -> bool) {
    let until = std::time::Instant::now() + Duration::from_secs(10);
    while !ok() {
        assert!(std::time::Instant::now() < until, "等不到：{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

impl Move {
    async fn new() -> Move {
        let rig = Rig::new(&[(5001, "T-乙")]);
        rig.script(&[503]);
        let data = tempfile::tempdir().unwrap();
        let mut core = rig.core(T0);
        core.cfg.data_dir = Some(data.path().to_path_buf());
        core.refresh_roster(T0).await;
        let temp = only_id(&core);
        Move { rig, data, core, temp }
    }
    fn letters_of(&self, who: &PartnerId) -> PathBuf {
        pid_file_of(&self.core.cfg.handoff_dir, &who.to_string())
    }
    fn noted(&self) -> Vec<Value> {
        let text = std::fs::read_to_string(self.rig.work.path().join(LEFT_FILE)).unwrap_or_else(|_| "[]".into());
        serde_json::from_str(&text).unwrap()
    }
    fn left(&self) -> Vec<Value> {
        self.noted().into_iter().filter(|l| l["failed"] == true).collect()
    }
    async fn rename(&mut self, now: u64) -> PartnerId {
        self.core.refresh_roster(now).await;
        let real = only_id(&self.core);
        assert_ne!(real, self.temp, "前提：換成後台給的編號了");
        real
    }
}

fn blocked_target(m: &Move) -> PathBuf {
    let key = m.core.directory_handle().pending_claims(9).into_iter().find(|(id, _)| *id == m.temp).expect("還在等正式編號").1;
    m.letters_of(&format!("p_{}", &key[..20]).parse().unwrap())
}

#[tokio::test]
async fn _8941_往來記錄當下搬不動_之後再搬_搬好就不再記著() {
    let mut m = Move::new().await;
    CorrLog::new(m.core.cfg.handoff_dir.clone()).append(&m.temp, "T-乙", &letter(T0, "id-1", "換號前收到的信")).unwrap();
    let wall = blocked_target(&m);
    std::fs::create_dir_all(&wall).unwrap();
    let real = m.rename(T0 + 10_000).await;
    assert_eq!(m.letters_of(&real), wall, "前提：擋住的正是新編號那一份");
    assert_eq!(m.core.log.count("correspondence log not moved"), 1);
    assert_eq!(m.left().len(), 1, "記下還沒搬的：{:?}", m.left());
    std::fs::remove_dir(&wall).unwrap();
    m.core.refresh_roster(T0 + 10_000 + MIN / 2).await;
    assert!(!wall.exists(), "還沒到再試的時間");
    m.core.refresh_roster(T0 + 10_000 + MIN).await;
    assert!(std::fs::read_to_string(&wall).unwrap().contains("換號前收到的信"));
    assert!(!m.letters_of(&m.temp).exists(), "舊編號那一份不留");
    soon("搬好就不記著了", || m.noted().is_empty());
}

#[tokio::test]
async fn _8941_一直搬不動_只記一行_七天後放掉也記一行() {
    let mut m = Move::new().await;
    CorrLog::new(m.core.cfg.handoff_dir.clone()).append(&m.temp, "T-乙", &letter(T0, "id-1", "信")).unwrap();
    std::fs::create_dir_all(blocked_target(&m)).unwrap();
    m.rename(T0 + 10_000).await;
    for i in 1..=3 {
        m.core.refresh_roster(T0 + 10_000 + i * MIN).await;
    }
    assert_eq!(m.core.log.count("correspondence log not moved"), 1, "同一件事不洗版");
    assert_eq!(m.left().len(), 1);
    soon("用量搬完，只剩往來記錄", || m.noted().len() == 1);
    m.core.refresh_roster(T0 + 10_000 + 7 * 24 * 60 * MIN).await;
    soon("放了七天還是不行就不再試", || m.noted().is_empty());
    assert_eq!(m.core.log.count("giving up"), 1);
}

#[tokio::test]
async fn _8941_沒搬成就重開_開起來接著搬() {
    let mut m = Move::new().await;
    CorrLog::new(m.core.cfg.handoff_dir.clone()).append(&m.temp, "T-乙", &letter(T0, "id-1", "重開前收到的信")).unwrap();
    let wall = blocked_target(&m);
    std::fs::create_dir_all(&wall).unwrap();
    m.rename(T0 + 10_000).await;
    soon("用量搬完，只剩往來記錄", || m.noted().len() == 1);
    std::fs::remove_dir(&wall).unwrap();
    let mut again = m.rig.core(T0 + 20_000);
    assert!(!wall.exists(), "前提：重開前還沒搬");
    again.refresh_roster(T0 + 20_000).await;
    assert!(std::fs::read_to_string(&wall).unwrap().contains("重開前收到的信"));
    soon("沒有剩的", || m.noted().is_empty());
}

#[tokio::test]
async fn _8941_用量當下搬不動_之後再搬() {
    let mut m = Move::new().await;
    let book_file = usage_file(m.data.path());
    usage_totals::save(m.data.path(), &Book { windows: vec![usage_row(&m.temp, "s-now", 300, T0)] }).unwrap();
    let aside = m.data.path().join("aside");
    std::fs::rename(&book_file, &aside).unwrap();
    std::fs::create_dir(&book_file).unwrap();
    let real = m.rename(T0 + 10_000).await;
    soon("記下還沒搬的", || m.left().len() == 1);
    assert_eq!(m.core.log.count("usage totals not moved"), 1);
    std::fs::remove_dir(&book_file).unwrap();
    std::fs::rename(&aside, &book_file).unwrap();
    m.core.refresh_roster(T0 + 10_000 + MIN).await;
    soon("搬好了", || m.noted().is_empty());
    let book = usage_totals::load(m.data.path()).unwrap();
    assert!(book.find(&real, "s-now").is_some() && book.windows.len() == 1, "{book:?}");
}

#[tokio::test]
async fn _8941_還沒搬成又換一次編號_之後直接搬到最新的() {
    let mut m = Move::new().await;
    CorrLog::new(m.core.cfg.handoff_dir.clone()).append(&m.temp, "T-乙", &letter(T0, "id-1", "最早的信")).unwrap();
    let wall = blocked_target(&m);
    std::fs::create_dir_all(&wall).unwrap();
    let real = m.rename(T0 + 10_000).await;
    std::fs::remove_dir(&wall).unwrap();
    let newest: PartnerId = NEW_ID.parse().unwrap();
    m.core.test_move_id(&real, &newest);
    m.core.refresh_roster(T0 + 10_000 + MIN).await;
    assert!(std::fs::read_to_string(m.letters_of(&newest)).unwrap().contains("最早的信"));
    assert!(!wall.exists(), "中間那個編號不留檔");
    soon("沒有剩的", || m.noted().is_empty());
}

#[test]
fn _8941_舊檔被占住_再試幾次都不動新的那份_也不多生封存_放開後才搬() {
    use crate::bridge::corrlog::MAX_ENTRIES;
    let dir = tempfile::tempdir().unwrap();
    let corr = CorrLog::new(dir.path().to_path_buf());
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    for i in 0..MAX_ENTRIES as u64 {
        corr.append(&old, "T-乙", &letter(T0 + i * 1_000, "id-1", &format!("第{i:03}封"))).unwrap();
    }
    corr.append(&new, "T-乙", &letter(T0 + 900_000, "id-2", "換號後的信")).unwrap();
    let archives = || std::fs::read_dir(dir.path().join("archive")).map(|d| d.count()).unwrap_or(0);
    let before = std::fs::read(pid_file_of(dir.path(), NEW_ID)).unwrap();
    let held = pid_file_of(dir.path(), PID_B).with_extension("md.moving");
    std::fs::create_dir(&held).unwrap();
    for i in 0..3 {
        assert!(corr.rekey(&old, &new, "T-乙", T0 + 1_000_000 + i * MIN).is_err());
    }
    assert_eq!((std::fs::read(pid_file_of(dir.path(), NEW_ID)).unwrap(), archives()), (before, 0), "還搬不動：新的那份和封存都不變");
    std::fs::remove_dir(&held).unwrap();
    assert!(corr.rekey(&old, &new, "T-乙", T0 + 1_000_000 + 9 * MIN).unwrap());
    let text = std::fs::read_to_string(pid_file_of(dir.path(), NEW_ID)).unwrap();
    assert!(text.contains("換號後的信") && text.contains(&format!("第{:03}封", MAX_ENTRIES - 1)));
    assert_eq!(archives(), 1, "最舊的只封存一次");
    assert!(!text.contains("第000封"), "封存走的不留在新的那份，不然下次又封存一次");
    assert!(!held.exists() && !pid_file_of(dir.path(), PID_B).exists(), "舊編號不留檔");
}

#[test]
fn _8941_上次搬到一半就關掉_再搬一次兩段都接上_不重複() {
    let dir = tempfile::tempdir().unwrap();
    let corr = CorrLog::new(dir.path().to_path_buf());
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    corr.append(&old, "T-乙", &letter(T0, "id-1", "搬到一半的信")).unwrap();
    std::fs::rename(pid_file_of(dir.path(), PID_B), pid_file_of(dir.path(), PID_B).with_extension("md.moving")).unwrap();
    corr.append(&old, "T-乙", &letter(T0 + 1_000, "id-2", "後來又寫的信")).unwrap();
    assert!(corr.rekey(&old, &new, "T-乙", T0 + 2_000).unwrap());
    let text = std::fs::read_to_string(pid_file_of(dir.path(), NEW_ID)).unwrap();
    assert_eq!((text.matches("搬到一半的信").count(), text.matches("後來又寫的信").count()), (1, 1), "{text}");
    assert!(!corr.rekey(&old, &new, "T-乙", T0 + 3_000).unwrap(), "搬完就沒有剩的");
}

#[test]
fn _8941_先存好新的那份才封存舊的_封存寫不進去_信一封也不少_之後不多一份() {
    use crate::bridge::corrlog::MAX_ENTRIES;
    let dir = tempfile::tempdir().unwrap();
    let corr = CorrLog::new(dir.path().to_path_buf());
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    for i in 0..MAX_ENTRIES as u64 {
        corr.append(&old, "T-乙", &letter(T0 + i * 1_000, "id-1", &format!("第{i:03}封"))).unwrap();
    }
    corr.append(&new, "T-乙", &letter(T0 + 900_000, "id-2", "換號後的信")).unwrap();
    let wall = dir.path().join("archive");
    std::fs::write(&wall, "擋住").unwrap();
    assert!(corr.rekey(&old, &new, "T-乙", T0 + 1_000_000).is_err());
    let text = std::fs::read_to_string(pid_file_of(dir.path(), NEW_ID)).unwrap();
    assert!((0..MAX_ENTRIES).all(|i| text.contains(&format!("第{i:03}封"))) && text.contains("換號後的信"));
    std::fs::remove_file(&wall).unwrap();
    assert!(!corr.rekey(&old, &new, "T-乙", T0 + 1_100_000).unwrap(), "已經搬好，不用再搬");
    corr.append(&new, "T-乙", &letter(T0 + 1_200_000, "id-3", "又一封")).unwrap();
    assert_eq!(std::fs::read_dir(&wall).unwrap().count(), 1);
}

#[test]
fn _8941_新的那份寫好了_舊的卻刪不掉_再搬一次不會多一份() {
    let dir = tempfile::tempdir().unwrap();
    let corr = CorrLog::new(dir.path().to_path_buf());
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    corr.append(&old, "T-乙", &letter(T0, "id-1", "搬過的信")).unwrap();
    let held = pid_file_of(dir.path(), PID_B).with_extension("md.moving");
    std::fs::copy(pid_file_of(dir.path(), PID_B), &held).unwrap();
    assert!(corr.rekey(&old, &new, "T-乙", T0 + 2_000).unwrap());
    corr.append(&new, "T-乙", &letter(T0 + 3_000, "id-2", "搬完又收到的信")).unwrap();
    let text = std::fs::read_to_string(pid_file_of(dir.path(), NEW_ID)).unwrap();
    assert_eq!((text.matches("搬過的信").count(), text.matches("搬完又收到的信").count()), (1, 1), "{text}");
    assert!(!held.exists());
}

#[tokio::test]
async fn _8941_正在搬的時候就關掉_重開後接著搬_往來記錄和用量都一樣() {
    let mut m = Move::new().await;
    usage_totals::save(m.data.path(), &Book { windows: vec![usage_row(&m.temp, "s-now", 300, T0)] }).unwrap();
    let corr = CorrLog::new(m.core.cfg.handoff_dir.clone());
    corr.append(&m.temp, "T-乙", &letter(T0, "id-1", "關掉前的信")).unwrap();
    let (note, temp) = (m.rig.work.path().join(LEFT_FILE), m.temp.clone());
    let (busy, started) = std::sync::mpsc::channel();
    let writer = std::thread::spawn(move || {
        let mut seen = String::new();
        let who = || {
            busy.send(()).unwrap();
            soon("還沒搬就先記下", || note.exists());
            seen = std::fs::read_to_string(&note).unwrap();
            temp.clone()
        };
        corr.append_to(who, "T-乙", &letter(T0 + 1_000, "id-2", "搬的當下才寫的信")).unwrap();
        seen
    });
    started.recv().unwrap();
    let book = usage_totals::hold_book_for_test();
    m.rename(T0 + 10_000).await;
    let seen: Vec<Value> = serde_json::from_str(&writer.join().unwrap()).unwrap();
    let mut files: Vec<_> = seen.iter().map(|l| l["file"].as_str().unwrap().to_string()).collect();
    files.sort();
    assert_eq!(files, ["letters", "usage"], "{seen:?}");
    assert_eq!(m.noted().len(), 1, "用量還沒搬，記著：{:?}", m.noted());
    drop(book);
    soon("搬好了", || m.noted().is_empty());
    assert_eq!(m.core.log.count("on a later try") + m.core.log.count("not moved"), 0, "順利搬完不寫記錄");
}

#[tokio::test]
async fn _8941_搬之前就關掉_重開後照記下的搬() {
    let mut m = Move::new().await;
    CorrLog::new(m.core.cfg.handoff_dir.clone()).append(&m.temp, "T-乙", &letter(T0, "id-1", "關掉前的信")).unwrap();
    let kept = m.letters_of(&m.temp);
    let copy = std::fs::read(&kept).unwrap();
    let real = m.rename(T0 + 10_000).await;
    soon("搬好了", || m.noted().is_empty());
    std::fs::remove_file(m.letters_of(&real)).unwrap();
    std::fs::write(kept.with_extension("md.moving"), copy).unwrap();
    let note = json!([{ "file": "letters", "from": m.temp, "to": real, "at": T0 + 10_000, "failed": false }]);
    std::fs::write(m.rig.work.path().join(LEFT_FILE), note.to_string()).unwrap();
    m.rig.core(T0 + 20_000).refresh_roster(T0 + 20_000).await;
    assert!(std::fs::read_to_string(m.letters_of(&real)).unwrap().contains("關掉前的信"));
    assert!(m.noted().is_empty(), "{:?}", m.noted());
}

#[tokio::test]
async fn _8941_用量還在排隊搬就又換一次編號_最後都在最新的編號() {
    let mut m = Move::new().await;
    usage_totals::save(m.data.path(), &Book { windows: vec![usage_row(&m.temp, "s-now", 300, T0)] }).unwrap();
    let held = usage_totals::hold_book_for_test();
    let real = m.rename(T0 + 10_000).await;
    let newest: PartnerId = NEW_ID.parse().unwrap();
    m.core.test_change_id_only(&real, &newest);
    drop(held);
    let book = || usage_totals::load(m.data.path()).unwrap();
    soon("搬到最新的編號", || book().find(&newest, "s-now").is_some());
    assert_eq!(book().windows.len(), 1, "{:?}", book());
}

#[tokio::test]
async fn _8941_記著沒搬成的那個檔壞了_寫進記錄_照樣跑() {
    let rig = Rig::new(&[(5001, "T-乙")]);
    std::fs::write(rig.work.path().join(LEFT_FILE), "{壞的").unwrap();
    let mut core = rig.core(T0);
    core.refresh_roster(T0).await;
    assert_eq!(core.log.count("id-moves.json unreadable"), 1);
    assert_eq!(core.roster.len(), 1);
}

#[test]
fn _8941_正在寫的那一筆_換號要等它寫完再搬_不會掉在舊編號() {
    let dir = tempfile::tempdir().unwrap();
    let corr = Arc::new(CorrLog::new(dir.path().to_path_buf()));
    let (old, new): (PartnerId, PartnerId) = (PID_B.parse().unwrap(), NEW_ID.parse().unwrap());
    corr.append(&old, "T-乙", &letter(T0, "id-1", "原本的信")).unwrap();
    let mut mover = None;
    let asked = || {
        let (corr, old, new) = (corr.clone(), old.clone(), new.clone());
        mover = Some(std::thread::spawn(move || corr.rekey(&old, &new, "T-乙", T0 + 2_000).unwrap()));
        std::thread::sleep(Duration::from_millis(200));
        PID_B.parse().unwrap()
    };
    corr.append_to(asked, "T-乙", &letter(T0 + 1_000, "id-2", "正在寫的那一筆")).unwrap();
    assert!(mover.unwrap().join().unwrap());
    let text = std::fs::read_to_string(pid_file_of(dir.path(), NEW_ID)).unwrap();
    assert!(text.contains("原本的信") && text.contains("正在寫的那一筆"), "{text}");
    assert!(!pid_file_of(dir.path(), PID_B).exists(), "舊編號不留檔");
}

#[tokio::test]
async fn _8941_剛換班就拿到正式編號_又重開_接回換班後的那段對話() {
    use crate::bridge::known::{Known, KNOWN_FILE};
    let now = crate::heartbeat::now_ms();
    let mut m = Move::new().await;
    let ops = PartnerOps::system(m.core.relay.clone(), m.core.log.clone(), m.data.path().to_path_buf(), m.core.cfg.handoff_dir.clone(), m.rig.sessions.path().to_path_buf(), m.core.cfg.status_dir.clone(), &m.core.cfg.home, "T-收發室".into(), Arc::new(|| 0));
    m.core.set_partner_ops(ops);
    put_session_with_id(m.rig.sessions.path(), 5001, "T-乙", OLD_TALK);
    handover_next::note(m.data.path(), &m.temp, OLD_TALK, &SID.parse().unwrap(), now).unwrap();
    let real = m.rename(T0 + 10_000).await;
    m.core.refresh_roster(T0 + 20_000).await;
    assert!(m.rig.known_file().contains(&real.to_string()), "前提：接回名單記的是正式編號");
    let projects = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(projects.path().join("work")).unwrap();
    std::fs::write(projects.path().join("work").join(format!("{SID}.jsonl")), "{}").unwrap();
    let known = Known::load(&m.rig.work.path().join(KNOWN_FILE), T0 + 20_000);
    assert_eq!(known.entries()[0].facts.session, OLD_TALK, "前提：收發室存的還是換班前那段");
    let back = crate::launch::auto_resume::known_entries(&known, m.data.path(), projects.path(), now);
    assert_eq!(back[0].facts.session, SID, "接回換班後的那段，不是換班前的");
}
