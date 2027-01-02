const MIN_RULE_CHARS: usize = 10;

pub(crate) fn is_rule(line: &str) -> bool {
    let is_line = |c: char| matches!(c, '─' | '╌' | '▔' | '▁');
    let t = line.trim();
    t.chars().next().is_some_and(is_line) && t.chars().last().is_some_and(is_line) && t.chars().filter(|c| is_line(*c)).count() >= MIN_RULE_CHARS
}

#[cfg(test)]
#[path = "screen_rule_tests.rs"]
mod screen_rule_tests;
