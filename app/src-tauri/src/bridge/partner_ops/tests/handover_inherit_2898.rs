//! #2898：換班開新視窗時沿用前任的夥伴代號。開窗前事先指定新對話編號（`--session-id <uuid>`），並先登記「這段對話是這一位」，
//! 新視窗帶這段對話出現時，橋認回同一個代號、不另發。只有換班這條路；改名、換模型、喚醒、接回本來就帶 --resume，不在這裡。
//! 還原驗證：拿掉 `reopen` 的 `note_inherit` → 順序、認回、失敗路徑三支紅；先 launch 後 note_inherit → 順序那支紅；
//! 換班改回 `rewrite_args_opts(…None…)` → 命令列那支紅；認回那支把登記的對話編號換成別的 → 認回那支紅。
use super::*;
use crate::bridge::core::DirectoryToken;
use crate::partner::bind::Inherited;
use crate::partner::directory::PartnerDirectory;
use crate::partner::id::SessionId;

/// 新對話編號：第四版、小寫、8-4-4-4-12
fn is_v4(s: &str) -> bool {
    let p: Vec<&str> = s.split('-').collect();
    p.iter().map(|x| x.len()).collect::<Vec<_>>() == [8, 4, 4, 4, 12]
        && s.chars().all(|c| c == '-' || c.is_ascii_digit() || ('a'..='f').contains(&c))
        && p[2].starts_with('4')
        && matches!(p[3].as_bytes()[0], b'8' | b'9' | b'a' | b'b')
}

/// 開窗命令列裡 `--session-id` 後面那個編號（恰好一個才回）
fn session_id_arg(argv: &[String]) -> String {
    let at: Vec<usize> = argv.iter().enumerate().filter(|(_, a)| *a == "--session-id").map(|(i, _)| i).collect();
    assert_eq!(at.len(), 1, "恰好一個 --session-id：{argv:?}");
    argv[at[0] + 1].clone()
}

fn pid(s: &str) -> PartnerId {
    s.parse().unwrap()
}

#[test]
fn _2898_換班_命令列恰好一個新的_session_id_沒有_resume_與_continue_編號是合法_uuid() {
    let r = rig(Opt::default());   // 舊視窗命令列帶 --resume sid-220
    write_old_transcript(&r);
    rig_partner(&r, "目標");
    assert_eq!(r.run("handover", json!({})).status, "ok");
    let argv = r.launched().remove(0).2;
    let sid = session_id_arg(&argv);
    assert!(is_v4(&sid), "{sid}");
    assert!(!argv.iter().any(|a| a == "--resume" || a == "-r" || a == "--continue" || a == "-c" || a == "sid-220" || a == "--fork-session"), "{argv:?}");
}

#[test]
fn _2898_換班_先登記接續再開窗_登記的對話編號就是命令列那一個() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    let id = pid(&rig_partner(&r, "目標"));
    // 開窗當下的待寫繼承清單
    let at_launch: Arc<Mutex<Option<Vec<(SessionId, PartnerId)>>>> = Arc::new(Mutex::new(None));
    let (ops, seen) = (r.ops.clone(), at_launch.clone());
    *r.env.at_launch.lock().unwrap() = Some(Box::new(move || *seen.lock().unwrap() = Some(ops.inherits.lock().unwrap().clone())));
    assert_eq!(r.run("handover", json!({})).status, "ok");
    let sid = session_id_arg(&r.launched().remove(0).2);
    let want: SessionId = sid.parse().unwrap();
    assert_eq!(*at_launch.lock().unwrap(), Some(vec![(want, id)]), "開窗那一刻登記就已經在：舊的那一位、這次的新對話編號");
}

