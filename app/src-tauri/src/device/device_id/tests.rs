use super::*;
use crate::auth::Protector;

/// 假的保護層：看得出有沒有經過它
struct Flip;
impl Protector for Flip {
    fn protect(&self, p: &[u8]) -> Result<Vec<u8>, String> {
        Ok(p.iter().map(|b| b ^ 0x5a).collect())
    }
    fn unprotect(&self, s: &[u8]) -> Result<Vec<u8>, String> {
        Ok(s.iter().map(|b| b ^ 0x5a).collect())
    }
}
struct Broken;
impl Protector for Broken {
    fn protect(&self, _: &[u8]) -> Result<Vec<u8>, String> {
        Err("不能用".into())
    }
    fn unprotect(&self, _: &[u8]) -> Result<Vec<u8>, String> {
        Err("不能用".into())
    }
}

#[test]
fn 認得的電腦_第一次記住_一樣的照常_不一樣就拒絕_忘記才重來() {
    let mut k = KnownPeers::default();
    assert_eq!(k.check("d", "pk1"), Tofu::New);
    k.remember("d", "工作機", "pk1", 1).unwrap();
    assert_eq!(k.check("d", "pk1"), Tofu::Same);
    assert_eq!(k.check("d", "pk2"), Tofu::Changed);
    assert_eq!(k.remember("d", "工作機", "pk2", 2).unwrap_err(), KEY_CHANGED, "換了就拒絕，不蓋掉");
    assert_eq!(k.peer("d").unwrap().sign_pub, "pk1");
    k.remember("d", "改名了", "pk1", 3).unwrap();
    assert_eq!((k.peer("d").unwrap().name.as_str(), k.peer("d").unwrap().first_seen_ms), ("改名了", 1), "同一把只更新名字");
    assert!(k.forget("d"));
    assert!(!k.forget("d"));
    assert_eq!(k.check("d", "pk2"), Tofu::New, "忘記之後才能重來");
}

#[test]
fn 被擋下_對不上就記一筆_列表帶_blocked_忘記或原本那把又連上就清掉_沒對不上不帶() {
    let (pk1, pk2, pk3) = (real_pub(1), real_pub(2), real_pub(3));
    let mut k = KnownPeers::default();
    k.remember("d", "工作機", &pk1, 1).unwrap();
    k.remember("ok", "辦公室", &real_pub(9), 1).unwrap();
    let blocked_of = |k: &KnownPeers, n: &str| phone_known_view(k)["peers"].as_array().unwrap().iter().find(|p| p["node"] == n).unwrap().get("blocked").cloned();
    assert_eq!(blocked_of(&k, "d"), None, "沒有對不上：不帶這個鍵");
    assert!(!k.mark_blocked("d", &pk1), "同一把不算對不上，不記");
    assert!(!k.mark_blocked("沒有", &pk2), "沒記住的電腦不記");
    assert!(k.mark_blocked("d", &pk2), "對不上：記一筆");
    assert!(!k.mark_blocked("d", &pk2), "同一把新的再來不重複寫");
    assert_eq!(blocked_of(&k, "d"), Some(serde_json::json!(true)), "對不上：列表有 blocked");
    assert_eq!(blocked_of(&k, "ok"), None, "別台不受影響");
    // 不放寬：記錄之後照樣拒絕、記住的公鑰不變、確認與答題紀錄不動
    assert_eq!(k.check("d", &pk2), Tofu::Changed);
    assert_eq!(k.remember("d", "工作機", &pk2, 5).unwrap_err(), KEY_CHANGED);
    assert_eq!(k.peer("d").unwrap().sign_pub, pk1);
    // 存讀一致；只存指紋、不存原始公鑰；沒被擋的檔案格式不多出欄位
    let d = tempfile::tempdir().unwrap();
    k.save(d.path()).unwrap();
    let back = KnownPeers::load(d.path()).unwrap();
    assert_eq!(back.peer("d").unwrap().blocked_fp.as_deref(), Some(fingerprint(&pk2).as_str()));
    let text = std::fs::read_to_string(d.path().join(KNOWN_FILE)).unwrap();
    assert_eq!(text.matches("blocked_fp").count(), 1, "只有被擋下的那台有這欄");
    assert!(!text.contains(&pk2), "新的公鑰原始字串不落檔");
    // 原本那把又連上（Same）：清掉
    k.remember("d", "工作機", &pk1, 6).unwrap();
    assert_eq!(blocked_of(&k, "d"), None, "換回原本的金鑰：不再帶 blocked");
    // 忘記：整筆沒了，重新認之後也不帶
    assert!(k.mark_blocked("d", &pk3));
    assert!(k.forget("d"));
    k.remember("d", "工作機", &pk3, 7).unwrap();
    assert_eq!(blocked_of(&k, "d"), None, "重新認過之後不帶 blocked");
    // 手機把答錯兩次擋住的也帶 blocked（畫面同一顆「重新認這台」）
    k.pick_block("ok");
    assert_eq!(blocked_of(&k, "ok"), Some(serde_json::json!(true)));
    // 舊檔沒有這欄＝沒被擋
    let old: KnownPeers = serde_json::from_str(r#"{"peers":[{"node":"p","name":"n","sign_pub":"pk","first_seen_ms":1}]}"#).unwrap();
    assert_eq!(old.peer("p").unwrap().blocked_fp, None);
}

/// 合法的設備公鑰（和 `public_b64` 同一種編法：URL-safe、不補等號，32 位元組）
fn real_pub(n: u8) -> String {
    B64.encode([n; 32])
}

#[test]
fn 被擋下_寫入前驗證格式_格式錯不寫_長度錯不寫_合法才寫() {
    let (pk1, pk2) = (real_pub(1), real_pub(2));
    let mut k = KnownPeers::default();
    k.remember("d", "工作機", &pk1, 1).unwrap();
    for bad in ["", "pk2", "不是 base64!!", "AAAA", &B64.encode([7u8; 31]), &B64.encode([7u8; 33]), &B64.encode([7u8; 64]), &format!("{pk2}=="), &format!("{pk2}\n")] {
        assert!(!valid_sign_pub(bad), "{bad:?} 不合格");
        assert!(!k.mark_blocked("d", bad), "{bad:?}：格式或長度錯，不寫");
    }
    assert_eq!(k.peer("d").unwrap().blocked_fp, None, "不合格的一筆都沒寫進去");
    assert!(valid_sign_pub(&pk2));
    assert!(k.mark_blocked("d", &pk2), "合法才寫");
    assert_eq!(k.peer("d").unwrap().blocked_fp.as_deref(), Some(fingerprint(&pk2).as_str()));
    assert_eq!(k.check("d", "pk2"), Tofu::Changed, "照樣拒絕");
}

#[cfg(feature = "gui")]
#[test]
fn 被擋下_電腦的設定頁列表也帶_blocked_只在對不上時() {
    let d = tempfile::tempdir().unwrap();
    let mut k = KnownPeers::default();
    k.remember("a", "甲", &real_pub(1), 1).unwrap();
    k.remember("b", "乙", &real_pub(2), 1).unwrap();
    k.save(d.path()).unwrap();
    let has = |n: &str| live::view(d.path()).unwrap()["peers"].as_array().unwrap().iter().find(|p| p["node"] == n).unwrap().get("blocked").is_some();
    assert!(!has("a") && !has("b"));
    assert!(!live::mark_blocked(d.path(), "a", "pkX").unwrap(), "格式不對不寫");
    assert!(!has("a"));
    assert!(live::mark_blocked(d.path(), "a", &real_pub(5)).unwrap());
    assert!(has("a") && !has("b"));
    assert!(!live::mark_blocked(d.path(), "a", &real_pub(1)).unwrap(), "同一把原本的不記");
    assert!(live::forget(d.path(), "a").unwrap());
    assert!(!has_any(d.path(), "a"));
    fn has_any(dir: &Path, n: &str) -> bool { live::view(dir).unwrap()["peers"].as_array().unwrap().iter().any(|p| p["node"] == n) }
}

#[test]
fn 認得的電腦_存讀一致_沒有檔案是空的_壞了回錯誤不洗掉() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(KnownPeers::load(d.path()).unwrap(), KnownPeers::default());
    let mut k = KnownPeers::default();
    k.remember("d", "工作機", "pk", 5).unwrap();
    k.save(d.path()).unwrap();
    assert_eq!(KnownPeers::load(d.path()).unwrap(), k);
    std::fs::write(d.path().join(KNOWN_FILE), "{壞").unwrap();
    assert!(KnownPeers::load(d.path()).is_err());
}

