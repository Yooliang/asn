#[derive(Debug, Default, PartialEq)]
pub struct SendHead {
    pub room: Option<String>,
    pub to_node: String,
    pub to_agent: Option<String>,
    pub re: Option<String>,
    pub reply: Option<String>,
    pub body: String,
}

fn is_hspace(c: char) -> bool {
    c.is_whitespace() && c != '\r' && c != '\n'
}
fn is_uuidish(c: char) -> bool {
    c.is_ascii_digit() || ('a'..='f').contains(&c) || c == '-'
}

fn agent_len(r: &str) -> usize {
    let line = &r[..r.find(['\r', '\n']).unwrap_or(r.len())];
    let spaces = || line.char_indices().filter(|(_, c)| is_hspace(*c)).map(|(i, _)| i);
    spaces()
        .find(|&i| {
            let next = line[i..].trim_start_matches(is_hspace);
            next.starts_with("re=") || next.starts_with("reply=")
        })
        .or_else(|| spaces().next())
        .unwrap_or(line.len())
}

fn whom(text: &str) -> Option<(Option<String>, String, Option<String>, &str)> {
    if let Some(rest) = text.strip_prefix("room=") {
        let n = rest.find(char::is_whitespace).unwrap_or(rest.len());
        return (n > 0).then(|| (Some(rest[..n].to_string()), String::new(), None, &rest[n..]));
    }
    let mut rest = text.strip_prefix("to=")?;
    let n = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '-')).unwrap_or(rest.len());
    if n == 0 {
        return None;
    }
    let to_node = rest[..n].to_string();
    rest = &rest[n..];
    let mut to_agent = None;
    if let Some(r) = rest.strip_prefix('/') {
        let n = agent_len(r);
        if n > 0 {
            to_agent = Some(r[..n].to_string());
            rest = &r[n..];
        }
    }
    Some((None, to_node, to_agent, rest))
}

pub fn parse_send_head(text: &str) -> Option<SendHead> {
    let mut rest = text.trim_start();
    rest = rest.strip_prefix("[RELAY ")?;
    rest = rest.strip_prefix("寄信").or_else(|| rest.strip_prefix("回信"))?;
    rest = rest.strip_prefix(']')?;
    rest = rest.trim_start();
    let (room, to_node, to_agent);
    (room, to_node, to_agent, rest) = whom(rest)?;
    let (mut re, mut reply) = (None, None);
    loop {
        let t = rest.trim_start_matches(char::is_whitespace);
        if t.len() < rest.len() {
            if let Some(r) = t.strip_prefix("re=") {
                let id: String = r.chars().take(36).collect();
                if id.chars().count() == 36 && id.chars().all(is_uuidish) {
                    re = Some(id.clone());
                    rest = &r[id.len()..];
                    continue;
                }
                let n = r.find(char::is_whitespace).unwrap_or(r.len());
                let same_line = !rest[..rest.len() - t.len()].contains(['\r', '\n']);
                if room.is_some() && re.is_none() && same_line && (1..16).contains(&n) && r[..n].bytes().all(|b| b.is_ascii_digit()) {
                    re = Some(r[..n].to_string());
                    rest = &r[n..];
                    continue;
                }
            }
        }
        let t = rest.trim_start_matches(is_hspace);
        if t.len() < rest.len() {
            if let Some(r) = t.strip_prefix("reply=") {
                let word: String = r.chars().take(3).collect();
                let low = word.to_lowercase();
                let (val, len) = if low.starts_with("yes") && word.chars().count() == 3 { ("yes", 3) } else if low.starts_with("no") { ("no", 2) } else { ("", 0) };
                if len > 0 {
                    let after = &r[r.char_indices().nth(len).map(|(i, _)| i).unwrap_or(r.len())..];
                    if after.is_empty() || after.starts_with(char::is_whitespace) {
                        reply = Some(val.to_string());
                        rest = after;
                        continue;
                    }
                }
            }
        }
        break;
    }
    let mut r = rest.trim_start_matches(is_hspace);
    r = r.strip_prefix("\r\n").or_else(|| r.strip_prefix('\n')).unwrap_or(r);
    Some(SendHead { room, to_node, to_agent, re, reply, body: r.trim().to_string() })
}