#[test]
fn _2898_換班_登記的接續交給目錄後_帶新對話編號的新視窗認回同一個代號_不發新代號() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    let token = DirectoryToken::for_test();
    let d = PartnerDirectory::new(&token);
    let gen = d.claim_generation(&token);
    d.load(&token, gen, r.tmp.path(), 1);
    let first = d.ingest(&token, gen, vec![rig_seen(&r, "claude", "目標", None, Some(220))], 10).unwrap()[0].clone();
    r.ops.set_directory(d.clone());
    assert_eq!(r.run("handover", json!({})).status, "ok");
    let sid = session_id_arg(&r.launched().remove(0).2);
    // 橋每輪認人前取走待寫清單、寫進目錄
    let waiting = r.ops.take_inherits();
    assert_eq!(waiting.len(), 1);
    for (session, who) in &waiting {
        assert_eq!(d.inherit(&token, gen, session, who, 20), Inherited::Done);
    }
    // 新視窗：新程序、帶這次指定的對話編號
    let new_window = rig_seen(&r, "claude", "目標", Some(&sid), Some(501));
    let got = d.ingest(&token, gen, vec![new_window], 30).unwrap();
    assert_eq!(got, vec![first], "認回前任的代號");
    assert_eq!(d.list().len(), 1, "目錄裡只有這一位，沒有另發");
}

/// 本機交接入口（壓縮自動交接、工作管理員的「交接」鈕）走本機副本；收發橋只讀原本那份，登記要交到原本那份。
/// 還原驗證：拿掉 `local_twin` 接過去 `inherits` 那一行 → 這支變紅
#[tokio::test]
async fn _2898_本機交接入口_登記交到原本那份_帶新對話編號的新視窗認回同一個代號() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    write_old_transcript(&r);
    r.os().started.lock().unwrap().insert(220, 1_000);
    let token = DirectoryToken::for_test();
    let d = PartnerDirectory::new(&token);
    let gen = d.claim_generation(&token);
    d.load(&token, gen, r.tmp.path(), 1);
    let first = d.ingest(&token, gen, vec![rig_seen(&r, "claude", "目標", None, Some(220))], 10).unwrap()[0].clone();
    r.ops.set_directory(d.clone());
    r.ops.clone().run_handover("sid-220".into(), crate::partner::id::DisplayName::new("目標"), 3, false, None).await;
    assert_eq!(r.launched().len(), 1, "開了新視窗：{:?}", r.log.recent());
    let sid = session_id_arg(&r.launched().remove(0).2);
    // 橋下一輪從原本那份取走、寫進目錄
    let waiting = r.ops.take_inherits();
    assert_eq!(waiting, vec![(sid.parse::<SessionId>().unwrap(), first.clone())], "原本那份取得到（新對話編號, 舊代號）");
    for (session, who) in &waiting {
        assert_eq!(d.inherit(&token, gen, session, who, 20), Inherited::Done);
    }
    let got = d.ingest(&token, gen, vec![rig_seen(&r, "claude", "目標", Some(&sid), Some(501))], 30).unwrap();
    assert_eq!(got, vec![first], "認回前任的代號");
    assert_eq!(d.list().len(), 1, "沒有另發");
}

#[test]
fn _2898_換班失敗路徑_開窗失敗與沒確認_舊的那位不變_清單只有這次的一筆() {
    for (launch_fails, want_status) in [(true, "failed"), (false, "unconfirmed")] {
        let r = rig(Opt::default());
        write_old_transcript(&r);
        let id = pid(&rig_partner(&r, "目標"));
        if launch_fails {
            *r.env.launch_err.lock().unwrap() = Some(("開不起來".into(), false));
        } else {
            *r.env.appear.lock().unwrap() = None;
        }
        let res = r.run("handover", json!({}));
        assert_eq!(res.status, want_status, "{}", res.detail);
        if launch_fails {
            assert!(res.detail.contains("原視窗已關閉，但重開失敗"), "{}", res.detail);
        }
        assert_eq!(r.launched().len(), 1, "不重試");
        let sid = session_id_arg(&r.launched().remove(0).2);
        assert_eq!(r.ops.take_inherits(), vec![(sid.parse::<SessionId>().unwrap(), id.clone())], "清單只有這次的新對話編號那一筆，沒掛給別人");
        assert!(r.ops.directory.lock().unwrap().as_ref().unwrap().get(&id).is_some(), "舊的那位還在目錄裡");
    }
}
