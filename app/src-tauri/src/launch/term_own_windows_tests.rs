use super::*;
use crate::launch::mux_watch::Observed;

fn only_own(rig: &Rig, node: &str, since_ms: u64) -> FakeSvc {
    let mut svc = restarted(rig, true);
    svc.set_partner_shell(PartnerShell::PowerShell);
    svc.set_hold_config(true);
    svc.set_login(Some(node.into()));
    svc.keep_only_own(since_ms);
    svc.reclaim().unwrap();
    svc
}

fn three_and_one(rig: &Rig) {
    let first = signed_in(rig, Some("jia"));
    for n in 1..=3 {
        open(rig, &first, n, &format!("sid-{n}"));
    }
    open(rig, &signed_in(rig, Some("yi")), 4, "sid-4");
}

fn ids<T>(list: &[(String, T)]) -> Vec<String> {
    list.iter().map(|(id, _)| id.clone()).collect()
}

fn names_given(svc: &FakeSvc) {
    let mut g = svc.inner.lock().unwrap();
    for s in g.sessions.iter_mut() {
        s.partner_id = Some(code_of(&format!("夥伴{}", s.id)));
    }
}

fn watched(svc: &FakeSvc) -> Vec<String> {
    let Observed { partners, .. } = svc.mux_snapshot().unwrap();
    partners.iter().map(|m| m.id.to_string()).collect()
}

#[test]
fn _9043_甲開三個乙開一個_乙登入只看得到自己那一個_甲再登入看得到自己的三個() {
    let (rig, _) = mux_rig();
    three_and_one(&rig);
    for (node, mine) in [("yi", vec!["4"]), ("jia", vec!["1", "2", "3"])] {
        let svc = only_own(&rig, node, 0);
        names_given(&svc);
        assert_eq!(rows(&svc), 4, "終端服務裡四個都在");
        let rows: Vec<String> = svc.partner_rows().into_iter().map(|p| p.id).collect();
        assert_eq!(rows, mine, "工作管理員、等確認");
        assert_eq!(ids(&svc.watched_partners()), mine, "看畫面的提醒");
        assert_eq!(ids(&svc.row_partners()), mine, "權限框與選項框的通知");
        assert_eq!(ids(&svc.notice_partners()), mine);
        assert_eq!(svc.partner_term_counts(), (mine.len(), 0));
        assert_eq!(watched(&svc), mine.iter().map(|id| code_of(&format!("夥伴{id}")).to_string()).collect::<Vec<_>>(), "當掉要接回的名單");
        assert_eq!(svc.every_partner_row().len(), 4, "撞名檢查看全部");
        for n in 1..=4 {
            assert_eq!(svc.partner_by_session(&format!("sid-{n}")).is_some(), mine.contains(&n.to_string().as_str()));
        }
    }
    let off = signed_in(&rig, Some("yi"));
    assert_eq!(off.partner_rows().len(), 4, "沒打開就照舊全列");
}

#[test]
fn _9043_終端面板也只列自己開的() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    {
        let mut g = first.inner.lock().unwrap();
        g.sessions[0].profile = "agy".into();
        g.sessions[0].kind = String::new();
    }
    first.persist().unwrap();
    for (node, mine) in [("jia", 1), ("yi", 0)] {
        let svc = only_own(&rig, node, 0);
        assert_eq!(svc.list().len(), mine);
        assert_eq!(svc.other_ai_rows().len(), mine, "登出時一起關的也只有自己的");
    }
}

#[test]
fn _9043_同名的別人那一扇不會被乙的操作挑到() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    let second = only_own(&rig, "yi", 0);
    assert_eq!(second.launch_pane("小乙").unwrap(), None);
    assert_eq!(second.relabel_partner("小乙", "小甲"), Relabel::NoRows);
    assert!(!second.partner_in_service("小乙"));
    open(&rig, &second, 2, "sid-2");
    assert_eq!(second.launch_pane("小乙").unwrap().map(|p| p.id).as_deref(), Some("2"));
    assert_eq!(second.relabel_partner("小乙", "小甲"), Relabel::Done { rows: 1 });
}

