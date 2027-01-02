use super::*;
use crate::launch::remote_control::is_claude_window;
use crate::launch::resume::{has_transcript, project_dir_name, transcript_files};
use crate::launch::resume_name;
use super::takeover_perm;

#[derive(Clone, Debug, serde::Deserialize)]
pub(crate) struct TakeoverReq {
    pub partner_id: PartnerId,
    pub pid: u32,
    #[serde(rename = "sessionId")]
    pub session_id: String,
}

#[derive(Clone, Debug, serde::Deserialize)]
pub(crate) struct TakeoverLookReq {
    pub partner_id: PartnerId,
}

pub(crate) struct Site {
    pub os: &'static str,
    pub config_root: Option<PathBuf>,
    pub home_root: PathBuf,
    pub path: Option<String>,
}

impl Site {
    fn real() -> Site {
        let (config_root, home_root) = crate::claude_dirs::launch_roots(&crate::claude_accounts::claude_home());
        let env = crate::launch::config::child_env();
        Site {
            os: std::env::consts::OS,
            config_root,
            home_root,
            path: env.iter().find(|(k, _)| k.eq_ignore_ascii_case("PATH")).map(|(_, v)| v.clone()),
        }
    }
}

pub(super) struct Stopped {
    pub stage: &'static str,
    pub reason: String,
    pub manual: String,
    pub closed: bool,
}

pub(super) fn refuse(reason: impl Into<String>) -> Stopped {
    Stopped { stage: "check", reason: reason.into(), manual: String::new(), closed: false }
}

struct Ready {
    partner: PartnerId,
    target: switch::Target,
    name: String,
    cwd: PathBuf,
    perm: takeover_perm::Recorded,
    system: &'static str,
    config_dir: Option<PathBuf>,
}

const NOT_ON_THIS_SYSTEM: &str = "這台的系統還不能接手。請自己關掉原本的視窗，再按「喚醒」";
const NOT_READY: &str = "ASN 的收發室還沒啟動好，原本的視窗沒有關閉。稍等一下再按一次接手";
const TAKEOVER_BUSY: &str = "這位夥伴正在做別的操作，原本的視窗沒有關閉。等它做完再按一次接手";
pub(super) const WINDOW_CHANGED: &str = "這位夥伴的視窗已經換了，請重新操作";
pub(super) const ALREADY_ASN: &str = "這扇視窗本來就是 ASN 開的，不用接手，直接按「終端」看畫面";
pub(super) const STILL_WORKING: &str = "這位夥伴還在忙（或讀不到它忙不忙），原本的視窗沒有關閉。等它做完再按一次接手";
pub(super) const NOTHING_TO_RESUME: &str = "這位夥伴還沒講過話，沒有對話可以接著開，原本的視窗沒有關閉。講一句話之後再接手";
const OTHER_RECORD_PLACE: &str = "重開後讀不到原本的對話（它用的是另一個 Claude 設定資料夾，或是在別的工作資料夾開始的），原本的視窗沒有關閉";
const NO_PROFILE: &str = "這台電腦還沒有可用的 Claude，原本的視窗沒有關閉。請到這台的 設定 → 進階設定 → Claude 確認安裝與登入狀態，再按一次";
const NO_PROGRAM: &str = "找不到啟動 Claude 要用的程式，重開一定會失敗，原本的視窗沒有關閉。請到這台的 設定 → 進階設定 → Claude 確認安裝狀態";
const SECOND_WINDOW: &str = "這段對話還有另一個視窗開著，原本的視窗沒有關閉。請先關掉另一個再接手";
const FLAGS_WITHOUT_VALUE: [&str; 28] = [
    "--dangerously-skip-permissions", "--allow-dangerously-skip-permissions", "--verbose", "--continue", "-c", "--fork-session", "--chrome", "--no-chrome", "--ide", "--bare", "--brief", "--safe-mode", "--restricted", "--strict-mcp-config", "--disable-slash-commands", "--exclude-dynamic-system-prompt-sections", "--ax-screen-reader", "--allow-account-switch", "--bg", "--background", "--desktop", "--forward-subagent-text", "--include-hook-events", "--include-partial-messages", "--no-session-persistence", "--print", "-p", "--replay-user-messages",
];
const OTHER_VALUE_FLAGS: [&str; 34] = [
    "--resume", "-r", "--permission-mode", "--settings", "--effort", "--append-system-prompt", "--system-prompt", "--agent", "--fallback-model", "--debug-file", "--agents", "--autocompact", "--plugin-dir", "--plugin-url", "--setting-sources", "--system-prompt-snapshot", "--input-format", "--output-format", "--json-schema", "--max-budget-usd", "--permission-prompts", "--environment", "--remote-control-session-name-prefix", "--prompt-suggestions", "--from-pr", "--cloud", "--teleport", "--debug", "-d", "--append-system-prompt-file", "--system-prompt-file", "--permission-prompt-tool", "--max-turns", "--max-thinking-tokens",
];

