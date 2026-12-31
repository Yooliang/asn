use super::*;
use crate::bridge::core::DirectoryToken;
use crate::bridge::corrlog::{pid_file_of, CorrLog};
use crate::bridge::handover_next;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::SessionId;

const REAL: &str = "p_8941aaaabbbbccccdddd";
const NEXT: &str = "sess-8941-new0";

struct Renamed {
    r: Rig,
    d: PartnerDirectory,
    gen: u64,
    temp: PartnerId,
    real: PartnerId,
}

fn renamed() -> Renamed {
    let r = rig(Opt::default());
    let token = DirectoryToken::for_test();
    let d = PartnerDirectory::new(&token);
    let gen = d.claim_generation(&token);
    d.load(&token, gen, r.tmp.path(), 1);
    let temp = d.ingest(&token, gen, vec![rig_seen(&r, "claude", "目標", None, Some(220))], 10).unwrap()[0].clone();
    r.ops.set_directory(d.clone());
    Renamed { r, d, gen, temp, real: REAL.parse().unwrap() }
}

impl Renamed {
    fn rename(&self, from: &PartnerId, to: &PartnerId) {
        assert!(self.d.rekey(&DirectoryToken::for_test(), self.gen, from, to), "前提：目錄換號了");
    }
    fn letters(&self, who: &PartnerId) -> String {
        std::fs::read_to_string(pid_file_of(&self.r.handoff, &who.to_string())).unwrap_or_default()
    }
}

#[test]
fn _8941_指令做到一半換了編號_那一筆寫進新編號的往來記錄() {
    let t = renamed();
    let job = CommandJob { partner: t.temp.clone(), ..job("compact", "重點") };
    t.r.ops.record_command(&job, true, "換號前做完的");
    t.rename(&t.temp, &t.real);
    CorrLog::new(t.r.handoff.clone()).rekey(&t.temp, &t.real, "目標", NOW).unwrap();
    t.r.ops.record_command(&job, true, "換號後才做完的");
    let text = t.letters(&t.real);
    assert!(text.contains("換號前做完的") && text.contains("換號後才做完的"), "兩筆都在新編號那一份：{text}");
    assert_eq!(t.letters(&t.temp), "", "舊編號不再生出一份");
}

#[test]
fn _8941_連換兩次編號_找得到現在的_換回原本的不繞圈() {
    let t = renamed();
    let third: PartnerId = "p_8941eeeeffff00001111".parse().unwrap();
    t.rename(&t.temp, &t.real);
    t.rename(&t.real, &third);
    assert_eq!(t.d.now_id(&t.temp), third);
    assert_eq!(t.d.now_id(&nobody()), nobody(), "沒換過的照原本的");
    t.rename(&third, &t.temp);
    assert_eq!(t.d.now_id(&t.real), t.temp);
    assert_eq!(t.d.now_id(&t.temp), t.temp);
}

#[test]
fn _8941_換班登記還在等的時候換號_交出去的是新編號() {
    let t = renamed();
    let next: SessionId = NEXT.parse().unwrap();
    t.r.ops.put_back_inherit(next.clone(), t.temp.clone());
    t.rename(&t.temp, &t.real);
    assert_eq!(t.r.ops.take_inherits(), vec![(next, t.real.clone())]);
}

#[test]
fn _8941_換班紀錄跟著換號_沒換號的不改() {
    let t = renamed();
    let dir = t.r.ops.env.handover_next_dir().unwrap();
    let next: SessionId = NEXT.parse().unwrap();
    handover_next::note(&dir, &t.temp, "sid-220", &next, NOW).unwrap();
    handover_next::note(&dir, &nobody(), "sid-other", &"sess-8941-other".parse().unwrap(), NOW).unwrap();
    t.r.ops.settle_handover_next(&[]);
    let who = || handover_next::load(&dir, NOW).into_iter().map(|n| n.partner_id).collect::<Vec<_>>();
    assert_eq!(who(), vec![t.temp.to_string(), nobody().to_string()], "還沒換號：照舊");
    t.rename(&t.temp, &t.real);
    t.r.ops.settle_handover_next(&[]);
    assert_eq!(who(), vec![REAL.to_string(), nobody().to_string()]);
}

#[test]
fn _8941_換號以後才寫的換班紀錄_直接記新編號() {
    let t = renamed();
    let dir = t.r.ops.env.handover_next_dir().unwrap();
    t.rename(&t.temp, &t.real);
    t.r.ops.note_handover_next(&t.temp, "sid-220", &NEXT.parse().unwrap());
    assert_eq!(handover_next::load(&dir, NOW)[0].partner_id, REAL);
}

#[test]
fn _8941_動作做到一半換號_照樣找得到那個視窗_結果也寫進新編號的往來記錄() {
    let t = renamed();
    with_mod(&t.r);
    let op = mk_op("handover", json!({ "partner_id": t.temp }));
    assert_eq!(t.r.ops.command_target(&t.temp).as_deref(), Some("sid-220"), "前提：換號前找得到");
    t.rename(&t.temp, &t.real);
    assert_eq!(t.r.ops.command_target(&t.temp).as_deref(), Some("sid-220"));
    assert_eq!(t.r.ops.find_target(&op).map(|w| w.pid), Ok(220));
    t.r.ops.record(&op, &failed("做到一半"));
    assert!(t.letters(&t.real).contains("做到一半"));
}
