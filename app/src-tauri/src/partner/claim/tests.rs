//! #2903：待編號。新發的暫時編號才登記、要號鍵隨存檔落盤、舊號不登記、換號時登記一併清掉。
use super::*;
use crate::bridge::core::DirectoryToken;
use crate::partner::bind::Claimed;
use crate::partner::id::SourceName;
use crate::partner::record::{Engine, Observation, Presence, ProcRef};
use crate::partner::store::{LoadNote, PARTNER_DIRECTORY_FILE};

const SESSION: &str = "sess-0001";

fn obs(session: Option<&str>, pid: Option<u32>) -> Observation {
    Observation {
        name: SourceName::from("視窗".to_string()),
        engine: Engine("claude".into()),
        presence: Presence::Online,
        session: session.map(|s| s.parse().unwrap()),
        process: pid.map(|p| ProcRef(p, u64::from(p) * 10_000)),
        terminal: None,
        worker_id: None,
    }
}

struct Dir {
    d: PartnerDirectory,
    token: DirectoryToken,
    gen: u64,
    work: std::sync::Arc<tempfile::TempDir>,
}

impl Dir {
    fn new() -> Dir {
        let token = DirectoryToken::for_test();
        let d = PartnerDirectory::new(&token);
        let gen = d.claim_generation(&token);
        let work = tempfile::tempdir().unwrap();
        d.load(&token, gen, work.path(), 0);
        Dir { d, token, gen, work: work.into() }
    }
    /// 同一個工作目錄重開一份目錄（像重開程式）
    fn reopen(&self) -> Dir {
        let token = DirectoryToken::for_test();
        let d = PartnerDirectory::new(&token);
        let gen = d.claim_generation(&token);
        let notes = d.load(&token, gen, self.work.path(), 1);
        assert!(notes.is_empty(), "前提：存檔讀得乾淨：{notes:?}");
        Dir { d, token, gen, work: self.work.clone() }
    }
    fn go(&self, now: u64, round: Vec<Observation>) -> Vec<PartnerId> {
        self.d.ingest(&self.token, self.gen, round, now).expect("目前世代寫得進來")
    }
    fn save(&self, now: u64) {
        assert_eq!(self.d.save_if_dirty(&self.token, self.gen, self.work.path(), now), None, "存檔寫得成");
    }
    fn file(&self) -> String {
        std::fs::read_to_string(self.work.path().join(PARTNER_DIRECTORY_FILE)).unwrap_or_default()
    }
}

fn real(n: u8) -> PartnerId {
    format!("p_{n:020x}").parse().unwrap()
}

#[test]
fn _2903_新視窗有鍵_發暫時編號並登記要號鍵_沒鍵的不登記() {
    let dir = Dir::new();
    let ids = dir.go(10, vec![obs(Some(SESSION), None), obs(None, None)]);
    let pending = dir.d.pending_claims(20);
    assert_eq!(pending.len(), 1, "只有有鍵的登記：{pending:?}");
    assert_eq!(pending[0].0, ids[0]);
    assert!(valid_claim_key(&pending[0].1), "要號鍵是 32 個小寫十六進位：{}", pending[0].1);
    assert!(dir.d.is_pending(&ids[0]) && !dir.d.is_pending(&ids[1]), "沒鍵的視窗不登記");
    assert!(dir.d.has_unsaved(), "登記後要存檔");
    // 下一輪認回同一列：還是同一個暫時編號、同一把鍵，不另發
    let again = dir.go(20, vec![obs(Some(SESSION), None)]);
    assert_eq!(again, vec![ids[0].clone()]);
    assert_eq!(dir.d.pending_claims(20), pending);
}

#[test]
fn _2903_要到編號_整列換成後台給的_登記與存檔裡的鍵都沒了() {
    let dir = Dir::new();
    let temp = dir.go(10, vec![obs(Some(SESSION), None)]).remove(0);
    dir.save(11);
    assert!(dir.file().contains("claim_key"), "前提：存檔裡有要號鍵");
    let id = real(7);
    assert_eq!(dir.d.claimed(&dir.token, dir.gen, &temp, &id), Claimed::Done);
    assert!(dir.d.pending_claims(20).is_empty() && !dir.d.is_pending(&id));
    assert_eq!(dir.d.get(&id).map(|p| p.session.map(|s| s.to_string())), Some(Some(SESSION.to_string())), "整列換過去，對話跟著");
    assert!(dir.d.get(&temp).is_none(), "暫時編號不留");
    assert_eq!(dir.go(20, vec![obs(Some(SESSION), None)]), vec![id.clone()], "下一輪靠對話認回正式編號，不另發");
    dir.save(21);
    assert!(!dir.file().contains("claim_key"), "存檔裡沒有要號鍵：{}", dir.file());
    // 同一個暫時編號再來一次：已經換過了，什麼都不動
    assert_eq!(dir.d.claimed(&dir.token, dir.gen, &temp, &real(8)), Claimed::Gone);
}

