use crate::i18n::text;
use crate::quota_core::parse_iso_secs;
use crate::vendor_adapter::Refused;

const TOO_FAST: [u16; 8] = [1002, 1039, 1041, 1045, 2045, 2046, 2047, 2062];

fn code_of(error: &str) -> Option<u16> {
    let (_, after) = error.trim_end().rsplit_once('(')?;
    let (code, _) = after.split_once(')')?;
    (code.len() == 4).then(|| code.parse().ok()).flatten()
}

fn resets_in_minutes(error: &str, now_ms: i64) -> Option<i64> {
    let (_, after) = error.split_once("resets at ")?;
    let at = parse_iso_secs(after.split_whitespace().next()?)?;
    Some(at - now_ms).filter(|left| *left > 0).map(|left| (left + 59_999) / 60_000)
}

pub fn read(who: &str, error: &str, now_ms: i64) -> Option<Refused> {
    let name = ("name", who);
    let spent = |told| Some(Refused { spent: true, told });
    match code_of(error)? {
        2056 => spent(match resets_in_minutes(error, now_ms) {
            Some(m) => {
                let (hours, minutes) = ((m / 60).to_string(), (m % 60).to_string());
                let when = text("zh-Hant", "quota.reset_hours_minutes", &[("hours", &hours), ("minutes", &minutes)]);
                text("zh-Hant", "minimax.limit_until_who", &[name, ("when", &when)])
            }
            None => text("zh-Hant", "minimax.limit_who", &[name]),
        }),
        2067 => spent(text("zh-Hant", "minimax.credit_off_who", &[name])),
        code if TOO_FAST.contains(&code) => Some(Refused { spent: false, told: text("zh-Hant", "minimax.too_fast_who", &[name]) }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_778_850_000_000;
    const WRAP: &str = "Internal error: MiniMax Code Runtime failed: BYOK provider custom_provider:fake upstream error: 429 ";

    fn told(why: &str) -> Option<(bool, String)> {
        read("小明", &format!("{WRAP}{why}"), NOW).map(|r| (r.spent, r.told))
    }

    #[test]
    fn _9228_額度用完_有重置時間就說多久後_沒有或已經過了就不說() {
        let real = "usage limit exceeded, 5-hour usage limit reached for Token Plan Starter (0/0 used), resets at 2026-05-15T15:00:00Z (2056)";
        for (real, left) in [(real.to_string(), "2 小時 0 分"), (real.replace("15:00:00Z", "15:00:01Z"), "2 小時 1 分")] {
            assert_eq!(told(&real), Some((true, format!("小明 的 MiniMax 額度用完了，約 {left}後重置，到時候再寄一次。"))));
        }
        for none in ["usage limit exceeded (2056)", "usage limit exceeded, resets at 2026-05-15T12:59:59Z (2056)", "usage limit exceeded, resets at soon (2056)"] {
            assert_eq!(told(none), Some((true, "小明 的 MiniMax 額度用完了，要等它重置才能繼續。".into())), "{none}");
        }
    }

    #[test]
    fn _9228_沒開自動扣點數_和送太快_各說各的_送太快不算用完() {
        let (spent, why) = told("usage limit reached and credit auto consumption is off (2067)").unwrap();
        assert!(spent && why.contains("點數"), "{why}");
        for code in [1002, 1039, 1041, 1045, 2045, 2046, 2047, 2062] {
            let (spent, why) = told(&format!("rate limit exceeded ({code})")).unwrap();
            assert!(!spent && why.contains("不是額度用完"), "{code} {why}");
        }
    }

    #[test]
    fn _9228_認不得的代碼照舊走共用的說法() {
        for other in ["insufficient balance (1008)", "usage limit exceeded", "x (20566)", "x (02056)", "x (abcd)", "(2056"] {
            assert_eq!(told(other), None, "{other}");
        }
    }
}
