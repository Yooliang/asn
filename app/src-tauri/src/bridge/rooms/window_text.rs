use super::*;

pub fn room_text_for_window(group: &str, room_id: &str, msg: &Value, attach_cmd: Option<&str>, room_cmd: Option<&str>, waited_ms: u64, engine_id: &str, plugin: bool) -> String {
    room_text_tips(group, room_id, msg, attach_cmd, room_cmd, waited_ms, engine_id, plugin, None)
}

#[allow(clippy::too_many_arguments)]
pub fn room_text_tips(group: &str, room_id: &str, msg: &Value, attach_cmd: Option<&str>, room_cmd: Option<&str>, waited_ms: u64, engine_id: &str, plugin: bool, tips: Option<&str>) -> String {
    let hint = if has_relation(msg) { format!("{ROOM_HINT}{RELATION_HINT}") } else { ROOM_HINT.to_string() };
    let who = from_note_line(msg).map(|c| format!("{c}\n")).unwrap_or_default();
    let card = crate::bridge::card_hint::card_hint(room_id, msg, room_cmd).map(|c| format!("{c}\n")).unwrap_or_default();
    let rank_line = wake_of(msg).filter(|w| w.total >= 2).map(|w| format!("{}\n", wake_line(&w, waited_ms))).unwrap_or_default();
    let section = tips.map(|t| crate::bridge::mail::tips_block(t, engine_id, plugin, Some(room_id))).unwrap_or_default();
    let note = if crate::bridge::mail::sends_own_mail(engine_id) && tips.is_none() {
        format!("{}\n", crate::bridge::mail::responsive_note_with(engine_id, plugin, Some(room_id)))
    } else if engine_id == "acp" {
        format!("{}\n", if card.is_empty() { ACP_ROOM_NOTE } else { ACP_CARD_NOTE })
    } else {
        String::new()
    };
    format!("{}\n{}\n{who}{}{}{}{}{}", room_header(group, msg), hint, card, rank_line, note, section, room_body(msg, attach_cmd))
}