#[test]
fn _9043_甲的夥伴結束了_乙登入時不接回也不退信() {
    for (node, told) in [("yi", 1), ("jia", 3)] {
        let (rig, _) = mux_rig();
        three_and_one(&rig);
        let svc = only_own(&rig, node, 0);
        names_given(&svc);
        let ended: Vec<String> = svc.inner.lock().unwrap().sessions.iter().map(|s| format!("[asn-exit {} 0]\n", s.exit_nonce.as_deref().unwrap())).collect();
        *rig.runner.inner.screen.borrow_mut() = ended.concat();
        svc.inner.lock().unwrap().probed.clear();
        svc.persist().unwrap();
        assert_eq!(svc.sweep_exited(&svc.dir().unwrap()), 4);
        assert_eq!(svc.take_exited().len(), told, "{node}");
    }
}

#[test]
fn _9043_asn_沒開時就結束的_認回時一樣只算自己的() {
    for (node, told) in [("yi", 1), ("jia", 3)] {
        let (rig, _) = mux_rig();
        three_and_one(&rig);
        let before = signed_in(&rig, Some("jia"));
        names_given(&before);
        before.persist().unwrap();
        let ended: Vec<String> = before.inner.lock().unwrap().sessions.iter().map(|s| format!("[asn-exit {} 0]\n", s.exit_nonce.as_deref().unwrap())).collect();
        *rig.runner.inner.screen.borrow_mut() = ended.concat();
        let svc = only_own(&rig, node, 0);
        assert_eq!((rows(&svc), svc.take_exited().len()), (0, told), "{node}");
    }
}

#[test]
fn _9043_甲的夥伴自己再開的程序也是甲的() {
    struct Nested(InPane);
    impl crate::launch::switch::Os for Nested {
        fn cmdline(&self, pid: u32) -> Option<String> {
            self.0.cmdline(pid)
        }
        fn processes(&self) -> Vec<crate::launch::switch::Proc> {
            let shell = crate::launch::switch::Proc { pid: 202, ppid: 201, name: "bash".into() };
            let tool = crate::launch::switch::Proc { pid: 203, ppid: 202, name: "codex".into() };
            self.0.processes().into_iter().chain([shell, tool]).collect()
        }
        fn alive(&self, _pid: u32) -> bool {
            true
        }
        fn started_ms(&self, pid: u32) -> Option<u64> {
            self.0.started_ms(pid)
        }
        fn close_window(&self, _pid: u32) -> bool {
            false
        }
        fn terminate(&self, _pid: u32) -> Result<(), String> {
            Err("唯讀".into())
        }
    }
    let (rig, _) = mux_rig();
    open(&rig, &signed_in(&rig, Some("jia")), 1, "sid-1");
    for (node, own) in [("yi", false), ("jia", true)] {
        let svc = only_own(&rig, node, 0);
        let os = Nested(in_pane(&svc, &[]));
        assert_eq!(svc.is_own_window(&os, 203, None), own);
    }
}

#[test]
fn _9043_改名不會動到別人暫時接不回的同名那一列() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    let second = only_own(&rig, "yi", 0);
    {
        let mut g = second.inner.lock().unwrap();
        let theirs = session_to_store(&g.sessions.remove(0));
        g.parked.push(theirs);
    }
    open(&rig, &second, 2, "sid-2");
    assert_eq!(second.relabel_partner("小乙", "小丙"), Relabel::Done { rows: 1 });
    assert_eq!(second.inner.lock().unwrap().parked[0].title, "ASN:1 小乙");
    assert_eq!((second.partner_term_counts(), second.keyless_rows()), ((1, 0), 1), "甲那一列不算進數量");
}

#[test]
fn _9043_沒記主人的舊列_對話是甲的就還給甲() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    let text = std::fs::read_to_string(&rig.store).unwrap().replace("\"opened_by\"", "\"was_opened_by\"");
    std::fs::write(&rig.store, text).unwrap();
    assert_eq!(only_own(&rig, "yi", 0).partner_rows().len(), 0);
    assert_eq!(saved(&rig), owned_by(&[("1", "jia")]));
}