pub(super) fn unsupported(os: &str) -> Option<&'static str> {
    (os != "windows" && os != "linux").then_some(NOT_ON_THIS_SYSTEM)
}

fn without_first_prompt(args: &[String]) -> Vec<String> {
    let head = switch::program_len(args).min(args.len());
    let rest = &args[head..];
    let mut out = args[..head].to_vec();
    let mut i = 0;
    while i < rest.len() && rest[i] != "--" {
        let a = rest[i].as_str();
        if a == "-w" || a == "--worktree" {
            i += if rest.get(i + 1).is_some_and(|v| !v.starts_with('-')) { 2 } else { 1 };
            continue;
        }
        let after_flag = i == 0
            || FLAGS_WITHOUT_VALUE.contains(&rest[i - 1].as_str())
            || (rest[i - 1].starts_with("--") && rest[i - 1].contains('='))
            || (i >= 2 && switch::REPLACED_VALUE_FLAGS.iter().chain(&OTHER_VALUE_FLAGS).chain([&switch::REMOTE_CONTROL_FLAG]).any(|f| *f == rest[i - 2]) && !rest[i - 1].starts_with('-'));
        if a == "--tmux" || a.starts_with("--tmux=") || a.starts_with("--worktree=") || (!a.starts_with('-') && after_flag) {
            i += 1;
            continue;
        }
        out.push(rest[i].clone());
        i += 1;
    }
    out
}

pub(super) fn program_found(program: &str, cwd: &Path, path: Option<&str>, os: &str) -> bool {
    let endings: &[&str] = if os == "windows" { &["", ".exe", ".cmd", ".bat"] } else { &[""] };
    let is_there = |base: PathBuf| endings.iter().any(|e| {
        let mut name = base.clone().into_os_string();
        name.push(e);
        PathBuf::from(name).is_file()
    });
    if program.contains('/') || program.contains('\\') {
        return is_there(cwd.join(program));
    }
    path.is_some_and(|p| std::env::split_paths(p).any(|dir| is_there(dir.join(program))))
}

fn claude_command(config: &LaunchConfig) -> Option<String> {
    let named = config.profiles.get("claude").filter(|p| is_claude_window(p));
    let first = || config.profiles.iter().filter(|(_, p)| is_claude_window(p)).min_by(|a, b| a.0.cmp(b.0)).map(|(_, p)| p);
    let profile = named.or_else(first)?;
    Some(crate::launch::config::expand_vars(&profile.command, &crate::launch::config::child_env()))
}

impl PartnerOps {
    pub(crate) fn takeover_claude(self: &Arc<Self>, req: &TakeoverReq) -> Value {
        self.takeover_at(req, &Site::real())
    }

    pub(super) fn takeover_at(self: &Arc<Self>, req: &TakeoverReq, site: &Site) -> Value {
        match self.takeover_steps(req, site) {
            Ok(done) => done,
            Err(s) => {
                elog!("[接手] 沒完成：階段 {}、對話 {}、程序 {}、原因：{}", s.stage, clean(&req.session_id, 128), req.pid, s.reason);
                switch::fail(s.stage, s.reason, &s.manual, s.closed)
            }
        }
    }

    fn takeover_steps(self: &Arc<Self>, req: &TakeoverReq, site: &Site) -> Result<Value, Stopped> {
        if let Some(why) = unsupported(site.os) {
            return Err(refuse(why));
        }
        let _turn = self.turn_guard(req.partner_id.to_string()).ok_or_else(|| refuse(TAKEOVER_BUSY))?;
        if self.runs_codex(&req.partner_id) {
            return self.takeover_codex(req, site);
        }
        let ready = self.takeover_ready(req, site)?;
        if !self.env.claim_opening(&req.session_id, &ready.partner) {
            return Err(refuse(format!("{}，原本的視窗沒有關閉。請稍候幾秒再看名單", crate::launch::opening::BUSY)));
        }
        let done = self.takeover_move(req, &ready);
        if done.as_ref().is_err_and(|s| s.stage != "verify") {
            self.env.release_opening(&req.session_id, &ready.partner);
        }
        done
    }

    pub(super) fn takeover_look_at(&self, partner: &PartnerId, site: &Site) -> Value {
        if self.runs_codex(partner) {
            return self.takeover_codex_look(partner, site);
        }
        let hits = self.partner_windows(std::slice::from_ref(partner));
        let os = self.env.os();
        let table = os.processes();
        let Some(win) = hits.first().filter(|_| !hits.iter().any(|w| switch::opened_by_asn(os, &table, w.pid))) else {
            return json!({ "external": false });
        };
        let req = TakeoverReq { partner_id: partner.clone(), pid: win.pid, session_id: win.session_id.clone() };
        let checked = unsupported(site.os).map_or_else(|| self.takeover_ready(&req, site).map(|_| ()), |why| Err(refuse(why)));
        let (ok, reason) = checked.map_or_else(|s| (false, s.reason), |()| (true, String::new()));
        json!({ "external": true, "ok": ok, "reason": reason, "pid": req.pid, "sessionId": req.session_id })
    }

