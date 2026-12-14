//! 群組通知冷卻的鍵：收件人不在名單上（沒有代號）時，用收件字串分開；有代號的照代號、改名不重新計。
use super::*;

const PID_X: &str = "p_00000000000000000aaa";
const PID_Y: &str = "p_00000000000000000bbb";

fn pid(s: &str) -> PartnerId {
    s.parse().unwrap()
}

#[test]
fn 缺席的收件人各自一把鍵_同一位缺席的收件人同一把() {
    let a = NoticeKey::of("R1", "", None, "缺席甲");
    assert!(a == NoticeKey::of("R1", "", None, "缺席甲"), "同一位缺席的收件人：同一把");
    assert!(a != NoticeKey::of("R1", "", None, "缺席乙"), "不同的缺席收件人：各自一把");
    assert!(a != NoticeKey::of("R2", "", None, "缺席甲") && a != NoticeKey::of("R1", "held", None, "缺席甲"), "群組、種類照舊分開");
}

#[test]
fn 有代號的收件人照代號_收件字串不同也是同一把() {
    let (x, y) = (pid(PID_X), pid(PID_Y));
    let k = NoticeKey::of("R1", "", Some(&x), "舊名");
    assert!(k == NoticeKey::of("R1", "", Some(&x), "新名"), "改名不重新計");
    assert!(k != NoticeKey::of("R1", "", Some(&y), "舊名"), "不同的人各自一把");
    assert!(k != NoticeKey::of("R1", "", None, "舊名"), "有代號和沒代號不混在一起");
}
