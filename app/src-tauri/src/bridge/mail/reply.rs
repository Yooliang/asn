use super::{from_address, responsive_note, Mail, RESPONSIVE_HEAD, RESPONSIVE_TAIL};

#[cfg(test)]
pub fn reply_line(m: &Mail) -> Option<String> {
    reply_line_for(m, true)
}

fn send_cmd() -> String {
    crate::cli::cmd_prefix("send").unwrap_or_else(|| "asn-cli send".into())
}

fn shell_arg(s: &str) -> Option<String> {
    if !s.is_empty() && s.chars().all(|c| c.is_alphanumeric() || "/_.:-".contains(c)) {
        Some(s.to_string())
    } else if s.chars().any(|c| c.is_control() || "'\"‘’‚‛“”„‟".contains(c)) {
        None
    } else if s.contains(['$', '`', '\\', '!']) {
        Some(format!("'{s}'"))
    } else {
        Some(format!("\"{s}\""))
    }
}

fn cmd_to(to: &str, before: &str, after: &str) -> String {
    match shell_arg(to) {
        Some(arg) => format!("{before} --to {arg} {after}"),
        None => format!("{before} --to <回信位址> {after}（<回信位址> 換成 {to}；名字含特殊符號，請照你用的終端機的寫法處理）"),
    }
}

pub fn reply_cmd(to: &str, id: &str) -> String {
    cmd_to(to, &send_cmd(), &format!("--reply-to {id} --no-reply --body \"內文\""))
}

pub fn reply_room_cmd(room: &str, id: &str) -> String {
    crate::i18n::text("zh-Hant", "mail.reply_room_cmd", &[("cmd", &send_cmd()), ("room", room), ("id", id)])
}

pub fn reply_room_how(room: &str, id: &str) -> String {
    crate::i18n::text("zh-Hant", "mail.reply_room_how", &[("room", room), ("id", id), ("cmd", &reply_room_cmd(room, id))])
}

pub(in crate::bridge) fn send_ways() -> String {
    crate::i18n::text("zh-Hant", "mail.send_ways", &[("cmd", &send_cmd())])
}

pub fn reply_line_for(m: &Mail, plugin: bool) -> Option<String> {
    if m.expects_reply != Some(true) {
        return None;
    }
    Some(format!("【要回信】回信位址={} 信件編號={}：在視窗裡直接回答，對方看不到；請用 {} 寄回。", from_address(m), m.id, reply_how(m, plugin)))
}

pub(super) fn reply_how(m: &Mail, plugin: bool) -> String {
    let (a, id) = (from_address(m), &m.id);
    if let Some(room) = m.pair_room() {
        return if plugin { reply_room_how(room, id) } else { reply_room_cmd(room, id) };
    }
    if plugin {
        format!("asn_send（to=回信位址、reply_to=信件編號）或 {}", cmd_to(&a, "asn-cli send", &format!("--reply-to {id} --no-reply")))
    } else {
        reply_cmd(&a, id)
    }
}

#[cfg(test)]
pub fn responsive_note_for(engine_id: &str, plugin: bool) -> String {
    responsive_note_with(engine_id, plugin, None)
}

pub fn responsive_note_with(engine_id: &str, plugin: bool, room_id: Option<&str>) -> String {
    if engine_id != "claude" || plugin {
        return responsive_note(engine_id);
    }
    format!("{RESPONSIVE_HEAD}{}{}{RESPONSIVE_TAIL}", crate::bridge::claude_mail::owner_ask_note_no_mod(), send_how(room_id))
}

pub(in crate::bridge) fn send_how(room_id: Option<&str>) -> String {
    match room_id {
        Some(room) if crate::relay::valid_pair_room(room) => crate::i18n::text("zh-Hant", "mail.send_room_cmd", &[("cmd", &send_cmd()), ("room", room)]),
        Some(room) => format!("回這個群組：{} --room {room} --body \"內文\"。", send_cmd()),
        None => format!("寄信：{} --to <回信位址> --body \"內文\" --no-reply。", send_cmd()),
    }
}

pub fn tips_block(section: &str, engine_id: &str, plugin: bool, room_id: Option<&str>) -> String {
    if engine_id == "claude" && !plugin { format!("{}\n{section}\n", send_how(room_id)) } else { format!("{section}\n") }
}
