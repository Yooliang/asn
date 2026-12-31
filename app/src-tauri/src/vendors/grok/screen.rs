use crate::vendor_adapter::Resting;

pub const INPUT_MARK: &str = "│ ❯";
const SUGGESTED: &str = "accept suggestion";
const TYPED: &str = "Enter:send";
pub const BUSY_STOP: &str = "[stop]";
pub const BUSY_CANCEL: &str = "Ctrl+c:cancel";

pub fn only_suggested(text: &str) -> bool {
    text.lines().rev().find(|l| !l.trim().is_empty()).is_some_and(|l| l.contains(SUGGESTED) && !l.contains(TYPED))
}

pub fn input_box(text: &str) -> Resting {
    let rows = text.lines().filter_map(|l| l.trim().strip_prefix(INPUT_MARK)).map(str::trim);
    let suggested = only_suggested(text);
    let empty = |r: &str| suggested || matches!(r.strip_suffix('│').unwrap_or(r).trim(), "" | "…");
    rows.fold(Resting::Unsure, |seen, r| if seen == Resting::Typing || !empty(r) { Resting::Typing } else { Resting::Ready })
}

pub fn processing(text: &str) -> bool {
    text.contains(BUSY_STOP) || text.contains(BUSY_CANCEL)
}