#[test]
fn 指紋_十六個小寫十六進位_公鑰不同就不同() {
    let f = fingerprint("pk1");
    assert_eq!(f.len(), 16);
    assert!(f.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
    assert_ne!(f, fingerprint("pk2"));
}

/// #1745：打字不再問本人，舊檔裡每台的 input_no_ask／input_confirmed／input_always_ask 讀進來直接忽略，其他欄位照常、下次存檔就消失
#[test]
fn 舊檔裡打字確認的欄位_讀得進來_直接忽略_下次存檔就消失() {
    let old: KnownPeers = serde_json::from_str(r#"{"peers":[{"node":"d","name":"n","sign_pub":"pk","first_seen_ms":1,"input_no_ask":true,"input_confirmed":true,"input_always_ask":true,"login_ok":true}]}"#).unwrap();
    let p = old.peer("d").unwrap();
    assert_eq!((p.name.as_str(), p.sign_pub.as_str(), p.login_ok), ("n", "pk", true), "其他欄位照常");
    let text = serde_json::to_string(&old).unwrap();
    for gone in ["input_no_ask", "input_confirmed", "input_always_ask"] {
        assert!(!text.contains(gone), "{gone} 存檔後就沒有了：{text}");
    }
}

#[test]
fn 允許替這台登入_預設不允許_舊檔也不允許_記住同一把不會蓋掉_忘記就重來() {
    let mut k = KnownPeers::default();
    k.remember("p", "手機", "pk", 1).unwrap();
    assert!(!k.login_ok("p"), "第一次記住（例如看過畫面）：不允許");
    assert!(!k.login_ok("沒有"));
    assert!(!k.set_login_ok("p", true, None), "打開一定要帶給本人看過的公鑰");
    assert!(!k.set_login_ok("p", true, Some("別把")), "確認框開著時換了金鑰：不改");
    assert!(!k.login_ok("p"));
    assert!(k.set_login_ok("p", true, Some("pk")));
    assert!(!k.set_login_ok("沒有", true, Some("pk")), "不認得的不能設");
    k.remember("p", "改名", "pk", 2).unwrap();
    assert!(k.login_ok("p"), "同一把再看到一次：設定不變");
    k.forget("p");
    k.remember("p", "手機", "pk", 3).unwrap();
    assert!(!k.login_ok("p"), "忘記之後重新記住：又不允許");
    let old: KnownPeers = serde_json::from_str(r#"{"peers":[{"node":"p","name":"n","sign_pub":"pk","first_seen_ms":1,"input_no_ask":true}]}"#).unwrap();
    assert!(!old.login_ok("p"), "0.2.13 的檔：不允許");
}

#[test]
fn 手機確認指紋_要完全一樣才記_舊檔是沒確認_第一次記住是沒確認() {
    let mut k = KnownPeers::default();
    k.remember("pc", "工作機", "pk", 1).unwrap();
    assert!(!phone_input_allowed(k.peer("pc")) && !phone_input_allowed(None), "沒確認、沒記住都不能打字");
    let fp = fingerprint("pk");
    assert!(!k.confirm("pc", &fp[..8], 9), "只有前 8 碼不算");
    assert!(!k.confirm("pc", &fingerprint("別把"), 9), "別把公鑰的指紋不算");
    assert!(!k.confirm("zz", &fp, 9), "沒記住的電腦不算");
    assert_eq!(k.peer("pc").unwrap().confirmed_at, None);
    assert!(k.confirm("pc", &fp, 9));
    assert_eq!(k.peer("pc").unwrap().confirmed_at, Some(9));
    assert!(phone_input_allowed(k.peer("pc")));
    // 同一把再記住不會蓋掉確認；忘記之後重來又是沒確認
    k.remember("pc", "新名字", "pk", 20).unwrap();
    assert!(phone_input_allowed(k.peer("pc")));
    assert!(k.forget("pc"));
    k.remember("pc", "工作機", "pk", 30).unwrap();
    assert!(!phone_input_allowed(k.peer("pc")));
    let old: KnownPeers = serde_json::from_str(r#"{"peers":[{"node":"d","name":"n","sign_pub":"pk","first_seen_ms":1}]}"#).unwrap();
    assert_eq!(old.peer("d").unwrap().confirmed_at, None, "舊檔沒有這欄：沒確認");
    let back: KnownPeers = serde_json::from_str(&serde_json::to_string(&k).unwrap()).unwrap();
    assert_eq!(back, k);
}

#[test]
fn 手機的認得的電腦列表_沒確認的不帶指紋_確認過的才帶() {
    let mut k = KnownPeers::default();
    k.remember("pc", "工作機", "pk", 1).unwrap();
    k.remember("pc2", "辦公室", "pk2", 1).unwrap();
    let v = phone_known_view(&k);
    let p = &v["peers"][0];
    assert_eq!((p["name"].as_str(), p["node"].as_str(), p["confirmed"].as_bool()), (Some("工作機"), Some("pc"), Some(false)));
    assert_eq!(p.as_object().unwrap().len(), 4, "沒確認的：只有 node／name／confirmed／first_seen_ms");
    assert_eq!(p["first_seen_ms"].as_u64(), Some(1));
    assert!(p.get("fp").is_none() && p.get("fp8").is_none());
    let fp = fingerprint("pk2");
    assert!(k.confirm("pc2", &fp, 5));
    let v = phone_known_view(&k);
    let q = &v["peers"][1];
    assert_eq!(q["fp"].as_str(), Some(fp.as_str()), "確認過的帶完整指紋");
    assert!(q.get("fp8").is_none());
    assert_eq!(v["peers"][0].get("fp"), None, "沒確認的仍然沒有");
    let text = v.to_string();
    assert!(!text.contains("\"pk\"") && !text.contains("\"pk2\"") && !text.contains(&fingerprint("pk")), "不含公鑰、沒確認那台的指紋：{text}");
    let g = fp_grouped("pk");
    assert_eq!(g.split(' ').count(), 4);
    assert_eq!(g.replace(' ', ""), fingerprint("pk"));
}

#[test]
fn 守門_手機確認與忘記只有兩個命令能叫_橋_收發室不碰() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let rs = std::fs::read_to_string(root.join("android/android.rs")).unwrap().replace("\r\n", "\n");
    let code = &crate::settings::src_scan::prod_source(&rs);
    let owners = |pat: &str| -> Vec<String> { code.match_indices(pat).map(|(i, _)| owner_at(code, i)).collect() };
    let confirm = owners("live::confirm(");
    assert!(!confirm.is_empty() && confirm.iter().all(|f| f == "android_known_confirm" || f == "android_known_scan_confirm"), "{confirm:?}");
    let forget = owners("live::forget(");
    assert!(!forget.is_empty() && forget.iter().all(|f| f == "android_known_forget"), "{forget:?}");
    for f in ["bridge/mod.rs", "bridge/launcher.rs", "cli/mod.rs", "headless.rs", "view/view_d.rs", "view/view_remote.rs", "relay.rs"] {
        if let Ok(s) = std::fs::read_to_string(root.join(f)) {
            let s = crate::settings::src_scan::prod_source(&s).to_string();
            assert!(!s.contains("live::confirm(") && !s.contains("known.confirm("), "{f} 不能確認指紋");
        }
    }
    let lib = crate::settings::src_scan::module_source("lib.rs").to_string();
    let lib = &crate::settings::src_scan::prod_source(&lib);
    assert!(!lib.contains("live::confirm("), "lib.rs 不能確認指紋");
}

/// 這個位置落在哪個函式裡（往前找最近的 fn 宣告）
fn owner_at(code: &str, i: usize) -> String {
    let before = &code[..i];
    let start = ["\npub async fn ", "\npub fn ", "\nasync fn ", "\nfn ", "\npub(super) async fn ", "\npub(super) fn "].iter().filter_map(|p| before.rfind(p).map(|at| (at, p.len()))).max();
    match start {
        Some((at, len)) => before[at + len..].chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect(),
        None => String::new(),
    }
}

#[test]
fn 守門_忘記只有本機設定頁能叫_記住只有收到請求時() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let lib = crate::settings::src_scan::module_source("lib.rs").to_string();
    let lib = &crate::settings::src_scan::prod_source(&lib);
    let fns = |pat: &str| -> Vec<String> {
        lib.match_indices(pat)
            .map(|(i, _)| {
                let before = &lib[..i];
                let f = before.rfind("\nasync fn ").max(before.rfind("\nfn ")).unwrap();
                before[f..].trim_start_matches('\n').trim_start_matches("async ").trim_start_matches("fn ").chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect()
            })
            .collect()
    };
    assert!(fns("device_id::live::forget(").iter().all(|f| f == "device_known_forget"), "忘記只能從設定頁的命令");
    let login_ok = fns("device_id::live::set_login_ok(");
    assert!(!login_ok.is_empty() && login_ok.iter().all(|f| f == "device_known_login_ok"), "允許替這台登入只能從設定頁的命令：{login_ok:?}");
    assert_eq!(lib.matches("set_login_ok(").count(), 2, "lib.rs 只有設定頁的命令會改（打開、關掉各一處）");
    // 「已擋下」只在已經拒絕連線的兩處記（看的那台的 LiveBackend::block、被看的那台的輪詢，後者在不掛 gui 的 view_poll，#2862），記下不放行
    assert_eq!(lib.matches("live::mark_blocked(").count() + include_str!("../../view/view_poll.rs").matches("live::mark_blocked(").count(), 2, "只有兩處拒絕連線之後會記");
    assert!(lib.contains("fn block(&self, node: &str, sign_pub: &str)"));
    let see = fns("device_id::live::see(");
    assert!(!see.is_empty() && see.iter().all(|f| f == "start_remote_view" || f == "view_backend_see") && { let p = include_str!("../../view/view_poll.rs"); p.contains("live::see(") && p.match_indices("live::see(").all(|(i, _)| owner_at(p, i) == "run_view_poller") }, "記住只在收到請求（T，輪詢主體 run_view_poller）或看的那台驗過 T 的簽章時：{see:?}");
    for f in ["bridge/mod.rs", "bridge/launcher.rs", "cli/mod.rs", "headless.rs"] {
        let s = std::fs::read_to_string(root.join(f)).unwrap();
        assert!(!s.contains("live::forget") && !s.contains("live::see") && !s.contains("set_login_ok") && !s.contains("mark_blocked"), "{f} 不能改認得的電腦");
    }
}

// ---- 手機：四選一的固定選項、答錯的限制 ----

/// 固定亂數（不同種子給不同序列）
fn xs(seed: u64) -> impl FnMut(&mut [u8]) {
    let mut s = (seed << 1) | 1;
    move |buf: &mut [u8]| {
        for b in buf.iter_mut() {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            *b = (s >> 24) as u8;
        }
    }
}

fn pick_of(k: &mut KnownPeers, node: &str, seed: u64) -> (PickSet, bool) {
    k.ensure_pick(node, |fp| Ok(crate::known_pick::make_options(fp, xs(seed)))).unwrap().unwrap()
}

fn one_peer() -> KnownPeers {
    let mut k = KnownPeers::default();
    k.remember("pc", "工作機", "pk", 1).unwrap();
    k
}

#[test]
fn 固定選項_每台只出一次_同一組同一順序_存檔讀回一樣_忘記再記住才重出() {
    let mut k = one_peer();
    assert!(k.peer("pc").unwrap().pick.is_none(), "新記住的：還沒有選項");
    assert_eq!(k.ensure_pick("沒有", |_| Ok((Vec::new(), 0))), Ok(None), "沒記住的不出");
    assert_eq!(k.ensure_pick("pc", |_| Err("系統亂數不可用".to_string())), Err("系統亂數不可用".to_string()), "取不到亂數：回錯誤、不存");
    assert!(k.peer("pc").unwrap().pick.is_none());
    let (a, created) = pick_of(&mut k, "pc", 1);
    assert!(created);
    assert_eq!(a.options.len(), 4);
    assert_eq!(a.options[a.answer], fp_grouped("pk"));
    for seed in 2..30u64 {
        let (b, again) = pick_of(&mut k, "pc", seed);
        assert!(!again, "已經有了就不再產生");
        assert_eq!(b, a, "每次都是同一組、同一個順序");
    }
    let d = tempfile::tempdir().unwrap();
    k.save(d.path()).unwrap();
    let mut back = KnownPeers::load(d.path()).unwrap();
    assert_eq!(back, k);
    assert_eq!(pick_of(&mut back, "pc", 99), (a.clone(), false), "重開 App 讀回的還是同一組");
    k.remember("pc", "改名", "pk", 5).unwrap();
    assert_eq!(k.peer("pc").unwrap().pick, Some(a.clone()), "同一把再看到：選項不變");
    assert!(k.forget("pc"));
    k.remember("pc", "工作機", "pk", 9).unwrap();
    assert!(k.peer("pc").unwrap().pick.is_none(), "忘記再記住：重新來過");
    let (b, created) = pick_of(&mut k, "pc", 77);
    assert!(created && b != a, "重出一組新的");
    // 檔案被改壞（不是四個、或答案位置不是這把公鑰的指紋）就重出
    k.peers[0].pick.as_mut().unwrap().options.truncate(3);
    assert!(pick_of(&mut k, "pc", 5).1);
    let bad_answer = (k.peers[0].pick.as_ref().unwrap().answer + 1) % 4;
    k.peers[0].pick.as_mut().unwrap().answer = bad_answer;
    assert!(pick_of(&mut k, "pc", 6).1);
    let ok = k.peers[0].pick.clone().unwrap();
    assert_eq!(ok.options[ok.answer], fp_grouped("pk"));
}

#[test]
fn 答錯_第一次鎖十分鐘_第二次擋住_只有忘記才重來() {
    let mut k = one_peer();
    let now = 1_000_000u64;
    assert_eq!(k.pick_gate("pc", now), Some(PickGate::Open));
    assert_eq!(k.pick_gate("沒有", now), None);
    assert!(k.pick_record_wrong("pc", now));
    assert_eq!(k.pick_gate("pc", now), Some(PickGate::Locked { minutes: 10 }));
    assert_eq!(k.pick_gate("pc", now + 3 * 60_000), Some(PickGate::Locked { minutes: 7 }));
    assert_eq!(k.pick_gate("pc", now + PICK_LOCK_MS - 1), Some(PickGate::Locked { minutes: 1 }));
    assert_eq!(k.pick_gate("pc", now + PICK_LOCK_MS), Some(PickGate::Open), "十分鐘過了可以再試");
    assert_eq!(k.peer("pc").unwrap().pick_wrong, 1, "答錯的次數還記著");
    let later = now + PICK_LOCK_MS + 5;
    assert!(k.pick_record_wrong("pc", later));
    assert_eq!(k.peer("pc").unwrap().pick_wrong, 2);
    for t in [later, later + PICK_LOCK_MS, later + 365 * 24 * 3_600_000, 0] {
        assert_eq!(k.pick_gate("pc", t), Some(PickGate::Blocked), "第二次錯之後任何時候都擋住");
    }
    assert!(!k.pick_record_wrong("沒有", 1));
    assert!(k.pick_record_wrong("pc", later + 1));
    assert_eq!(k.peer("pc").unwrap().pick_wrong, 2, "不會再往上加");
    assert!(!k.confirm("pc", &fingerprint("pk"), later + 365 * 24 * 3_600_000), "擋住的不能記住");
    assert!(k.forget("pc"));
    k.remember("pc", "工作機", "pk", 3).unwrap();
    let p = k.peer("pc").unwrap();
    assert_eq!((p.pick_wrong, p.pick_lock_set_ms, p.pick_lock_until_ms), (0, None, None), "忘記再記住：全部重來");
    assert_eq!(k.pick_gate("pc", later), Some(PickGate::Open));
}

#[test]
fn 都不一樣_直接擋住_不用等第二次() {
    let mut k = one_peer();
    assert!(k.pick_block("pc"));
    assert_eq!(k.pick_gate("pc", 5), Some(PickGate::Blocked));
    assert_eq!(k.peer("pc").unwrap().pick_wrong, PICK_WRONG_LIMIT);
    assert!(!k.pick_block("沒有"));
    assert!(!k.confirm("pc", &fingerprint("pk"), 9));
    assert_eq!(k.peer("pc").unwrap().confirmed_at, None);
}

#[test]
fn 確認成功清掉答錯紀錄_鎖住中不能確認() {
    let mut k = one_peer();
    let fp = fingerprint("pk");
    assert!(k.pick_record_wrong("pc", 1_000));
    assert!(!k.confirm("pc", &fp, 1_001), "鎖住中，即使有過關的題目也不記");
    assert_eq!(k.peer("pc").unwrap().confirmed_at, None);
    let after = 1_000 + PICK_LOCK_MS;
    assert!(k.confirm("pc", &fp, after));
    let p = k.peer("pc").unwrap();
    assert_eq!((p.pick_wrong, p.pick_lock_set_ms, p.pick_lock_until_ms, p.confirmed_at), (0, None, None, Some(after)));
    assert_eq!(k.pick_gate("pc", after), Some(PickGate::Open));
}

#[test]
fn 手機時鐘被往回撥_鎖還是鎖著() {
    let mut k = one_peer();
    let set = 5_000_000u64;
    assert!(k.pick_record_wrong("pc", set));
    for t in [set - 1, set - 1_000_000, 0] {
        assert!(matches!(k.pick_gate("pc", t), Some(PickGate::Locked { .. })), "時間 {t}：比鎖住那刻還早，還是鎖著");
    }
    assert_eq!(k.pick_gate("pc", set - 1_000_000), Some(PickGate::Locked { minutes: 27 }), "剩餘時間照實算（進位到整分鐘）");
    assert!(!k.confirm("pc", &fingerprint("pk"), set - 5));
    assert_eq!(k.pick_gate("pc", set + PICK_LOCK_MS), Some(PickGate::Open));
}

#[test]
fn 舊檔沒有選項與答錯欄位_照常讀得進來() {
    let old: KnownPeers = serde_json::from_str(r#"{"peers":[{"node":"d","name":"n","sign_pub":"pk","first_seen_ms":1,"confirmed_at":5}]}"#).unwrap();
    let p = old.peer("d").unwrap();
    assert_eq!((p.pick.clone(), p.pick_wrong, p.pick_lock_set_ms, p.pick_lock_until_ms), (None, 0, None, None));
    assert_eq!(old.pick_gate("d", 1), Some(PickGate::Open));
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join(KNOWN_FILE), r#"{"peers":[{"node":"d","name":"n","sign_pub":"pk","first_seen_ms":1}]}"#).unwrap();
    assert_eq!(KnownPeers::load(d.path()).unwrap().peers.len(), 1);
}

#[test]
fn 給畫面的列表不帶選項_答案_次數_鎖() {
    let mut k = one_peer();
    k.remember("pc2", "辦公室", "pk2", 1).unwrap();
    let (a, _) = pick_of(&mut k, "pc", 1);
    let (b, _) = pick_of(&mut k, "pc2", 2);
    k.pick_record_wrong("pc", 100);
    k.pick_block("pc2");
    assert!(!k.confirm("pc2", &fingerprint("pk2"), 1), "擋住的不會被確認");
    let full = phone_known_view(&k).to_string();
    // 擋住的那台列表只多一個 "blocked": true（#1860 C，畫面出「重新認這台」）；鎖的時間、答錯次數、選項都不進列表
    assert_eq!(full.matches("\"blocked\":true").count(), 1, "只有擋住的那台帶 blocked：{full}");
    let text = full.replace("\"blocked\":true", "");   // 拿掉這個唯一允許的鍵，其餘照原本的禁字檢查（blocked 本身含 lock）
    for bad in ["options", "answer", "pick", "lock", "wrong"] {
        assert!(!text.contains(bad), "列表不能有 {bad}：{text}");
    }
    for o in a.options.iter().chain(b.options.iter()) {
        assert!(!text.contains(o.as_str()), "列表不能有選項 {o}");
    }
    assert_eq!(phone_known_view(&k)["peers"][0].as_object().unwrap().len(), 4, "node、name、confirmed、first_seen_ms（沒確認不帶指紋）");
}

/// 這個位置落在哪個方法裡（縮排四格的 fn）
fn method_at(code: &str, i: usize) -> String {
    let before = &code[..i];
    let start = ["\n    pub fn ", "\n    fn "].iter().filter_map(|p| before.rfind(p).map(|at| (at, p.len()))).max();
    match start {
        Some((at, len)) => before[at + len..].chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect(),
        None => String::new(),
    }
}

fn rs_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            rs_files(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

#[test]
fn 守門_答錯次數與鎖只有答題_確認_忘記三條路能寫_別的檔案碰不到() {
    let src = include_str!("../device_id.rs").replace("\r\n", "\n");
    let code = &crate::settings::src_scan::prod_source(&src);
    let mut n = 0;
    for field in [".pick_wrong = ", ".pick_lock_set_ms = ", ".pick_lock_until_ms = "] {
        for (i, _) in code.match_indices(field) {
            n += 1;
            let o = method_at(code, i);
            assert!(["confirm", "pick_record_wrong", "pick_block"].contains(&o.as_str()), "{field}被 {o} 寫了");
        }
    }
    assert!(n >= 6, "至少三個欄位各被寫到：{n}");
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    rs_files(&root, &mut files);
    for f in files {
        let name = f.file_name().unwrap().to_string_lossy().to_string();
        if name == "device_id.rs" || f.to_string_lossy().replace('\\', "/").contains("/device_id/") {
            continue;
        }
        let s = std::fs::read_to_string(&f).unwrap().replace("\r\n", "\n");
        let s = &crate::settings::src_scan::prod_source(&s);
        assert!(!s.contains(".pick_wrong") && !s.contains(".pick_lock") && !s.contains("pick_wrong:"), "{name} 不能碰答錯次數與鎖");
        if name != "android.rs" {
            assert!(!s.contains("pick_record_wrong(") && !s.contains("pick_block(") && !s.contains("pick_prepare("), "{name} 不能叫四選一的紀錄");
        }
    }
}
#[test]
fn 金鑰_第一次建_之後讀回同一把_檔案裡不是明文() {
    let d = tempfile::tempdir().unwrap();
    let a = load_or_create(d.path(), &Flip).unwrap();
    let b = load_or_create(d.path(), &Flip).unwrap();
    assert_eq!(a.public_b64(), b.public_b64());
    let raw = B64.decode(std::fs::read_to_string(d.path().join(KEY_FILE)).unwrap()).unwrap();
    assert!(Ed25519KeyPair::from_pkcs8(&raw).is_err(), "存的是包過的");
}

#[cfg(unix)]
#[test]
fn 金鑰檔_建立後只有本人讀得到() {
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    load_or_create(d.path(), &Flip).unwrap();
    let mode = std::fs::metadata(d.path().join(KEY_FILE)).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode, 0o600, "{mode:o}");
    // 暫存檔建立時就是 0600、不是事後改：write_private 搬到 util/private_fs.rs 後，這項在那邊的 tests 守（#2863）
}

#[test]
fn 金鑰_解不開時回錯誤_不蓋掉() {
    let d = tempfile::tempdir().unwrap();
    load_or_create(d.path(), &Flip).unwrap();
    let before = std::fs::read(d.path().join(KEY_FILE)).unwrap();
    assert!(load_or_create(d.path(), &Broken).is_err());
    assert_eq!(std::fs::read(d.path().join(KEY_FILE)).unwrap(), before);
    std::fs::write(d.path().join(KEY_FILE), "不是 base64!!").unwrap();
    assert!(load_or_create(d.path(), &Flip).is_err());
}

// ---- 手機：系統金鑰庫保護（用假的金鑰庫）----
use crate::android_keywrap::{fake::FakeKeystore, KeyWrap, PREFIX as AK_PREFIX};

fn raw_file(d: &Path) -> Vec<u8> {
    B64.decode(std::fs::read_to_string(d.join(KEY_FILE)).unwrap().trim()).unwrap()
}

#[test]
fn 手機金鑰_新裝置直接產包過的檔_讀回同一把() {
    let d = tempfile::tempdir().unwrap();
    let ks = FakeKeystore::default();
    let a = load_or_create(d.path(), &KeyWrap(ks.clone())).unwrap();
    assert!(raw_file(d.path()).starts_with(AK_PREFIX), "檔案是包過的");
    let b = load_or_create(d.path(), &KeyWrap(ks)).unwrap();
    assert_eq!(a.public_b64(), b.public_b64());
}

#[test]
fn 手機金鑰_舊明文檔遷移_公鑰不變_舊內容不留() {
    let d = tempfile::tempdir().unwrap();
    // 舊版：明文（PlainFile）存的
    let old = load_or_create(d.path(), &crate::auth::PlainFile).unwrap();
    let plain_bytes = raw_file(d.path());
    assert!(Ed25519KeyPair::from_pkcs8(&plain_bytes).is_ok(), "舊檔是明文");
    let k = load_or_create(d.path(), &KeyWrap(FakeKeystore::default())).unwrap();
    assert_eq!(old.public_b64(), k.public_b64(), "公鑰不變");
    let now = raw_file(d.path());
    assert!(now.starts_with(AK_PREFIX), "已改存包過的");
    assert!(!now.windows(plain_bytes.len()).any(|w| w == plain_bytes.as_slice()), "新檔不含明文");
    let leftovers: Vec<_> = std::fs::read_dir(d.path()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
    assert_eq!(leftovers, vec![KEY_FILE.to_string()], "沒有留下暫存檔：{leftovers:?}");
    // 再讀一次還是同一把，且不再重寫
    let again = load_or_create(d.path(), &KeyWrap(FakeKeystore::default())).unwrap();
    assert_eq!(again.public_b64(), old.public_b64());
    assert_eq!(raw_file(d.path()), now);
}

#[test]
fn 舊檔覆寫_換掉之前先把舊內容蓋成零() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("k");
    std::fs::write(&p, b"old-secret-old-secret").unwrap();
    let hold = std::fs::File::open(&p).unwrap(); // 抓著舊 inode，換名後還讀得到舊的那份內容
    replace_scrubbed(&p, b"new").unwrap();
    assert_eq!(std::fs::read(&p).unwrap(), b"new");
    use std::io::Read;
    let mut left = Vec::new();
    let mut h = hold;
    h.read_to_end(&mut left).unwrap();
    assert!(left.iter().all(|b| *b == 0), "舊 inode 的內容已蓋成零");
}

#[test]
fn 舊檔換檔_換名之前失敗_舊檔原樣還讀得到() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().join("k");
    std::fs::write(&p, b"old-secret-old-secret").unwrap();
    // 暫存檔的位置先被一個資料夾占住：新內容寫不進去、走不到換名
    std::fs::create_dir(format!("{}.{}.new", p.display(), std::process::id())).unwrap();
    assert!(replace_scrubbed(&p, b"new").is_err());
    assert_eq!(std::fs::read(&p).unwrap(), b"old-secret-old-secret", "沒換成功就不能動到舊檔（不能變成一檔零）");
}

#[test]
fn 手機金鑰_包裝金鑰確定不見了_重產新的設備金鑰() {
    let d = tempfile::tempdir().unwrap();
    let ks = FakeKeystore::default();
    let a = load_or_create(d.path(), &KeyWrap(ks.clone())).unwrap();
    ks.lost.store(true, std::sync::atomic::Ordering::SeqCst);
    let b = load_or_create(d.path(), &KeyWrap(ks.clone())).unwrap();
    assert_ne!(a.public_b64(), b.public_b64(), "身分換了");
    assert!(raw_file(d.path()).starts_with(AK_PREFIX), "新檔是包過的");
    // 金鑰庫恢復後讀回的是新的那把
    ks.lost.store(false, std::sync::atomic::Ordering::SeqCst);
    assert_eq!(load_or_create(d.path(), &KeyWrap(ks)).unwrap().public_b64(), b.public_b64());
}

#[test]
fn 手機金鑰_暫時失敗不覆蓋() {
    let d = tempfile::tempdir().unwrap();
    let ks = FakeKeystore::default();
    load_or_create(d.path(), &KeyWrap(ks.clone())).unwrap();
    let before = std::fs::read(d.path().join(KEY_FILE)).unwrap();
    ks.busy.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(load_or_create(d.path(), &KeyWrap(ks)).is_err());
    assert_eq!(std::fs::read(d.path().join(KEY_FILE)).unwrap(), before);
}

#[test]
fn 手機的設備金鑰不能讓別台看() {
    let d = tempfile::tempdir().unwrap();
    load_or_create(d.path(), &KeyWrap(FakeKeystore::default())).unwrap();
    assert!(!crate::keystore::device_key_sealed(d.path()), "手機的前綴不是 Linux 金鑰庫那種");
    if cfg!(target_os = "android") {
        assert!(!can_be_viewed_here(d.path()));
    }
    let src = include_str!("../device_id.rs");
    let f = src.split("pub fn can_be_viewed_here(").nth(1).unwrap().split("}").next().unwrap();
    assert!(f.contains("!cfg!(target_os = \"android\")"), "手機寫死不能被看");
}

#[test]
fn 平台值_手機是_android_其他是_desktop() {
    assert_eq!(platform(), if cfg!(target_os = "android") { "android" } else { "desktop" });
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    let call = lib.matches("#[cfg(not(desktop))]\n        start_device_key_publish(").count();   // 縮排 8 格：setup 閉包搬到 lib/setup.rs 的函式裡
    assert_eq!(call, 1, "手機啟動時要叫上傳公鑰");
    assert!(lib.contains("#[cfg(feature = \"gui\")]\nfn start_device_key_publish"), "上傳公鑰不再限定電腦版");
}

#[test]
fn 上傳公鑰帶平台欄() {
    let b = publish_body("pk", "android");
    assert_eq!(b, serde_json::json!({ "sign_pub": "pk", "platform": "android" }));
    assert_eq!(publish_body("pk", platform())["platform"], platform());
    let src = include_str!("../device_id.rs");
    let live = src.split("pub async fn publish(").nth(1).unwrap().split("\n    }").next().unwrap();
    assert!(live.contains("publish_body(") && live.contains("platform()"), "上傳時帶這台的平台");
}

#[test]
fn 簽章_驗得過_內容或公鑰不對就不過() {
    let d1 = tempfile::tempdir().unwrap();
    let d2 = tempfile::tempdir().unwrap();
    let k1 = load_or_create(d1.path(), &Flip).unwrap();
    let k2 = load_or_create(d2.path(), &Flip).unwrap();
    let s = k1.sign_b64(b"abc");
    assert!(verify(&k1.public_b64(), b"abc", &s));
    assert!(!verify(&k1.public_b64(), b"abd", &s));
    assert!(!verify(&k2.public_b64(), b"abc", &s));
    assert!(!verify("壞的", b"abc", &s));
    assert!(!verify(&k1.public_b64(), b"abc", "壞的"));
}

#[test]
fn 守門_入口只有畫面的命令_橋_cli_手機都接不到() {
    for src in [crate::settings::src_scan::module_source("bridge/mod.rs"), crate::settings::src_scan::module_source("bridge/launcher.rs"), include_str!("../../cli/mod.rs")] {
        assert!(!src.contains("device_id::"), "不能從這裡碰設備金鑰");
    }
    // 手機只有「認得的電腦」三個命令碰得到（列表、確認、忘記），其他地方一律不行；那三個命令不碰設備私鑰
    let rs = include_str!("../../android/android.rs").replace("\r\n", "\n");
    let code = &crate::settings::src_scan::prod_source(&rs);
    for (i, _) in code.match_indices("device_id::") {
        let f = owner_at(code, i);
        assert!(["android_known_list", "android_known_challenge", "android_known_answer", "android_known_token", "android_known_confirm", "android_known_forget", "android_known_rename", "android_known_scan_confirm"].contains(&f.as_str()), "不能從這裡碰設備金鑰：{f}");
    }
    assert!(!code.contains("live::key"), "手機的命令不碰設備私鑰");
}

/// 函式本體（從 pub fn 名字到下一個空行加右大括號）
fn body_of<'a>(code: &'a str, func: &str) -> &'a str {
    let at = code.find(&format!("pub fn {func}(")).unwrap_or_else(|| panic!("找不到 {func}"));
    code[at..].split("\n}\n").next().unwrap()
}

