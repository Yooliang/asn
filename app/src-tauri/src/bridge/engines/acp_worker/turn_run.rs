//! 工作者的一輪：被拒絕動作的備註、登入失效自動重開、開場說明、送出一輪與各種重送的路、佇列的推進。
use super::*;

impl Worker {
    // ---- 一輪 ----
    pub(super) fn note_denied(&self, denied: &[Denied]) -> String {
        if denied.is_empty() {
            return String::new();
        }
        format!("\n\n（備註：{} 想做的這些動作依這個工作者的政策被拒絕了：\n{}）", self.i.cfg.name, denied.iter().take(5).map(|d| format!("- {}", d.summary)).collect::<Vec<_>>().join("\n"))
    }

    /// 這次可不可以做「登入失效自動重開」：距上次超過一小時才行，行就記下時間
    pub(super) fn take_auth_retry(&self) -> bool {
        let mut s = self.st.lock().unwrap();
        let now = now_ms();
        if now.saturating_sub(s.auth_retry_at) < AUTH_RETRY_COOLDOWN_MS && s.auth_retry_at != 0 {
            return false;
        }
        s.auth_retry_at = now;
        true
    }

    /// 接回的舊對話裡，上次送出的開場說明跟這次要送的不一樣（指紋缺或不同）。帳本裡沒有對話編號＝新對話，那條路由 need_preamble 管
    pub(super) fn preamble_stale(&self, cfg: &WorkerCfg, want_fp: &str) -> bool {
        !self.i.store.get(cfg).is_empty() && self.i.store.preamble_fp(cfg) != want_fp
    }

