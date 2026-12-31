use super::{Reading, Screen};
use serde_json::Value;

const MAX_PLAIN: usize = 200;
const MAX_OPTION: usize = 80;

fn words(v: Option<&Value>, max: usize) -> Option<String> {
    let s = v?.as_str()?;
    let s: String = s.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !c.is_control()).collect();
    let s = crate::launch::claude_screen::strip_unsafe(s.trim());
    if s.is_empty() || s.chars().count() > max { None } else { Some(s) }
}

fn options(v: Option<&Value>, screen: &Screen) -> Option<Vec<(u32, String)>> {
    let list = v?.as_array()?;
    let found: Option<Vec<(u32, String)>> = list.iter().map(|o| Some((u32::try_from(o.get("n")?.as_u64()?).ok()?, words(o.get("plain"), MAX_OPTION)?))).collect();
    found.filter(|f| f.iter().map(|(n, _)| *n).eq(screen.options.iter().map(|(n, _)| *n)))
}

pub(super) fn reading(raw: &str, screen: &Screen) -> Option<Reading> {
    let (from, to) = (raw.find('{')?, raw.rfind('}')?);
    let v: Value = serde_json::from_str(raw.get(from..=to)?).ok()?;
    Some(Reading { plain: words(v.get("plain"), MAX_PLAIN)?, options: options(v.get("options"), screen).unwrap_or_default() })
}