#[test]
fn 守門_四選一_先取走過關的題目才確認_回答不記住_答案不進日誌與事件() {
    let rs = include_str!("../../android/android.rs").replace("\r\n", "\n");
    let code = &crate::settings::src_scan::prod_source(&rs);
    let confirm = body_of(code, "android_known_confirm");
    let (t, c) = (confirm.find("take_passed(").expect("要先取走過關的題目"), confirm.find("live::confirm(").expect("要確認"));
    assert!(t < c, "take_passed 在 live::confirm 之前");
    assert!(confirm.contains("fingerprint(&sign_pub)"), "指紋由記住的公鑰在 Rust 重算，不收畫面給的");
    assert!(!confirm.contains("fp:"), "確認不收指紋參數");
    let ans = body_of(code, "android_known_answer");
    for bad in ["confirmed", "confirm(", "remember(", "live::confirm", "live::see", "live::known", "live::pick_prepare", "set_confirmed", "confirmed_at"] {
        assert!(!ans.contains(bad), "回答不能記住任何東西：{bad}");
    }
    // 答錯、都不一樣的紀錄只有回答這條路寫；題目準備只有出題那條路叫
    for (pat, only) in [("live::pick_record_wrong(", &["android_known_answer"][..]), ("live::pick_block(", &["android_known_answer", "android_known_scan_confirm"][..]), ("live::pick_prepare(", &["android_known_challenge"][..])] {
        let o: Vec<String> = code.match_indices(pat).map(|(i, _)| owner_at(code, i)).collect();
        assert!(!o.is_empty() && o.iter().all(|f| only.contains(&f.as_str())), "{pat} 只有 {only:?} 能叫：{o:?}");
    }
    assert!(ans.contains("pick_record_wrong(") && ans.contains("pick_block("), "回答要把答錯記到檔案");
    assert!(ans.find("pick_gate(").unwrap() < ans.find("known_pick::answer(").unwrap(), "先看有沒有被鎖住、擋住，才判斷答案");
    // 這四個命令：日誌只有「都不一樣」那一行；題目、選項、答案都不進任何日誌、事件、顯示
    let chal = body_of(code, "android_known_challenge");
    for (name, b) in [("challenge", chal), ("answer", ans), ("confirm", confirm)] {
        for bad in ["emit", "ui_log", concat!("print", "ln!"), concat!("db", "g!"), "tracing::", "log::", "olog!", "format!"] {
            assert!(!b.contains(bad), "android_known_{name} 不能有：{bad}");
        }
    }
    assert_eq!(chal.matches("elog!").count() + confirm.matches("elog!").count(), 0);
    assert_eq!(ans.matches("elog!").count(), 1);
    let line = ans.split("elog!(").nth(1).unwrap().split(");").next().unwrap();
    assert_eq!(line, "\"本人表示手機上的指紋選項都和電腦不一樣，沒有記住\"", "只有這一句，不帶任何變數");
    assert!(chal.contains("prep.sign_pub") && !chal.contains("fingerprint"), "正確指紋由 known_pick 用記住的公鑰算");
    // 出題的 JSON 只有狀態、編號、選項、分鐘；答案位置與紀錄上的次數、鎖都不出現
    for bad in ["\"answer\"", "pick_wrong", "pick_lock", "\"pick\""] {
        assert!(!chal.contains(bad), "android_known_challenge 的回傳不能有：{bad}");
    }
    assert!(chal.contains("\"options\": prep.options") && chal.contains("\"minutes\": minutes"));
    // 四選一的模組：不寫日誌、不發事件，而且 known_pick 只被這幾個命令叫
    let kp = include_str!("../known_pick.rs").replace("\r\n", "\n");
    let kp = &crate::settings::src_scan::prod_source(&kp);
    for bad in ["elog!", "olog!", concat!("print", "ln!"), concat!("db", "g!"), "log::", "tracing::", "emit", "ui_log"] {
        assert!(!kp.contains(bad), "known_pick.rs 不能有：{bad}");
    }
    for (i, _) in code.match_indices("known_pick::") {
        let f = owner_at(code, i);
        assert!(["android_known_challenge", "android_known_answer", "android_known_confirm", "android_known_forget"].contains(&f.as_str()), "{f}");
    }
}

