//! #2479 C1b：清理、事件，與原始碼守門。
use super::*;
use crate::partner::id::{DisplayName, RawName};
use crate::partner::sessions::{PartnerStore, KEEP_MS, MAX_SESSIONS};
use std::collections::BTreeMap;

/// 直接放一列離線的（帶一把程序鍵，才不會被當成無鍵列）
fn put_offline(st: &mut State, id: &PartnerId, pid: u32, last_seen: u64) {
    let partner = Partner { id: id.clone(), display: DisplayName::new("x"), engine: Engine("claude".into()), presence: Presence::Offline { last_seen }, session: None, process: Some(proc(pid)), terminal: None };
    st.rows.insert(id.clone(), Row { partner, raw: RawName::new("x") });
}

#[test]
fn _2479_c1_保留180天_無鍵列不留_在線不清_離線時間不更新() {
    assert_eq!(KEEP_MS, 180 * 24 * 3_600_000);
    let dir = Dir::new();
    let ids = dir.go(1_000, vec![obs().with_session(S1).with_pid(1), obs(), obs().with_worker("w")]);
    let (keyed, keyless, worker) = (ids[0].clone(), ids[1].clone(), ids[2].clone());
    assert!(dir.d.get(&keyless).is_some(), "本輪看到的列就算沒有鍵也在");
    dir.go(2_000, Vec::new());
    assert!(dir.d.get(&keyless).is_none(), "沒看到又沒有鍵：丟掉");
    assert!(dir.d.get(&worker).is_some(), "只有穩定鍵也算有鍵");
    assert_eq!(dir.row(&keyed).presence, Presence::Offline { last_seen: 2_000 });
    dir.go(7_000, Vec::new());
    assert_eq!(dir.row(&keyed).presence, Presence::Offline { last_seen: 2_000 });
    assert_eq!(dir.row(&keyed).process, Some(proc(1)), "離線列的鍵保留");
    dir.go(1_000 + KEEP_MS - 1, Vec::new());
    assert_eq!(dir.owner(S1), Some(keyed.clone()));
    dir.go(1_000 + KEEP_MS, Vec::new());
    assert_eq!(dir.owner(S1), None, "對話滿 180 天沒看到");
    dir.go(2_000 + KEEP_MS - 1, Vec::new());
    assert!(dir.d.get(&keyed).is_some(), "列還差一毫秒");
    dir.go(2_000 + KEEP_MS, Vec::new());
    assert!(dir.d.get(&keyed).is_none() && dir.d.get(&worker).is_none());
    assert!(dir.state().workers.is_empty(), "列過期，穩定鍵跟著拿掉");
    // 一直在線的不清
    let dir = Dir::new();
    let id = dir.one(1_000, obs().with_session(S1).with_pid(1));
    assert_eq!(dir.one(1_000 + 3 * KEEP_MS, obs().with_session(S1).with_pid(1)), id);
    assert_eq!(dir.owner(S1), Some(id));
}

#[test]
fn _2479_c1_超過上限丟最舊() {
    assert_eq!(MAX_SESSIONS, 5000);
    let dir = Dir::new();
    {
        let mut st = dir.state();
        for i in 0..MAX_SESSIONS + 3 {
            // 分給很多位，每位不超過段數上限
            st.sessions.insert(sid(&format!("sess-{i:08}")), (p((i / 40) as u64), 1_000 + i as u64));
        }
    }
    dir.go(20_000, Vec::new());
    assert_eq!(dir.state().sessions.len(), MAX_SESSIONS);
    assert_eq!(dir.owner("sess-00000002"), None);
    assert!(dir.owner("sess-00000003").is_some());
    // 離線列
    let dir = Dir::new();
    {
        let mut st = dir.state();
        for i in 0..MAX_SESSIONS + 2 {
            put_offline(&mut st, &p(i as u64), i as u32 + 1, 1_000 + i as u64);
        }
    }
    dir.go(20_000, Vec::new());
    assert_eq!(dir.state().rows.len(), MAX_SESSIONS);
    assert!(dir.d.get(&p(1)).is_none());
    assert!(dir.d.get(&p(2)).is_some());
}

