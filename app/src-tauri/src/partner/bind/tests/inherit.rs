//! #2706：`inherit`——喚醒目錄沒有列的離線夥伴前，記下「這段對話屬於這一位」，新視窗帶著這段對話出現就認回同一位。
//! 還原驗證：`inherit` 不寫對話對應 → 第一支變紅；拿掉「別位名下不寫」那一段 → 第二支變紅；拿掉「沒讀成不寫」→ 第三支變紅。
use super::*;

fn inherit(dir: &Dir, session: &str, who: &PartnerId) -> Inherited {
    dir.d.inherit(&dir.token, dir.gen, &sid(session), who, 100)
}

#[test]
fn _2706_inherit_記下對話屬於這一位_新視窗帶這段對話就認回同一位_不發新代號() {
    let dir = Dir::new();
    assert_eq!(inherit(&dir, S1, &p(7)), Inherited::Done);
    assert_eq!(dir.owner(S1), Some(p(7)));
    assert!(dir.d.confirmed(&p(7)), "標成後台收下過：後台名冊指認的");
    assert!(dir.state().dirty, "要存檔");
    assert_eq!(dir.notes(), [DirectoryNote::Inherited(p(7))]);
    // 新視窗帶著這段對話出現：認回 p(7)，目錄裡只有這一位
    assert_eq!(dir.one(110, obs().with_session(S1).with_pid(5)), p(7));
    assert_eq!(dir.d.list().len(), 1);
    // 對照：沒繼承過的對話，同樣的新視窗會被發新代號（夥伴分裂成兩位就是這樣來的）
    let other = dir.one(120, obs().with_session(S2).with_pid(6));
    assert_ne!(other, p(7));
    assert_eq!(dir.d.list().len(), 2);
}

#[test]
fn _2706_inherit_已經記在同一位名下_原地不動_不重複記事件() {
    let dir = Dir::new();
    assert_eq!(inherit(&dir, S1, &p(7)), Inherited::Done);
    dir.notes();
    assert_eq!(inherit(&dir, S1, &p(7)), Inherited::Done);
    assert!(dir.notes().is_empty(), "同一筆再交一次不是新事");
    assert_eq!(dir.owner(S1), Some(p(7)));
    // 已經是這一位的列記著這段對話：也算同一位，放行
    let id = dir.one(130, obs().with_session(S2).with_pid(9));
    assert_eq!(inherit(&dir, S2, &id), Inherited::Done);
    assert_eq!(dir.owner(S2), Some(id));
}

#[test]
fn _2706_inherit_這段對話記在別位名下_一律不寫_格式不對也不寫() {
    let dir = Dir::new();
    // 一：對話對應記給別位
    assert_eq!(inherit(&dir, S1, &p(8)), Inherited::Done);
    dir.notes();
    assert_eq!(inherit(&dir, S1, &p(7)), Inherited::Refused);
    assert_eq!(dir.owner(S1), Some(p(8)), "絕不把別人的對話改掛過來");
    assert!(!dir.d.confirmed(&p(7)));
    assert_eq!(dir.notes(), [DirectoryNote::InheritRefused(p(7))], "拒絕要留事件，不靜默");
    // 二：別位的列記著這段對話（對話對應被清掉、只剩列）
    let holder = dir.one(110, obs().with_session(S2).with_pid(5));
    dir.state().sessions.clear();
    assert_eq!(dir.d.session_holders(&sid(S2)), [holder.clone()]);
    assert_eq!(inherit(&dir, S2, &p(7)), Inherited::Refused);
    assert!(dir.state().sessions.is_empty(), "什麼都沒寫");
    // 三：對話編號目錄收不下（太短）
    assert_eq!(inherit(&dir, "abc", &p(7)), Inherited::Refused);
    assert_eq!(dir.owner("abc"), None);
    assert!(!dir.d.confirmed(&p(7)));
}

#[test]
fn _2706_inherit_存檔還沒讀成或世代過期_什麼都不寫() {
    // 存檔還沒讀成：回 NotReady（呼叫端下一輪再交），不能先寫再被舊檔蓋掉
    let token = DirectoryToken::for_test();
    let d = PartnerDirectory::new(&token);
    let gen = d.claim_generation(&token);
    assert_eq!(d.inherit(&token, gen, &sid(S1), &p(7), 100), Inherited::NotReady);
    assert!(d.session_holders(&sid(S1)).is_empty() && !d.confirmed(&p(7)));
    // 世代過期：拒絕，記一筆過期事件
    let dir = Dir::new();
    let old = dir.gen;
    dir.d.claim_generation(&dir.token);
    dir.notes();
    assert_eq!(dir.d.inherit(&dir.token, old, &sid(S1), &p(7), 100), Inherited::Refused);
    assert_eq!(dir.owner(S1), None);
    assert_eq!(dir.notes(), [DirectoryNote::StaleWrite]);
}
