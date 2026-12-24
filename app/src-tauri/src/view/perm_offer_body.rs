use crate::launch::claude_screen::{option_kind_code, FullOption};
use crate::launch::term::PhoneOffer;
use serde_json::{json, Value};

pub(crate) fn offer_body(o: &PhoneOffer) -> Value {
    let options: Vec<Value> = o.options.iter().map(|x| json!({ "n": x.n, "label": x.label })).collect();
    let mut body = json!({ "window_name": o.name, "prompt_text": o.text, "complete": o.complete, "options": options, "hash": o.hash });
    if !o.options_full.is_empty() {
        let full: Vec<Value> = o.options_full.iter().map(option_body).collect();
        body["options_full"] = json!(full);
        body["risk"] = json!({ "codes": o.risk.codes, "uncertain": o.risk.uncertain });
        body["full_len"] = json!(o.full_len);
    }
    if o.answer_in_window {
        body["answer_in_window"] = json!(true);
    }
    body
}

fn option_body(o: &FullOption) -> Value {
    let mut body = json!({ "n": o.n, "label": o.label, "kind": option_kind_code(o.kind) });
    if o.needs_text {
        body["needs_text"] = json!(true);
    }
    body
}

pub(super) fn for_other_devices(o: &PhoneOffer) -> PhoneOffer {
    let mut away = o.clone();
    away.options_full.retain(|x| !x.needs_text && !x.in_window && !o.answer_in_window);
    if o.answer_in_window {
        away.options.clear();
    }
    away.answer_in_window = false;
    away
}

pub fn window_offer_body(o: &PhoneOffer, launch_id: Option<&str>) -> Value {
    let mut body = offer_body(o);
    if let Some(id) = launch_id {
        body["launch_id"] = json!(id);
    }
    body
}