#[test]
fn _2479_c1_每位五十段上限_丟最舊並記事件() {
    let dir = Dir::new();
    {
        let mut st = dir.state();
        st.set_alias(&t(1), &p(1));
        for i in 0..53u64 {
            // 舊代號和正名名下的算同一位
            let who = if i < 30 { t(1) } else { p(1) };
            st.sessions.insert(sid(&format!("sess-a-{i:04}")), (who, 1_000 + i));
        }
        for i in 0..50u64 {
            st.sessions.insert(sid(&format!("sess-b-{i:04}")), (p(2), 10 + i));
        }
    }
    dir.go(2_000, Vec::new());
    assert_eq!(dir.state().sessions.len(), 100);
    assert_eq!(dir.owner("sess-a-0002"), None);
    assert!(dir.owner("sess-a-0003").is_some());
    assert!(dir.owner("sess-b-0000").is_some(), "沒超過的那位一段不少，即使比較舊");
    assert_eq!(dir.notes(), [DirectoryNote::Dropped(p(1), 3)]);
    // 後台記的那一份同樣每位最多 50 段
    let mut store = PartnerStore::default();
    let (one, two) = (p(1).to_string(), p(2).to_string());
    store.record("sess-other-01", &two, 1);
    for i in 0..53u64 {
        store.record(&format!("sess-a-{i:04}"), &one, 1_000 + i);
    }
    assert_eq!(store.sessions_of(&one).len(), 50);
    assert_eq!(store.get("sess-a-0002"), None);
    assert!(store.get("sess-a-0003").is_some());
    assert_eq!(store.sessions_of(&two), ["sess-other-01"]);
}

#[test]
fn _2479_c1_別名清理看正名_鏈中段沒有列也留() {
    let dir = Dir::new();
    {
        let mut st = dir.state();
        // 鏈：t1 → p2 → p3，只有 p3 有本機對話
        st.set_alias(&t(1), &p(2));
        st.set_alias(&p(2), &p(3));
        st.sessions.insert(sid(S1), (p(3), 1_000));
        // 誰都找不到
        st.set_alias(&t(4), &p(5));
        // 只有後台記著正名
        st.set_alias(&t(6), &p(7));
        st.store.record(S2, &p(7).to_string(), 1_000);
        // 後台記的還是舊代號
        st.set_alias(&p(8), &p(10));
        st.store.record(S9, &p(8).to_string(), 1_000);
        // 只有一列
        st.set_alias(&t(11), &p(12));
        put_offline(&mut st, &p(12), 1, 1_000);
    }
    assert_eq!(dir.d.canon(&t(4)), p(5), "前提");
    dir.go(2_000, Vec::new());
    assert_eq!(dir.d.canon(&t(1)), p(3));
    assert_eq!(dir.d.canon(&p(2)), p(3));
    assert_eq!(dir.d.canon(&t(4)), t(4));
    assert_eq!(dir.d.canon(&t(6)), p(7));
    assert_eq!(dir.d.canon(&p(8)), p(10));
    assert_eq!(dir.d.canon(&t(11)), p(12));
}

#[test]
fn _2479_c1_別名只經兩支寫_清理一處() {
    let directory = source(include_str!("../../directory.rs"));
    assert_eq!(directory.matches("self.aliases.insert(").count(), 2, "set_alias 與 load_alias");
    assert_eq!(directory.matches("self.aliases.remove(").count(), 1);
    assert_eq!(directory.matches("self.aliases.retain(").count(), 1);
    assert!(between(&directory, "fn prune_aliases(", "fn set_alias(").contains("self.aliases.retain("));
    for other in [".aliases.clear", ".aliases.extend", ".aliases.entry", ".aliases.get_mut", ".aliases.drain", "&mut self.aliases", "self.aliases ="] {
        assert!(!directory.contains(other), "別名表多了一種寫法：{other}");
    }
    assert!(directory.contains("    aliases: HashMap<PartnerId, PartnerId>,") && !directory.contains("pub(super) aliases:"), "欄位維持私有");
    assert!(!directory.lines().any(|l| l.trim_start().starts_with("mod ")), "子模組看得到私有欄位，不准開");
    // 清理那一支只能刪
    let dir = Dir::new();
    let mut st = dir.state();
    st.set_alias(&t(1), &p(2));
    st.set_alias(&t(3), &p(4));
    st.prune_aliases(&[t(1)]);
    assert_eq!(st.aliases().len(), 1);
    assert_eq!(st.aliases().get(&t(3)), Some(&p(4)));
}

