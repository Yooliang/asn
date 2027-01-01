use crate::vendor_adapter::Resting;

const INPUT_MARK: char = '›';
const NOTHING_TYPED: &str = "Ask Mcode to do anything";
const SUGGESTED: &str = "Tab accept";
const BUSY: &str = "Esc stop";
const SHORTEST_RULE: usize = 10;

fn is_rule(line: &str) -> bool {
    line.chars().count() >= SHORTEST_RULE && line.chars().all(|c| c == '─')
}

pub fn resting(text: &str) -> Resting {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let rules: Vec<usize> = (0..lines.len()).filter(|i| is_rule(lines[*i])).collect();
    let Some(&[top, bottom]) = rules.last_chunk::<2>() else { return Resting::Unsure };
    let above = top.checked_sub(1).map_or("", |i| lines[i]);
    let Some(typed) = lines[top + 1..bottom].first().and_then(|l| l.strip_prefix(INPUT_MARK)) else { return Resting::Unsure };
    if above.contains(BUSY) {
        return Resting::Working;
    }
    let untouched = bottom == top + 2 && (matches!(typed.trim(), "" | NOTHING_TYPED) || above.contains(SUGGESTED));
    if untouched { Resting::Ready } else { Resting::Typing }
}