// ---- 改名：本人取的名字、整理規則、不被後來連線蓋掉、只有兩個命令能叫 ----

#[test]
fn 整理名字_去控制字元與方向字元_去頭尾空白_最多三十二個字_空的可以() {
    assert_eq!(clean_owner_name("  家用機  "), "家用機");
    assert_eq!(clean_owner_name("家\u{202e}用\n機"), "家 用 機");
    assert_eq!(clean_owner_name("\u{200b}\n\t "), "");
    assert_eq!(clean_owner_name(""), "");
    assert_eq!(clean_owner_name(&"長".repeat(100)).chars().count(), OWNER_NAME_MAX);
    assert_eq!(OWNER_NAME_MAX, 40, "和後台設備名上限一致");
    for c in ['\u{200b}', '\u{200c}', '\u{200d}', '\u{200e}', '\u{200f}', '\u{2028}', '\u{2029}', '\u{2066}', '\u{2069}', '\u{feff}', '\u{0}', '\u{7f}',
        '\u{061c}', '\u{00ad}', '\u{034f}', '\u{115f}', '\u{1160}', '\u{3164}', '\u{ffa0}', '\u{180e}',
        '\u{2060}', '\u{2061}', '\u{2062}', '\u{2063}', '\u{2064}', '\u{206a}', '\u{206b}', '\u{206c}', '\u{206d}', '\u{206e}', '\u{206f}',
        '\u{fe00}', '\u{fe0f}', '\u{e0000}', '\u{e0020}', '\u{e007f}', '\u{2800}', '\u{fff9}', '\u{fffa}', '\u{fffb}'] {
        assert!(!clean_owner_name(&format!("家{c}用機")).contains(c), "{c:?}");
    }
}

