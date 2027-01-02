use super::*;

#[cfg(test)]
pub async fn pending(relay: &Relay, data_dir: &Path) -> Result<Vec<Pending>, String> {
    Ok(pending_round(relay, data_dir).await?.0)
}

pub(super) async fn pending_round(relay: &Relay, data_dir: &Path) -> Result<(Vec<Pending>, bool), String> {
    flush_outbox(relay, data_dir).await;
    let v = relay.api("acct_switch_pending", Some(json!({ "again": true }))).await?;
    let allow = allow_switch(data_dir);
    let free = allow && prefs_readable(data_dir);
    let (own, signed_ok) = (free && trust_own(data_dir), free && auto_allowed(data_dir, crate::heartbeat::now_ms()));
    let mut out = vec![];
    if !RESTORED.swap(true, std::sync::atomic::Ordering::SeqCst) {
        for (id, email, by, signed) in taken_restore(data_dir) {
            log_event(data_dir, "restored", &id, &format!("{by} {email}"));
            if !allow {
                refuse(relay, data_dir, &id).await;
                continue;
            }
            let vendor = vendor_of(&id);
            out.push(Pending { id, email, requested_by: by, needs_confirm: needs_confirm(own, signed_ok, signed), vendor });
        }
    }
    for row in v.get("requests").and_then(Value::as_array).cloned().unwrap_or_default() {
        match parse_pending(&row) {
            Ok((id, email, by)) => {
                let age = Duration::from_secs(row.get("taken_sec").and_then(Value::as_u64).unwrap_or(0));
                let unsent = outbox_read(data_dir).iter().any(|r| r.get("id").and_then(Value::as_str) == Some(id.as_str()));
                if !new_here(&id, crate::heartbeat::now_ms().saturating_sub(age.as_millis() as u64)) || unsent || age >= ENTRY_TTL {
                    continue;
                }
                let signed = row.get("signed").and_then(Value::as_bool) == Some(true);
                with_taken(|m| m.insert(id.clone(), (email.clone(), Instant::now().checked_sub(age).unwrap_or_else(Instant::now))));
                set_meta(&id, &by, signed);
                let vendor = row_vendor(&row).to_string();
                set_vendor(&id, &vendor);
                log_event(data_dir, "taken", &id, &format!("{by} {vendor} {email} signed={signed}"));
                if !allow {
                    refuse(relay, data_dir, &id).await;
                    continue;
                }
                out.push(Pending { id, email, requested_by: by, needs_confirm: needs_confirm(own, signed_ok, signed), vendor });
            }
            Err(why) => {
                if let Some(id) = row.get("id").and_then(Value::as_str).filter(|s| is_uuid(s)) {
                    log_event(data_dir, "invalid", id, &why);
                    send_result(relay, data_dir, id, "failed", &why).await;
                }
            }
        }
    }
    taken_persist(data_dir);
    let none = out.is_empty() && crate::link_asks::none_in(&v, "requests") && outbox_read(data_dir).is_empty();
    Ok((out, none))
}

pub async fn apply(relay: &Relay, data_dir: &Path, id: String, confirmed: bool) -> Result<Value, String> {
    let switch = local_switch_of(&vendor_of(&id));
    apply_with(relay, data_dir, id, confirmed, switch).await
}

pub type Switch = Box<dyn FnOnce(&str) -> Result<String, String> + Send>;

pub fn local_switch_of(vendor: &str) -> Switch {
    if vendor == "codex" {
        Box::new(|e: &str| crate::codex_library::local_switch(e).map(|o| o.notice))
    } else if vendor == "minimax" {
        Box::new(|e: &str| crate::minimax_accounts::local_switch(e).map(|o| o.notice))
    } else if vendor == "grok" {
        Box::new(|e: &str| crate::grok_accounts::local_switch(e).map(|o| o.notice))
    } else {
        Box::new(|e: &str| claude_accounts::local_switch(e).map(|o| o.notice))
    }
}

/// `switch` 由呼叫端注入：正式是本機切換，測試指到暫存家目錄
pub async fn apply_with(relay: &Relay, data_dir: &Path, id: String, confirmed: bool, switch: impl FnOnce(&str) -> Result<String, String> + Send + 'static) -> Result<Value, String> {
    let now = crate::heartbeat::now_ms();
    // 沒允許切換帳號（#371）：連本機按確認也不套用（畫面本來就收不到這種指令，這裡是最後一道關）
    let allow = allow_switch(data_dir);
    if !allow {
        if !with_taken(|m| m.contains_key(&id)) {
            return Err("找不到這個指令（已處理過或已過期）".into());
        }
        refuse(relay, data_dir, &id).await;
        return Err(NOT_ALLOWED.into());
    }
    // 設定讀不到：只有本機按了確認才算數
    let free = prefs_readable(data_dir);
    let own = free && trust_own(data_dir);
    // 只靠簽章放行的（沒按確認、也不是舊設定的「信任自己的設備」）才算進頻率上限
    let signed_free = free && !confirmed && !own && is_signed(&id);
    if signed_free && !auto_allowed(data_dir, now) {
        if !with_taken(|m| m.remove(&id).is_some()) {
            return Err("找不到這個指令（已處理過或已過期）".into());
        }
        log_event(data_dir, "rate_limited", &id, RATE_LIMITED);
        taken_persist(data_dir);
        send_result(relay, data_dir, &id, "failed", RATE_LIMITED).await;
        return Err(RATE_LIMITED.into());
    }
    let by_signed = signed_free;
    let allowed = confirmed || own || by_signed;
    if by_signed && with_taken(|m| m.contains_key(&id)) {
        auto_record(data_dir, now);
    }
    let res = {
        let id2 = id.clone();
        tokio::task::spawn_blocking(move || with_taken(|m| decide(m, &id2, allowed, switch))).await.map_err(|e| format!("背景工作失敗：{e}"))?
    };
    let Some((status, detail)) = res else { return Err("找不到這個指令（已處理過或已過期）".into()) };
    let how = if confirmed { "confirmed" } else if by_signed { "signed" } else if allowed { "trust_own" } else { "none" };
    log_event(data_dir, status, &id, &format!("{how} {detail}"));
    taken_persist(data_dir);
    send_result(relay, data_dir, &id, status, &detail).await;
    if status == "ok" {
        Ok(json!({ "status": status, "detail": detail }))
    } else {
        Err(detail)
    }
}

/// 這台沒有允許切換帳號（#371）：取走的指令直接拒絕，告訴發起端原因
pub(super) async fn refuse(relay: &Relay, data_dir: &Path, id: &str) {
    with_taken(|m| m.remove(id));
    log_event(data_dir, "refused", id, NOT_ALLOWED);
    taken_persist(data_dir);
    send_result(relay, data_dir, id, "denied", NOT_ALLOWED).await;
}

/// 使用者按了拒絕
pub async fn decline(relay: &Relay, data_dir: &Path, id: String) -> Result<(), String> {
    let removed = with_taken(|m| m.remove(&id).is_some());
    if removed {
        log_event(data_dir, "declined", &id, "");
        taken_persist(data_dir);
        send_result(relay, data_dir, &id, "denied", DENIED_BY_USER).await;
    }
    Ok(())
}
