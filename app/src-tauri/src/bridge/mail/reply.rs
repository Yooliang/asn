use super::{from_address, responsive_note, Mail, RESPONSIVE_HEAD, RESPONSIVE_TAIL};

#[cfg(test)]
pub fn reply_line(m: &Mail) -> Option<String> {
    reply_line_for(m, true)
}

fn send_cmd() -> String {
    crate::cli::cmd_prefix("send").unwrap_or_else(|| "asn-cli send".into())
}

fn shell_arg(s: &str) -> String {
    if !s.is_empty() && s.chars().all(|c| c.is_alphanumeric() || "/_.:-".contains(c)) {
        s.to_string()
    } else if s.contains(['"', '$', '`', '\\', '!']) {
        format!("'{}'", s.replace('\'', r"'\''"))
    } else {
        format!("\"{s}\"")
    }
}

pub fn reply_cmd(to: &str, id: &str) -> String {
    format!("{} --to {} --reply-to {id} --no-reply --body \"內文\"", send_cmd(), shell_arg(to))
}

pub fn reply_line_for(m: &Mail, plugin: bool) -> Option<String> {
    if m.expects_reply != Some(true) {
        return None;
    }
    let a = from_address(m);
    let id = &m.id;
    let how = if plugin {
        format!("asn_send（to=回信位址、reply_to=信件編號）或 asn-cli send --to {} --reply-to {id} --no-reply", shell_arg(&a))
    } else {
        reply_cmd(&a, id)
    };
    Some(format!("【要回信】回信位址={a} 信件編號={id}：在視窗裡直接回答，對方看不到；請用 {how} 寄回。"))
}

#[cfg(test)]
pub fn responsive_note_for(engine_id: &str, plugin: bool) -> String {
    responsive_note_with(engine_id, plugin, None)
}

pub fn responsive_note_with(engine_id: &str, plugin: bool, room_id: Option<&str>) -> String {
    if engine_id != "claude" || plugin {
        return responsive_note(engine_id);
    }
    let how = match room_id {
        Some(room) => format!("回這個群組：{} --room {room} --body \"內文\"。", send_cmd()),
        None => format!("寄信：{} --to <回信位址> --body \"內文\" --no-reply。", send_cmd()),
    };
    format!("{RESPONSIVE_HEAD}{}{how}{RESPONSIVE_TAIL}", crate::bridge::claude_mail::owner_ask_note_no_mod())
}