#[test]
fn 名字一律跟著後台_改名只換名字_不動公鑰_確認_四選一() {
    let mut k = KnownPeers::default();
    k.remember("d", "後台給的", "pk", 1).unwrap();
    assert!(k.confirm("d", &fingerprint("pk"), 5));
    let before = k.peer("d").unwrap().clone();
    k.remember("d", "後台改名了", "pk", 2).unwrap();
    assert_eq!(k.peer("d").unwrap().name, "後台改名了", "跟著後台");
    assert!(k.rename_peer("d", "  我的工作機\n"));
    let p = k.peer("d").unwrap().clone();
    assert_eq!(p.name, "我的工作機");
    assert!(!p.named_by_owner, "舊旗標不再設");
    assert_eq!((&p.sign_pub, p.confirmed_at, &p.pick, p.pick_wrong, p.first_seen_ms, p.login_ok), (&before.sign_pub, before.confirmed_at, &before.pick, before.pick_wrong, before.first_seen_ms, before.login_ok), "其他欄位不動");
    k.remember("d", "別台又改了", "pk", 3).unwrap();
    assert_eq!(k.peer("d").unwrap().name, "別台又改了", "之後連線帶來的後台名字照樣換上");
    assert_eq!(k.remember("d", "x", "pk2", 4).unwrap_err(), KEY_CHANGED);
    assert!(!k.rename_peer("沒有", "x"));
}