    fn takeover_window(&self, req: &TakeoverReq) -> Result<switch::Target, Stopped> {
        let hits = self.partner_windows(std::slice::from_ref(&req.partner_id));
        match hits.as_slice() {
            [] => Err(refuse(NO_PARTNER_WINDOW)),
            [w] if w.pid == req.pid => switch::resolve(self.env.os(), &self.dirs.sessions, w.pid, Some(&req.session_id)).map_err(refuse),
            [_] => Err(refuse(WINDOW_CHANGED)),
            _ => Err(refuse(MANY_PARTNER_WINDOWS)),
        }
    }

    fn takeover_guard(&self, t: &switch::Target) -> Result<Vec<u32>, Stopped> {
        if !switch::is_idle(t.status.as_deref()) {
            return Err(refuse(STILL_WORKING));
        }
        match self.guard_here(t) {
            Ok((_, allowed, _)) => Ok(allowed),
            Err(e) => Err(refuse(e)),
        }
    }

    fn takeover_ready(&self, req: &TakeoverReq, site: &Site) -> Result<Ready, Stopped> {
        let os = self.env.os();
        let target = self.takeover_window(req)?;
        if !roster::valid_sid(&target.session_id) {
            return Err(refuse(NO_SESSION_ID));
        }
        if switch::opened_by_asn(os, &os.processes(), target.pid) {
            return Err(refuse(ALREADY_ASN));
        }
        self.takeover_guard(&target)?;
        self.reopen_preflight().map_err(refuse)?;
        let cwd = PathBuf::from(crate::launch::local::strip_verbatim_prefix(&target.cwd));
        let shown = cwd.to_string_lossy().into_owned();
        if target.cwd.is_empty() || !cwd.is_dir() {
            return Err(refuse(format!("工作資料夾（{shown}）不存在了，原本的視窗沒有關閉")));
        }
        let config = self.env.launch_config_here().map_err(|e| refuse(format!("讀不到這台的啟動設定，原本的視窗沒有關閉。{e}")))?;
        let command = claude_command(&config).ok_or_else(|| refuse(NO_PROFILE))?;
        if !canonical_launch_cwd(&shown).is_ok_and(|c| config.cwd_allow.contains(&c)) {
            return Err(refuse(format!("工作資料夾（{shown}）不在這台電腦允許的清單內，原本的視窗沒有關閉。請到這台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上它，再按一次接手")));
        }
        let root = site.config_root.as_ref().ok_or_else(|| refuse(OTHER_RECORD_PLACE))?;
        let projects = root.join("projects");
        let name = self.takeover_name(&target, &projects, &shown)?;
        if self.other_window_label(&target).is_some() {
            return Err(refuse(SECOND_WINDOW));
        }
        let folder = project_dir_name(shown.trim_end_matches(['\\', '/']));
        let found = transcript_files(&projects, &target.session_id, Some(&shown)).next();
        let here = found.filter(|p| {
            p.parent().and_then(Path::file_name).is_some_and(|d| d.to_string_lossy().eq_ignore_ascii_case(&folder)) && std::fs::metadata(p).is_ok_and(|m| m.len() > 0)
        });
        let Some(transcript) = here else {
            let elsewhere = has_transcript(&self.dirs.projects, &target.session_id, None);
            return Err(refuse(if elsewhere { OTHER_RECORD_PLACE } else { NOTHING_TO_RESUME }));
        };
        let mut args = without_first_prompt(&target.args);
        let head = switch::program_len(&args);
        if !args.first().is_some_and(|p| program_found(p, &cwd, site.path.as_deref(), site.os)) {
            if head != 1 || !program_found(&command, &cwd, site.path.as_deref(), site.os) {
                return Err(refuse(NO_PROGRAM));
            }
            args[0] = command;
        }
        let model = switch::current_model(&args);
        let argv = resume_name::apply_to_args(&switch::rewrite_args_opts(&args, Some(&target.session_id), &name.name, model.as_deref(), None), &name);
        let config_dir = (*root != site.home_root).then(|| root.clone());
        let partner = req.partner_id.clone();
        let perm = takeover_perm::Recorded { argv, original: args, transcript };
        Ok(Ready { partner, target, name: name.name, cwd, perm, system: site.os, config_dir })
    }

