use crate::vendor_adapter::Resting;

pub const INPUT_MARK: &str = "│ ❯";
const SUGGESTED: &str = "accept suggestion";
const TYPED: &str = "Enter:send";
const BUSY_MARKS: [&str; 2] = ["[stop]", "Ctrl+c:cancel"];

pub fn input_box(text: &str) -> Resting {
    let rows = text.lines().filter_map(|l| l.trim().strip_prefix(INPUT_MARK)).map(str::trim);
    let suggested = text.lines().rev().find(|l| !l.trim().is_empty()).is_some_and(|l| l.contains(SUGGESTED) && !l.contains(TYPED));
    let empty = |r: &str| suggested || matches!(r.strip_suffix('│').unwrap_or(r).trim(), "" | "…");
    rows.fold(Resting::Unsure, |seen, r| if seen == Resting::Typing || !empty(r) { Resting::Typing } else { Resting::Ready })
}

pub fn processing(text: &str) -> bool {
    BUSY_MARKS.iter().any(|m| text.contains(m))
}