#[test]
fn _2903_後台給的編號已被別列用掉_維持待編號() {
    let dir = Dir::new();
    let ids = dir.go(10, vec![obs(Some(SESSION), None), obs(Some("sess-0002"), None)]);
    assert_eq!(dir.d.claimed(&dir.token, dir.gen, &ids[0], &ids[1]), Claimed::Taken);
    assert!(dir.d.is_pending(&ids[0]) && dir.d.get(&ids[0]).is_some(), "沒換：還是待編號");
}

#[test]
fn _2903_存檔往返_待編號重載後鍵相同_沒有鍵的舊檔當舊號() {
    let dir = Dir::new();
    let temp = dir.go(10, vec![obs(Some(SESSION), None)]).remove(0);
    let key = dir.d.pending_claims(1)[0].1.clone();
    dir.save(11);
    let back = dir.reopen();
    assert_eq!(back.d.pending_claims(20), Vec::new(), "讀回來的列離線，不向後台要");
    assert!(back.d.is_pending(&temp), "重載後仍是待編號");
    let id = back.go(30, vec![obs(Some(SESSION), None)]).remove(0);
    assert_eq!(id, temp, "靠對話認回同一列");
    assert_eq!(back.d.pending_claims(20), vec![(temp.clone(), key)], "同一把鍵");
    // 舊檔：列沒有 claim_key（舊版寫的），讀進來就是舊號：不登記，換世代、重新認回也不登記
    let old = tempfile::tempdir().unwrap();
    let body = serde_json::json!({"version": 1, "partners": {real(3).to_string(): {"engine": "claude", "display": "舊", "raw": "舊", "session": SESSION, "seen": 5}}, "sessions": {SESSION: {"partner_id": real(3).to_string(), "seen": 5}}, "workers": [], "confirmed": []});
    std::fs::write(old.path().join(PARTNER_DIRECTORY_FILE), body.to_string()).unwrap();
    let token = DirectoryToken::for_test();
    let d = PartnerDirectory::new(&token);
    let gen = d.claim_generation(&token);
    assert!(d.load(&token, gen, old.path(), 1).is_empty());
    assert!(!d.is_pending(&real(3)));
    assert_eq!(d.ingest(&token, gen, vec![obs(Some(SESSION), None)], 2), Some(vec![real(3)]), "認回舊號");
    assert!(d.pending_claims(20).is_empty() && !d.is_pending(&real(3)), "舊號不登記");
}

#[test]
fn _2903_要號鍵格式不對_當沒有並回報一次() {
    let old = tempfile::tempdir().unwrap();
    let entry = |key: &str| serde_json::json!({"engine": "claude", "display": "x", "raw": "x", "session": SESSION, "seen": 5, "claim_key": key});
    let body = serde_json::json!({"version": 1, "partners": {real(3).to_string(): entry("ABC"), real(4).to_string(): entry(&"a".repeat(32))}, "sessions": {}, "workers": [], "confirmed": []});
    std::fs::write(old.path().join(PARTNER_DIRECTORY_FILE), body.to_string()).unwrap();
    let token = DirectoryToken::for_test();
    let d = PartnerDirectory::new(&token);
    let gen = d.claim_generation(&token);
    let notes = d.load(&token, gen, old.path(), 1);
    assert_eq!(notes.into_iter().map(|(_, n)| n).collect::<Vec<_>>(), vec![LoadNote::BadClaimKeys(1)]);
    assert!(!d.is_pending(&real(3)), "格式不對的當舊號");
    assert!(d.is_pending(&real(4)), "格式對的照登記");
}

#[test]
fn _2903_不收的編號換新號_新號登記新鍵_舊鍵不重用() {
    let dir = Dir::new();
    let temp = dir.go(10, vec![obs(Some(SESSION), None)]).remove(0);
    let first = dir.d.pending_claims(1)[0].1.clone();
    let id = real(5);
    assert_eq!(dir.d.claimed(&dir.token, dir.gen, &temp, &id), Claimed::Done);
    assert!(dir.d.pending_claims(20).is_empty());
    let fresh = dir.d.reissue(&dir.token, dir.gen, &id).expect("換了新號");
    let pending = dir.d.pending_claims(20);
    assert_eq!(pending.len(), 1, "新號是待編號");
    assert_eq!(pending[0].0, fresh);
    assert_ne!(pending[0].1, first, "新鍵，不是舊鍵");
    assert!(!dir.d.is_pending(&id), "舊編號不在登記裡");
}

#[test]
fn _2903_待編號的視窗不見_登記跟著清掉() {
    let dir = Dir::new();
    let temp = dir.go(10, vec![obs(Some(SESSION), None)]).remove(0);
    // 視窗關了、對話鍵也不留：整列清掉（離線列沒有任何鍵）
    dir.d.state.write().unwrap().sessions.clear();
    {
        let mut st = dir.d.state.write().unwrap();
        let row = st.rows.get_mut(&temp).unwrap();
        row.partner.session = None;
    }
    dir.go(20, Vec::new());
    assert!(dir.d.get(&temp).is_none() && !dir.d.is_pending(&temp), "列和登記都沒了");
}