#[test]
fn _9043_歸屬檔一時讀不到_先不列也不亂記_讀得到再認() {
    let (rig, _) = mux_rig();
    let os = Procs(vec![(71, Some(5)), (72, Some(900))]);
    signed_in(&rig, Some("jia")).note_partners(&os, &[seen(71, None)]).unwrap();
    let file = rig.store.with_file_name(BOOK);
    let kept = std::fs::read_to_string(&file).unwrap();
    let second = signed_in(&rig, None);
    std::fs::remove_file(&file).unwrap();
    std::fs::create_dir(&file).unwrap();
    let mut second = second;
    second.set_login(Some("yi".into()));
    second.keep_only_own(500);
    *second.owners.lock().unwrap() = Default::default();
    assert!(!second.is_own_window(&os, 71, None));
    assert!(second.is_own_window(&os, 72, None), "這次登入之後才開的還是列得出來");
    std::fs::remove_dir(&file).unwrap();
    std::fs::write(&file, kept).unwrap();
    assert!(!second.is_own_window(&os, 71, None));
    assert_eq!(outside(&rig)[0]["opened_by"], "jia", "沒有被改成乙的");
}

#[test]
fn _9043_交名單的同時別處剛記的歸屬不會被蓋掉() {
    struct Midway<'a>(&'a FakeSvc);
    impl crate::launch::switch::Os for Midway<'_> {
        fn cmdline(&self, _pid: u32) -> Option<String> {
            None
        }
        fn processes(&self) -> Vec<crate::launch::switch::Proc> {
            Vec::new()
        }
        fn alive(&self, _pid: u32) -> bool {
            true
        }
        fn started_ms(&self, pid: u32) -> Option<u64> {
            if pid == 71 {
                self.0.is_own_window(&Procs(vec![(99, Some(9))]), 99, None);
            }
            Some(5)
        }
        fn close_window(&self, _pid: u32) -> bool {
            false
        }
        fn terminate(&self, _pid: u32) -> Result<(), String> {
            Err("唯讀".into())
        }
    }
    let (rig, _) = mux_rig();
    let svc = only_own(&rig, "yi", 0);
    svc.note_partners(&Midway(&svc), &[seen(71, None)]).unwrap();
    let mut pids: Vec<u64> = outside(&rig).as_array().unwrap().iter().map(|o| o["pid"].as_u64().unwrap()).collect();
    pids.sort();
    assert_eq!(pids, [71, 99]);
}

#[test]
fn _9043_別人的_wezterm_不列進可接手的_也接不過來() {
    for (node, own) in [("yi", false), ("jia", true)] {
        let mut rig = make_adopt(100, 9, "grok.exe", false);
        rig.svc.set_login(Some("jia".into()));
        rig.svc.note_partners(&Procs(vec![(71, Some(5))]), &[seen(71, None)]).unwrap();
        rig.svc.set_login(Some(node.into()));
        rig.svc.keep_only_own(0);
        assert!(!rig.svc.adopt_candidates(&rig.config).unwrap().is_empty(), "裡面沒有認得的程序就照列");
        rig.runner.inner.descendants.borrow_mut().push(71);
        assert_eq!(!rig.svc.adopt_candidates(&rig.config).unwrap().is_empty(), own);
        assert_eq!(rig.svc.adopt(100, 9, 1_000, &rig.config).is_ok(), own);
    }
}

#[test]
fn _9043_認程序_表上的列看歸屬_不另外記() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    for (node, own) in [("yi", false), ("jia", true)] {
        let svc = only_own(&rig, node, 0);
        let os = in_pane(&svc, &[]);
        assert_eq!(svc.is_own_window(&os, 201, Some("sid-換過的")), own);
        assert_eq!(svc.is_own_window(&os, 201, None), own, "第二次用記住的答案");
        assert_eq!(outside(&rig).as_array().map_or(0, Vec::len), 0);
    }
}

#[test]
fn _9043_表上沒有的視窗_先看記過的_再看對話_都沒有才算現在登入的人() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    let os = Procs(vec![(71, Some(5)), (72, Some(6)), (73, Some(7)), (74, Some(900))]);
    first.note_partners(&os, &[seen(71, Some("sid-甲"))]).unwrap();
    let second = only_own(&rig, "yi", 500);
    assert!(!second.is_own_window(&os, 71, None), "甲用時就看過");
    assert!(!second.is_own_window(&os, 72, Some("sid-甲")), "ASN 沒開時甲自己開的，對話是甲的");
    assert!(second.is_own_window(&os, 73, None), "沒有任何紀錄");
    assert!(second.is_own_window(&os, 74, Some("sid-甲")), "乙登入之後才開的就是乙的");
    assert!(!second.is_own_window(&os, 0, Some("sid-甲")));
    assert!(second.is_own_window(&os, 0, None) && second.is_own_window(&os, 0, Some("sid-新")));
    let back = only_own(&rig, "jia", 1000);
    assert_eq!([71, 72, 73, 74].map(|pid| back.is_own_window(&os, pid, None)), [true, true, false, false], "甲再登入：乙的不列");
    let reused = Procs(vec![(71, Some(900_000))]);
    assert!(second.is_own_window(&reused, 71, None), "編號換人用就重新認");
}