    pub(super) async fn run_turn(self: &Arc<Self>, job: &Job) -> Result<TurnResult, WorkerError> {
        let cfg = self.cfg_now();
        self.st.lock().unwrap().turn_grant.clear();
        let mut d = self.ensure_driver(self.base_full()).await?;
        // 開場說明要不要送（#2351）：沒有接回的對話（need_preamble）照舊要送；接回舊對話時，帳本裡「上次送出的開場說明指紋」
        // 缺（舊帳本）或跟這次要送的不同（權限、文案改了），也要重送，免得舊對話裡還留著「你目前是唯讀的」
        let want_fp = preamble_fingerprint(&preamble_for(&cfg));
        let first = {
            let s = self.st.lock().unwrap();
            // ensure_driver 之後才判斷：resume 失敗會把它設回 true
            if s.need_preamble || self.preamble_stale(&cfg, &want_fp) { format!("{}{}", preamble_for(&cfg), s.handover.as_deref().map(|h| format!("{h}

---
")).unwrap_or_default()) } else { String::new() }
        };
        let mut sent_preamble = !first.is_empty();
        let remember = |d: &Arc<dyn Driver>| {
            let id = d.session_id();
            if !id.is_empty() && id != self.i.store.get(&cfg) {
                self.i.store.set(&cfg, &id);
            }
            if let Some(n) = d.take_spent() {
                self.i.store.spend(&cfg, &id, n);
            }
        };
        let mut r = d.turn(format!("{first}{}", job.text), cfg.turn_timeout_ms, cfg.turn_max_ms).await;
        remember(&d);
        // 網路暫時斷線（連不上 Google 之類）：這一輪還沒有任何工具步驟就斷的，等一下自動再試一次；
        // 已經動過手的（跑過指令、改過檔）不重送，免得做第二次，回「可能做了一半」讓人決定。
        // 登入、額度不在這裡處理（is_network_error 會排除它們）
        // 上游回 5xx 加 HTML 錯誤頁（502 等，#1673）同樣算暫時的：再試一次，條件與限制（沒動過手、只一次）都和網路斷線一樣；
        // 還是失敗時保留原本的錯誤原文，群組通知才認得出是「那家暫時出錯（502）」（#1366）
        let net_err = r.as_ref().err().filter(|e| e.code == "agent" && (is_network_error(&e.message) || upstream_5xx(&e.message).is_some())).cloned();
        if let Some(e) = net_err {
            let up = upstream_5xx(&e.message);
            // 只有 agy 驅動會記「這一輪有沒有工具步驟」；通用 ACP 驅動不知道，保守起見不自動重送（asn調查員／asn真 #526）
            if e.had_steps || cfg.protocol != "agy-stream" {
                let what = if up.is_some() { "上游暫時出錯" } else { "網路斷線" };
                self.log(if e.had_steps { format!("{what}，但這一輪已經有工具步驟：不自動重送") } else { format!("{what}，這類工作者不知道這一輪有沒有動過手：不自動重送") });
                // 上游 5xx：原文（含「(code 502): HTML response」）要留著，群組通知靠它認出是那家暫時出錯（#1366）；後面再補一句可能做了一半
                let mut half = WorkerError::new("agent", if up.is_some() { format!("{}（這一輪可能做了一半）", e.message) } else { format!("{what}，這一輪可能做了一半") });
                half.had_steps = true; // 不能整封重送（核心的延遲補送也看這個，#1670）
                r = Err(half);
            } else if self.st.lock().unwrap().net_retried.contains(&job.id) {
                self.log("這是補送的那一次，已經自己再試過了：不再重複再試（#1670）");
            } else {
                {
                    let mut s = self.st.lock().unwrap();
                    if s.net_retried.len() >= 64 {
                        s.net_retried.clear();
                    }
                    s.net_retried.insert(MailId::from(&job.id));
                }
                let wait = NET_RETRY_MS.load(std::sync::atomic::Ordering::Relaxed);
                #[cfg(test)]
                let wait = test_hooks::net_wait_override(&cfg.name).unwrap_or(wait);
                match up {
                    Some(code) => self.log(format!("上游暫時出錯（{code}）：等 {} 秒自動再試一次", wait / 1000)),
                    None => self.log(format!("網路暫時斷線：等 {} 秒自動再試一次", wait / 1000)),
                }
                // 先把這一輪的驅動拿掉並停下：agy 回完錯誤到行程真的結束之間有空檔（機器忙時更久），
                // 不拿掉的話 ensure_driver 會沿用這個快結束的驅動，重試的那一輪會被它的結束結案成 crash（#752、#994）。
                // 拿掉之後它的結束因為世代不同不會再算到這裡；對話編號已經記下，新驅動照樣接回同一段對話
                let old = self.st.lock().unwrap().driver.take();
                if let Some(old) = old {
                    old.stop();
                }
                tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
                // 等的這段時間若被人按了「關閉」或「移除」，就不要再把驅動拉起來（#528）
                let gone = { let s = self.st.lock().unwrap(); s.admin_stopped || s.stopping };
                if gone {
                    self.log("等待重試期間工作者已被關閉：不再重試");
                    return Err(WorkerError::new("agent", "工作者已被關閉，這封信沒有再重試"));
                }
                d = self.ensure_driver(self.base_full()).await?;
                // 新驅動接不回原本的對話（新對話不知道前情）而這一輪原本沒帶開場說明：補上，和「寫到不能寫的位置」同一個處理
                let first = if first.is_empty() && d.resume_lost() { preamble_for(&cfg) } else { first.clone() };
                sent_preamble |= !first.is_empty();
                r = d.turn(format!("{first}{}", job.text), cfg.turn_timeout_ms, cfg.turn_max_ms).await;
                remember(&d);
                let still = r.as_ref().err().map(|e| e.code == "agent" && (is_network_error(&e.message) || upstream_5xx(&e.message).is_some())).unwrap_or(false);
                self.log(if still { "再試一次仍然斷線" } else { "再試一次後恢復正常" });
                // 上游 5xx 再試還是 5xx：保留原文（那家暫時出錯的說明靠它），不改寫成「連不上」
                if still && up.is_none() {
                    let who = if cfg.protocol == "agy-stream" { "Google" } else { "網路" };
                    r = Err(WorkerError::new("agent", format!("{who} 暫時連不上，稍後再試")));
                }
            }
            // 到這裡還是失敗：agy 回完錯誤之後行程很快就會結束，這個驅動已經是快結束的。不拿掉的話，之後的補送
            // （核心延遲補送、或緊接著來的下一封）會沿用它，被它稍後的結束結案成 crash；和重試前拿掉舊驅動同一個道理（#752、#994、#2292）
            if r.is_err() {
                let old = self.st.lock().unwrap().driver.take();
                if let Some(old) = old {
                    old.stop();
                }
            }
        }
        let mut conv_note = String::new();
        let bounce = r.as_ref().err().and_then(|e| e.redirect.clone().map(|p| (p, false)).or_else(|| e.reread.clone().map(|p| (p, true))));
        if let Some((path, read)) = bounce {
            self.log(if read { format!("讀到不能讀的位置（{}）：接回同一段對話，請它換方法", redact(&path)) } else { format!("寫到不能寫的位置（{}）：接回同一段對話，請它改寫到工作資料夾", redact(&path)) });
            let old = self.st.lock().unwrap().driver.take();
            if let Some(old) = old {
                old.stop();
            }
            d = self.ensure_driver(self.base_full()).await?;
            let note = if read { reread_note(&path) } else { redirect_note(&path, &cfg.cwd) };
            let text = if d.resume_lost() {
                sent_preamble = true;
                format!("{}{note}\n\n---\n{}", preamble_for(&cfg), job.text)
            } else {
                note
            };
            r = d.turn(text, cfg.turn_timeout_ms, cfg.turn_max_ms).await;
            remember(&d);
            self.log(match (read, r.is_ok()) {
                (true, true) => "換方法後完成",
                (true, false) => "換方法後仍然失敗",
                (false, true) => "換位置後完成",
                (false, false) => "換位置後仍然失敗",
            });
            conv_note.push_str(&if read {
                format!("\n\n（收發室）中途有一次讀到不允許的位置：{}，已中止並請它換方法。", redact(&path))
            } else {
                format!("\n\n（收發室）中途有一次寫到不允許的位置：{}，已中止並請它改寫到工作資料夾；那個位置可能已經留下檔案。", redact(&path))
            });
        }
        if r.as_ref().err().map(|e| e.code == "auth").unwrap_or(false) && self.take_auth_retry() {
            self.log("登入失效（401）：自動重開驅動再試一次");
            let old = self.st.lock().unwrap().driver.take();
            if let Some(old) = old {
                old.stop();
            }
            d = self.ensure_driver(self.base_full()).await?;
            r = d.turn(format!("{first}{}", job.text), cfg.turn_timeout_ms, cfg.turn_max_ms).await;
            remember(&d);
            self.log(if r.is_ok() { "重開後恢復正常" } else { "重開後仍然登入失效" });
            // 重開後還是 401：多半是存著的那段舊對話本身壞了（綁著過期的登入），重開只會接回同一段。丟掉它、開新對話再試一次（#517）
            let dropped = self.i.store.get(&cfg);
            if r.as_ref().err().map(|e| e.code == "auth").unwrap_or(false) && !dropped.is_empty() {
                self.log(format!("存著的對話 {dropped} 重開後仍然 401：丟掉它，改開新對話再試一次"));
                let before = self.i.store.spent(&cfg);
                let put_back = || {
                    self.i.store.set(&cfg, &dropped);
                    if let Some((sid, n)) = &before {
                        self.i.store.spend(&cfg, sid, *n);
                    }
                };
                self.i.store.clear(&cfg);
                let (prev_preamble, prev_handover) = {
                    let mut s = self.st.lock().unwrap();
                    let prev = (s.need_preamble, s.handover.clone());
                    s.need_preamble = true;
                    s.handover = Some(admin::handover_prompt(&crate::partner::id::DisplayName::new(&cfg.name), &format!("前任的對話（{dropped}）綁著過期的登入，重開後仍然 401，已改開新對話。"), &self.history(Some(&job.id))));
                    prev
                };
                let old = self.st.lock().unwrap().driver.take();
                if let Some(old) = old {
                    old.stop();
                }
                d = match self.ensure_driver(self.base_full()).await {
                    Ok(d) => d,
                    Err(e) => {
                        put_back();
                        let mut s = self.st.lock().unwrap();
                        s.need_preamble = prev_preamble;
                        s.handover = prev_handover;
                        return Err(e);
                    }
                };
                let first = {
                    let s = self.st.lock().unwrap();
                    format!("{}{}", preamble_for(&cfg), s.handover.as_deref().map(|h| format!("{h}\n\n---\n")).unwrap_or_default())
                };
                sent_preamble = true;
                r = d.turn(format!("{first}{}", job.text), cfg.turn_timeout_ms, cfg.turn_max_ms).await;
                remember(&d);
                let ok = r.is_ok();
                self.log(if ok { "改開新對話後恢復正常" } else { "改開新對話後仍然登入失效" });
                if !ok {
                    put_back();
                    let old = self.st.lock().unwrap().driver.take();
                    if let Some(old) = old {
                        old.stop();
                    }
                    let mut s = self.st.lock().unwrap();
                    s.need_preamble = prev_preamble;
                    s.handover = prev_handover;
                } else {
                    self.log(format!("已丟掉舊對話 {dropped}，改用新對話"));
                    conv_note.push_str(&format!("\n\n（備註：{} 存著的舊對話壞了，這次改開新對話，它不記得之前聊過的內容。）", cfg.name));
                    // 給擁有者的通知不帶內部對話編號（編號只寫日誌）
                    self.notice_owners("conv-reset", &format!("{} 存著的舊對話壞了（重開後仍然登入失效），已改開新對話；它不記得之前聊過的內容。", cfg.name), Some(job));
                }
            }
        }
        let mut res = r?;
        if !conv_note.is_empty() {
            res.text.push_str(&conv_note);
        }
        // 成功送出開場說明才記指紋（失敗不記，下一輪還會再送）
        if sent_preamble {
            self.i.store.set_preamble_fp(&cfg, &want_fp);
        }
        {
            let mut s = self.st.lock().unwrap();
            s.need_preamble = false;
            s.handover = None;
        }
        // agy 的指令被它自己拒絕了，而政策是 ask：事後問人，同意就用放行模式重跑這一輪
        let exec_denied: Vec<Denied> = res.denied.iter().filter(|x| x.category == "execute").cloned().collect();
        if !exec_denied.is_empty() && cfg.permissions.rule("execute") == Verdict::Ask && d.supports_retry_with_grant() && !job.no_reply {
            let summary = exec_denied.iter().take(3).map(|x| x.summary.clone()).collect::<Vec<_>>().join("；");
            let verdict = self.ask_human(Some(job), "execute", &summary, "").await;
            if verdict == Verdict::Allow {
                d = self.ensure_driver(true).await?;
                let r2 = d.turn(format!("（授權已核可）請重新執行剛才被拒絕的動作：{summary}。完成後，把原本信件要的回覆一併給我。"), cfg.turn_timeout_ms, cfg.turn_max_ms).await;
                remember(&d);
                d.stop(); // 放行模式只用這一輪；下一輪回到一般模式（resume 同一個 conversation）
                self.st.lock().unwrap().driver = None;
                res = r2?;
            }
        }
        Ok(res)
    }

    fn not_asked_note(&self, job: &Job) -> String {
        let left = std::mem::take(&mut self.st.lock().unwrap().not_asked);
        if left.is_empty() || !job.room {
            return String::new();
        }
        format!("（{} 想做下面的事，要主人允許，但現在問不到主人，所以先沒做：\n{}）", self.i.cfg.name, left.iter().take(5).map(|s| format!("- {s}")).collect::<Vec<_>>().join("\n"))
    }

    pub(super) fn pump(self: &Arc<Self>) {
        let me = self.clone();
        crate::rt::spawn(async move { me.pump_inner().await });
    }

    pub(super) async fn pump_inner(self: Arc<Self>) {
        let job = {
            let mut s = self.st.lock().unwrap();
            if s.running || s.stopping {
                return;
            }
            let Some(j) = s.queue.pop_front() else { return };
            s.running = true;
            s.turn_grant.clear();
            s.not_asked.clear();
            s.running_job = Some(j.clone());
            j
        };
        let name = self.i.cfg.name.clone();
        let ev = |e: EngineEvent| {
            let _ = self.i.events.send(e);
        };
        // 真的開始之前先記：程序被直接結束也留得下，重開後才知道這封可能做到一半（#828）
        if let Err(e) = crate::bridge::channel_turns::mark_started(&self.i.work_dir, &job.id) {
            self.log(format!("記不下這封開始了 id={}：{e}", job.id));
        }
        let mut keep_mark = false;
        match self.run_turn(&job).await {
            Ok(res) => {
                if self.st.lock().unwrap().health != Health::Ok {
                    self.set_health(Health::Ok, "");
                }
                crate::quota_readers::note_agy_reply(&self.i.cfg.roster_engine, now_ms() as i64);
                ev(EngineEvent::TurnOk { worker: name.clone(), id: job.id.clone() });
                let said = res.text.trim();
                let text = if job.room { said.trim_end_matches(crate::bridge::engines::acp::STOPPED_AT_REFUSAL).trim_end() } else { said }.to_string();
                let not_asked = self.not_asked_note(&job);
                if job.no_reply {
                    self.log(format!("不需回覆的信 {} 處理完（{} 字，不寄回）", job.id, text.chars().count()));
                    ev(EngineEvent::Replied(job.id.clone()));
                } else if !not_asked.is_empty() {
                    let text = [text, not_asked].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join("\n\n");
                    ev(EngineEvent::Reply { from: name.clone(), text, mail_id: Some(job.id.clone()) });
                    ev(EngineEvent::Replied(job.id.clone()));
                } else if text.is_empty() && job.room {
                    let denied = if res.denied.is_empty() { String::new() } else { format!("；被政策擋下的動作：{}", res.denied.iter().take(3).map(|d| d.summary.clone()).collect::<Vec<_>>().join("；")) };
                    self.log(format!("群組訊息 {} 看過、不回（沒有回覆文字{denied}）", job.id));
                    ev(EngineEvent::Replied(job.id.clone()));
                } else if text.is_empty() {
                    let why = if res.denied.is_empty() { String::new() } else { format!("（它想做的事被政策拒絕了：{}）", res.denied.iter().take(3).map(|d| d.summary.clone()).collect::<Vec<_>>().join("；")) };
                    ev(EngineEvent::Fail(job.id.clone(), format!("{name} {RECEIVED}沒有產出回覆文字{why}")));
                } else {
                    ev(EngineEvent::Reply { from: name.clone(), text: format!("{text}{}", self.note_denied(&res.denied)), mail_id: Some(job.id.clone()) });
                    ev(EngineEvent::Replied(job.id.clone()));
                }
            }
            Err(e) => {
                let err = self.apply_failure(e, Some(&job));
                self.log(format!("這一輪失敗 id={} code={}：{}", job.id, err.code, err.message));
                // 工作者被停止：重開 ASN 時事件沒人收，記號要留給重開後判斷；ASN 還開著的話核心收到事件會清掉
                keep_mark = err.code == "stopped";
                if job.no_reply {
                    ev(EngineEvent::Replied(job.id.clone()));
                } else {
                    // 上游 5xx：另外告訴核心這一輪有沒有工具步驟，沒有的話核心會延遲補送（#1670）
                    if err.code == "agent" && upstream_5xx(&err.message).is_some() {
                        ev(EngineEvent::UpstreamFail { id: job.id.clone(), reason: self.explain(&err), retryable: !err.had_steps && self.i.cfg.protocol == "agy-stream" });
                    } else {
                        ev(EngineEvent::Fail(job.id.clone(), self.explain(&err)));
                    }
                }
                if matches!(err.code, "timeout" | "turn-too-long" | "violation" | "crash" | "auth" | "quota") {
                    let d = self.st.lock().unwrap().driver.take();
                    if let Some(d) = d {
                        d.stop();
                    }
                }
            }
        }
        if !keep_mark {
            crate::bridge::channel_turns::clear_started(&self.i.work_dir, &job.id);
        }
        let more = {
            let mut s = self.st.lock().unwrap();
            s.running = false;
            s.running_job = None;
            s.turn_grant.clear();
            !s.queue.is_empty() && !s.stopping
        };
        if more {
            self.pump();
        }
    }
}
