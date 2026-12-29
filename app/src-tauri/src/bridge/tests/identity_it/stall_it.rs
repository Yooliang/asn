//! #2479 一審修正：夥伴目錄存檔一直讀不成時，收信不能無聲無息地停。
//! 讀不成（版本不認得／暫時讀不到）→ 名單上沒有代號 → `roster_ok` 為假、信先留著；持續滿 5 分鐘旗標立起來（畫面橫幅依它顯示），
//! log 之後每隔 5 分鐘記一次（只寫原因類別與持續多久）；讀成了旗標收掉。
use super::*;

/// 讀不成持續多久才提醒（與 `identity/stall.rs` 的門檻同值；測試靠傳進去的時間走，不用睡覺）
const FIVE_MIN: u64 = 300_000;
const STILL: &str = "partner directory still not readable";
const AGAIN: &str = "partner directory readable again";
/// 第一次讀不到時就有的那一行（含檔名）；提醒的 log 不含檔名，數的時候不會混在一起
const FIRST: &str = "partner-directory.json temporarily unreadable";

/// 目錄存檔放一份「較新版本寫的」檔
fn lock_directory(rig: &Rig) -> std::path::PathBuf {
    let file = rig.work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::write(&file, json!({"version": 2}).to_string()).unwrap();
    file
}

#[tokio::test]
async fn 目錄版本不認得_收信先留著_滿五分鐘旗標出現_log_每五分鐘一次() {
    let rig = Rig::new(ok());
    let file = lock_directory(&rig);
    let mut core = rig.core(T0);
    let health = core.directory_health();
    core.refresh_roster(T0).await;
    assert_eq!(id_of(&core), None, "前提：存檔讀不成，名單上沒有代號");
    assert!(!core.roster_ok, "前提：沒有代號就是收信先留著");
    assert!(!health.failing(), "剛開始讀不成不吵人");

    core.refresh_roster(T0 + FIVE_MIN - 1).await;
    assert!(!health.failing(), "未滿 5 分鐘旗標不出現");
    assert_eq!(core.log.count(STILL), 0, "未滿 5 分鐘不記");

    core.refresh_roster(T0 + FIVE_MIN).await;
    assert!(health.failing(), "滿 5 分鐘旗標出現");
    assert!(!core.roster_ok, "旗標出現時收信照樣先留著");
    assert_eq!(core.log.count(STILL), 1);
    let hit = core.log.recent().into_iter().find(|l| l.contains(STILL)).unwrap();
    assert!(hit.contains("unknown version") && hit.contains("5 min"), "寫原因類別與持續多久：{hit}");
    assert!(!hit.contains(PARTNER_DIRECTORY_FILE) && !hit.contains(&rig.work.path().display().to_string()), "不寫檔名與路徑：{hit}");

    core.refresh_roster(T0 + FIVE_MIN + 60_000).await;
    core.refresh_roster(T0 + 2 * FIVE_MIN - 1).await;
    assert!(health.failing(), "持續讀不成旗標一直在");
    assert_eq!(core.log.count(STILL), 1, "距上次不到 5 分鐘不重複記");

    core.refresh_roster(T0 + 2 * FIVE_MIN).await;
    assert_eq!(core.log.count(STILL), 2, "每隔 5 分鐘再記一次，不是只記第一次");
    core.refresh_roster(T0 + 3 * FIVE_MIN).await;
    assert_eq!(core.log.count(STILL), 3);
    let last = core.log.recent().into_iter().filter(|l| l.contains(STILL)).last().unwrap();
    assert!(last.contains("15 min"), "持續多久寫的是累計：{last}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), json!({"version": 2}).to_string(), "較新版本的檔原樣不動");
}

#[tokio::test]
async fn 目錄暫時讀不到_同一套提醒_讀成了旗標收掉_記已恢復_收信照常() {
    let rig = Rig::new(ok());
    let file = rig.work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::create_dir(&file).unwrap(); // 同名資料夾：檔案在、但讀不了
    let mut core = rig.core(T0);
    let health = core.directory_health();
    core.refresh_roster(T0).await;
    assert!(!core.roster_ok, "前提：讀不到就沒有代號");
    assert_eq!(core.log.count(FIRST), 1, "第一次讀不到的原文照舊只記一次");

    core.refresh_roster(T0 + FIVE_MIN - 1).await;
    assert!(!health.failing());
    core.refresh_roster(T0 + FIVE_MIN).await;
    assert!(health.failing(), "暫時讀不到持續滿 5 分鐘也出現");
    let hit = core.log.recent().into_iter().find(|l| l.contains(STILL)).unwrap();
    assert!(hit.contains("temporarily unreadable") && hit.contains("5 min"), "{hit}");
    assert!(!hit.contains(PARTNER_DIRECTORY_FILE), "不寫檔名：{hit}");
    core.refresh_roster(T0 + 2 * FIVE_MIN).await;
    assert_eq!(core.log.count(STILL), 2);
    assert_eq!(core.log.count(FIRST), 1, "第一次的原文不會跟著重複");

    std::fs::remove_dir(&file).unwrap();
    core.refresh_roster(T0 + 2 * FIVE_MIN + 10_000).await;
    assert!(!health.failing(), "讀成了旗標收掉");
    assert!(core.roster_ok && id_of(&core).is_some(), "讀成了就有代號、收信照常");
    assert_eq!(core.log.count(AGAIN), 1);
    let back = core.log.recent().into_iter().find(|l| l.contains(AGAIN)).unwrap();
    assert!(back.contains("10 min"), "{back}");
    core.refresh_roster(T0 + 2 * FIVE_MIN + 20_000).await;
    assert_eq!(core.log.count(AGAIN), 1, "已恢復只記一次");
    assert_eq!(core.log.count(STILL), 2, "恢復後不再記");
}

#[tokio::test]
async fn 短暫讀不到就恢復_沒講過就不記已恢復() {
    let rig = Rig::new(ok());
    let file = rig.work.path().join(PARTNER_DIRECTORY_FILE);
    std::fs::create_dir(&file).unwrap();
    let mut core = rig.core(T0);
    let health = core.directory_health();
    core.refresh_roster(T0 + 60_000).await;
    std::fs::remove_dir(&file).unwrap();
    core.refresh_roster(T0 + 120_000).await;
    assert!(core.roster_ok && !health.failing());
    assert_eq!(core.log.count(AGAIN), 0, "沒講過就不記已恢復");
    assert_eq!(core.log.count(STILL), 0);
}

#[tokio::test]
async fn _8734_時間往回調_一直讀不成的旗標照樣五分鐘就出現() {
    const H8: u64 = 8 * 3_600_000;
    let rig = Rig::new(ok());
    lock_directory(&rig);
    let mut core = rig.core(T0 + H8);
    let health = core.directory_health();
    core.refresh_roster(T0 + H8).await;
    core.refresh_roster(T0 + H8 + FIVE_MIN).await;
    assert_eq!(core.log.count(STILL), 1);
    core.clock_back(H8, T0);
    core.refresh_roster(T0 + FIVE_MIN).await;
    assert!(health.failing());
    assert_eq!(core.log.count(STILL), 2);
}