    fn takeover_name(&self, t: &switch::Target, projects: &Path, cwd: &str) -> Result<resume_name::ResumeName, Stopped> {
        let rn = resume_name::resume_name(projects, &t.session_id, Some(cwd), &t.name);
        if !is_compliant(&rn.name) {
            return Err(refuse(resume_name::NAME_RULE_TEXT));
        }
        let os = self.env.os();
        let table = os.processes();
        let live: Vec<(String, Option<String>)> = console::read_every_session(&self.dirs.sessions)
            .iter()
            .filter(|s| self.session_live(s, &table))
            .filter_map(|s| Some((s.get("name")?.as_str()?.to_string(), s.get("sessionId").and_then(Value::as_str).map(str::to_string))))
            .collect();
        for name in [&t.name, &rn.name] {
            resume_name::ensure_not_claude_same(&live, name, &t.session_id, resume_name::SAME_FIX_WAKE).map_err(refuse)?;
            let seen = resume_name::live_seen_via(crate::bridge::name_gate::display_effective(), live.clone(), name, || self.env.known_names());
            resume_name::ensure_name_free(&seen, name, &t.session_id).map_err(refuse)?;
        }
        Ok(rn)
    }

    fn takeover_move(&self, req: &TakeoverReq, ready: &Ready) -> Result<Value, Stopped> {
        let os = self.env.os();
        let sid = req.session_id.as_str();
        let last = switch::resolve(os, &self.dirs.sessions, ready.target.pid, Some(sid)).map_err(refuse)?;
        let allowed = self.takeover_guard(&last)?;
        switch::close_session(os, &self.env.timing(), last.pid, &allowed, None, false)
            .map_err(|e| Stopped { stage: "close", reason: format!("關不掉原本的 Claude（{e}），沒有開新的。請到那個視窗看一下"), manual: String::new(), closed: false })?;
        self.forget_session(&last);
        let carried = ready.perm.read_after_close();
        self.log.line(&format!("takeover: permission mode seen={} carried={}", carried.seen, carried.argv != ready.perm.argv));
        let manual = switch::manual_command_for(ready.system, &ready.cwd.to_string_lossy(), &carried.argv, ready.config_dir.as_deref());
        let plan = Plan { name: ready.name.clone(), cwd: ready.cwd.clone(), argv: carried.argv, _in_wt: false };
        let gone = |stage: &'static str, reason: String| Stopped { stage, reason, manual: manual.clone(), closed: true };
        if let Err(e) = self.env.launch(&plan) {
            if !self.env.launch_parked() {
                return Err(gone("launch", format!("原本的 Claude 已經關掉了，但新的沒開起來（{e}）")));
            }
            self.log.line(&format!("takeover: spawn timed out but the pane is parked for background reclaim, keep waiting: {e}"));
        }
        let timing = self.env.timing();
        let mut found: Option<u32> = None;
        switch::wait_until(os, timing.appear_wait_ms, timing.poll_ms, || {
            found = console::read_sessions(&self.dirs.sessions)
                .iter()
                .filter(|s| s.get("sessionId").and_then(Value::as_str) == Some(sid))
                .filter(|s| s.get("kind").and_then(Value::as_str).is_none_or(|k| k == "interactive"))
                .filter_map(|s| s.get("pid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok()))
                .find(|p| *p != 0 && *p != last.pid && os.alive(*p));
            found.is_some()
        });
        match found {
            Some(pid) => Ok(json!({ "ok": true, "newPid": pid, "sessionId": sid, "cwd": plan.cwd.to_string_lossy(), "manual": manual, "note": carried.note.unwrap_or_default() })),
            None => {
                let base = "原本的 Claude 已經關掉了，新的已送出開啟，但一直沒看到它上線。先看 ASN 的終端裡有沒有它，沒有的話才貼下面這行";
                let code = self.env.screen_code(&ready.partner);
                let extra = crate::launch::stuck_notice::message_for(&DisplayName::new(&plan.name), code);
                Err(gone("verify", extra.map_or_else(|| base.to_string(), |m| format!("{base}。{m}"))))
            }
        }
    }
}

pub(crate) fn takeover(ops: Option<Arc<PartnerOps>>, req: &TakeoverReq) -> Value {
    match ops {
        Some(ops) => ops.takeover_claude(req),
        None => {
            elog!("[接手] 收發室沒在跑，不動任何視窗：程序 {}", req.pid);
            switch::fail("check", NOT_READY, "", false)
        }
    }
}

pub(crate) fn takeover_look(ops: Option<Arc<PartnerOps>>, req: &TakeoverLookReq) -> Value {
    match ops {
        Some(ops) => ops.takeover_look_at(&req.partner_id, &Site::real()),
        None => {
            elog!("[接手] 收發室沒在跑，查不了能不能接手");
            json!({ "external": false })
        }
    }
}