#[test]
fn 舊檔_本機小名的旗標讀得進來_不再讓名字蓋不掉_寫回照原樣() {
    let d = tempfile::tempdir().unwrap();
    let mut old: KnownPeers = serde_json::from_str(r#"{"peers":[{"node":"d","name":"本機小名","sign_pub":"pk","first_seen_ms":1,"named_by_owner":true}]}"#).unwrap();
    assert!(old.peers[0].named_by_owner);
    old.remember("d", "後台名字", "pk", 2).unwrap();
    assert_eq!(old.peer("d").unwrap().name, "後台名字");
    old.save(d.path()).unwrap();
    let back = KnownPeers::load(d.path()).unwrap();
    assert_eq!(back, old);
    assert!(back.peer("d").unwrap().named_by_owner, "照原樣寫回，降版不壞");
}

#[test]
fn 確認框的名字_像指紋或含指紋的當成沒有名字() {
    let mut k = KnownPeers::default();
    for (name, ok) in [("工作機", true), ("Oppo 手機", true), ("abc 1234", true), ("Facade Bedded", true), ("aaaaaaaa", true), ("12d01662", false), ("x DEAD1EEF", false), ("81be 4164", false), ("81be　4164", false), ("我的指紋", false), ("", false)] {
        k.peers.clear();
        k.remember("d", name, "pk", 1).unwrap();
        assert_eq!(owner_given_name(k.peer("d").unwrap()), if ok { name } else { "" }, "{name}");
        assert_eq!(display_name_ok(name), ok || name.is_empty(), "{name}");
    }
}

#[cfg(feature = "gui")]
#[test]
fn 改名_存到檔案_沒有這台回_false() {
    let d = tempfile::tempdir().unwrap();
    let mut k = KnownPeers::default();
    k.remember("d", "甲", "pk", 1).unwrap();
    k.save(d.path()).unwrap();
    assert!(live::rename_peer(d.path(), "d", "乙").unwrap());
    assert_eq!(live::local_name(d.path(), "d").unwrap().as_deref(), Some("乙"));
    assert!(!live::rename_peer(d.path(), "x", "乙").unwrap());
    assert_eq!(live::local_name(d.path(), "x").unwrap(), None);
}

#[test]
fn 守門_改名只有電腦版設定頁的命令和手機的改名命令能叫_名字欄位只有改名與記住會寫() {
    let src = include_str!("../device_id.rs").replace("\r\n", "\n");
    let code = &crate::settings::src_scan::prod_source(&src);
    assert_eq!(code.matches(".named_by_owner = ").count(), 0, "舊的本機小名旗標不再有程式寫它");
    assert_eq!(code.matches("named_by_owner: false").count(), 1, "只有記住新的一台時給預設值");
    for (i, _) in code.match_indices("p.name = ") {
        assert!(["remember", "rename_peer"].contains(&method_at(code, i).as_str()), "名字只有記住與改名能寫");
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    rs_files(&root, &mut files);
    let mut callers = Vec::new();
    for f in files {
        let name = f.file_name().unwrap().to_string_lossy().to_string();
        if name == "device_id.rs" || f.to_string_lossy().replace('\\', "/").contains("/device_id/") {
            continue;
        }
        let s = std::fs::read_to_string(&f).unwrap().replace("\r\n", "\n");
        // 切到測試模組為止（lib.rs 前面就有零星的 #[cfg(test)] 項目，不能從那裡切）
        let s = crate::settings::src_scan::prod_source(&s).to_string();
        assert!(!s.contains("named_by_owner"), "{name} 不能碰名字旗標");
        for (i, _) in s.match_indices("rename_peer(") {
            callers.push((name.clone(), owner_at(&s, i)));
        }
    }
    callers.sort();
    assert_eq!(callers, vec![("android.rs".to_string(), "android_known_rename".to_string()), ("view_backend.rs".to_string(), "device_rename".to_string())], "{callers:?}");
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    assert!(lib.contains(concat!("#[cfg(feature = \"gui\")]\n#[cfg(desktop)]\n#[tau", "ri::command]\nasync fn device_rename(")), "電腦版才有");
    let rs = include_str!("../../android/android.rs").replace("\r\n", "\n");
    assert!(rs.contains("android::android_known_rename") || lib.contains("android::android_known_rename"), "手機登記");
}

#[test]
fn _4072_帶本人證明的公鑰每個帳號傳一次() {
    assert!(!live::needs_signed_publish(None, None), "沒登入不傳");
    assert!(live::needs_signed_publish(None, Some("a@x.y")), "登入了要傳");
    assert!(!live::needs_signed_publish(Some("a@x.y"), Some("a@x.y")), "傳過不重傳");
    assert!(live::needs_signed_publish(Some("a@x.y"), Some("b@x.y")), "換帳號要再傳");
    assert!(!live::needs_signed_publish(Some("a@x.y"), None));
    let lib = crate::settings::src_scan::module_source("lib.rs").replace("\r\n", "\n");
    assert!(lib.contains("spawn(publish_signed_when_signed_in("), "啟動上傳公鑰時要一起排帶證明的上傳");
}

#[tokio::test]
async fn _4072_帶本人證明的上傳有帶簽章標頭_一般上傳沒有() {
    let (url, seen) = crate::relay::tests::fake_server_with(200, r#"{"ok":true}"#);
    let r = crate::relay::Relay::new(url, "secret-key".into(), "H".into(), "H-ASN".into());
    let d = tempfile::tempdir().unwrap();
    live::publish_signed(&r, d.path(), "USERTOKEN-123").await.unwrap();
    live::publish(&r, d.path()).await.unwrap();
    let s = seen.lock().unwrap();
    assert!(s.iter().all(|q| q.starts_with("POST /relay?action=device_key_publish")), "{:?}", s.len());
    assert!(s[0].to_lowercase().contains("x-asn-user: bearer usertoken-123"), "{}", s[0]);
    assert!(!s[1].to_lowercase().contains("x-asn-user"), "{}", s[1]);
}
