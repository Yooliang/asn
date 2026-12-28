use super::*;

enum Hold {
    Declined,
    Until(Instant),
}

static HOLD: Mutex<Option<HashMap<String, (String, Hold)>>> = Mutex::new(None);
pub(super) const SETTLE: Duration = Duration::from_secs(10);
pub(super) const RETRY: Duration = Duration::from_secs(60);

fn with_hold<T>(f: impl FnOnce(&mut HashMap<String, (String, Hold)>) -> T) -> T {
    f(HOLD.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new))
}

pub(super) fn declined(term_id: &str, hash: &str) {
    with_hold(|m| m.insert(term_id.to_string(), (hash.to_string(), Hold::Declined)));
}

pub(super) fn wait_before_retry(term_id: &str, hash: &str, wait: Duration) {
    with_hold(|m| m.insert(term_id.to_string(), (hash.to_string(), Hold::Until(Instant::now() + wait))));
}

fn held(term_id: &str, hash: &str) -> bool {
    with_hold(|m| match m.get(term_id) {
        Some((h, Hold::Declined)) => h == hash,
        Some((h, Hold::Until(t))) => h == hash && Instant::now() < *t,
        None => false,
    })
}

#[cfg(test)]
pub(super) fn reset_for_test() {
    with_hold(|m| m.clear());
}

async fn withdraw_answer(relay: &Relay, data_dir: &Path, term_id: &str, detail: &str) {
    let is_answer = local_by_term(term_id).and_then(|k| with_out(|m| m.get(&k).map(|o| o.payload.kind == Kind::Answer))).unwrap_or(false);
    if !is_answer {
        return;
    }
    let Some((_, o)) = cancel_local_for_term(term_id) else { return };
    if let Some(rid) = o.remote_id.as_deref() {
        cancel_remote(relay, data_dir, rid, &o.payload.hash, detail).await;
    }
}

async fn cancel_remote(relay: &Relay, data_dir: &Path, rid: &str, hash: &str, detail: &str) {
    match api_result(relay, rid, "cancelled", detail).await {
        Ok(()) => log_event(data_dir, "cancelled", rid, hash, 0, "answer_withdraw"),
        Err(e) => log_event(data_dir, "cancel_failed", rid, hash, 0, &e),
    }
}

pub async fn follow_screen(relay: &Relay, data_dir: &Path, term_id: &str, status: &crate::launch::term::TermStatus) {
    if !status.prompt_gone() {
        return;
    }
    with_hold(|m| m.remove(term_id));
    withdraw_answer(relay, data_dir, term_id, "題目已經不在畫面上").await;
}

pub async fn offer_answer(
    relay: &Relay,
    terms: &LiveTerms,
    data_dir: &Path,
    term_id: &str,
    prompt_kind: &str,
    prompt_text: &str,
    options: &[TermOption],
) -> Result<String, String> {
    adopt_write_allowed(terms, term_id, Kind::Answer)?;
    if options.is_empty() {
        return Err("沒有可選的項目".into());
    }
    let listed = terms.list().into_iter().find(|t| t.id == term_id).ok_or_else(|| "沒有這個終端".to_string())?;
    offer_question(relay, data_dir, term_id, &folder_label(&listed.cwd), prompt_kind, prompt_text, options).await
}

pub(super) async fn offer_question(
    relay: &Relay,
    data_dir: &Path,
    term_id: &str,
    folder: &str,
    prompt_kind: &str,
    prompt_text: &str,
    options: &[TermOption],
) -> Result<String, String> {
    let key = format!("{term_id}:{prompt_kind}");
    let hash = hash_answer(prompt_kind, prompt_text, options);
    if let Some(k) = local_by_term(term_id) {
        let other = with_out(|m| m.get(&k).is_some_and(|o| o.payload.kind == Kind::Answer && o.payload.hash != hash));
        if !other {
            return Ok(key);
        }
        withdraw_answer(relay, data_dir, term_id, "題目換了").await;
    }
    if held(term_id, &hash) {
        return Ok(key);
    }
    let outgoing = Outgoing {
        payload: Payload {
            term_id: term_id.to_string(),
            kind: Kind::Answer,
            text: String::new(),
            enter: false,
            prompt_kind: prompt_kind.to_string(),
            prompt_text: prompt_text.to_string(),
            options: options.to_vec(),
            hash: hash.clone(),
        },
        created: Instant::now(),
        remote_id: None,
    };
    register_local(&key, outgoing)?;
    let body = json!({
        "kind": "answer",
        "term_id": term_id,
        "folder_label": folder,
        "preview": preview_prompt(prompt_text),
        "enter": false,
        "options": options_json(options),
        "hash": hash,
    });
    let made = api_create(relay, body).await.and_then(|v| {
        v.get("id").and_then(Value::as_str).filter(|s| is_uuid(s)).map(String::from).ok_or_else(|| "這一題沒有送到手機，請稍後再試".to_string())
    });
    match made {
        Ok(rid) => {
            let kept = with_out(|m| match m.get_mut(&key) {
                Some(o) if o.payload.hash == hash => {
                    o.remote_id = Some(rid.clone());
                    true
                }
                _ => false,
            });
            if kept {
                log_event(data_dir, "create_answer", &rid, &hash, prompt_text.len(), term_id);
            } else {
                cancel_remote(relay, data_dir, &rid, &hash, "題目換了").await;
            }
            Ok(key)
        }
        Err(e) => {
            if with_out(|m| m.get(&key).is_some_and(|o| o.payload.hash == hash)) {
                take_local(&key);
            }
            wait_before_retry(term_id, &hash, if e.contains("busy") { SETTLE } else { RETRY });
            Err(e)
        }
    }
}

#[cfg(test)]
#[path = "answer_tests.rs"]
mod answer_tests;
