pub const HEAD: &str = "[ASN_HEAD]";
pub const HEAD_END: &str = "[ASN_HEAD_END]";
pub const RULES: &str = "[ASN_RULES]";
pub const RULES_END: &str = "[ASN_RULES_END]";
pub const BODY: &str = "[ASN_BODY]";
pub const BODY_END: &str = "[ASN_BODY_END]";

pub const ROOM: &str = "群組";
pub const SENDER: &str = "寄件人";
pub const TRUST: &str = "信任等級";
pub const ADDRESS: &str = "回信位址";
pub const ID: &str = "信件編號";
pub const REPLY: &str = "要回信";

#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub room: Option<String>,
    pub trust: String,
    pub node: String,
    pub agent: String,
    pub id: Option<String>,
    pub reply: Option<bool>,
    pub sender: String,
    pub body: String,
}

struct Layout {
    head_end: usize,
    rules: Option<(usize, usize)>,
    body: Option<(usize, usize)>,
}

fn layout(lines: &[&str]) -> Option<Layout> {
    let first = lines.first()?;
    if first.strip_prefix('\u{feff}').unwrap_or(first).trim_end() != HEAD {
        return None;
    }
    let find = |from: usize, to: usize, mark: &str| (from..to).find(|&at| lines[at].trim_end() == mark);
    let head_end = find(1, lines.len(), HEAD_END)?;
    let body_at = find(head_end, lines.len(), BODY);
    let before_body = body_at.unwrap_or(lines.len());
    let rules = find(head_end, before_body, RULES).and_then(|from| find(from, before_body, RULES_END).map(|to| (from, to)));
    let body = body_at.map(|at| (at, find(at, lines.len(), BODY_END).unwrap_or(lines.len())));
    Some(Layout { head_end, rules, body })
}

fn address(at: &str) -> (String, String) {
    let (node, agent) = at.split_once('/').unwrap_or((at, ""));
    (node.to_string(), agent.to_string())
}

pub fn open_body(text: &str) -> bool {
    let lines: Vec<&str> = text.split('\n').collect();
    layout(&lines).and_then(|at| at.body).is_some_and(|(_, to)| to == lines.len())
}

pub fn is_frame_lines(lines: &[&str]) -> bool {
    layout(lines).is_some()
}

pub fn read(text: &str) -> Option<Frame> {
    let lines: Vec<&str> = text.split('\n').collect();
    let at = layout(&lines)?;
    let field = |name: &str| lines[1..at.head_end].iter().find_map(|l| l.trim_end().split_once('：').filter(|(k, _)| *k == name)).map(|(_, v)| v.trim());
    let (node, agent) = address(field(ADDRESS).unwrap_or_default());
    let wants = field(REPLY).unwrap_or_default();
    let body = at.body.map(|(from, to)| lines[from + 1..to].iter().map(|l| l.trim_end()).collect::<Vec<_>>().join("\n").trim().to_string());
    Some(Frame {
        room: field(ROOM).map(String::from),
        trust: field(TRUST).filter(|t| matches!(*t, "owner" | "member")).unwrap_or_default().to_string(),
        node,
        agent,
        id: field(ID).filter(|id| crate::attach::is_uuid(id)).map(str::to_ascii_lowercase),
        reply: if wants.starts_with('是') { Some(true) } else if wants.starts_with('否') { Some(false) } else { None },
        sender: field(SENDER).unwrap_or_default().to_string(),
        body: body.unwrap_or_default(),
    })
}

pub fn rules_range(lines: &[&str]) -> Option<(usize, usize)> {
    layout(lines)?.rules
}

pub fn head_of(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.split('\n').collect();
    let end = layout(&lines)?.head_end;
    Some(lines[..=end].iter().map(|l| l.trim_end()).collect::<Vec<_>>().join("\n"))
}

pub fn with_id(text: &str, id: &str) -> Option<String> {
    let frame = read(text)?;
    if frame.id.as_deref() == Some(&id.to_ascii_lowercase()) {
        return Some(text.to_string());
    }
    let (first, rest) = text.split_once('\n')?;
    let cr = if first.ends_with('\r') { "\r" } else { "" };
    Some(format!("{first}\n{ID}：{id}{cr}\n{rest}"))
}

#[cfg(test)]
#[path = "frame_tests.rs"]
mod tests;
#[cfg(test)]
pub(in crate::bridge) use tests::sample;