#[test]
fn _9043_子程序跟著開它的那個視窗算() {
    struct Tree;
    impl crate::launch::switch::Os for Tree {
        fn cmdline(&self, _pid: u32) -> Option<String> {
            None
        }
        fn processes(&self) -> Vec<crate::launch::switch::Proc> {
            [(71, 1), (81, 71)].map(|(pid, ppid)| crate::launch::switch::Proc { pid, ppid, name: "claude".into() }).to_vec()
        }
        fn alive(&self, _pid: u32) -> bool {
            true
        }
        fn started_ms(&self, pid: u32) -> Option<u64> {
            Some(u64::from(pid))
        }
        fn close_window(&self, _pid: u32) -> bool {
            false
        }
        fn terminate(&self, _pid: u32) -> Result<(), String> {
            Err("唯讀".into())
        }
    }
    let (rig, _) = mux_rig();
    signed_in(&rig, Some("jia")).note_partners(&Tree, &[seen(71, None)]).unwrap();
    assert!(!only_own(&rig, "yi", 0).is_own_window(&Tree, 81, None));
}

#[test]
fn _9043_乙自己打開甲的對話_算乙的_不會一開就不見() {
    let (rig, _) = mux_rig();
    let first = signed_in(&rig, Some("jia"));
    open(&rig, &first, 1, "sid-1");
    closed(&rig);
    let second = only_own(&rig, "yi", 0);
    open(&rig, &second, 2, "sid-1");
    assert_eq!(last_spawn_env(&rig).as_deref(), Some("yi"));
    assert_eq!(second.partner_rows().iter().map(|p| p.id.as_str()).collect::<Vec<_>>(), ["2"]);
    assert_eq!(talk_owner(&rig, "sid-1").as_deref(), Some("yi"));
}

#[test]
fn _9043_有別人的視窗就不重啟終端服務() {
    let (rig, _) = mux_rig();
    three_and_one(&rig);
    let service = Some((MUX_PID, 1000));
    assert_eq!(only_own(&rig, "yi", 0).managed_mux_panes(service), 1);
    assert_eq!(only_own(&rig, "jia", 0).managed_mux_panes(service), 3);
    assert_eq!(signed_in(&rig, Some("yi")).managed_mux_panes(service), 4);
}

#[test]
fn _9043_沒登入過節點就不篩() {
    let (rig, _) = mux_rig();
    three_and_one(&rig);
    let mut svc = signed_in(&rig, None);
    svc.keep_only_own(0);
    assert!(!svc.keeps_only_own());
    assert_eq!(svc.partner_rows().len(), 4);
    assert!(svc.is_own_window(&Procs(vec![(71, Some(5))]), 71, None));
}

#[test]
fn _9046_同一個人換了新節點_舊節點開的視窗還是他的_乙照樣看不到() {
    let (rig, _) = mux_rig();
    three_and_one(&rig);
    let os = Procs(vec![(71, Some(5))]);
    signed_in(&rig, Some("jia")).note_partners(&os, &[seen(71, None)]).unwrap();
    let mut svc = only_own(&rig, "jia2", 0);
    let mine = |svc: &FakeSvc| (svc.partner_rows().into_iter().map(|p| p.id).collect::<Vec<_>>(), svc.is_own_window(&os, 71, None), svc.is_own_window(&os, 0, Some("sid-1")));
    assert_eq!(mine(&svc), (vec![], false, false), "不知道是同一個人");
    svc.set_login_with(Some(("jia2".into(), vec!["jia2".into(), "jia".into()])));
    assert_eq!(mine(&svc), (vec!["1".into(), "2".into(), "3".into()], true, true));
    let mut fresh = only_own(&rig, "jia2", 0);
    fresh.set_login_with(Some(("jia2".into(), vec!["jia2".into(), "jia".into()])));
    assert!(fresh.is_own_window(&os, 71, None), "第一次問就要認得");
    svc.set_login_with(Some(("yi".into(), vec!["yi".into()])));
    assert_eq!(mine(&svc), (vec!["4".into()], false, false));
}
