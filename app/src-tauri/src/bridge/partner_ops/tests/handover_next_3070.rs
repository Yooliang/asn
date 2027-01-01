//! asn#3070：換班接到一半 ASN 重啟、電腦重開，接回要接新對話（新視窗上工了）或舊對話（還沒上工）。
//! 開新視窗之前先寫檔；接回名單套上它。收發橋那一半（補回登記、記到新對話就刪）在 `bridge/tests/identity_it.rs`。
use super::*;
use crate::bridge::handover_next::{self, Next};
use crate::bridge::known::{Known, WindowFacts};
use crate::launch::auto_resume::known_entries;
use std::path::Path;

mod limits;

fn data_dir(r: &Rig) -> PathBuf {
    r.ops.env.handover_next_dir().expect("有放紀錄的資料夾")
}

/// 開窗那一刻檔案裡的紀錄
fn watch_file_at_launch(r: &Rig) -> Arc<Mutex<Vec<Next>>> {
    let seen: Arc<Mutex<Vec<Next>>> = Default::default();
    let (dir, into) = (data_dir(r), seen.clone());
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || *into.lock().unwrap() = handover_next::load(&dir, NOW)));
    seen
}

fn new_sid(r: &Rig) -> String {
    let argv = r.launched().remove(0).2;
    let at = argv.iter().position(|a| a == "--session-id").expect("帶新對話編號");
    argv[at + 1].clone()
}

/// 重啟後沒有任何人更新過的接回名單：這一位還停在舊對話
fn stale_known(who: &PartnerId) -> Known {
    let mut k = Known::default();
    k.touch(who, "目標", "claude", NOW);
    k.set_facts(who, WindowFacts { session: "sid-220".into(), cwd: "D:/w".into(), asn_opened: true, perm: Vec::new(), hidden: false });
    k
}

fn resumes(r: &Rig, who: &PartnerId) -> String {
    known_entries(&stale_known(who), &data_dir(r), &r.projects, NOW).remove(0).facts.session
}

fn write_transcript(projects: &Path, sid: &str) -> PathBuf {
    let dir = projects.join("D--Github-工作");
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join(format!("{sid}.jsonl"));
    std::fs::write(&f, "{}").unwrap();
    f
}

#[test]
fn _3070_遠端換班_開窗當下紀錄已經在檔案裡() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    let id = rig_partner(&r, "目標");
    let at_launch = watch_file_at_launch(&r);
    assert_eq!(r.run("handover", json!({})).status, "ok");
    let want = Next { partner_id: id,old: "sid-220".into(), new: new_sid(&r), at: NOW };
    assert_eq!(*at_launch.lock().unwrap(), vec![want]);
}

/// 出事的那條路：壓縮自動交接走本機副本。新視窗沒上工接舊的，上工了接新的
#[tokio::test]
async fn _3070_自動交接_新對話寫出紀錄檔才接新的_沒寫出接舊的() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    write_old_transcript(&r);
    r.os().started.lock().unwrap().insert(220, 1_000);
    let id: PartnerId = rig_partner(&r, "目標").parse().unwrap();
    let at_launch = watch_file_at_launch(&r);
    r.ops.clone().run_handover("sid-220".into(), crate::partner::id::DisplayName::new("目標"), 3, false, None).await;
    let new = new_sid(&r);
    assert_eq!(at_launch.lock().unwrap().iter().map(|n| n.new.clone()).collect::<Vec<_>>(), vec![new.clone()], "開窗那一刻就在檔案裡");
    assert_eq!(resumes(&r, &id), "sid-220", "新視窗還沒上工");
    write_transcript(&r.projects, &new);
    assert_eq!(resumes(&r, &id), new, "新視窗上工了");
}

#[test]
fn _3070_舊對話後來又被叫起來做事_照舊對話接() {
    let r = rig(Opt::default());
    let old = write_old_transcript(&r);
    let id: PartnerId = rig_partner(&r, "目標").parse().unwrap();
    assert_eq!(r.run("handover", json!({})).status, "ok");
    let new = new_sid(&r);
    write_transcript(&r.projects, &new);
    assert_eq!(resumes(&r, &id), new, "前提");
    let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
    std::fs::File::options().write(true).open(&old).unwrap().set_modified(later).unwrap();
    assert_eq!(resumes(&r, &id), "sid-220");
}

#[test]
fn _3070_接回名單沒記到又換了一次班_順著接到最後一段上工的() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    let id: PartnerId = rig_partner(&r, "目標").parse().unwrap();
    let (second, third) = ("11111111-2222-4333-8444-555555555555", "66666666-7777-4888-9999-000000000000");
    handover_next::note(&data_dir(&r), &id, "sid-220", &second.parse().unwrap(), NOW).unwrap();
    handover_next::note(&data_dir(&r), &id, second, &third.parse().unwrap(), NOW).unwrap();
    write_transcript(&r.projects, second);
    assert_eq!(resumes(&r, &id), second, "第三段還沒上工");
    write_transcript(&r.projects, third);
    assert_eq!(resumes(&r, &id), third);
}

#[test]
fn _1917_codex_換班接到一半重開_新對話講過話就接新的_還沒有就接舊的() {
    let (d, home) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (old, new) = ("01a2b5d4-c0c5-7192-893f-f8e5443265ff", "01a2b5d4-c0c5-7192-893f-f8e544326500");
    let who: PartnerId = "p_0000000000000000000a".parse().unwrap();
    let known = || {
        let mut k = Known::default();
        k.touch(&who, "小寇", "codex", NOW);
        k.set_facts(&who, WindowFacts { session: old.into(), cwd: "D:/w".into(), asn_opened: true, perm: Vec::new(), hidden: false });
        k.entries()
    };
    handover_next::note(d.path(), &who, old, &new.parse().unwrap(), NOW).unwrap();
    let resumes = || handover_next::apply_codex(d.path(), home.path(), known(), NOW).remove(0).facts.session;
    let born = crate::quota_core::iso_secs(crate::bridge::engines::codex_state::born_ms(old).unwrap() as i64);
    let day = home.path().join("sessions").join(&born[..4]).join(&born[5..7]).join(&born[8..10]);
    std::fs::create_dir_all(&day).unwrap();
    std::fs::write(day.join(format!("rollout-x-{old}.jsonl")), "{}").unwrap();
    assert_eq!(resumes(), old);
    std::fs::write(day.join(format!("rollout-x-{new}.jsonl")), "{}").unwrap();
    assert_eq!(resumes(), new);
}