#[test]
fn _2479_c1_清理只經prune_aliases() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let hits: BTreeMap<String, usize> = crate::settings::src_scan::prod_files(&root)
        .into_iter()
        .map(|(rel, prod)| (rel, source(&prod).matches("prune_aliases(").count()))
        .filter(|(_, n)| *n > 0)
        .collect();
    let want = BTreeMap::from([("partner/bind.rs".to_string(), 1), ("partner/directory.rs".to_string(), 1)]);
    assert_eq!(hits, want, "定義一處、呼叫一處");
    let dir = Dir::new();
    dir.state().set_alias(&t(4), &p(5));
    dir.go(10, Vec::new());
    assert_eq!(dir.d.canon(&t(4)), t(4), "寫入口真的有清");
}

#[test]
fn _2479_c1_ingest_不寫任何檔() {
    let banned = ["fs::", "File::", "OpenOptions", "atomic::", "save_if_dirty", "::load(", "retry_load"];
    let control = source(include_str!("../../sessions.rs"));
    assert!(control.contains("fs::") && control.contains("atomic::") && control.contains("save_if_dirty"), "前提：這些字樣抓得到讀寫檔");
    for file in [include_str!("../../bind.rs"), include_str!("../settle.rs"), include_str!("../notes.rs"), include_str!("../verdict.rs"), include_str!("../../directory.rs")] {
        let text = source(file);
        for word in banned {
            assert!(!text.contains(word), "寫入口不讀寫檔：{word}");
        }
    }
}

#[test]
fn _2479_c1_內容沒變不標髒() {
    let dir = Dir::new();
    let dirty = || std::mem::take(&mut dir.state().dirty);
    let window = |s: &str| obs().with_session(s).with_pid(1);
    dir.go(10, vec![window(S1)]);
    assert!(dirty(), "前提：新的一列要存");
    dir.go(20, vec![window(S1)]);
    assert!(!dirty(), "只更新最後看到的時間");
    dir.go(30, vec![window(S2)]);
    assert!(dirty());
    dir.go(40, Vec::new());
    assert!(dirty(), "轉離線");
    dir.go(50, Vec::new());
    assert!(!dirty());
}

#[test]
fn _2479_c1_事件不含名字與對話編號_不重複_上限兩百() {
    let dir = Dir::new();
    let secret = |pid: u32| obs().with_name("祕密名字").with_session("secret-session-1").with_pid(pid).with_term("secret-term").with_worker("secret-worker");
    dir.go(10, vec![secret(1)]);
    dir.go(20, vec![secret(1), secret(2)]);
    let mut all = dir.notes();
    dir.go(30, vec![secret(1), secret(2)]);
    assert!(dir.notes().is_empty(), "狀態沒變就沒有事件");
    dir.go(40, vec![obs().with_pid(1), obs().with_pid(2).with_term("secret-term")]);
    let other = || obs().with_session("secret-session-2").with_pid(3);
    dir.go(50, vec![other()]);
    dir.backend("secret-session-2", &p(9));
    {
        let mut st = dir.state();
        for i in 0..51u64 {
            st.sessions.insert(sid(&format!("secret-many-{i:04}")), (p(5), 40));
        }
    }
    dir.go(60, vec![other()]);
    for _ in 0..2 {
        assert_eq!(dir.d.ingest(&dir.token, dir.gen + 1, Vec::new(), 70), None);
    }
    all.extend(dir.notes());
    assert!(all.iter().any(|n| matches!(n, DirectoryNote::Minted(_))), "前提");
    assert!(all.iter().any(|n| matches!(n, DirectoryNote::Contested(_))), "前提");
    assert!(all.iter().any(|n| matches!(n, DirectoryNote::Switched { .. })), "前提");
    assert!(all.iter().any(|n| matches!(n, DirectoryNote::Aliased { .. })), "前提");
    assert!(all.iter().any(|n| matches!(n, DirectoryNote::Dropped(..))), "前提");
    assert_eq!(all.iter().filter(|n| **n == DirectoryNote::StaleWrite).count(), 1, "連續的過期寫入只留一筆");
    for line in all.iter().map(|n| n.to_string()) {
        assert!(line.is_ascii() && !line.contains("secret") && !line.contains(&['\n', '/', '\\'][..]), "{line}");
    }
    let dir = Dir::new();
    let ids = dir.go(10, (1..=205).map(|pid| obs().with_pid(pid)).collect());
    let notes = dir.notes();
    assert_eq!(notes.len(), 200);
    assert_eq!(notes.first(), Some(&DirectoryNote::Minted(ids[5].clone())), "丟最舊的");
    assert_eq!(notes.last(), Some(&DirectoryNote::Minted(ids[204].clone())));
}
