use super::{clock, Ask};
use crate::i18n::text;
use crate::timeutil::days_from_civil;

const MINUTE: i64 = 60_000;
const HOUR: i64 = 60 * MINUTE;
const MINUTES_BELOW: i64 = 6 * HOUR;
const MINUTE_STEP: i64 = 5;

fn rounded(value: i64, unit: i64) -> i64 {
    (value + unit / 2).div_euclid(unit)
}

fn weekday_name(weekday: usize, ask: &Ask) -> String {
    match weekday {
        0 => text(ask.lang, "widget.day_0", &[]),
        1 => text(ask.lang, "widget.day_1", &[]),
        2 => text(ask.lang, "widget.day_2", &[]),
        3 => text(ask.lang, "widget.day_3", &[]),
        4 => text(ask.lang, "widget.day_4", &[]),
        5 => text(ask.lang, "widget.day_5", &[]),
        _ => text(ask.lang, "widget.day_6", &[]),
    }
}

fn days_ahead(t: i64, ask: &Ask) -> i64 {
    let day = |ms: i64| {
        let (y, m, d, ..) = clock(ms, ask.offset_min);
        days_from_civil(y, m, d)
    };
    day(t) - day(ask.now)
}

pub(crate) fn day_name(t: i64, ask: &Ask) -> String {
    let (_, m, d, _, _, weekday) = clock(t, ask.offset_min);
    match days_ahead(t, ask) {
        0 => text(ask.lang, "widget.today", &[]),
        n if n >= 7 => format!("{m}/{d}"),
        _ => weekday_name(weekday, ask),
    }
}

pub(crate) fn reset_when(reset: Option<i64>, ask: &Ask) -> String {
    let Some(t) = reset.filter(|t| *t > ask.now) else { return String::new() };
    let left = t - ask.now;
    if left < HOUR {
        return text(ask.lang, "widget.reset_minutes", &[("minutes", &rounded(left, MINUTE).clamp(1, 59).to_string())]);
    }
    if left <= 24 * HOUR {
        let total = if left >= MINUTES_BELOW { rounded(left, HOUR) * 60 } else { (rounded(left, MINUTE_STEP * MINUTE) * MINUTE_STEP).max(60) };
        let (hours, minutes) = ((total / 60).to_string(), total % 60);
        return match minutes {
            0 => text(ask.lang, "widget.reset_hours", &[("hours", &hours)]),
            m => text(ask.lang, "quota.reset_hours_minutes", &[("hours", &hours), ("minutes", &m.to_string())]),
        };
    }
    let (_, m, d, hh, mm, weekday) = clock(t, ask.offset_min);
    let day = if days_ahead(t, ask) >= 7 { format!("{m}/{d}") } else { weekday_name(weekday, ask) };
    text(ask.lang, "widget.reset_at", &[("day", &day), ("time", &format!("{hh:02}:{mm:02}"))])
}

#[cfg(any(target_os = "android", test))]
pub(crate) fn read_clock(t: i64, ask: &Ask) -> String {
    let (.., hh, mm, _) = clock(t, ask.offset_min);
    match days_ahead(t, ask) {
        0 => format!("{hh:02}:{mm:02}"),
        _ => format!("{} {hh:02}:{mm:02}", day_of_past(t, ask)),
    }
}

#[cfg(any(target_os = "android", test))]
fn day_of_past(t: i64, ask: &Ask) -> String {
    let (_, m, d, _, _, weekday) = clock(t, ask.offset_min);
    if days_ahead(t, ask) > -7 { weekday_name(weekday, ask) } else { format!("{m}/{d}") }
}
