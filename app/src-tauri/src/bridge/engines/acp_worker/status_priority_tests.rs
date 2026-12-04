use super::{roster_status, Health};

#[test]
fn 登入失效與額度用完優先於忙碌_停止仍最優先() {
    // 登入失效時佇列有信、正在跑：名單要送 login-required，不能被 busy 蓋掉（#2441）
    assert_eq!(roster_status(false, Health::LoginRequired, true), "login-required");
    assert_eq!(roster_status(false, Health::Quota, true), "quota");
    assert_eq!(roster_status(false, Health::LoginRequired, false), "login-required");
    // 使用者停的最優先
    assert_eq!(roster_status(true, Health::LoginRequired, true), "stopped");
    assert_eq!(roster_status(true, Health::Ok, true), "stopped");
    // 健康時照舊：忙碌、閒置
    assert_eq!(roster_status(false, Health::Ok, true), "busy");
    assert_eq!(roster_status(false, Health::Ok, false), "idle");
    assert_eq!(roster_status(false, Health::Unavailable, true), "busy");
}
