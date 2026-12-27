//! Relay：收件匣、確認收件、未指定收件人的暫存、名稱同步。
use super::*;

impl Relay {
    pub async fn list(&self) -> Result<Value, String> {
        self.api("list", None).await
    }

    pub async fn list_with_quota(&self) -> Result<Value, String> {
        self.api("list&quota=1", None).await
    }

    /// 橋把一封沒指定收件視窗的信交給本人：留在信箱（不 ack），等 ASN 畫面收下。回傳 true＝新收到（同一封重複交來回 false）
    pub fn hold_unaddressed(&self, raw: Value) -> bool {
        let Some(id) = raw.get("id").and_then(Value::as_str).map(String::from) else { return false };
        if self.unaddressed_acked.lock().unwrap().contains(&id) {
            return false;
        }
        let mut held = self.unaddressed.lock().unwrap();
        if held.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(id.as_str())) {
            return false;
        }
        held.push(raw);
        true
    }

    pub fn set_bridge_running(&self, on: bool) {
        self.bridge_on.store(on, Ordering::Relaxed);
    }

    pub fn set_owner_dir(&self, dir: PathBuf) {
        // 讀回上次代收還沒交給畫面的信（壞檔當沒有）
        if let Some(v) = std::fs::read_to_string(dir.join(SPOOL_FILE)).ok().and_then(|t| serde_json::from_str::<Vec<Value>>(&t).ok()) {
            *self.spool.lock().unwrap() = v;
        }
        *self.owner_dir.lock().unwrap() = Some(dir);
    }

    /// 畫面端最近一次收信的時間（0＝從沒收過）
    pub fn ui_inbox_at(&self) -> u64 {
        self.ui_inbox_ms.load(Ordering::Relaxed)
    }

    /// 目前代收、還沒交給畫面的信件數
    pub fn spool_len(&self) -> usize {
        self.spool.lock().unwrap().len()
    }

    fn write_spool(&self, mails: &[Value]) -> bool {
        let Some(dir) = self.owner_dir.lock().unwrap().clone() else { return true };
        let t = serde_json::to_string(mails).unwrap_or_else(|_| "[]".into());
        crate::settings::atomic::write(&dir.join(SPOOL_FILE), t.as_bytes(), crate::settings::atomic::QUEUE).map_err(|e| elog!("spool save failed: {e}")).is_ok()
    }

    fn take_into_spool(&self, mine: Vec<Value>) -> (Vec<String>, usize) {
        let mut held = self.spool.lock().unwrap();
        let mut next = held.clone();
        let mut safe = vec![];
        for m in mine {
            let Some(id) = m.get("id").and_then(Value::as_str).map(String::from) else { continue };
            if !next.iter().any(|x| x.get("id").and_then(Value::as_str) == Some(id.as_str())) {
                if next.len() >= SPOOL_MAX {
                    continue;
                }
                next.push(m);
            }
            safe.push(id);
        }
        if safe.is_empty() || !self.write_spool(&next) {
            return (vec![], 0);
        }
        let added = next.len() - held.len();
        *held = next;
        (safe, added)
    }

    pub async fn fallback_tick(&self, now: u64, stale_ms: u64) -> Result<usize, String> {
        if !fallback_due(now, self.ui_inbox_at(), self.started_ms, stale_ms) {
            return Ok(0);
        }
        let mut added = 0usize;
        for w in self.active_names() {
            let v = self.api(&format!("inbox&agent={}", encode_component(&w)), None).await?;
            let mine: Vec<Value> = v.get("messages").and_then(Value::as_array).cloned().unwrap_or_default().into_iter().filter(|m| m.get("to_agent").and_then(Value::as_str) == Some(w.as_str())).collect();
            let (ids, new) = self.take_into_spool(mine);
            if ids.is_empty() {
                continue;
            }
            added += new;
            self.api(&format!("ack&agent={}", encode_component(&w)), Some(build_ack_body(&ids)?)).await?;
        }
        Ok(added)
    }

    /// 同一個節點上只讓一個 ASN 程式去撈沒指定收件人的信（免得兩個視窗各顯示一次）：記號檔 owner-inbox.pid 放負責的 pid。
    /// 內建橋在跑的程式一律拿走記號；沒跑橋的程式只在記號檔沒人（或那個 pid 已死）時才拿
    pub(super) fn owns_unaddressed(&self) -> bool {
        let Some(dir) = self.owner_dir.lock().unwrap().clone() else { return true };
        let (f, me) = (dir.join("owner-inbox.pid"), std::process::id());
        if !self.bridge_on.load(Ordering::Relaxed) {
            let other = std::fs::read_to_string(&f).ok().and_then(|s| s.trim().parse::<u32>().ok());
            if other.map(|p| p != me && crate::heartbeat::pid_alive(p)).unwrap_or(false) {
                return false;
            }
        }
        let _ = std::fs::write(&f, me.to_string());
        true
    }

    pub(super) async fn pull_unaddressed(&self) {
        if self.bridge_on.load(Ordering::Relaxed) || !self.owns_unaddressed() {
            return;
        }
        let Ok(v) = self.api(&inbox_action(&self.active_names()), None).await else { return };
        for m in v.get("messages").and_then(Value::as_array).cloned().unwrap_or_default() {
            let none = m.get("to_agent").and_then(Value::as_str).map(|a| a.is_empty() || is_person_alias(a)).unwrap_or(true);
            let from = m.get("from_agent").and_then(Value::as_str).unwrap_or("");
            if none && !crate::notice_name::is_system_notice(from, m.get("kind").and_then(Value::as_str), None, m.get("from_owner").and_then(Value::as_bool)) {
                self.hold_unaddressed(m);
            }
        }
    }

    /// 目前等著交給本人的信件 id
    pub fn unaddressed_ids(&self) -> Vec<String> {
        self.unaddressed.lock().unwrap().iter().filter_map(|m| m.get("id").and_then(Value::as_str).map(String::from)).collect()
    }

    pub async fn inbox(&self) -> Result<Value, String> {
        self.ui_inbox_ms.store(crate::heartbeat::now_ms(), Ordering::Relaxed);
        let names = self.active_names();
        self.pull_unaddressed().await;
        let mut all: Vec<Value> = vec![];
        let mut map = HashMap::new();
        for (i, w) in names.iter().enumerate() {
            let mut v = match self.api(&format!("inbox&agent={}", encode_component(w)), None).await {
                Ok(v) => v,
                Err(e) if i == 0 => return Err(e),
                Err(_) => continue,   // 舊名那邊失敗不影響現用名
            };
            // 後端已過濾；這裡再擋一次：不是寄給這個名字的信絕不交給前端、也不會被 ack
            if let Some(arr) = v.get_mut("messages").and_then(Value::as_array_mut) {
                for m in arr.drain(..) {
                    if m.get("to_agent").and_then(Value::as_str) == Some(w.as_str()) {
                        if let Some(id) = m.get("id").and_then(Value::as_str) {
                            map.insert(id.to_string(), w.clone());
                        }
                        all.push(m);
                    }
                }
            }
        }
        // 沒指定收件視窗的信：以本視窗名義交給畫面（標記 unaddressed）；ack 走節點信箱（對應名字留空）
        for raw in self.unaddressed.lock().unwrap().iter() {
            let Some(id) = raw.get("id").and_then(Value::as_str) else { continue };
            let mut m = raw.clone();
            m["to_agent"] = json!(names[0]);
            m["unaddressed"] = json!(true);
            map.insert(id.to_string(), String::new());
            all.push(m);
        }
        // Rust 代收的信（已 ack 過後台）：交給畫面；畫面確認收下才從代收區移除。
        // 標 spooled：畫面一次收到很多封時不逐封跳提示（#339：0.1.92 裝上時代收了 437 封）
        for m in self.spool.lock().unwrap().iter() {
            if !m.get("id").and_then(Value::as_str).map(|i| all.iter().any(|a| a.get("id").and_then(Value::as_str) == Some(i))).unwrap_or(true) {
                let mut m = m.clone();
                m["spooled"] = json!(true);
                all.push(m);
            }
        }
        *self.ack_agent.lock().unwrap() = map;
        Ok(json!({ "messages": all }))
    }

    pub async fn ack(&self, ids: &[String]) -> Result<Value, String> {
        build_ack_body(ids)?;
        // 代收區的信後台早已 ack：只從代收區移除，不再送後台
        let spooled: Vec<String> = {
            let mut sp = self.spool.lock().unwrap();
            let had: Vec<String> = ids.iter().filter(|i| sp.iter().any(|m| m.get("id").and_then(Value::as_str) == Some(i.as_str()))).cloned().collect();
            sp.retain(|m| !m.get("id").and_then(Value::as_str).map(|i| had.iter().any(|h| h == i)).unwrap_or(false));
            if !had.is_empty() {
                self.write_spool(&sp);
            }
            had
        };
        let ids: Vec<String> = ids.iter().filter(|i| !spooled.contains(i)).cloned().collect();
        let ids = &ids[..];
        if ids.is_empty() {
            return Ok(json!({ "acked": spooled.len() }));
        }
        let cur = self.window_name();
        let mut by: Vec<(String, Vec<String>)> = vec![];
        {
            let map = self.ack_agent.lock().unwrap();
            for id in ids {
                let a = map.get(id).cloned().unwrap_or_else(|| cur.clone());
                match by.iter_mut().find(|(n, _)| *n == a) {
                    Some((_, v)) => v.push(id.clone()),
                    None => by.push((a, vec![id.clone()])),
                }
            }
        }
        let mut acked = 0u64;
        for (agent, group) in by {
            let action = if agent.is_empty() { "ack".to_string() } else { format!("ack&agent={}", encode_component(&agent)) };
            let r = self.api(&action, Some(build_ack_body(&group)?)).await?;
            acked += r.get("acked").and_then(Value::as_u64).unwrap_or(0);
            if agent.is_empty() {
                self.unaddressed.lock().unwrap().retain(|m| !m.get("id").and_then(Value::as_str).map(|i| group.iter().any(|g| g == i)).unwrap_or(false));
                let mut done = self.unaddressed_acked.lock().unwrap();
                done.extend(group.iter().cloned());
                let n = done.len();
                if n > 200 {
                    done.drain(..n - 200);
                }
            }
        }
        Ok(json!({ "acked": acked + spooled.len() as u64 }))
    }

    /// 把這台設備的顯示名（nodes.name）設成目前的視窗名，名單才會讓別台設備的前台顯示這台的 ASN 視窗名。
    /// 只改自己這個節點的 name。後台還沒部署（404／400）當作不支援、靜默略過；其他失敗只記 log 並稍後再試，不打擾使用者。
    pub async fn sync_device_name(&self) {
        for wait in [0u64, 30, 120] {
            if wait > 0 {
                tokio::time::sleep(Duration::from_secs(wait)).await;
            }
            match self.api("set_name", Some(build_set_name_body(&self.window_name()))).await {
                Ok(_) => break,
                Err(e) if set_name_unsupported(&e) => break,
                Err(e) => elog!("set_name failed: {e}"),
            }
        }
        self.sync_window_renames().await;
    }

    /// 視窗改名後，請後台把群組成員記錄一併改名（#229）。啟動與改名時各送一次；後台沒有這個動作（404／400）就靜默略過，失敗只記 log
    pub async fn sync_window_renames(&self) {
        for body in pending_window_renames(&self.active_names()) {
            match self.api("window_rename", Some(body)).await {
                Ok(_) => {}
                Err(e) if set_name_unsupported(&e) => return,
                Err(e) => elog!("window_rename failed: {e}"),
            }
        }
    }
}
