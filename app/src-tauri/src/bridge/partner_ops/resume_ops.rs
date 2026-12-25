//! PartnerOps：喚醒（接回已關閉的）與換班接手。
use super::*;

impl PartnerOps {
    /// 視窗已經關了：用 `claude --resume <sessionId>` 在原本的工作資料夾重開，同一段對話接回來
    /// （對話有名字就不帶 -n，名字問 `resume_name` 出口，#2493；對話沒有名字才帶存檔的名字）。
    /// 每一步都是守門：格式、已在線、對話紀錄（只認檔名）、資料夾白名單、本機開關，任何一關不過就什麼都不開。
    pub(super) fn resume(&self, op: &Op) -> OpResult {
        let (name, sid) = (op.name.as_str(), op.session_id.as_str());
        // 「正在開」的登記照夥伴代號記（`execute` 已經確認過這一位目錄認得；這裡再擋一次，不退回拿名字登記）。
        // 目錄沒有列的離線夥伴（升級後沒再開過，#2706）照指令帶的名字與對話放行，後面多兩道守門與一次預先繼承
        let (partner, unlisted) = match (self.partner_of(&op.partner_id), self.unlisted_resume(op)) {
            (Some(partner), _) => (partner, false),
            (None, Ok(Some(partner))) => (partner, true),
            (None, Err(why)) => return failed(why),
            (None, Ok(None)) => return failed(addressed::UNKNOWN_PARTNER),
        };
        // 1. sessionId 要過格式才會被當檔名用；不合格就連資料夾都不碰
        if !roster::valid_sid(sid) {
            return failed(NO_SESSION_ID);
        }
        // 目錄沒有列的夥伴要預先繼承：對話編號得是目錄收得下的格式，否則新視窗會被鑄新代號、夥伴分裂成兩位，所以現在就擋
        let inherit = if unlisted {
            match sid.parse::<crate::partner::id::SessionId>() {
                Ok(session) if roster::valid_session_id(sid) => Some(session),
                _ => return failed(NO_SESSION_ID),
            }
        } else {
            None
        };
        if !is_compliant(name) {
            // 視窗已經關了，ASN 沒辦法替它改名：維持拒絕，但要講使用者能做的事（#2498 Q1）。不放名字原文
            self.log.line(&format!("resume refused: session={sid}, closed partner name is not valid (len={})", name.chars().count()));
            return failed(crate::launch::resume_name::CLOSED_NAME_RULE_TEXT);
        }
        if (self.protect)(name, 0) {
            return failed(PROTECTED);
        }
        // 2. 已經有活著的視窗同名，或用同一個 sessionId：不能再開（兩個視窗寫同一段對話會互相覆蓋）
        let os = self.env.os();
        let sessions = console::read_sessions(&self.dirs.sessions);
        let table = os.processes();
        if sessions.iter().any(|s| self.session_live(s, &table) && s.get("name").and_then(Value::as_str).is_some_and(|raw| Self::window_called(raw, name))) {
            return failed("這位夥伴已經在線上");
        }
        // 同一段對話：共用判斷（手開、被改過名字的視窗也算），回傳是哪個視窗
        let holders = crate::launch::live_process::file_holders(os, &table, &sessions, sid, None);
        if !holders.is_empty() {
            return failed(crate::launch::live_process::dup_window_error(&holders));
        }
        // 視窗剛開、session 檔還沒寫出來：只有程序表看得到（命令列帶 --resume 這段對話的活程序，和自動接回用同一個判斷）
        // 滿 5 分鐘而且是 ASN 開的、卡在接回中的那種：提示改成到工作管理員停止（判斷與工作管理員共用 stuck_resume）
        if crate::launch::live_process::resuming_pids(os, &table, sid).is_some() {
            let live: Vec<crate::launch::stuck_resume::LiveSess> = sessions
                .iter()
                .filter(|s| self.session_live(s, &table))
                .map(|s| crate::launch::stuck_resume::LiveSess { sid: s.get("sessionId").and_then(Value::as_str).map(str::to_string), pid: s.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok()).unwrap_or(0) })
                .collect();
            return failed(crate::launch::stuck_resume::resume_block_hint(os, &self.env.session_partners(sid), &live, sid, self.env.now_ms()));
        }
        // 有 Claude 資料夾讀不開、這段對話可能正開在那邊：不開第二個（asn#3061）
        if crate::claude_dirs::may_be_open_unseen(&self.dirs.sessions, sid) && find_transcript_cwd(&self.dirs.projects, sid).is_some() {
            self.log.line(&format!("resume refused: session={sid}, a Claude sessions folder is unreadable"));
            return failed(crate::claude_dirs::UNSEEN_REFUSAL);
        }
        let recorded = find_transcript_cwd(&self.dirs.projects, sid);
        let fresh = recorded.is_none();
        let Some(cwd) = recorded.or_else(|| self.never_talked_cwd(&partner, sid)) else {
            if let Some(found) = self.find_pi_session(sid) {
                if let Some(refused) = self.refuse_foreign_session(&partner, inherit.as_ref()) {
                    return refused;
                }
                return self.resume_pi(name, &partner, found, inherit);
            }
            if let Some(why) = self.pi_no_record_reason(sid) {
                return failed(why);
            }
            return failed(NO_RECORD);
        };
        if let Some(refused) = self.refuse_foreign_session(&partner, inherit.as_ref()) {
            return refused;
        }
        // 4. 資料夾必須在本機啟動設定允許的清單內
        let cfg = match self.env.launch_config() {
            Ok(c) => c,
            Err(e) => return failed(crate::bridge::launcher::setup_error(self.env.headless_viewable().is_some(), &e)),
        };
        let canon = match canonical_launch_cwd(&cwd) {
            Ok(c) => c,
            Err(_) => return failed("原本的工作資料夾不在這台電腦允許的清單內，不能從遠端喚醒"),
        };
        if !cfg.cwd_allow.iter().any(|a| *a == canon) {
            return failed(format!("原本的工作資料夾（{}）不在這台電腦允許的清單內，不能從遠端喚醒；{}", clean(&cwd, 120), self.env.allow_folder_hint()));
        }
        if !canon.is_dir() {
            return failed("原本的工作資料夾已經不存在了");
        }
        if fresh {
            if let Err(why) = crate::launch::resume::move_aside_empty_transcripts(&self.dirs.projects, sid, None) {
                return failed(why);
            }
        }
        // 5. 用啟動設定的第一個 Claude 視窗型 profile（只拿指令與固定參數，名字與對話編號由我們補）
        let (argv, rn) = match resume_argv(&cfg, &self.dirs.projects, Some(&cwd), name, sid) {
            Ok(x) => x,
            Err(why) => {
                self.log.line(&format!("resume refused: session={sid}, {why}"));
                return failed(why);
            }
        };
        // 現名不合規則、接回時改回存檔名：寫進結果給畫面看（不放現名原文）
        let renamed_note = if rn.source == crate::launch::resume_name::Source::Rejected { format!("（這段對話原本的名字不合規則，接回時已改回「{}」）", rn.name) } else { String::new() };
        // 之後登記、等上線、回報都用出口回的名字（對話現名優先；手機名單送來的 name 可能是舊名）
        let name = rn.name.as_str();
        // 現名可能和手機送來的舊名不同：用現名再查一次，被另一段對話的活視窗用著（或是受保護的名字）就不開，不能開出第二個同名視窗
        if !Self::window_called(name, op.name.as_str()) && (self.protect)(name, 0) {
            self.log.line(&format!("resume refused: session={sid}, current name is protected"));
            return failed(PROTECTED);
        }
        // 活著的視窗（名字，對話編號）：每個視窗放現名
        let live: Vec<(String, Option<String>)> = sessions
            .iter()
            .filter(|s| self.session_live(s, &table))
            .filter_map(|s| {
                let raw = s.get("name")?.as_str()?.to_string();
                let win_sid = s.get("sessionId").and_then(Value::as_str).map(str::to_string);
                Some((raw, win_sid))
            })
            .collect();
        if let Err(why) = crate::launch::resume_name::ensure_not_claude_same(&live, name, sid, crate::launch::resume_name::SAME_FIX_WAKE) {
            self.log.line(&format!("resume refused: session={sid}, name {name} counts as the same name to Claude as a live window of another session"));
            return failed(why);
        }
        let live = crate::launch::resume_name::live_seen_via(crate::bridge::name_gate::display_effective(), live, name, || self.env.known_names());
        if let Err(why) = crate::launch::resume_name::ensure_name_free(&live, name, sid) {
            self.log.line(&format!("resume refused: session={sid}, name {name} is held by a live window of another session"));
            return failed(why);
        }
        let plan = Plan { name: name.to_string(), cwd: PathBuf::from(crate::launch::local::strip_verbatim_prefix(&canon.to_string_lossy())), argv: crate::launch::auto_resume::with_recorded_perm(argv, self.env.known_names().and_then(|k| k.mode_of(sid))), in_wt: false };
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        // 別條路（例如重開機後的自動接回）剛登記要開同一位、視窗還沒上線：不開第二個（兩個視窗寫同一段對話會互相覆蓋）
        if !self.env.claim_opening(sid, &partner) {
            return failed(format!("{}，請稍候幾秒再看名單", crate::launch::opening::BUSY));
        }
        // 目錄沒有列的夥伴：開窗前先把「這段對話是這一位」交給收發橋，新視窗出現時才認得回同一個代號
        if let Some(session) = inherit {
            self.note_inherit(session, &partner);
        }
        if let Err(e) = self.env.launch(&plan) {
            // 開窗格逾時、但窗格已記成「暫時接不回」、背景會自動接回（#2358）：不是失敗，照常往下等視窗出現；開窗的登記（claim_opening）留著，
            // 等到視窗出現、或等不到時下面的「還沒確認」分支才放掉
            if !self.env.launch_parked() {
                self.env.release_opening(sid, &partner);
                return failed(format!("開不起來：{e}"));
            }
            self.log.line(&format!("resume: spawn timed out but the pane is parked for background reclaim, keep waiting for the window: {e}"));
        }
        // 開在哪種終端：退到原生主控台時記下原因（#1698）；只進結果的選填欄位與 log，舊版用戶端不認得也不受影響
        let native = self.env.launched_native();
        // 7. 等名單出現同一段對話的視窗才算成功：以對話編號為準，不要求名字相同
        // （對話自己的名字不合規則時接回不帶 -n，程序記錄回報的是對話自己的名字，和我們用的名字不同）
        let mut found: Option<(u32, String)> = None;
        let appeared = switch::wait_until(os, self.env.timing().appear_wait_ms, self.env.timing().poll_ms, || {
            for s in console::read_sessions(&self.dirs.sessions) {
                if s.get("kind").and_then(Value::as_str).map(|k| k != "interactive").unwrap_or(false) {
                    continue;
                }
                // 接回後對話編號不變：只比名字會認到別段對話的同名視窗
                if s.get("sessionId").and_then(Value::as_str) != Some(sid) {
                    continue;
                }
                let Some(p) = s.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok()) else { continue };
                if p == 0 || !os.alive(p) {
                    continue;
                }
                found = Some((p, s.get("sessionId").and_then(Value::as_str).unwrap_or("").to_string()));
                return true;
            }
            false
        });
        match (appeared, found) {
            (true, Some((pid, session))) => {
                let mut result = json!({ "pid": pid, "session_id": session });
                if fresh {
                    result["fresh"] = json!(true);
                }
                let native_note = native.map_or("", |why| {
                    result["term"] = json!("native");
                    result["reason"] = json!(why);
                    NATIVE_TERM_NOTE
                });
                ok(format!("視窗已喚醒{native_note}{renamed_note}"), Some(result))
            }
            _ => {
                self.env.release_opening(sid, &partner);
                unconfirmed(crate::launch::stuck_notice::with_screen(&DisplayName::new(name), self.env.screen_code(&partner), self.env.headless_viewable().map_or(WAKE_UNCONFIRMED, |v| crate::bridge::launcher::headless_hint(WAKE_UNCONFIRMED, v))))
            }
        }
    }

    fn never_talked_cwd(&self, partner: &PartnerId, sid: &str) -> Option<String> {
        if crate::launch::resume::has_transcript(&self.dirs.projects, sid, None) {
            return None;
        }
        let known = self.env.known_names()?.entries();
        let me = known.into_iter().find(|e| e.id.as_ref() == Some(partner) && e.engine == "claude" && e.facts.session == sid)?;
        Some(me.facts.cwd).filter(|cwd| !cwd.trim().is_empty())
    }

    /// 找不到對話檔時，pi 的兩種情況要分開講（#593）：pi 要等對話裡有第一句話才會存檔，所以「還沒講過話」不是壞掉；
    /// 設定資料夾不在就是另一回事。對話編號不像 pi 的（不是 UUIDv7），或 pi 確實有這個編號的檔但接不回（檔頭不符、不只一個），
    /// 回 None，照舊說「找不到原本的對話紀錄」。只看資料夾與檔名，不讀內容
    pub(super) fn pi_no_record_reason(&self, sid: &str) -> Option<&'static str> {
        use super::engines::pi_adopt as pa;
        if !looks_like_pi_sid(sid) {
            return None;
        }
        let dir = pa::sessions_dir(&self.env.pi_agent_dir());
        if !dir.is_dir() {
            return Some(PI_NO_AGENT_DIR);
        }
        if pa::list_session_files(&dir).iter().any(|f| f.file_id == sid) {
            return None;
        }
        Some(PI_NEVER_TALKED)
    }

    /// pi 的對話檔：檔名的編號＝sid，而且檔頭的 id 也是 sid（只讀檔頭，不讀對話內容）；找不到或不只一個都回 None
    pub(super) fn find_pi_session(&self, sid: &str) -> Option<super::engines::pi_adopt::Found> {
        use super::engines::pi_adopt as pa;
        let hits: Vec<(PathBuf, pa::Header)> = pa::list_session_files(&pa::sessions_dir(&self.env.pi_agent_dir()))
            .into_iter()
            .filter(|f| f.file_id == sid)
            .filter_map(|f| pa::read_header(&f.path).filter(|h| h.id == sid).map(|h| (f.path, h)))
            .collect();
        match hits.as_slice() {
            [(path, h)] => Some(pa::Found { path: path.clone(), session_id: h.id.clone(), cwd: h.cwd.clone(), via: pa::Via::Arg }),
            _ => None,
        }
    }

    /// 喚醒 pi（#468）：在對話檔記的資料夾、用同一段對話（--session）和原本的名字開一個由 ASN 管理的 pi；
    /// 檢查照開新夥伴（遠端開關、資料夾白名單、名字規則、同名）。登記上名單才算成功，失敗照實回報並附手動接回的指令
    pub(super) fn resume_pi(&self, name: &str, partner: &PartnerId, found: super::engines::pi_adopt::Found, inherit: Option<crate::partner::id::SessionId>) -> OpResult {
        let manual = super::engines::pi_adopt::manual_command(&found);
        let config = match self.env.launch_config() {
            Ok(c) => c,
            Err(e) => return failed(crate::bridge::launcher::setup_error(self.env.headless_viewable().is_some(), &e)),
        };
        if !config.profiles.contains_key("pi") {
            return failed("這台電腦的啟動設定裡沒有 pi，無法喚醒");
        }
        let mut req = LaunchReq { profile: "pi", name, cwd: found.cwd.clone() };
        if let Err(e) = check_launch(&config, &mut req, &[], self.env.now_ms()) {
            return failed(format!("{e}，不能從遠端喚醒"));
        }
        if self.typed_name_in_use(name, NameScope::Windows { awaiting: true }) {
            return failed("這位夥伴已經在線上");
        }
        // 動手前再驗一次本機開關
        if !self.env.allow_remote() {
            return failed(CONSENT_OFF);
        }
        // 別條路（Claude 夥伴的喚醒、自動接回）剛登記要開同一位、視窗還沒上線：不開第二個（和 Claude 夥伴共用同一份登記）
        if !self.env.claim_opening(&found.session_id, partner) {
            return failed(format!("{}，請稍候幾秒再看名單", crate::launch::opening::BUSY));
        }
        let session = crate::launch::local::strip_verbatim_prefix(&found.path.to_string_lossy());
        // 目錄沒有列的夥伴：開窗前先交給收發橋記下「這段對話是這一位」（理由同 Claude 那條路）
        if let Some(inherited) = inherit {
            self.note_inherit(inherited, partner);
        }
        // pid＝None：開窗格逾時、窗格已記成「暫時接不回」、背景會自動接回（#2846，同 #2358）。不是失敗，照常往下等它登記上名單，
        // 開窗的登記（claim_opening）留著，等到、或走下面「還沒確認」分支才放掉
        let pid = match self.env.launch_pi_session(&config, name, &req.cwd, &session) {
            Ok(p) => Some(p),
            Err(e) if self.env.launch_parked() => {
                self.log.line(&format!("resume pi: spawn timed out but the pane is parked for background reclaim, keep waiting for the window: {e}"));
                None
            }
            Err(e) => {
                self.env.release_opening(&found.session_id, partner);
                return failed(format!("pi 沒開起來（{e}）。對話檔還在，可以手動接回：{manual}"));
            }
        };
        let os = self.env.os();
        let home = self.env.pi_home();
        let appeared = switch::wait_until(os, self.env.timing().appear_wait_ms, self.env.timing().poll_ms, || {
            super::engines::pi_control::window_session_id(&home, name, self.env.now_ms(), |p| os.alive(p)).is_some()
        });
        if !appeared {
            self.env.release_opening(&found.session_id, partner);
            return unconfirmed(format!("pi 開了，但還沒出現在名單上（可能卡在啟動，或 ASN 的 pi 擴充沒載入）。對話檔還在，可以手動接回：{manual}"));
        }
        ok("已喚醒：用同一段對話開了由 ASN 管理的 pi", Some(json!({ "kind": "pi_resume", "pid": pid, "session_id": found.session_id })))
    }

    /// 換班接手：記下前任 → 請前任把交接寫到規範資料夾 → 等檔案出現且大小穩定（上限 10 分鐘，逾時照樣換手並註明）
    /// → 關掉前任（沿用既有安全規則）→ 同名開新 session（不帶 --resume），第一句話指向前任對話紀錄與交接檔
    pub(super) fn handover(&self, op: &Op, t: switch::Target) -> OpResult {
        // 入口檢查：視窗現在的名字不合規則就不換班（還沒請前任寫交接、也沒動任何視窗）；不放名字原文，原因寫 log
        if !is_compliant(&t.name) {
            self.log.line(&format!("partner_op handover refused: window name is not valid, session={}", t.session_id));
            return failed(crate::launch::resume_name::NAME_RULE_TEXT);
        }
        // 開不了新視窗就不要請前任寫交接（寫完也換不了班）；真正關舊視窗前 `reopen` 會再問一次
        if let Err(e) = self.reopen_preflight() {
            return failed(e);
        }
        // 請它寫交接的訊息與子代理件數照視窗名送、查：同名的活視窗不只一扇時送不準，什麼都還沒動就擋下
        if self.shares_name_with_other(&t) {
            return failed(HANDOVER_SAME_NAME);
        }
        // 交接檔資料夾用夥伴代號；目錄認不得這一位就不做，不退回拿視窗名當資料夾（#2479）
        let partner = match self.directory_entry(&op.partner_id) {
            Ok((found, _)) => found.id,
            Err(why) => return failed(why),
        };
        let Some(path) = handoff_path(&self.handoff_dir, &partner.to_string(), self.env.now_ms()) else {
            return failed("交接檔的位置不安全，已取消");
        };
        if let Some(dir) = path.parent() {
            if let Err(e) = std::fs::create_dir_all(dir) {
                return failed(format!("建不起交接檔的資料夾：{e}"));
            }
        }
        // 同一段對話還有別的視窗開著（手開、被改過名字的也算）：關掉前任再開下一任會變成兩個視窗接同一段對話，先擋下
        if let Some(why) = self.other_window_blocks(&t) {
            return failed(why);
        }
        let transcript = find_transcript(&self.dirs.projects, &t.session_id).map(|(p, _)| p);
        // 1. 請前任寫交接，等檔案出現且大小穩定
        // #1908：交接檔寫完之前不關舊視窗。請求送不進去、等不到、等的時候視窗被關了，都直接回報失敗，舊視窗原樣留著
        self.stage(op, "handoff");
        let _handing = handoff_wait::HandingGuard::new(&self.handing, &lock_key(&op.partner_id));
        if let Err(e) = self.env.tell(&t.name, &ask_handoff_text(op.ask.who, op.ask.ctx_pct, op.ask.compactions, &path)) {
            self.log.line(&format!("partner_op handover: cannot ask {} to write handoff: {}", clean(&t.name, PARTNER_NAME_MAX), clean(&e, 120)));
            return failed(handoff_wait::fail_text("沒能請它寫交接（訊息送不進那個視窗）"));
        }
        match self.wait_for_handoff(op, &t, &path) {
            handoff_wait::HandoffWait::Written => {}
            handoff_wait::HandoffWait::WindowGone => return failed(format!("舊視窗在等交接的時候被關掉了，{}", handoff_wait::FAIL_NEXT_GONE)),
            // 前任在寫交接時又被壓縮了、交接檔還沒出現：這一輪作罷，舊視窗原樣留著，不算失敗
            handoff_wait::HandoffWait::Abandoned => {
                self.log.line(&format!("partner_op handover: {} was compacted again while the handoff was being written, round abandoned, old window left open (path {})", clean(&t.name, PARTNER_NAME_MAX), path.display()));
                return abandoned(handoff_wait::abandon_text(op.ask.who == Notifier::System));
            }
            handoff_wait::HandoffWait::TimedOut => {
                self.log.line(&format!("partner_op handover: {} did not finish the handoff in time, old window left open (path {})", clean(&t.name, PARTNER_NAME_MAX), path.display()));
                return failed(handoff_wait::fail_text("等了很久（最長 3 小時），交接還沒寫完"));
            }
        }
        let complete = true;
        // 2. 等待期間視窗可能已經變了：重新確認還是同一個
        let t2 = match self.find_target(op) {
            Ok(x) if x.pid == t.pid && x.session_id == t.session_id => x,
            Ok(_) => return failed("這個視窗在等待交接期間換了，請重新操作"),
            Err(e) => return failed(e),
        };
        if let Some(why) = self.other_window_blocks(&t2) {
            return failed(why);
        }
        // 3. 關前任、同名開新對話：不帶 --resume／--continue，只帶一個事先指定的新 --session-id（#2898），名字與模型不變
        let prompt = handover_prompt(&DisplayName::new(&t2.name), &op.note, transcript.as_deref(), &path, complete);
        // 模型：前任現在實際在用的（在視窗裡用 /model 換過，啟動參數看不出來，所以先看對話紀錄最後一則回覆的模型），
        // 讀不到才用它啟動時的參數；兩邊都沒有就不指定（用啟動設定的預設）。新視窗用的模型寫進結果，讓人看得到（不再默默變笨）
        let (model, model_basis) = pick_handover_model(transcript.as_deref().and_then(last_assistant_model), switch::current_model(&t2.args));
        // #2898：新對話事先指定編號（--session-id），開窗前登記「這段對話是這一位」，新視窗沿用前任的代號；產不出編號就照舊（不帶、不登記）
        let fresh = crate::rand_id::uuid_v4().parse::<crate::partner::id::SessionId>().ok();
        let argv = match &fresh {
            Some(sid) => switch::rewrite_args_fresh_session(&t2.args, &sid.to_string(), &t2.name, model.as_deref(), Some(&prompt)),
            None => switch::rewrite_args_opts(&t2.args, None, &t2.name, model.as_deref(), Some(&prompt)),
        };
        let mut r = self.reopen(Some(op), Some(&partner), &t2, &t2.name.clone(), argv, true, fresh);
        if r.status != "failed" {
            let extra = json!({ "handoff_path": path.to_string_lossy(), "handoff_done": complete, "model": model, "model_basis": model_basis });
            match r.result.as_mut().and_then(Value::as_object_mut) {
                Some(m) => {
                    m.insert("handoff_path".into(), extra["handoff_path"].clone());
                    m.insert("handoff_done".into(), extra["handoff_done"].clone());
                    m.insert("model".into(), extra["model"].clone());
                    m.insert("model_basis".into(), extra["model_basis"].clone());
                }
                None => r.result = Some(extra),
            }
        }
        r
    }
}
