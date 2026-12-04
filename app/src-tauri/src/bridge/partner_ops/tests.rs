//! 遠端管理夥伴視窗的單元測試：作業系統一律用假的（不開視窗、不結束程序），資料夾都是暫存資料夾，
//! 後台只連 127.0.0.1 的假伺服器。六條安全規則各有對應的測試（名稱以「規則N」開頭）。
use super::*;
use crate::launch::profiles::LaunchMode;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::io::{Read, Write};
use std::sync::atomic::AtomicUsize;

const NOW: u64 = 1_800_000_000_000;

// 測試用的入口放在這裡，不放進 partner_ops.rs：原始碼守門以檔案裡第一個 `#[cfg(test)]` 切出正式碼
impl PartnerOps {
    /// 照指令帶的夥伴代號搶位
    fn take_turn(&self, partner_id: &str, op: &str) -> (String, Turn) {
        let id = self.window_ident(partner_id);
        let turn = self.take_turn_with(&id, op);
        (id.key, turn)
    }
}

fn p(pid: u32, ppid: u32, name: &str) -> Proc {
    Proc { pid, ppid, name: name.into() }
}

struct FakeOs {
    alive: Mutex<HashSet<u32>>,
    cmd: Mutex<HashMap<u32, String>>,
    table: Mutex<Vec<Proc>>,
    terminated: Mutex<Vec<u32>>,
    closed: Mutex<Vec<u32>>,
    own: u32,
    /// 程序建立時間（毫秒）；沒列的查不到
    started: Mutex<HashMap<u32, u64>>,
    /// sleep 時要做的事（模擬外掛在等待期間回報）
    on_sleep: Mutex<Option<Box<dyn Fn() + Send>>>,
    /// 程序的工作資料夾（接手 pi 用）；沒列的查不到
    cwds: Mutex<HashMap<u32, String>>,
    /// 結束時不理（模擬程序關不掉）
    immortal: Mutex<HashSet<u32>>,
    /// 開在共用終端服務（mux）裡、對照表認得的程序 → 終端編號；關掉的窗格記在 mux_stopped
    mux_sess: Mutex<HashMap<u32, String>>,
    mux_stopped: Mutex<Vec<String>>,
    /// 假時鐘：累計「睡過」的毫秒數（sleep 不真的睡，只把時鐘往前推）
    slept: std::sync::atomic::AtomicU64,
}

impl Os for FakeOs {
    fn cmdline(&self, pid: u32) -> Option<String> {
        self.cmd.lock().unwrap().get(&pid).cloned()
    }
    fn cwd(&self, pid: u32) -> Option<String> {
        self.cwds.lock().unwrap().get(&pid).cloned()
    }
    fn processes(&self) -> Vec<Proc> {
        self.table.lock().unwrap().clone()
    }
    fn alive(&self, pid: u32) -> bool {
        self.alive.lock().unwrap().contains(&pid)
    }
    fn close_window(&self, pid: u32) -> bool {
        self.closed.lock().unwrap().push(pid);
        false
    }
    fn terminate(&self, pid: u32) -> Result<(), String> {
        self.terminated.lock().unwrap().push(pid);
        if !self.immortal.lock().unwrap().contains(&pid) {
            self.alive.lock().unwrap().remove(&pid);
        }
        Ok(())
    }
    fn own_pid(&self) -> u32 {
        self.own
    }
    fn started_ms(&self, pid: u32) -> Option<u64> {
        self.started.lock().unwrap().get(&pid).copied()
    }
    fn sleep(&self, ms: u64) {
        self.slept.fetch_add(ms, Ordering::SeqCst);
        if let Some(f) = self.on_sleep.lock().unwrap().as_ref() {
            f();
        }
    }
    fn mux_session_of(&self, pid: u32) -> Option<String> {
        self.mux_sess.lock().unwrap().get(&pid).cloned()
    }
    fn stop_mux_session(&self, id: &str) -> Result<(), String> {
        self.mux_stopped.lock().unwrap().push(id.to_string());
        Ok(())
    }
}

struct FakeEnv {
    os: Arc<FakeOs>,
    /// 前 N 次問「允許遠端管理嗎」回 true，之後回 false
    allow_first: AtomicUsize,
    asked: AtomicUsize,
    launched: Mutex<Vec<(String, PathBuf, Vec<String>)>>,
    /// 開視窗後要出現的新工作階段 (pid, sessionId)；None＝一直不出現
    appear: Mutex<Option<(u32, String)>>,
    /// 開出來的視窗在程序記錄裡的名字（沒設就用計畫的名字）；模擬「對話自己的名字不合規則、接回後仍是那個名字」
    appear_name: Mutex<Option<String>>,
    /// 對話自己的現名（add_titles 設定）：開視窗時沒帶 -n，程序記錄回報的就是它（不是啟動時給的名字）；帶 -n 就是 -n 的值
    conv_name: Mutex<Option<String>>,
    /// 開視窗當下退到了原生主控台的原因（None＝開在自帶終端，#1698）
    native: Mutex<Option<&'static str>>,
    sessions: PathBuf,
    mod_wait: u64,
    mod_probe: u64,
    /// 本機啟動設定（喚醒用）
    cfg: Mutex<Result<LaunchConfig, String>>,
    /// 送進視窗的信 (視窗名, 內文)、送信當下已結束的程序數、信裡的交接檔路徑、中途回報的階段
    told: Mutex<Vec<(String, String)>>,
    terminated_at_tell: Mutex<Option<usize>>,
    told_path: Arc<Mutex<Option<String>>>,
    progress: Mutex<Vec<String>>,
    /// 模擬前任收到信就把交接寫好
    write_on_tell: AtomicBool,
    tell_fails: AtomicBool,
    /// pi 視窗的家目錄（登記檔與控制檔）；pi_reply＝假擴充每次被等待時要回的結果（None＝不回，模擬 pi 忙碌）
    pi_home: PathBuf,
    pi_reply: Mutex<Option<Value>>,
    /// 接手開的 pi：(名字, 資料夾, 對話檔)；pi_launch_fail＝開不起來；pi_launch_registers＝開了之後擴充有沒有登記上名單
    pi_launched: Mutex<Vec<(String, String, String)>>,
    pi_launch_fail: AtomicBool,
    pi_launch_registers: AtomicBool,
    /// 「正在開」登記（測試自己一份，不碰全程序共用的）
    opening: Mutex<crate::launch::opening::Opening>,
    /// 終端對照表裡記著對話編號的夥伴視窗列（喚醒提示用）
    partners: Mutex<Vec<crate::launch::stuck_resume::PartnerRef>>,
    /// 讀畫面對各位夥伴（照代號）判斷的畫面代號（逾時訊息用）
    screens: Mutex<Vec<(PartnerId, &'static str)>>,
    /// 等交接的上限與輪詢間隔（毫秒，假時鐘）；預設 50／1
    wait_ms: std::sync::atomic::AtomicU64,
    poll_ms: std::sync::atomic::AtomicU64,
    /// 通知擁有者的紀錄：(視窗名, 子代理件數, 已等分鐘, 送出時的假時鐘毫秒)；notice_result＝後台的回覆（None＝成功）
    notices: Mutex<Vec<(String, Option<usize>, u64, u64)>>,
    notice_result: Mutex<Option<Result<String, String>>>,
    /// 夥伴改名後要求同步終端對照表的紀錄 (舊名, 新名)（#2471）
    relabeled: Mutex<Vec<(String, String)>>,
}

impl OpsEnv for FakeEnv {
    fn relabel_terminal(&self, old: &str, new: &str) {
        self.relabeled.lock().unwrap().push((old.to_string(), new.to_string()));
    }
    fn mono_ms(&self) -> u64 {
        self.os.slept.load(Ordering::SeqCst)
    }
    fn handoff_wait_notice(&self, shown: &DisplayName, agents: Option<usize>, minutes: u64) -> Result<String, String> {
        self.notices.lock().unwrap().push((shown.to_string(), agents, minutes, self.mono_ms()));
        self.notice_result.lock().unwrap().clone().unwrap_or_else(|| Ok("notify=sent".into()))
    }
    fn screen_code(&self, partner: &PartnerId) -> Option<&'static str> {
        self.screens.lock().unwrap().iter().find(|(p, _)| p == partner).map(|(_, c)| *c)
    }
    fn session_partners(&self, session: &str) -> Vec<crate::launch::stuck_resume::PartnerRef> {
        self.partners.lock().unwrap().iter().filter(|p| p.session_id == session).cloned().collect()
    }
    fn claim_opening(&self, session: &str, who: &PartnerId) -> bool {
        self.opening.lock().unwrap().claim(session, who, NOW)
    }
    fn release_opening(&self, session: &str, who: &PartnerId) {
        self.opening.lock().unwrap().release(session, who);
    }
    fn os(&self) -> &dyn Os {
        &*self.os
    }
    fn allow_remote(&self) -> bool {
        self.asked.fetch_add(1, Ordering::SeqCst) < self.allow_first.load(Ordering::SeqCst)
    }
    fn launched_native(&self) -> Option<&'static str> {
        *self.native.lock().unwrap()
    }
    fn launch(&self, plan: &Plan) -> Result<(), String> {
        self.launched.lock().unwrap().push((plan.name.clone(), plan.cwd.clone(), plan.argv.clone()));
        if let Some((pid, sid)) = self.appear.lock().unwrap().clone() {
            // 程序記錄的名字：帶 -n 就是 -n 的值；沒帶 -n 就是對話自己的現名（沒設才退回啟動時給的名字）
            let dash_n = plan.argv.iter().position(|a| a == "-n").and_then(|i| plan.argv.get(i + 1)).cloned();
            let shown = self.appear_name.lock().unwrap().clone().or(dash_n).or_else(|| self.conv_name.lock().unwrap().clone()).unwrap_or_else(|| plan.name.clone());
            write_session(&self.sessions, pid, &sid, &shown, "idle", &plan.cwd.to_string_lossy());
            self.os.alive.lock().unwrap().insert(pid);
        }
        Ok(())
    }
    fn now_ms(&self) -> u64 {
        NOW
    }
    fn timing(&self) -> Timing {
        Timing { close_grace_ms: 0, gone_wait_ms: 0, appear_wait_ms: 0, poll_ms: 1 }
    }
    fn mod_wait_ms(&self) -> u64 {
        self.mod_wait
    }
    fn mod_probe_ms(&self) -> u64 {
        self.mod_probe
    }
    fn launch_config(&self) -> Result<LaunchConfig, String> {
        self.cfg.lock().unwrap().clone()
    }
    fn tell(&self, to: &str, text: &str) -> Result<(), String> {
        self.told.lock().unwrap().push((to.to_string(), text.to_string()));
        *self.terminated_at_tell.lock().unwrap() = Some(self.os.terminated.lock().unwrap().len());
        if self.tell_fails.load(Ordering::SeqCst) {
            return Err("投遞失敗".into());
        }
        let path = text.strip_prefix("要換手了：請把交接寫到 ").and_then(|s| s.split("，寫完").next()).unwrap_or("").to_string();
        *self.told_path.lock().unwrap() = Some(path.clone());
        if self.write_on_tell.load(Ordering::SeqCst) {
            std::fs::create_dir_all(Path::new(&path).parent().unwrap()).unwrap();
            std::fs::write(&path, "# 交接
前任寫的內容").unwrap();
        }
        Ok(())
    }
    fn progress(&self, _op_id: &str, detail: &str) {
        self.progress.lock().unwrap().push(detail.to_string());
    }
    fn handoff_wait_ms(&self) -> u64 {
        self.wait_ms.load(Ordering::SeqCst)
    }
    fn handoff_poll_ms(&self) -> u64 {
        self.poll_ms.load(Ordering::SeqCst)
    }
    fn pi_home(&self) -> PathBuf {
        self.pi_home.clone()
    }
    fn pi_wait_ms(&self) -> u64 {
        1000
    }
    fn pi_agent_dir(&self) -> PathBuf {
        self.pi_home.join(".pi").join("agent")
    }
    fn launch_pi_session(&self, _config: &LaunchConfig, name: &str, cwd: &str, session_file: &str) -> Result<u32, String> {
        if self.pi_launch_fail.load(Ordering::SeqCst) {
            return Err("開不起來".into());
        }
        self.pi_launched.lock().unwrap().push((name.into(), cwd.into(), session_file.into()));
        if self.pi_launch_registers.load(Ordering::SeqCst) {
            let d = self.pi_home.join(".asn").join("pi-windows");
            std::fs::create_dir_all(&d).unwrap();
            let v = json!({ "v": 1, "engine": "pi", "ext": 2, "sessionId": "newsid", "name": name, "pid": 4900, "cwd": cwd, "state": "idle", "at": NOW });
            std::fs::write(d.join("newsid.json"), v.to_string()).unwrap();
            self.os.alive.lock().unwrap().insert(4900);
        }
        Ok(4900)
    }
    fn pi_sleep(&self, _ms: u64) {
        let Some(reply) = self.pi_reply.lock().unwrap().clone() else { return };
        let dir = self.pi_home.join(".asn").join("pi-control").join("psid");
        let Ok(rd) = std::fs::read_dir(&dir) else { return };
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            let Some(id) = n.strip_suffix(".json") else { continue };
            if id.ends_with(".result") {
                continue;
            }
            let mut r = reply.clone();
            r["v"] = json!(1);
            r["id"] = json!(id);
            std::fs::write(dir.join(format!("{id}.result.json")), r.to_string()).unwrap();
        }
    }
}

fn write_session(dir: &Path, pid: u32, sid: &str, name: &str, status: &str, cwd: &str) {
    let j = json!({ "pid": pid, "sessionId": sid, "name": name, "status": status, "cwd": cwd, "kind": "interactive", "startedAt": 1000 + pid });
    std::fs::write(dir.join(format!("{pid}.json")), j.to_string()).unwrap();
}

fn asn_host_cmdline() -> String {
    use base64::Engine;
    let script = "Write-Host '[ASN] 程式已結束'";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    format!("powershell.exe -NoLogo -NoExit -EncodedCommand {}", base64::engine::general_purpose::STANDARD.encode(bytes))
}

struct Rig {
    tmp: tempfile::TempDir,
    ops: Arc<PartnerOps>,
    env: Arc<FakeEnv>,
    log: Arc<BridgeLog>,
    sessions: PathBuf,
    status: PathBuf,
    control: PathBuf,
    work: PathBuf,
    handoff: PathBuf,
    projects: PathBuf,
}

impl Rig {
    fn os(&self) -> &FakeOs {
        &self.env.os
    }
    fn terminated(&self) -> Vec<u32> {
        self.os().terminated.lock().unwrap().clone()
    }
    fn launched(&self) -> Vec<(String, PathBuf, Vec<String>)> {
        self.env.launched.lock().unwrap().clone()
    }
    fn status_file(&self, sid: &str, v: Value) {
        std::fs::create_dir_all(&self.status).unwrap();
        std::fs::write(self.status.join(format!("{sid}.json")), v.to_string()).unwrap();
    }
    fn run(&self, op: &str, extra: Value) -> OpResult {
        self.ops.execute(&self.with_partner(mk_op(op, extra)))
    }
    /// 遠端操作照夥伴代號認人（#2479）：指令沒帶代號時，照手機的做法補上「名單上叫這個名字的那一位」。
    /// Claude 視窗那條路的動作先找 Claude 視窗，再找內建通道工作者與 pi 視窗；重開、移除反過來；喚醒只找工作者與 pi
    /// （Claude 夥伴的喚醒走 `resume`）。找不到就不補
    fn with_partner(&self, op: Op) -> Op {
        if !op.partner_id.is_empty() {
            return op;
        }
        let found = if CLAUDE_PATH_OPS.contains(&op.op.as_str()) {
            self.claude_partner(&op).or_else(|| self.other_partner(&op))
        } else if op.op == "resume" {
            self.other_partner(&op)
        } else {
            self.other_partner(&op).or_else(|| self.claude_partner(&op))
        };
        match found {
            Some(id) => Op { partner_id: id.to_string(), ..op },
            None => op,
        }
    }

    /// 叫這個名字的 Claude 視窗那一位。目錄裡還沒有那一扇，就照 sessions 檔現在的樣子接一份（每扇一位）
    fn claude_partner(&self, op: &Op) -> Option<PartnerId> {
        let records = console::read_sessions(&self.sessions);
        let windows: Vec<(u32, &str)> = records.iter().filter_map(|s| Some((u32::try_from(s.get("pid")?.as_u64()?).ok()?, s.get("name")?.as_str()?))).collect();
        let at = windows.iter().position(|(_, raw)| PartnerOps::window_called(raw, &op.name))?;
        let pid = windows[at].0;
        let directory = self.ops.directory.lock().unwrap().clone();
        let known = directory.and_then(|d| d.list().into_iter().find(|x| matches!(x.process, Some(ProcRef(q, _)) if q == pid)).map(|x| x.id));
        Some(known.unwrap_or_else(|| rig_partners(self, &windows)[at].clone()))
    }

    /// 叫這個名字的內建通道工作者或 pi 視窗那一位（接一份只有這一位的目錄）
    fn other_partner(&self, op: &Op) -> Option<PartnerId> {
        use crate::bridge::engines::{pi, pi_control};
        if self.ops.acp_admin().is_some_and(|a| a.name_in_use(&op.name)) {
            return Some(rig_engine(self, "acp", &op.name, None, None));
        }
        let alive = |pid: u32| self.os().alive(pid);
        let sid = pi_control::window_session_id(&self.env.pi_home, &op.name, NOW, alive)?;
        let window = pi::read_windows(&pi::windows_dir(&self.env.pi_home), NOW, alive).into_iter().find(|w| w.session_id.as_deref() == Some(sid.as_str()))?;
        Some(rig_engine(self, "pi", &op.name, Some(&sid), Some(window.pid)))
    }
}

/// 走 Claude 視窗那條路、要照夥伴代號找視窗的動作
const CLAUDE_PATH_OPS: [&str; 5] = ["info", "close", "rename", "model", "handover"];

/// 給 rig 接一份夥伴目錄，裡面有一位名叫 `shown` 的 Claude 視窗（220；往來記錄與交接檔照它的代號）；回代號
fn rig_partner(r: &Rig, shown: &str) -> String {
    rig_partners(r, &[(220, shown)])[0].to_string()
}

/// 給 rig 接一份夥伴目錄：`windows` 每一項（程序編號, 名字）是一位 Claude 視窗，程序建立時間用假作業系統記的那個（沒記就隨便給一個）。
/// 依序回各位的代號
fn rig_partners(r: &Rig, windows: &[(u32, &str)]) -> Vec<PartnerId> {
    rig_directory(r, windows.iter().map(|&(pid, shown)| rig_seen(r, "claude", shown, None, Some(pid))).collect())
}

/// 給 rig 接一份夥伴目錄，裡面只有一位 `engine` 引擎、叫 `shown` 的夥伴（對話編號、程序給了才帶）；回代號
fn rig_engine(r: &Rig, engine: &str, shown: &str, session: Option<&str>, pid: Option<u32>) -> PartnerId {
    rig_directory(r, vec![rig_seen(r, engine, shown, session, pid)]).remove(0)
}

/// 給 rig 接一份夥伴目錄，裡面只有一位已經關掉、記著對話編號 `sid` 的夥伴；回代號
fn rig_closed(r: &Rig, engine: &str, shown: &str, sid: &str) -> PartnerId {
    use crate::partner::record::{Observation, Presence};
    let seen = Observation { presence: Presence::Offline { last_seen: 10 }, ..rig_seen(r, engine, shown, Some(sid), None) };
    rig_directory(r, vec![seen]).remove(0)
}

/// 一位開著的夥伴的一筆觀察
fn rig_seen(r: &Rig, engine: &str, shown: &str, session: Option<&str>, pid: Option<u32>) -> crate::partner::record::Observation {
    use crate::partner::id::SourceName;
    use crate::partner::record::{Engine, Observation, Presence, ProcRef};
    let created = |pid: u32| r.os().started.lock().unwrap().get(&pid).copied().unwrap_or(1_000);
    let worker_id = (engine == "acp").then(|| worker_id_of(shown));
    Observation { name: SourceName::from(shown.to_string()), engine: Engine(engine.into()), presence: Presence::Online, session: session.and_then(|s| s.parse().ok()), process: pid.map(|p| ProcRef(p, created(p))), terminal: None, worker_id }
}

fn rig_directory(r: &Rig, seen: Vec<crate::partner::record::Observation>) -> Vec<PartnerId> {
    use crate::bridge::core::DirectoryToken;
    use crate::partner::directory::PartnerDirectory;
    let token = DirectoryToken::for_test();
    let directory = PartnerDirectory::new(&token);
    let generation = directory.claim_generation(&token);
    directory.load(&token, generation, r.tmp.path(), 1);
    let ids = directory.ingest(&token, generation, seen, 10).unwrap();
    r.ops.set_directory(directory);
    ids
}

fn mk_op(op: &str, extra: Value) -> Op {
    let mut v = json!({ "id": "op-1", "name": "目標", "op": op, "requested_by": "U1", "requested_by_label": "擁有者的手機", "created_at": "2026-10-22T10:00:00Z" });
    for (k, x) in extra.as_object().cloned().unwrap_or_default() {
        v[k] = x;
    }
    Op::parse(&v)
}

struct Opt {
    asn_host: bool,
    allow_first: usize,
    status: &'static str,
    mod_wait: u64,
    /// 狀態檔過期時探測外掛的逾時（毫秒，**真實時間**：await_control 用 Instant 算，假 sleep 不會推進它）。
    /// 預設 40，給「外掛沒動靜就短逾時退回」那幾條用；外掛會回應、要驗的不是探測逾時的測試要設大，
    /// 否則機器一忙，第一次輪詢到外掛回應之間超過 40 毫秒就被當成外掛不在（#994）
    mod_probe: u64,
}
impl Default for Opt {
    fn default() -> Self {
        Opt { asn_host: false, allow_first: usize::MAX, status: "idle", mod_wait: 0, mod_probe: 40 }
    }
}
/// 外掛會回應、不是在驗探測逾時的測試用：探測在測試裡不可能逾時
const PROBE_NEVER: u64 = 600_000;

/// 使用者自己開的視窗：WindowsTerminal(100) → powershell(110) → claude(220,「目標」) → node(221)；
/// 另有一個冒牌的 claude(231)，命令列也寫著 `-n 目標`，但它的工作階段名字是「別人」。ASN 本身是 300。
/// asn_host：220 改掛在 ASN 開視窗用的承載殼 210 底下。
fn rig(o: Opt) -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    let sessions = tmp.path().join("sessions");
    let work = tmp.path().join("工作 資料夾");
    std::fs::create_dir_all(&sessions).unwrap();
    std::fs::create_dir_all(&work).unwrap();
    write_session(&sessions, 220, "sid-220", "目標", o.status, work.to_str().unwrap());
    write_session(&sessions, 231, "sid-231", "別人", "idle", work.to_str().unwrap());
    let mut cmd = HashMap::new();
    cmd.insert(220, r#""C:\Program Files\Claude\claude.exe" --dangerously-skip-permissions --model opus -n "目標" --resume sid-220 --add-dir "D:\a b""#.to_string());
    cmd.insert(231, r#"claude.exe -n 目標"#.to_string());
    let mut table = vec![p(1, 0, "explorer.exe"), p(100, 1, "windowsterminal.exe"), p(220, 110, "claude.exe"), p(221, 220, "node.exe"), p(231, 100, "claude.exe"), p(300, 1, "asn.exe")];
    if o.asn_host {
        table.push(p(210, 100, "powershell.exe"));
        cmd.insert(210, asn_host_cmdline());
        table[2] = p(220, 210, "claude.exe");
    } else {
        table.push(p(110, 100, "powershell.exe"));
        cmd.insert(110, "powershell.exe".to_string());
    }
    let os = Arc::new(FakeOs {
        alive: Mutex::new([1, 100, 110, 210, 220, 221, 231, 300].into_iter().collect()),
        cmd: Mutex::new(cmd),
        table: Mutex::new(table),
        terminated: Mutex::new(vec![]),
        closed: Mutex::new(vec![]),
        own: 300,
        started: Mutex::new(HashMap::new()),
        on_sleep: Mutex::new(None),
        cwds: Mutex::new(HashMap::new()),
        immortal: Mutex::new(HashSet::new()),
        mux_sess: Mutex::new(HashMap::new()),
        mux_stopped: Mutex::new(Vec::new()),
        slept: std::sync::atomic::AtomicU64::new(0),
    });
    let env = Arc::new(FakeEnv {
        os,
        allow_first: AtomicUsize::new(o.allow_first),
        asked: AtomicUsize::new(0),
        launched: Mutex::new(vec![]),
        appear: Mutex::new(Some((501, "sid-new".into()))),
        appear_name: Mutex::new(None),
        conv_name: Mutex::new(None),
        native: Mutex::new(None),
        sessions: sessions.clone(),
        mod_wait: o.mod_wait,
        mod_probe: o.mod_probe,
        cfg: Mutex::new(Ok(launch_cfg(&[&work]))),
        told: Mutex::new(vec![]),
        terminated_at_tell: Mutex::new(None),
        told_path: Arc::new(Mutex::new(None)),
        progress: Mutex::new(vec![]),
        write_on_tell: AtomicBool::new(true),
        tell_fails: AtomicBool::new(false),
        pi_home: tmp.path().join("pihome"),
        pi_reply: Mutex::new(None),
        pi_launched: Mutex::new(vec![]),
        pi_launch_fail: AtomicBool::new(false),
        pi_launch_registers: AtomicBool::new(true),
        opening: Mutex::new(Default::default()),
        partners: Mutex::new(Vec::new()),
        screens: Mutex::new(Vec::new()),
        wait_ms: std::sync::atomic::AtomicU64::new(50),
        poll_ms: std::sync::atomic::AtomicU64::new(1),
        notices: Mutex::new(Vec::new()),
        notice_result: Mutex::new(None),
        relabeled: Mutex::new(Vec::new()),
    });
    let status = tmp.path().join("status");
    let control = tmp.path().join("control");
    let handoff = tmp.path().join("handoff");
    let projects = tmp.path().join("projects");
    let log = Arc::new(BridgeLog::new(None));
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync> = Arc::new(|name, pid| name == "T-收發室" || name == "T-ASN" || pid == 777);
    let ops = PartnerOps::new(relay, log.clone(), handoff.clone(), env.clone(), OpsDirs { sessions: sessions.clone(), status: status.clone(), control: control.clone(), projects: projects.clone() }, protect);
    Rig { tmp, ops, env, log, sessions, status, control, work, handoff, projects }
}

/// 本機啟動設定：一個 claude profile（固定參數含 -n {name}），允許的資料夾由呼叫端給
fn launch_cfg(allow: &[&Path]) -> LaunchConfig {
    use crate::launch::profiles::Profile;
    let mut profiles = HashMap::new();
    profiles.insert("zzz".to_string(), Profile { label: "排在後面的".into(), command: "other.exe".into(), args: vec!["{name}".into()], engine: "claude".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
    profiles.insert("claude".to_string(), Profile { label: "Claude".into(), command: r"C:\fake\claude.exe".into(), args: vec!["--dangerously-skip-permissions".into(), "-n".into(), "{name}".into(), "--model".into(), "opus".into()], engine: "claude".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
    LaunchConfig { profiles, cwd_allow: allow.iter().map(|p| canonical_launch_cwd(&p.to_string_lossy()).unwrap()).collect(), max_per_hour: 6 }
}

fn argv_has(argv: &[String], pair: &[&str]) -> bool {
    argv.windows(pair.len()).any(|w| w.iter().zip(pair).all(|(a, b)| a == b))
}

// ================================================================================================
// info
// ================================================================================================

#[test]
fn 詳情_開啟方式與終端列的判斷_四種情況() {
    // 已登記、暫時接不回：算 ASN 開的、放終端列（祖先鏈說什麼都不管）
    assert_eq!(super::info_open_view(Some(true), || false, || false), (true, true));
    // 確定不在：開啟方式照祖先鏈；在終端服務裡才放終端列
    assert_eq!(super::info_open_view(Some(false), || true, || true), (true, true), "ASN 開的與重開提示可以並存");
    assert_eq!(super::info_open_view(Some(false), || true, || false), (false, true));
    assert_eq!(super::info_open_view(Some(false), || false, || true), (true, false), "不在終端服務裡的視窗不放終端列");
    // 沒有終端狀態（沒開共用終端模式等）：照祖先鏈、不放終端列
    assert_eq!(super::info_open_view(None, || true, || true), (true, false));
    assert_eq!(super::info_open_view(None, || true, || false), (false, false));
}

/// 讓 220 掛在 wezterm-mux-server 底下、而且對照表認得它是 ASN 開的窗格
#[cfg(desktop)]
fn put_in_mux(r: &Rig, asn_opened: bool) {
    let os = r.os();
    let mut t = os.table.lock().unwrap();
    t.push(p(500, 1, "wezterm-mux-server.exe"));
    let i = t.iter().position(|x| x.pid == 220).unwrap();
    t[i] = p(220, 500, "claude.exe");
    drop(t);
    if asn_opened {
        os.mux_sess.lock().unwrap().insert(220, "7".into());
    }
}

#[cfg(desktop)]
#[test]
fn 詳情_注入終端狀態_已登記和暫時接不回_說_asn_開的並帶終端列() {
    use crate::launch::term::{set_test_term_state, TermState};
    for (st, want) in [(TermState::Ok, "ok"), (TermState::Waiting, "waiting")] {
        // 祖先鏈看不出來也算 ASN 開的
        let r = rig(Opt::default());
        set_test_term_state(Some(st));
        let v = r.run("info", json!({})).result.unwrap();
        assert_eq!(v["opened_by"], "asn", "{want}");
        assert_eq!(v["term_state"], want);
    }
    set_test_term_state(None);
}

#[cfg(desktop)]
#[test]
fn 詳情_注入終端狀態_確定不在且在終端服務裡_開啟方式照祖先鏈_終端列照放() {
    use crate::launch::term::{set_test_term_state, TermState};
    set_test_term_state(Some(TermState::Gone));
    // 祖先鏈是 ASN 開的：說 ASN 開的，同時叫人重開
    let r = rig(Opt::default());
    put_in_mux(&r, true);
    let v = r.run("info", json!({})).result.unwrap();
    assert_eq!(v["opened_by"], "asn", "祖先鏈說是 ASN 開的");
    assert_eq!(v["term_state"], "gone");
    // 在終端服務裡、但祖先鏈看不出是 ASN 開的：自己開的
    let r = rig(Opt::default());
    put_in_mux(&r, false);
    let v = r.run("info", json!({})).result.unwrap();
    assert_eq!(v["opened_by"], "user");
    assert_eq!(v["term_state"], "gone");
    set_test_term_state(None);
}

#[cfg(desktop)]
#[test]
fn 詳情_注入終端狀態_視窗不在終端服務裡_不放終端列_開啟方式照祖先鏈() {
    use crate::launch::term::{set_test_term_state, TermState};
    // 舊式主控台承載殼（asn_host）：模式開著但這位不在終端服務裡（Gone），不放終端列、說 ASN 開的
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    set_test_term_state(Some(TermState::Gone));
    let v = r.run("info", json!({})).result.unwrap();
    assert_eq!(v["opened_by"], "asn");
    assert!(v.get("term_state").is_none(), "不放終端列：{v}");
    set_test_term_state(None);
}

#[cfg(desktop)]
#[test]
fn 詳情_沒有使用終端服務_照祖先鏈說開啟方式_不帶終端欄() {
    use crate::launch::term::{set_test_term_state, TermState};
    // 開關關著＋祖先鏈看得出 ASN 開的：說 ASN 開的，而且沒有終端狀態那一欄（畫面就不會寫「沒有接上」）
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    set_test_term_state(Some(TermState::Off));
    let v = r.run("info", json!({})).result.unwrap();
    assert_eq!(v["opened_by"], "asn", "開關關著照祖先鏈");
    assert!(v.get("term_state").is_none(), "不帶終端欄：{v}");
    // 開關關著＋祖先鏈看不出來：自己開的，一樣沒有終端欄
    let r = rig(Opt::default());
    let v = r.run("info", json!({})).result.unwrap();
    assert_eq!(v["opened_by"], "user");
    assert!(v.get("term_state").is_none());
    set_test_term_state(None);
}

#[test]
fn 詳情_唯讀_不需要遠端開關_欄位齊全_外殼鏈只有程式名() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let res = r.run("info", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let v = res.result.unwrap();
    assert_eq!(v["pid"], 220);
    assert_eq!(v["model"], "opus");
    assert_eq!(v["engine"], "claude");
    assert_eq!(v["status"], "idle");
    assert_eq!(v["opened_by"], "user");
    assert_eq!(v["started_at"], 1220);
    assert_eq!(v["mod_installed"], false);
    assert!(v.get("context").is_none());
    assert_eq!(v["shell_chain"], json!(["explorer.exe", "windowsterminal.exe", "powershell.exe", "claude.exe"]));
    let text = v.to_string();
    assert!(!text.contains("dangerously") && !text.contains("sid-220") && !text.contains("Program Files"), "不列命令列參數：{text}");
    assert!(text.len() <= RESULT_MAX_BYTES);
    assert!(r.terminated().is_empty() && r.launched().is_empty() && r.os().closed.lock().unwrap().is_empty(), "唯讀");
}

#[test]
fn 詳情_asn_開的視窗_與_外掛狀態檔的模型和_context() {
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW - 1000, "state": "idle", "model": "claude-sonnet-4-5", "context": { "used": 120000, "limit": 200000, "junk": "x" } }));
    let v = r.run("info", json!({})).result.unwrap();
    assert_eq!(v["opened_by"], "asn");
    assert_eq!(v["mod_installed"], true);
    assert_eq!(v["model"], "claude-sonnet-4-5", "外掛有回報就以外掛為準");
    assert_eq!(v["context"], json!({ "used": 120000, "limit": 200000, "percent": 60 }), "只收 used／limit／percent，percent 可由前兩者算出");
    // 過期的狀態檔不算有外掛
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW - 3_600_000, "state": "idle" }));
    assert_eq!(r.run("info", json!({})).result.unwrap()["mod_installed"], false);
}

// ================================================================================================
// 規則 1：只依 sessions 對上名字＋sessionId 才動手
// ================================================================================================

#[test]
fn 規則1_找不到工作階段記錄_就算有命令列長得像的程序也不動手() {
    let r = rig(Opt::default());
    // 沒有叫「幽靈」的工作階段記錄；231 的命令列有 -n 目標、220 的命令列有 目標，都不能拿來頂替
    for name in ["幽靈", "claude.exe"] {
        let res = r.ops.execute(&mk_op("close", json!({ "name": name })));
        assert_eq!(res.status, "failed", "{name}");
        assert!(res.detail.contains("找不到"), "{}", res.detail);
    }
    // 目錄認得的那一位沒有工作階段記錄也一樣
    let id = rig_partners(&r, &[(231, "幽靈")]).remove(0).to_string();
    std::fs::remove_file(r.sessions.join("231.json")).unwrap();
    let res = r.ops.execute(&mk_op("close", json!({ "partner_id": id })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_WINDOW));
    assert!(r.terminated().is_empty());
}

#[test]
fn _2479_遠端操作照代號找視窗_沒帶_格式不對_認不到_都不改用名字() {
    let r = rig(Opt::default());
    let id = rig_partner(&r, "目標");
    let cases = [(json!({}), NO_PARTNER_ID), (json!({ "partner_id": "亂寫" }), addressed::UNKNOWN_PARTNER), (json!({ "partner_id": nobody().to_string() }), NO_PARTNER_WINDOW)];
    for (extra, want) in cases {
        for op in CLAUDE_PATH_OPS {
            // 指令帶的名字「目標」對得上一扇活視窗，照樣不拿它找人
            let res = r.ops.execute(&mk_op(op, extra.clone()));
            assert_eq!((res.status, res.detail.as_str()), ("failed", want), "{op}");
        }
    }
    assert!(r.terminated().is_empty() && r.launched().is_empty() && r.env.told.lock().unwrap().is_empty() && !r.control.exists());
    // 帶了代號：指令帶的名字只拿來顯示
    let res = r.ops.execute(&mk_op("info", json!({ "partner_id": id, "name": "別人" })));
    assert_eq!(res.result.unwrap()["pid"], 220, "{}", res.detail);
}

#[test]
fn 規則1_同名不只一個活視窗_不猜() {
    let r = rig(Opt::default());
    write_session(&r.sessions, 232, "sid-232", "目標", "idle", r.work.to_str().unwrap());
    r.os().alive.lock().unwrap().insert(232);
    r.os().table.lock().unwrap().push(p(232, 100, "claude.exe"));
    r.os().cmd.lock().unwrap().insert(232, "claude.exe -n 目標".into());
    // 沒帶夥伴代號：不拿名字挑一扇
    let res = r.ops.execute(&mk_op("close", json!({})));
    assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_ID));
    // 換班接手的交接請求照名字送：同名兩扇時不做
    let second = rig_partners(&r, &[(220, "目標"), (232, "目標")])[1].to_string();
    let res = r.ops.execute(&mk_op("handover", json!({ "partner_id": second.clone() })));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("不只一個同名"), "{}", res.detail);
    assert!(r.terminated().is_empty() && r.env.told.lock().unwrap().is_empty());
    // 帶代號：只動那一位
    let res = r.ops.execute(&mk_op("close", json!({ "partner_id": second })));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.terminated(), vec![232]);
}

#[test]
fn _2479_同名兩扇改名其中一扇_只動那一扇_終端對照表不照舊名改() {
    let r = rig(Opt::default());
    write_session(&r.sessions, 232, "sid-232", "目標", "idle", r.work.to_str().unwrap());
    r.os().alive.lock().unwrap().insert(232);
    r.os().table.lock().unwrap().push(p(232, 100, "claude.exe"));
    r.os().cmd.lock().unwrap().insert(232, "claude.exe -n 目標".into());
    let second = rig_partners(&r, &[(220, "目標"), (232, "目標")])[1].to_string();
    let res = r.ops.execute(&mk_op("rename", json!({ "partner_id": second, "new_name": "新名字" })));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.terminated(), vec![232]);
    assert!(r.env.relabeled.lock().unwrap().is_empty(), "另一扇還叫舊名：照名字改終端標題會連它一起改");
}

#[test]
fn 規則1_記錄沒有_sessionid_或程序已死_不動手() {
    let r = rig(Opt::default());
    write_session(&r.sessions, 220, "", "目標", "idle", r.work.to_str().unwrap());
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("沒有編號"), "{}", res.detail);
    write_session(&r.sessions, 220, "sid-220", "目標", "idle", r.work.to_str().unwrap());
    r.os().alive.lock().unwrap().remove(&220);
    assert_eq!(r.run("close", json!({})).status, "failed");
    assert!(r.terminated().is_empty());
}

#[test]
fn 規則1_絕不用命令列找程序_只結束對上名字的那一棵_冒牌的_231_不碰() {
    let r = rig(Opt::default());
    assert_eq!(r.run("close", json!({})).status, "ok");
    let t = r.terminated();
    assert!(!t.contains(&231), "命令列也寫著 -n 目標的冒牌程序不能被結束：{t:?}");
    assert!(t.iter().all(|p| [220, 221].contains(p)), "{t:?}");
}

// ================================================================================================
// 規則 2：使用者自己開的視窗留下終端機；ASN 開的連承載殼一起收
// ================================================================================================

#[test]
fn 規則2_關閉使用者自己開的視窗_只結束_claude_與子孫_留下終端機_也不送關閉訊息() {
    let r = rig(Opt::default());
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap(), json!({ "pid": 220, "kept_terminal": true }));
    assert_eq!(r.terminated(), vec![221, 220], "子先孫後，只有 claude 這一棵");
    assert!(r.os().closed.lock().unwrap().is_empty(), "關閉訊息會把使用者的終端機一起關掉");
    assert!(r.os().alive(110) && r.os().alive(100), "使用者的殼與 Windows Terminal 還在");
    assert!(res.detail.contains("終端機"));
}

#[test]
fn 關閉成功才記下視窗名字_給收發室從認得的夥伴拿掉_失敗與其他動作不記() {
    let r = rig(Opt::default());
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    r.ops.note_closed(&mk_op("close", json!({})), &res, None);
    r.ops.note_closed(&mk_op("close", json!({})), &res, None);
    assert_eq!(r.ops.take_closed(), vec!["目標".to_string()], "同一個名字只記一次");
    assert!(r.ops.take_closed().is_empty(), "取走就清掉");
    r.ops.note_closed(&mk_op("close", json!({})), &failed("關不掉"), None);
    r.ops.note_closed(&mk_op("rename", json!({ "new_name": "新名" })), &ok("", None), None);
    r.ops.note_closed(&mk_op("info", json!({})), &ok("", None), None);
    assert!(r.ops.take_closed().is_empty());
    r.ops.note_closed(&mk_op("remove", json!({})), &ok("", None), None);
    assert_eq!(r.ops.take_closed(), vec!["目標".to_string()], "移除夥伴也算關掉");
}

#[test]
fn 規則2_關閉_asn_開的視窗_連承載殼一起收_仍不碰別人() {
    let r = rig(Opt { asn_host: true, ..Opt::default() });
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap()["kept_terminal"], false);
    let t = r.terminated();
    assert!(t.contains(&220) && t.contains(&221) && t.contains(&210), "{t:?}");
    assert!(!t.contains(&100) && !t.contains(&231) && !t.contains(&300), "{t:?}");
}

#[test]
fn 規則2_關閉共用終端服務裡_asn_開的窗格_回已關閉視窗_不說終端機分頁會留下() {
    // B4 工作機實測：mux 窗格關閉後整個收掉，回覆卻寫「原本的終端機分頁會留下」
    let r = rig(Opt::default());
    r.os().mux_sess.lock().unwrap().insert(220, "7".into());
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.detail, "已關閉視窗");
    assert_eq!(res.result.unwrap()["kept_terminal"], false);
    assert_eq!(*r.os().mux_stopped.lock().unwrap(), vec!["7".to_string()], "那個窗格收掉了");
}

#[test]
fn 規則2_轉交使用者自己的視窗_同樣留下終端機() {
    let r = rig(Opt::default());
    assert_eq!(r.run("handover", json!({})).status, "ok");
    assert!(!r.terminated().contains(&110) && !r.terminated().contains(&100));
    assert!(r.os().closed.lock().unwrap().is_empty(), "不送關閉訊息，免得把使用者的終端機一起關掉");
}

// ================================================================================================
// 規則 4：除 info 外要本機開關開著，執行前與動手前各驗一次
// ================================================================================================

#[test]
fn 規則4_開關關著_除了詳情全部拒絕_什麼都不動() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    for (op, extra) in [("close", json!({})), ("rename", json!({ "new_name": "新名" })), ("model", json!({ "model": "sonnet" })), ("handover", json!({}))] {
        let res = r.run(op, extra);
        assert_eq!(res.status, "failed", "{op}");
        assert_eq!(res.detail, CONSENT_OFF);
    }
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    assert!(!r.control.exists(), "連控制檔都不寫");
}

#[test]
fn 規則4_檢查之後開關被關掉_動手前再驗一次_不結束任何程序() {
    // 第一次（execute 開頭）通過，第二次（動手前）已經關了
    for op in ["close", "handover", "rename", "model"] {
        let r = rig(Opt { allow_first: 1, ..Opt::default() });
        let res = r.run(op, json!({ "new_name": "新名", "model": "sonnet" }));
        assert_eq!(res.status, "failed", "{op}");
        assert_eq!(res.detail, CONSENT_OFF, "{op}");
        assert!(r.terminated().is_empty() && r.launched().is_empty(), "{op}");
    }
}

// ================================================================================================
// 規則 5：收發室視窗與 ASN 自己的視窗、不是 claude 的程序不能動
// ================================================================================================

#[test]
fn 規則5_收發室與_asn_自己的視窗不能動() {
    let r = rig(Opt::default());
    for name in ["T-收發室", "T-ASN"] {
        write_session(&r.sessions, 240, "sid-240", name, "idle", r.work.to_str().unwrap());
        r.os().alive.lock().unwrap().insert(240);
        r.os().cmd.lock().unwrap().insert(240, "claude.exe".into());
        for op in ["close", "rename", "handover", "model", "info"] {
            let res = r.ops.execute(&mk_op(op, json!({ "name": name, "new_name": "新名", "model": "sonnet" })));
            assert_eq!(res.status, "failed", "{name} {op}");
            assert_eq!(res.detail, PROTECTED);
        }
    }
    // 代號指到受保護的視窗、指令帶別的名字：照找到的視窗現名擋
    let mailbox = rig_partners(&r, &[(240, "T-ASN")]).remove(0).to_string();
    assert_eq!(r.ops.execute(&mk_op("close", json!({ "partner_id": mailbox, "name": "普通名" }))).detail, PROTECTED);
    // 照 pid 保護（ASN 自己的 worker）：名字再普通也不行
    write_session(&r.sessions, 777, "sid-777", "普通名", "idle", r.work.to_str().unwrap());
    r.os().alive.lock().unwrap().insert(777);
    r.os().cmd.lock().unwrap().insert(777, "claude.exe".into());
    let worker = rig_partners(&r, &[(777, "普通名")]).remove(0).to_string();
    assert_eq!(r.ops.execute(&mk_op("close", json!({ "partner_id": worker, "name": "普通名" }))).detail, PROTECTED);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn 規則5_不是_claude_的程序不動() {
    let r = rig(Opt::default());
    r.os().cmd.lock().unwrap().insert(220, r#"C:\Windows\notepad.exe 目標"#.into());
    for op in ["close", "handover"] {
        let res = r.run(op, json!({}));
        assert_eq!(res.status, "failed", "{op}");
        assert!(res.detail.contains("不是 Claude"), "{}", res.detail);
    }
    assert!(r.terminated().is_empty());
}

#[test]
fn 規則5_目標是_asn_自己或_asn_的祖先_不動() {
    // 目標就是 ASN 本身
    let r = rig(Opt::default());
    write_session(&r.sessions, 300, "sid-300", "目標", "idle", r.work.to_str().unwrap());
    std::fs::remove_file(r.sessions.join("220.json")).unwrap();
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "failed");
    assert!(r.terminated().is_empty());
    // ASN 是目標的子孫（ASN 從 claude 裡開出來）：kill_set 的守門擋下
    let r = rig(Opt::default());
    r.os().table.lock().unwrap().iter_mut().find(|x| x.pid == 300).unwrap().ppid = 221;
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("守門"), "{}", res.detail);
    assert!(r.terminated().is_empty());
}

// ================================================================================================
// 改名／切換模型：外掛優先，沒有外掛或逾時退回重開
// ================================================================================================

#[test]
fn 改名_有外掛_寫控制檔_外掛回報成功就好_不重開() {
    let r = rig(Opt { mod_wait: 5000, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW - 10, "state": "idle" }));
    let (control, status) = (r.control.join("sid-220.json"), r.status.join("sid-220.json"));
    let seen = Arc::new(Mutex::new(None::<Value>));
    let seen2 = seen.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        // 外掛看到控制檔，執行完把結果寫回狀態檔
        let c: Value = serde_json::from_str(&std::fs::read_to_string(&control).unwrap()).unwrap();
        *seen2.lock().unwrap() = Some(c.clone());
        std::fs::write(&status, json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": c["id"], "ok": true, "detail": "已改名" } }).to_string()).unwrap();
    }));
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.detail, "已改名");
    let c = seen.lock().unwrap().clone().unwrap();
    assert_eq!(c["id"], "op-1");
    assert_eq!(c["op"], "rename");
    assert_eq!(c["arg"], "新名字");
    assert_eq!(c["at"], NOW);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    assert!(!r.control.join("sid-220.json").exists(), "做完收掉控制檔");
}

#[test]
fn _2471_改名成功_要同步終端對照表_失敗不同步() {
    // 外掛路成功
    let r = rig(Opt { mod_wait: 5000, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW - 10, "state": "idle" }));
    let (control, status) = (r.control.join("sid-220.json"), r.status.join("sid-220.json"));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let c: Value = serde_json::from_str(&std::fs::read_to_string(&control).unwrap()).unwrap();
        std::fs::write(&status, json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": c["id"], "ok": true, "detail": "已改名" } }).to_string()).unwrap();
    }));
    assert_eq!(r.run("rename", json!({ "new_name": "新名字" })).status, "ok");
    assert_eq!(*r.env.relabeled.lock().unwrap(), vec![("目標".to_string(), "新名字".to_string())], "外掛路成功要同步終端對照表");
    // 重開路成功
    let r2 = rig(Opt::default());
    assert_eq!(r2.run("rename", json!({ "new_name": "新名字" })).status, "ok");
    assert_eq!(*r2.env.relabeled.lock().unwrap(), vec![("目標".to_string(), "新名字".to_string())], "重開路成功也要同步");
    // 外掛明確回失敗：不同步
    let r3 = rig(Opt::default());
    r3.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": false, "detail": "名字不合" } }));
    assert_eq!(r3.run("rename", json!({ "new_name": "新名字" })).status, "failed");
    assert!(r3.env.relabeled.lock().unwrap().is_empty(), "改名失敗不能動終端對照表");
}

#[test]
fn 改名_外掛明確回失敗_就回失敗_不重開() {
    let r = rig(Opt::default());
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": false, "detail": "名字不合" } }));
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "名字不合"));
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn 改名_沒有外掛_退回重開_同_session_換名字_模型不變() {
    let r = rig(Opt::default());
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.terminated(), vec![221, 220]);
    let (name, cwd, argv) = r.launched().remove(0);
    assert_eq!(name, "新名字");
    assert_eq!(cwd, r.work);
    assert!(argv_has(&argv, &["-n", "新名字"]) && argv_has(&argv, &["--resume", "sid-220"]) && argv_has(&argv, &["--model", "opus"]), "{argv:?}");
    assert!(!argv.iter().any(|a| a == "目標"), "舊名字不帶回：{argv:?}");
    assert!(argv_has(&argv, &["--dangerously-skip-permissions"]) && argv_has(&argv, &["--add-dir", r"D:\a b"]), "其餘參數原樣：{argv:?}");
}

#[test]
fn 改名_外掛等到時間還沒回_視窗還在忙_不重開_回失敗並收掉控制檔() {
    let r = rig(Opt { status: "busy", mod_wait: 30, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "busy" }));
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("還在忙") && res.detail.contains("沒有改名"), "{}", res.detail);
    assert!(r.launched().is_empty() && r.terminated().is_empty(), "外掛還活著就不能硬重開（會打斷忙碌的對話）");
    assert!(!r.control.join("sid-220.json").exists(), "新視窗的外掛不能再執行一次舊指令");
}

#[test]
fn 改名_外掛真的沒回應_狀態檔等待中變無效_才退回重開() {
    let r = rig(Opt { mod_wait: 5000, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle" }));
    let (status, calls) = (r.status.clone(), Arc::new(AtomicUsize::new(0)));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if calls.fetch_add(1, Ordering::SeqCst) == 2 {
            // 外掛結束了：狀態檔寫成「已結束」
            std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "detail": "已結束" }).to_string()).unwrap();
        }
    }));
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1, "退回重開");
    assert!(!r.control.join("sid-220.json").exists());
}

#[test]
fn 排隊_視窗忙碌時等外掛_回報排隊中_忙完後成功_不重開() {
    for (op, extra) in [("rename", json!({ "new_name": "新名字" })), ("model", json!({ "model": "sonnet" }))] {
        let r = rig(Opt { status: "busy", mod_wait: 60_000, ..Opt::default() });
        r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "busy" }));
        let (status, calls) = (r.status.clone(), Arc::new(AtomicUsize::new(0)));
        *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
            // 等了十幾輪（視窗忙完了）外掛才執行並回報
            if calls.fetch_add(1, Ordering::SeqCst) == 12 {
                std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": true, "detail": "已完成" } }).to_string()).unwrap();
            }
        }));
        let res = r.run(op, extra);
        assert_eq!(res.status, "ok", "{op}：{}", res.detail);
        assert_eq!(res.detail, "已完成");
        assert!(r.launched().is_empty() && r.terminated().is_empty(), "{op}：排隊等到了就不重開");
        assert_eq!(*r.env.progress.lock().unwrap(), vec!["stage:queued"], "{op}：只回報一次排隊中");
        assert!(!r.control.join("sid-220.json").exists());
    }
}

#[test]
fn 排隊_立刻就回報的不送排隊中() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": true, "detail": "好" } }));
    assert_eq!(r.run("model", json!({ "model": "sonnet" })).status, "ok");
    assert!(r.env.progress.lock().unwrap().is_empty());
}

#[test]
fn 沒有外掛的視窗_維持原本行為_不排隊_改名直接重開() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
    assert!(r.env.progress.lock().unwrap().is_empty());
}

#[test]
fn 改名_新視窗沒出現_回未確認_名字不合或撞名_直接拒絕() {
    let r = rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    assert_eq!(r.run("rename", json!({ "new_name": "新名字" })).status, "unconfirmed");
    let r = rig(Opt::default());
    assert_eq!(r.run("rename", json!({ "new_name": "-壞 名字" })).status, "failed");
    assert_eq!(r.run("rename", json!({ "new_name": "別人" })).status, "failed", "撞名");
    assert_eq!(r.run("rename", json!({ "new_name": "目標" })).status, "failed", "沒變");
    assert!(r.terminated().is_empty());
}

#[test]
fn 切換模型_有外掛_控制檔_op_model() {
    let r = rig(Opt::default());
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": true, "detail": "已切換" } }));
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn 切換模型_沒有外掛_走既有流程_換模型重開_忙碌時拒絕() {
    let r = rig(Opt::default());
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let argv = r.launched().remove(0).2;
    assert!(argv_has(&argv, &["--model", "sonnet"]) && argv_has(&argv, &["--resume", "sid-220"]) && argv_has(&argv, &["-n", "目標"]), "{argv:?}");
    let r = rig(Opt { status: "busy", ..Opt::default() });
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("進行中"), "{}", res.detail);
    assert!(r.terminated().is_empty());
    assert_eq!(rig(Opt::default()).run("model", json!({ "model": "bad model;" })).status, "failed");
}

// ================================================================================================
// 換班接手（handover）
// ================================================================================================

/// 前任（sid-220）的對話紀錄：projects/某資料夾/sid-220.jsonl
fn write_old_transcript(r: &Rig) -> PathBuf {
    let dir = r.projects.join("D--Github-工作");
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("sid-220.jsonl");
    std::fs::write(&f, json!({ "type": "user", "cwd": r.work.to_string_lossy() }).to_string()).unwrap();
    f
}

#[test]
fn 換班接手_請前任寫交接_等檔案_關前任_同名開新_不帶_resume_第一句話指向對話紀錄與交接檔() {
    let r = rig(Opt::default());
    let transcript = write_old_transcript(&r);
    let id = rig_partner(&r, "目標");
    let res = r.run("handover", json!({ "note": "先看 PR 12。
再跑測試。" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    // 1. 先請前任寫交接（還沒關任何程序），位置在規範資料夾內
    let told = r.env.told.lock().unwrap().clone();
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].0, "目標");
    let root = r.handoff.join(HANDOFF_SUBDIR).join(&id);
    let first_line = told[0].1.lines().next().unwrap();
    let path = first_line.strip_prefix("要換手了：請把交接寫到 ").and_then(|s| s.strip_suffix("，寫完回覆『交接完成』。")).unwrap().to_string();
    assert!(Path::new(&path).starts_with(&root) && path.ends_with(".md"), "{path}");
    assert_eq!(*r.env.terminated_at_tell.lock().unwrap(), Some(0), "請前任寫交接時還沒關任何程序");
    // 2. 關前任、同名開新對話
    assert!(r.terminated().contains(&220));
    let argv = r.launched().remove(0).2;
    assert!(!argv.iter().any(|a| a == "--resume" || a == "sid-220" || a == "--continue" || a == "--session-id"), "同名開新，不帶 --resume：{argv:?}");
    assert!(argv_has(&argv, &["-n", "目標"]) && argv_has(&argv, &["--model", "opus"]), "{argv:?}");
    // 3. 第一句話：前任對話紀錄完整路徑（從最後往前看）＋交接檔＋補充的話；有寫完就不寫「沒有寫完」
    let want = format!("你是『目標』的下一任，前任的上下文用完了。先讀前任最後一段對話紀錄 {}（從最後往前看）和交接檔 {path}，接著把手上的工作做下去。\n交接檔裡若列有只存在前任視窗裡的排程（CronCreate 這類），第一件事先把它們排回去，再做別的。\n前任交代：先看 PR 12。\n再跑測試。", transcript.display());
    assert_eq!(&argv[argv.len() - 2..], ["--".to_string(), want]);
    let v = res.result.unwrap();
    assert_eq!((v["session_id"].as_str(), v["handoff_path"].as_str(), v["handoff_done"].as_bool()), (Some("sid-new"), Some(path.as_str()), Some(true)));
    // 4. 階段依序回報
    assert_eq!(*r.env.progress.lock().unwrap(), vec!["stage:handoff", "stage:closing", "stage:opening"]);
}

#[test]
fn 換班接手_新視窗用前任現在用的模型_不是啟動參數裡的舊值_讀不到才退回啟動參數() {
    // 啟動參數是 --model opus，但前任在視窗裡換過模型：對話紀錄最後一則助理回覆是 claude-fable-5-1（後面還有一則 synthetic 要跳過）
    let r = rig(Opt::default());
    let f = write_old_transcript(&r);
    let lines = [
        json!({ "type": "assistant", "message": { "model": "claude-sonnet-5-5" } }),
        json!({ "type": "assistant", "message": { "model": "claude-fable-5-1" } }),
        json!({ "type": "assistant", "message": { "model": "<synthetic>" } }),
        json!({ "type": "user", "message": { "model": "claude-haiku-5-5" } }),
    ];
    let mut text = std::fs::read_to_string(&f).unwrap();
    for l in lines { text.push('\n'); text.push_str(&l.to_string()); }
    std::fs::write(&f, text).unwrap();
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let argv = r.launched().remove(0).2;
    assert!(argv_has(&argv, &["--model", "claude-fable-5-1"]) && !argv.iter().any(|a| a == "opus"), "{argv:?}");
    let v = res.result.unwrap();
    assert_eq!((v["model"].as_str(), v["model_basis"].as_str()), (Some("claude-fable-5-1"), Some("record")), "結果寫出新視窗用的模型與依據");
    // 紀錄裡沒有助理回覆：退回啟動參數的 opus
    let r2 = rig(Opt::default());
    write_old_transcript(&r2);
    let res2 = r2.run("handover", json!({}));
    assert!(argv_has(&r2.launched().remove(0).2, &["--model", "opus"]));
    let v2 = res2.result.unwrap();
    assert_eq!((v2["model"].as_str(), v2["model_basis"].as_str()), (Some("opus"), Some("launch")), "紀錄讀不到＝退回啟動參數");
}

#[test]
fn 換班接手的模型_同系列沿用啟動參數原樣_不同系列用紀錄_紀錄讀不到退回啟動參數() {
    let s = |x: &str| Some(x.to_string());
    // 啟動時帶 opus[1m]、紀錄只寫 claude-opus-5-5：同系列，保住長脈絡的 opus[1m]
    assert_eq!(pick_handover_model(s("claude-opus-5-5"), s("opus[1m]")), (s("opus[1m]"), "launch_same"));
    // 啟動參數有明確版本、與紀錄不同（在視窗裡升過版）：用紀錄的，不換回舊版；去掉後綴後完全相同才沿用原樣
    assert_eq!(pick_handover_model(s("claude-opus-5-5"), s("claude-opus-4-5")), (s("claude-opus-5-5"), "record"));
    assert_eq!(pick_handover_model(s("claude-opus-5-5"), s("claude-opus-5-5[1m]")), (s("claude-opus-5-5[1m]"), "launch_same"));
    // 在視窗裡換過系列（啟動 sonnet、現在 opus）：用紀錄的
    assert_eq!(pick_handover_model(s("claude-opus-5-5"), s("sonnet")), (s("claude-opus-5-5"), "record"));
    assert_eq!(pick_handover_model(s("claude-fable-5-1"), s("opus")), (s("claude-fable-5-1"), "record"));
    // 啟動沒帶模型：用紀錄的；紀錄讀不到：退回啟動參數；都沒有：不指定
    assert_eq!(pick_handover_model(s("claude-opus-5-5"), None), (s("claude-opus-5-5"), "record"));
    assert_eq!(pick_handover_model(None, s("opus[1m]")), (s("opus[1m]"), "launch"));
    assert_eq!(pick_handover_model(None, None), (None, "none"));
    // 認不出系列的名字不當同系列
    assert_eq!(pick_handover_model(s("claude-x-1"), s("claude-x-1")), (s("claude-x-1"), "record"));
}

#[test]
fn 對話紀錄的模型_只看助理回覆_跳過不是真模型的名字_壞行與壞名字不採用() {
    let t = tempfile::tempdir().unwrap();
    let f = t.path().join("a.jsonl");
    let w = |lines: &[&str]| std::fs::write(&f, lines.join("\n")).unwrap();
    w(&[r#"{"type":"assistant","message":{"model":"claude-opus-5-5"}}"#, "不是 json", r#"{"type":"assistant","message":{"model":"<synthetic>"}}"#]);
    assert_eq!(last_assistant_model(&f).as_deref(), Some("claude-opus-5-5"));
    // 子代理（isSidechain）的回覆不算，即使它是最後一則；isSidechain 為 false 或沒有的才算
    w(&[r#"{"type":"assistant","isSidechain":false,"message":{"model":"claude-opus-5-5"}}"#, r#"{"type":"assistant","isSidechain":true,"message":{"model":"claude-haiku-5-5"}}"#]);
    assert_eq!(last_assistant_model(&f).as_deref(), Some("claude-opus-5-5"));
    w(&[r#"{"type":"assistant","isSidechain":true,"message":{"model":"claude-haiku-5-5"}}"#]);
    assert_eq!(last_assistant_model(&f), None, "只有子代理的回覆＝讀不到");
    w(&[r#"{"type":"assistant","message":{"model":"bad model;"}}"#]);
    assert_eq!(last_assistant_model(&f), None);
    w(&[r#"{"type":"user","message":{"model":"claude-opus-5-5"}}"#]);
    assert_eq!(last_assistant_model(&f), None);
    assert_eq!(last_assistant_model(&t.path().join("沒有.jsonl")), None);
}

#[test]
fn 換班接手守門_前任沒寫完或請求送不進去_不關舊視窗_不開新視窗() {
    // #1908：交接寫完之前不准關。等到逾時（沒寫）與請求送不進視窗，都是失敗、舊視窗原樣留著
    for tell_fails in [false, true] {
        let r = rig(Opt::default());
        write_old_transcript(&r);
        r.env.write_on_tell.store(false, Ordering::SeqCst);
        r.env.tell_fails.store(tell_fails, Ordering::SeqCst);
        let res = r.run("handover", json!({}));
        assert_eq!(res.status, "failed", "沒寫完不換班：{}", res.detail);
        assert!(res.detail.contains("換班沒做成，舊視窗還在。可以再試一次，或按『關閉視窗』"), "失敗訊息要寫出下一步：{}", res.detail);
        // 兩種原因各說各的：請求送不進去不能被「等逾時」的結果蓋過去
        assert!(res.detail.contains(if tell_fails { "送不進" } else { "等了很久" }), "{}", res.detail);
        assert!(r.terminated().is_empty(), "舊視窗不能關：{:?}", r.terminated());
        assert!(r.launched().is_empty(), "不能開新視窗");
    }
}

#[test]
fn 換班接手_請求文字要求先等子代理做完_並把只在舊視窗裡的排程寫進交接() {
    let r = rig(Opt::default());
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let told = r.env.told.lock().unwrap()[0].1.clone();
    assert!(told.contains("子代理做完") && told.contains("結果收好") && told.contains("再開始寫交接"), "{told}");
    assert!(told.contains("CronCreate") && told.contains("排回去"), "{told}");
    // 新視窗的第一句話也要它先把排程排回去
    let prompt = r.launched().remove(0).2.pop().unwrap();
    assert!(prompt.contains("CronCreate") && prompt.contains("第一件事先把它們排回去"), "{prompt}");
}

fn tasks_status(subagents: usize) -> Value {
    let items: Vec<Value> = (0..subagents).map(|i| json!({ "id": format!("a{i}"), "desc": "審查", "kind": "subagent", "st": "run" })).collect();
    json!({ "sessionId": "sid-220", "state": "background", "detail": format!("背景工作 {subagents} 件"), "at": NOW, "turnId": "t", "plugin": "asn@1", "tasks": items })
}

#[test]
fn 換班接手_有子代理在跑_進度寫等_n_個_做完前不關舊視窗_寫完才關() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.status_file("sid-220", tasks_status(2));
    let told = r.env.told_path.clone();
    let polls = Arc::new(AtomicUsize::new(0));
    let early_close = Arc::new(AtomicBool::new(false));
    let (p2, e2) = (polls.clone(), early_close.clone());
    let terminated = r.env.os.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let n = p2.fetch_add(1, Ordering::SeqCst) + 1;
        if !terminated.terminated.lock().unwrap().is_empty() { e2.store(true, Ordering::SeqCst); }
        // 子代理一直在跑，第 12 次輪詢才把交接寫出來
        if n >= 12 {
            if let Some(p) = told.lock().unwrap().clone() {
                std::fs::create_dir_all(Path::new(&p).parent().unwrap()).unwrap();
                std::fs::write(&p, "# 交接\n子代理的結果").unwrap();
            }
        }
    }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(!early_close.load(Ordering::SeqCst), "交接檔寫完之前不能關舊視窗");
    assert!(polls.load(Ordering::SeqCst) >= 12, "有等");
    let prog = r.env.progress.lock().unwrap().clone();
    assert_eq!(prog, vec!["stage:handoff", "stage:agents:2", "stage:closing", "stage:opening"], "{prog:?}");
}

#[test]
fn 換班接手_拿不到子代理件數_回報不帶數字的等待階段() {
    // 外掛的狀態檔看不出視窗（sessionId 對不上＝找不到這個視窗的狀態）→ 查詢不到件數，不猜
    let v = json!({ "ok": true, "known": false, "count": 0, "idle": 0, "items": [] });
    assert_eq!(handoff_wait::agents_from_query(&v), None);
    assert_eq!(handoff_wait::agents_stage(None, 0, false).as_deref(), Some("agents"));
    assert_eq!(handoff_wait::agents_stage(None, 0, true).as_deref(), Some("agents"));
}

#[test]
fn 子代理件數與階段_只算在跑的子代理_讀到_0_要連續幾次才改口() {
    let q = |items: Value, count: u64| json!({ "ok": true, "known": true, "count": count, "idle": 0, "items": items });
    // 子代理與 teammate 算，在跑的才算；shell 與閒置的不算
    let items = json!([
        { "id": "a", "kind": "subagent", "st": "run" }, { "id": "b", "kind": "teammate", "st": "run" },
        { "id": "c", "kind": "subagent", "st": "idle" }, { "id": "d", "kind": "shell", "st": "run" },
    ]);
    assert_eq!(handoff_wait::agents_from_query(&q(items, 3)), Some(2));
    // 舊外掛沒有清單，只有總件數：用總件數
    assert_eq!(handoff_wait::agents_from_query(&q(json!([]), 4)), Some(4));
    assert_eq!(handoff_wait::agents_from_query(&json!({ "ok": false, "reason": "缺少名字" })), None);
    assert_eq!(handoff_wait::agents_stage(Some(3), 0, false).as_deref(), Some("agents:3"));
    assert_eq!(handoff_wait::agents_stage(Some(0), 0, false), None, "一開始就沒有子代理：畫面維持寫交接中");
    assert_eq!(handoff_wait::agents_stage(Some(0), 2, true), None, "忙碌那一輪暫時讀不到清單，不立刻改口");
    assert_eq!(handoff_wait::agents_stage(Some(0), 3, true).as_deref(), Some("handoff"));
}

#[test]
fn 換班接手_等的時候舊視窗被關掉_失敗_不開新視窗() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let os = r.env.os.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || { os.alive.lock().unwrap().remove(&220); }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("被關掉") && res.detail.contains("沒有開新視窗") && res.detail.contains("喚醒"), "要寫出下一步：{}", res.detail);
    assert!(r.launched().is_empty());
}

#[test]
fn 換班接手_等待中收到本人按的關閉_等待收手_回報失敗_不開新視窗() {
    // M1（電腦端）：換班在等的時候，後台放行的 close 真的走 execute 關掉前任視窗；等待迴圈要發現視窗沒了、收手，不能開新視窗
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let ops = r.ops.clone();
    let key = rig_partner(&r, "目標");
    let key2 = key.clone();
    let closed = Arc::new(Mutex::new(None::<OpResult>));
    let c2 = closed.clone();
    let close_op = r.with_partner(mk_op("close", json!({ "id": "op-close" })));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        let mut slot = c2.lock().unwrap();
        if slot.is_none() {
            assert!(ops.close_allowed_during_handoff("close", &key2), "等待中才放行");
            *slot = Some(ops.execute(&close_op));
        }
    }));
    let res = r.run("handover", json!({}));
    let close = closed.lock().unwrap().take().expect("等待中有收到 close");
    assert_eq!(close.status, "ok", "{}", close.detail);
    assert!(r.terminated().contains(&220), "close 真的把前任關了");
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("被關掉") && res.detail.contains("沒有開新視窗"), "{}", res.detail);
    assert!(r.launched().is_empty(), "不開新視窗");
    assert!(!r.ops.close_allowed_during_handoff("close", &key), "收手後不再放行");
}

#[test]
fn 換班接手_等待輪詢_前一分鐘照設定_之後拉長到十秒() {
    assert_eq!(handoff_wait::poll_interval(2_000, 0), 2_000);
    assert_eq!(handoff_wait::poll_interval(2_000, 59_999), 2_000);
    assert_eq!(handoff_wait::poll_interval(2_000, 60_000), 10_000);
    assert_eq!(handoff_wait::poll_interval(2_000, 2 * 3_600_000), 10_000);
    assert_eq!(handoff_wait::poll_interval(30_000, 3_600_000), 30_000, "設定比 10 秒長就照設定");
    assert_eq!(handoff_wait::poll_interval(0, 0), 1, "不會是 0");
    // 實際走一趟：假時鐘等 30 分鐘，前一分鐘每 5 秒一次、之後每 10 秒一次
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.env.wait_ms.store(30 * 60_000, Ordering::SeqCst);
    r.env.poll_ms.store(5_000, Ordering::SeqCst);
    let polls = Arc::new(AtomicUsize::new(0));
    let p2 = polls.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || { p2.fetch_add(1, Ordering::SeqCst); }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "failed");
    // 前 60 秒 12 次（5 秒一次）＋之後 (1800-60)/10 = 174 次
    assert_eq!(polls.load(Ordering::SeqCst), 12 + 174, "輪詢次數");
}

#[test]
fn 換班接手_等超過_15_分鐘通知擁有者_之後每小時一次_內容帶件數與分鐘() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.status_file("sid-220", tasks_status(2));
    r.env.wait_ms.store(3 * 3_600_000, Ordering::SeqCst);
    r.env.poll_ms.store(5_000, Ordering::SeqCst);
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "failed", "{}", res.detail);
    let n = r.env.notices.lock().unwrap().clone();
    // 15 分、1 小時 15 分、2 小時 15 分各一次，共 3 次（假時鐘到 3 小時結束）；件數＝2
    let minutes: Vec<u64> = n.iter().map(|x| x.2).collect();
    assert_eq!(minutes.len(), 3, "{n:?}");
    assert!(minutes[0] == 15 && minutes[1] == 75 && minutes[2] == 135, "{minutes:?}");
    assert!(n.iter().all(|x| x.0 == "目標" && x.1 == Some(2)), "{n:?}");
    assert!(n[0].3 >= 15 * 60_000 && n[0].3 < 15 * 60_000 + 10_001, "第一次剛過 15 分鐘：{}", n[0].3);
}

#[test]
fn 換班接手_沒等到_15_分鐘不通知_寫完了就不再通知() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.env.wait_ms.store(3 * 3_600_000, Ordering::SeqCst);
    r.env.poll_ms.store(5_000, Ordering::SeqCst);
    let told = r.env.told_path.clone();
    let os = r.env.os.clone();
    // 假時鐘到 14 分鐘就寫好
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if os.slept.load(Ordering::SeqCst) >= 14 * 60_000 {
            if let Some(p) = told.lock().unwrap().clone() {
                std::fs::create_dir_all(Path::new(&p).parent().unwrap()).unwrap();
                std::fs::write(&p, "# 交接\nx").unwrap();
            }
        }
    }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(r.env.notices.lock().unwrap().is_empty(), "14 分鐘寫完，不通知");
}

#[test]
fn 換班接手_件數讀不到時通知不帶件數_通知送不進去也只寫_log_換班照常() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    r.env.wait_ms.store(20 * 60_000, Ordering::SeqCst);
    r.env.poll_ms.store(5_000, Ordering::SeqCst);
    *r.env.notice_result.lock().unwrap() = Some(Err("後台回 500".into()));
    let told = r.env.told_path.clone();
    let os = r.env.os.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if os.slept.load(Ordering::SeqCst) >= 16 * 60_000 {
            if let Some(p) = told.lock().unwrap().clone() {
                std::fs::create_dir_all(Path::new(&p).parent().unwrap()).unwrap();
                std::fs::write(&p, "# 交接\nx").unwrap();
            }
        }
    }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "通知失敗不影響換班：{}", res.detail);
    let n = r.env.notices.lock().unwrap().clone();
    assert_eq!(n.len(), 1, "{n:?}");
    assert_eq!(n[0].1, None, "讀不到件數就不帶");
}

#[test]
fn 通知時機_十五分鐘後第一次_之後每小時() {
    use handoff_wait::notice_due;
    assert!(!notice_due(0, None) && !notice_due(15 * 60_000 - 1, None));
    assert!(notice_due(15 * 60_000, None));
    assert!(!notice_due(15 * 60_000 + 3_599_999, Some(15 * 60_000)));
    assert!(notice_due(15 * 60_000 + 3_600_000, Some(15 * 60_000)));
}

#[test]
fn 換班接手_等待中放行本人按關閉_換班結束後恢復一次一件() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let ops = r.ops.clone();
    let ids = rig_partners(&r, &[(220, "目標"), (231, "別人")]);
    let (k_target, k_other) = (ids[0].to_string(), ids[1].to_string());
    let seen = Arc::new(Mutex::new(Vec::new()));
    let s2 = seen.clone();
    let told = r.env.told_path.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        s2.lock().unwrap().push((ops.close_allowed_during_handoff("close", &k_target), ops.close_allowed_during_handoff("rename", &k_target), ops.close_allowed_during_handoff("close", &k_other)));
        if let Some(p) = told.lock().unwrap().clone() {
            std::fs::create_dir_all(Path::new(&p).parent().unwrap()).unwrap();
            std::fs::write(&p, "# 交接\nx").unwrap();
        }
    }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(!seen.lock().unwrap().is_empty(), "等待期間至少輪詢過一次");
    assert!(seen.lock().unwrap().iter().all(|x| *x == (true, false, false)), "等待中只放行這個視窗的關閉：{:?}", seen.lock().unwrap());
    assert!(!r.ops.close_allowed_during_handoff("close", &ids[0].to_string()), "換班結束後不再放行");
}

#[test]
fn 換班接手_交接檔大小還在變_不算寫完_穩定了才算() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    // 每次輪詢（sleep）都把檔案加長，直到逾時：永遠不穩定
    r.env.write_on_tell.store(false, Ordering::SeqCst);
    let told = r.env.told_path.clone();
    let growing = Arc::new(AtomicUsize::new(0));
    let g2 = growing.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if let Some(p) = told.lock().unwrap().clone() {
            let n = g2.fetch_add(1, Ordering::SeqCst) + 1;
            std::fs::create_dir_all(Path::new(&p).parent().unwrap()).unwrap();
            std::fs::write(&p, "x".repeat(n)).unwrap();
        }
    }));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "failed", "大小一直在變＝還沒寫完，不換班");
    assert!(r.terminated().is_empty(), "沒寫完不關舊視窗");
}

#[test]
fn 換班接手_沒找到前任的對話紀錄_第一句話只指向交接檔() {
    let r = rig(Opt::default());
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let prompt = r.launched().remove(0).2.pop().unwrap();
    assert!(prompt.contains("找不到前任的對話紀錄檔") && prompt.contains("交接檔"), "{prompt}");
}

#[test]
fn 換班接手_新視窗_session_沒換不算成功_仍回交接檔位置() {
    let r = rig(Opt::default());
    *r.env.appear.lock().unwrap() = Some((502, "sid-220".into()));
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "unconfirmed", "新視窗的 sessionId 和舊的一樣＝不是新對話");
    assert!(res.result.unwrap()["handoff_path"].as_str().is_some());
}

#[test]
fn 換班接手守門_交接檔路徑只在規範資料夾內_檔名只有安全字元_有夥伴_id_用夥伴_id() {
    let base = Path::new("handoff-base");
    let root = base.join(HANDOFF_SUBDIR);
    for key in ["../../evil", "a/b\\c", "..", "", "C:\\x", "名字 空白;rm", "p_0123456789abcdef0123", &"長".repeat(200)] {
        let p = handoff_path(base, key, 1_800_000_000_000).unwrap();
        assert!(p.starts_with(&root), "{key:?} -> {p:?}");
        assert!(p.components().all(|c| !matches!(c, std::path::Component::ParentDir)), "{p:?}");
        assert_eq!(p.parent().unwrap().parent().unwrap(), root, "只有一層夥伴資料夾：{p:?}");
        let dir = p.parent().unwrap().file_name().unwrap().to_string_lossy().to_string();
        assert!(dir.chars().all(|c| c.is_alphanumeric() || c == '-' || c == '_'), "{dir}");
        let file = p.file_name().unwrap().to_string_lossy().to_string();
        assert!(file.ends_with(".md") && file[..file.len() - 3].chars().all(|c| c.is_ascii_digit() || c == '-') && file.len() == "20270115-080000.md".len(), "{file}");
    }
    assert_eq!(handoff_path(base, "p_0123456789abcdef0123", 0).unwrap().parent().unwrap().file_name().unwrap(), "p_0123456789abcdef0123");
    // 有夥伴 ID 時資料夾用夥伴 ID，不是視窗名
    let r = rig(Opt::default());
    let id = rig_partner(&r, "目標");
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let told = r.env.told.lock().unwrap()[0].1.clone();
    assert!(told.contains(&id) && !told.contains("交接\\目標") && !told.contains("交接/目標"), "{told}");
}


// ================================================================================================
// 規則 6：每個操作都留紀錄
// ================================================================================================

#[test]
fn 規則6_log_與往來記錄_有誰下令_何時_做了什麼_結果() {
    let r = rig(Opt::default());
    let id = rig_partner(&r, "目標");
    // 沒帶代號、格式不對、目錄認不得：指令帶的名字「目標」就算對得上目錄裡那一位，也只記 log、不寫往來記錄
    for extra in [json!({}), json!({ "partner_id": "亂寫" }), json!({ "partner_id": nobody().to_string() })] {
        r.ops.record(&mk_op("close", extra), &failed("認不出是哪一位"));
    }
    assert_eq!(std::fs::read_dir(&r.handoff).map(|d| d.count()).unwrap_or(0), 0, "認不出是哪一位不寫往來記錄");
    assert_eq!(r.log.count("corr log skipped"), 3);
    let op = mk_op("rename", json!({ "new_name": "新名字", "partner_id": id.clone() }));
    r.ops.record(&op, &ok("新視窗已出現", None));
    r.ops.record(&mk_op("close", json!({ "partner_id": id })), &failed("守門：這個程序不允許結束"));
    let lines = r.log.recent().join("\n");
    assert!(lines.contains("partner_op op-1") && lines.contains("op=rename") && lines.contains("擁有者的手機") && lines.contains("-> ok"), "{lines}");
    assert!(lines.contains("-> failed"), "{lines}");
    let files: Vec<_> = std::fs::read_dir(&r.handoff).unwrap().flatten().collect();
    assert_eq!(files.len(), 1);
    let text = std::fs::read_to_string(files[0].path()).unwrap();
    for needle in ["視窗管理", "擁有者的手機", "2026-10-22T10:00:00Z", "改名為「新名字」", "結果：成功", "關閉視窗", "結果：失敗，守門"] {
        assert!(text.contains(needle), "缺 {needle}：{text}");
    }
}

// ================================================================================================
// 輪詢：假後端（127.0.0.1）
// ================================================================================================

#[derive(Default)]
struct Srv {
    pending_calls: usize,
    unsupported: bool,
    ops: Vec<Value>,
    results: Vec<Value>,
}

fn start_srv(st: Arc<Mutex<Srv>>) -> String {
    let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/", l.local_addr().unwrap());
    std::thread::spawn(move || {
        for c in l.incoming().flatten() {
            let mut c = c;
            let mut buf = Vec::new();
            let mut tmp = [0u8; 4096];
            let (head_end, len) = loop {
                let n = c.read(&mut tmp).unwrap_or(0);
                if n == 0 {
                    break (0, 0);
                }
                buf.extend_from_slice(&tmp[..n]);
                if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    let head = String::from_utf8_lossy(&buf[..i]).to_lowercase();
                    break (i + 4, head.lines().find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok())).unwrap_or(0));
                }
            };
            while head_end > 0 && buf.len() < head_end + len {
                let n = c.read(&mut tmp).unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&tmp[..n]);
            }
            let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
            let body: Value = serde_json::from_slice(&buf[head_end..(head_end + len).min(buf.len())]).unwrap_or(Value::Null);
            let action = head.lines().next().unwrap_or("").split("action=").nth(1).unwrap_or("").split(&['&', ' '][..]).next().unwrap_or("").to_string();
            let mut s = st.lock().unwrap();
            let (code, out) = match action.as_str() {
                "partner_op_pending" => {
                    s.pending_calls += 1;
                    if s.unsupported {
                        (404, json!({ "error": "unknown_action" }))
                    } else {
                        (200, json!({ "ops": std::mem::take(&mut s.ops) }))
                    }
                }
                "partner_op_result" => {
                    s.results.push(body);
                    (200, json!({ "ok": true }))
                }
                _ => (404, json!({})),
            };
            let text = out.to_string();
            let _ = write!(c, "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}", text.len());
        }
    });
    url
}

fn rig_with_server(o: Opt, st: Arc<Mutex<Srv>>) -> Rig {
    let mut r = rig(o);
    let url = start_srv(st);
    let relay = Arc::new(Relay::new(url, "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let protect: Arc<dyn Fn(&str, u32) -> bool + Send + Sync> = Arc::new(|name, _| name == "T-收發室");
    r.ops = PartnerOps::new(relay, r.log.clone(), r.handoff.clone(), r.env.clone(), OpsDirs { sessions: r.sessions.clone(), status: r.status.clone(), control: r.control.clone(), projects: r.projects.clone() }, protect);
    r
}

async fn wait_results(st: &Arc<Mutex<Srv>>, n: usize) -> Vec<Value> {
    for _ in 0..200 {
        {
            let s = st.lock().unwrap();
            if s.results.len() >= n {
                return s.results.clone();
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    st.lock().unwrap().results.clone()
}

#[tokio::test]
async fn 輪詢_取走待辦_執行_回報結果_並寫紀錄() {
    let st = Arc::new(Mutex::new(Srv::default()));
    let r = rig_with_server(Opt::default(), st.clone());
    let id = rig_partner(&r, "目標");
    st.lock().unwrap().ops = vec![
        json!({ "id": "a1", "name": "目標", "partner_id": id.clone(), "op": "info", "requested_by": "U1", "requested_by_label": "手機甲", "created_at": "t" }),
        json!({ "id": "a2", "name": "目標", "partner_id": id, "op": "close", "requested_by": "U1", "requested_by_label": "手機甲", "created_at": "t" }),
    ];
    r.ops.pull().await;
    let res = wait_results(&st, 2).await;
    assert_eq!(res.len(), 2, "{res:?}");
    let info = res.iter().find(|x| x["id"] == "a1").unwrap();
    assert_eq!(info["status"], "ok");
    assert_eq!(info["result"]["pid"], 220);
    let close = res.iter().find(|x| x["id"] == "a2").unwrap();
    // 兩筆同一個視窗：第二筆若撞上第一筆還在處理會被擋；兩種結果都合法，但一定有狀態與中文說明
    assert!(["ok", "failed"].contains(&close["status"].as_str().unwrap()), "{close}");
    assert!(close["detail"].as_str().unwrap().chars().count() <= DETAIL_MAX);
    assert!(r.log.recent().iter().any(|l| l.contains("partner_op a1")), "{:?}", r.log.recent());
    assert!(std::fs::read_dir(&r.handoff).unwrap().count() >= 1, "往來記錄");
    // 同一筆不重做
    st.lock().unwrap().ops = vec![json!({ "id": "a1", "name": "目標", "op": "info" })];
    r.ops.pull().await;
    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    assert_eq!(st.lock().unwrap().results.len(), 2);
}

#[tokio::test]
async fn 輪詢_後台不認得這個動作_靜默停用_只記一次() {
    let st = Arc::new(Mutex::new(Srv { unsupported: true, ..Default::default() }));
    let r = rig_with_server(Opt::default(), st.clone());
    r.ops.pull().await;
    r.ops.pull().await;
    r.ops.pull().await;
    assert_eq!(st.lock().unwrap().pending_calls, 1, "停用後不再問");
    assert_eq!(r.log.count("partner_op_pending not supported"), 1);
}

#[tokio::test]
async fn 輪詢_不認得的動作與缺名字_回失敗() {
    let st = Arc::new(Mutex::new(Srv::default()));
    st.lock().unwrap().ops = vec![json!({ "id": "b1", "name": "目標", "op": "explode" }), json!({ "id": "b2", "name": "", "op": "close" })];
    let r = rig_with_server(Opt::default(), st.clone());
    r.ops.pull().await;
    let res = wait_results(&st, 2).await;
    assert_eq!(res.len(), 2);
    assert!(res.iter().all(|x| x["status"] == "failed"));
    assert!(r.terminated().is_empty());
}

#[test]
fn 重開用的參數_改寫函式的通用版_與舊版一致() {
    let args: Vec<String> = ["claude.exe", "--model", "opus", "-n", "舊", "--resume", "s0", "--flag", "--", "舊提示"].iter().map(|s| s.to_string()).collect();
    assert_eq!(switch::rewrite_args(&args, "s1", "新", "sonnet"), switch::rewrite_args_opts(&args, Some("s1"), "新", Some("sonnet"), None));
    let h = switch::rewrite_args_opts(&args, None, "新", None, Some("接班"));
    assert_eq!(h, ["claude.exe", "-n", "新", "--flag", "--", "接班"].map(String::from).to_vec());
}

// ================================================================================================
// 喚醒（resume）：視窗已關，用同一個 sessionId 在原工作資料夾重開
// ================================================================================================

const SID: &str = "sid-offline-1";

/// 離線夥伴「離線夥伴」：沒有活著的視窗，對話紀錄在 projects/某資料夾/<sid>.jsonl，第三行才有 cwd
fn resume_rig(o: Opt) -> Rig {
    let r = rig(o);
    let dir = r.projects.join("D--Github-工作");
    std::fs::create_dir_all(&dir).unwrap();
    let lines = [json!({ "type": "summary", "summary": "x" }), json!({ "type": "queue-operation" }), json!({ "type": "user", "cwd": r.work.to_string_lossy(), "sessionId": SID })];
    std::fs::write(dir.join(format!("{SID}.jsonl")), lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n")).unwrap();
    *r.env.appear.lock().unwrap() = Some((501, SID.into()));
    r
}

/// 喚醒 `shown` 那一位：目錄裡是一位已經關掉、記著對話編號 `sid` 的夥伴（假的 pi 資料夾在＝pi 那一位），指令帶它的代號
fn resume(r: &Rig, shown: &str, sid: &str) -> OpResult {
    let engine = if r.env.pi_home.join(".pi").exists() { "pi" } else { "claude" };
    let id = rig_closed(r, engine, shown, sid);
    resume_as(r, &id, shown, sid)
}

/// 喚醒目錄裡已有的那一位（代號先拿到，測試才能事先指定讀畫面對這一位的判斷）
fn resume_as(r: &Rig, id: &PartnerId, shown: &str, sid: &str) -> OpResult {
    r.ops.execute(&mk_op("resume", json!({ "name": shown, "session_id": sid, "partner_id": id.to_string() })))
}

#[test]
fn 喚醒_成功_原資料夾用第一個_claude_profile_帶_resume_與_n_乾淨環境開_不結束任何程序() {
    let r = resume_rig(Opt::default());
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let l = r.launched();
    assert_eq!(l.len(), 1);
    let (name, cwd, argv) = &l[0];
    assert_eq!(name, "離線夥伴");
    assert_eq!(cwd.to_string_lossy().replace(r"\\?\", ""), r.work.canonicalize().unwrap().to_string_lossy().replace(r"\\?\", ""));
    assert_eq!(argv[0], r"C:\fake\claude.exe", "claude 排第一，不是 zzz");
    assert!(argv_has(argv, &["-n", "離線夥伴"]) && argv_has(argv, &["--resume", SID]), "{argv:?}");
    assert_eq!(argv.iter().filter(|a| *a == "-n").count(), 1, "設定裡已有 -n，不重複：{argv:?}");
    assert!(argv.iter().any(|a| a == "--dangerously-skip-permissions") && argv_has(argv, &["--model", "opus"]), "{argv:?}");
    assert!(!argv.iter().any(|a| a == "--continue" || a == "{name}"));
    assert!(r.terminated().is_empty() && r.os().closed.lock().unwrap().is_empty(), "不動任何程序");
    let v = res.result.unwrap();
    assert_eq!((v["pid"].as_u64(), v["session_id"].as_str()), (Some(501), Some(SID)));
    // 記錄裡看得到「喚醒視窗」
    r.ops.record(&mk_op("resume", json!({ "name": "離線夥伴" })), &ok("視窗已喚醒", None));
    assert!(r.log.recent().join("\n").contains("op=resume"));
    assert_eq!(mk_op("resume", json!({})).what(), "喚醒視窗");
}

#[test]
fn 喚醒退到系統終端_結果多選填欄位_畫面補一句_原因不放畫面_舊欄位與舊用戶端照舊_1698() {
    // 開在自帶終端：結果跟以前一模一樣（沒有新欄位、句子不變）
    let r = resume_rig(Opt::default());
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("ok", "視窗已喚醒"));
    let v = res.result.unwrap();
    assert!(v.get("term").is_none() && v.get("reason").is_none(), "沒退路就不帶新欄位：{v}");
    // 退到系統終端：保留「視窗已喚醒」，多 term／reason 兩個選填欄位，畫面只補一句、原因不在句子裡
    for why in ["設定關掉", "等不到服務"] {
        let r = resume_rig(Opt::default());
        *r.env.native.lock().unwrap() = Some(why);
        let res = resume(&r, "離線夥伴", SID);
        assert_eq!(res.status, "ok", "{}", res.detail);
        assert!(res.detail.starts_with("視窗已喚醒"), "舊的字照留：{}", res.detail);
        assert_eq!(res.detail, "視窗已喚醒（這次用系統終端開的）");
        assert!(!res.detail.contains(why), "原因只進結果欄位與 log，不放畫面：{}", res.detail);
        let v = res.result.unwrap();
        assert_eq!((v["pid"].as_u64(), v["session_id"].as_str()), (Some(501), Some(SID)), "舊欄位不動");
        assert_eq!((v["term"].as_str(), v["reason"].as_str()), (Some("native"), Some(why)));
        // 舊的用戶端只讀 pid、session_id：新欄位是多出來的鍵，讀舊鍵的人不受影響
        let old_client: (Option<u64>, Option<&str>) = (v.get("pid").and_then(Value::as_u64), v.get("session_id").and_then(Value::as_str));
        assert_eq!(old_client, (Some(501), Some(SID)));
    }
}

#[test]
fn 喚醒守門_別條路正在開同一位_不開_解除後才開得了() {
    let r = resume_rig(Opt::default());
    let id = rig_closed(&r, "claude", "離線夥伴", SID);
    // 開機接回正在開這一位（已登記）：遠端喚醒不能再開第二個，也不能呼叫開視窗
    assert!(r.env.claim_opening(SID, &id));
    let res = resume_as(&r, &id, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("正在開啟中"), "{}", res.detail);
    assert!(r.launched().is_empty(), "不能呼叫開視窗");
    // 解除登記之後同一位又開得了
    r.env.release_opening(SID, &id);
    let res = resume_as(&r, &id, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

#[test]
fn 喚醒守門_同名的另一位正在開_不擋這一位() {
    use crate::partner::record::{Observation, Presence};
    let r = resume_rig(Opt::default());
    // 目錄裡有兩位同名的「離線夥伴」（對話編號不同）：第二位剛登記要開，被喚醒的是第一位
    let closed = |sid: &str| Observation { presence: Presence::Offline { last_seen: 10 }, ..rig_seen(&r, "claude", "離線夥伴", Some(sid), None) };
    let ids = rig_directory(&r, vec![closed(SID), closed("sid-other-0002")]);
    assert!(r.env.claim_opening("sid-other-0002", &ids[1]));
    let res = resume_as(&r, &ids[0], "離線夥伴", SID);
    assert_eq!(res.status, "ok", "同名但不是同一位，不該被「正在開啟中」擋住：{}", res.detail);
    // 反過來：喚醒成功後這一位自己的登記還在，別條路再登記同一位會被擋
    assert!(!r.env.claim_opening(SID, &ids[0]), "喚醒成功後這一位的登記還在");
}

#[test]
fn 喚醒_開不起來或一直沒出現_解除登記_本人之後再喚醒不會被擋() {
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    let id = rig_closed(&r, "claude", "離線夥伴", SID);
    assert_eq!(resume_as(&r, &id, "離線夥伴", SID).status, "unconfirmed");
    assert!(r.env.claim_opening(SID, &id), "沒上線就解除了登記，這裡才登記得到");
    r.env.release_opening(SID, &id);
    *r.env.appear.lock().unwrap() = Some((501, SID.into()));
    assert_eq!(resume_as(&r, &id, "離線夥伴", SID).status, "ok");
}

#[test]
fn 喚醒_新視窗一直沒出現_回未確認() {
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "unconfirmed", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

#[test]
fn 喚醒逾時_讀到信任資料夾或略過權限畫面_回對應說明_讀不到維持原句() {
    // 讀不到畫面：原句
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("unconfirmed", WAKE_UNCONFIRMED));
    let shown = crate::partner::id::DisplayName::new("離線夥伴");
    // 信任資料夾
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    let id = rig_closed(&r, "claude", "離線夥伴", SID);
    r.env.screens.lock().unwrap().push((id.clone(), "trust"));
    let res = resume_as(&r, &id, "離線夥伴", SID);
    assert_eq!(res.status, "unconfirmed");
    assert_eq!(res.detail, crate::launch::stuck_notice::trust_message(&shown));
    // 略過權限同意
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    let id = rig_closed(&r, "claude", "離線夥伴", SID);
    r.env.screens.lock().unwrap().push((id.clone(), "bypass_warning"));
    let res = resume_as(&r, &id, "離線夥伴", SID);
    assert_eq!(res.detail, crate::launch::stuck_notice::bypass_message(&shown));
    // 別的夥伴卡住不影響這一位
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    r.env.screens.lock().unwrap().push((nobody(), "trust"));
    assert_eq!(resume(&r, "離線夥伴", SID).detail, WAKE_UNCONFIRMED);
}

#[test]
fn 喚醒逾時_同名的另一位卡在確認畫面_不會講成這一位卡住() {
    use crate::partner::record::{Observation, Presence};
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    // 目錄裡有兩位同名的「離線夥伴」（對話編號不同）：被喚醒的是第一位，卡在確認畫面的是第二位
    let closed = |sid: &str| Observation { presence: Presence::Offline { last_seen: 10 }, ..rig_seen(&r, "claude", "離線夥伴", Some(sid), None) };
    let ids = rig_directory(&r, vec![closed(SID), closed("sid-other-0002")]);
    assert_ne!(ids[0], ids[1]);
    r.env.screens.lock().unwrap().push((ids[1].clone(), "trust"));
    assert_eq!(resume_as(&r, &ids[0], "離線夥伴", SID).detail, WAKE_UNCONFIRMED, "同名的別位卡住不算這一位");
    // 反過來：卡住的就是被喚醒的這一位，才會講出卡在哪
    r.env.screens.lock().unwrap().push((ids[0].clone(), "trust"));
    let res = resume_as(&r, &ids[0], "離線夥伴", SID);
    assert_eq!(res.detail, crate::launch::stuck_notice::trust_message(&crate::partner::id::DisplayName::new("離線夥伴")));
}

#[test]
fn 改名重開逾時_讀到卡住的畫面_原句後接說明() {
    let r = rig(Opt::default());
    *r.env.appear.lock().unwrap() = None;
    let id = rig_partner(&r, "目標");
    r.env.screens.lock().unwrap().push((id.parse().unwrap(), "trust"));
    let res = r.run("rename", json!({ "new_name": "新名字", "partner_id": id }));
    assert_eq!(res.status, "unconfirmed");
    assert!(res.detail.contains("一直沒看到同名的新視窗出現"), "{}", res.detail);
    assert!(res.detail.ends_with(&crate::launch::stuck_notice::trust_message(&crate::partner::id::DisplayName::new("新名字"))), "{}", res.detail);
}

#[test]
fn 喚醒守門_工作資料夾不在本機啟動設定的允許清單_不開() {
    let r = resume_rig(Opt::default());
    let other = r.tmp.path().join("別的資料夾");
    std::fs::create_dir_all(&other).unwrap();
    *r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[&other]));
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("不在這台電腦允許的清單內"), "{}", res.detail);
    assert!(r.launched().is_empty(), "資料夾不在白名單就不開");
    // 啟動設定整個讀不到也不開
    *r.env.cfg.lock().unwrap() = Err("這台電腦還沒有可用的啟動設定".into());
    assert_eq!(resume(&r, "離線夥伴", SID).status, "failed");
    assert!(r.launched().is_empty());
    // 上層資料夾在白名單不等於子資料夾在白名單
    *r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[r.tmp.path()]));
    assert_eq!(resume(&r, "離線夥伴", SID).status, "failed", "只認完全相同的資料夾");
    assert!(r.launched().is_empty());
}

#[test]
fn 喚醒守門_已經在線_同名或同_sessionid_都不開() {
    let r = resume_rig(Opt::default());
    // 同名（活著的「目標」視窗）
    let res = resume(&r, "目標", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", "這位夥伴已經在線上"));
    // 同 sessionId（活著的視窗被別的名字用著）；對話編號要是夥伴目錄記得住的格式（8 字以上）
    let live_sid = "sid-220-live";
    write_session(&r.sessions, 220, live_sid, "目標", "idle", r.work.to_str().unwrap());
    let dir = r.projects.join("D--Github-工作");
    std::fs::write(dir.join(format!("{live_sid}.jsonl")), json!({ "cwd": r.work.to_string_lossy() }).to_string()).unwrap();
    let res = resume(&r, "離線夥伴", live_sid);
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("原本的視窗還開著（視窗名「目標」）"), "{}", res.detail);
    assert!(r.launched().is_empty());
    // 死掉的同名記錄不算在線
    write_session(&r.sessions, 900, "sid-dead", "離線夥伴", "idle", r.work.to_str().unwrap());
    assert_eq!(resume(&r, "離線夥伴", SID).status, "ok", "程序已死的殘留記錄不擋");
}

#[test]
fn 喚醒守門_sessionid_格式不合_不碰任何檔案() {
    let r = resume_rig(Opt::default());
    // 誘餌：用路徑穿越能碰到的檔案，裡面有合法的 cwd
    std::fs::write(r.projects.join("escape.jsonl"), json!({ "cwd": r.work.to_string_lossy() }).to_string()).unwrap();
    std::fs::write(r.projects.join("D--Github-工作").join("a b.jsonl"), json!({ "cwd": r.work.to_string_lossy() }).to_string()).unwrap();
    for bad in ["../escape", "..\\escape", "a b", "", "a/b", "x.y", &"a".repeat(129), "與"] {
        let res = resume(&r, "離線夥伴", bad);
        assert_eq!(res.status, "failed", "{bad:?}");
        assert!(r.launched().is_empty(), "{bad:?}");
        assert_eq!(find_transcript_cwd(&r.projects, bad), None, "{bad:?}：連找都不找");
    }
    assert!(find_transcript_cwd(&r.projects, SID).is_some(), "合格的當然找得到");
}

#[test]
fn 喚醒守門_本機開關關著_不開_動手前再驗一次() {
    let r = resume_rig(Opt { allow_first: 0, ..Opt::default() });
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", CONSENT_OFF));
    assert!(r.launched().is_empty());
    // execute 開頭的檢查通過、動手前已被關掉
    let r = resume_rig(Opt { allow_first: 1, ..Opt::default() });
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", CONSENT_OFF));
    assert!(r.launched().is_empty(), "檢查之後被關掉就不開");
}

#[test]
fn 喚醒守門_對話紀錄只比對檔名_內容寫著同一個_sessionid_的別的檔不算() {
    let r = resume_rig(Opt::default());
    let dir = r.projects.join("D--Github-工作");
    std::fs::remove_file(dir.join(format!("{SID}.jsonl"))).unwrap();
    // 檔名不是 sessionId，但內容寫著它；子資料夾裡的同名檔、projects 根目錄的同名檔也不算（只看 projects 底下一層資料夾）
    std::fs::write(dir.join("別人的對話.jsonl"), json!({ "type": "user", "sessionId": SID, "cwd": r.work.to_string_lossy() }).to_string()).unwrap();
    std::fs::create_dir_all(dir.join("sub")).unwrap();
    std::fs::write(dir.join("sub").join(format!("{SID}.jsonl")), json!({ "cwd": r.work.to_string_lossy() }).to_string()).unwrap();
    std::fs::write(r.projects.join(format!("{SID}.jsonl")), json!({ "cwd": r.work.to_string_lossy() }).to_string()).unwrap();
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", "找不到原本的對話紀錄，只能開新的夥伴"));
    assert!(r.launched().is_empty());
}

#[test]
fn 喚醒_紀錄沒有_cwd_或_cwd_已不存在_收發室名字_都不開() {
    let r = resume_rig(Opt::default());
    let f = r.projects.join("D--Github-工作").join(format!("{SID}.jsonl"));
    std::fs::write(&f, "{\"type\":\"summary\"}\nnot json\n").unwrap();
    assert_eq!(resume(&r, "離線夥伴", SID).detail, "找不到原本的對話紀錄，只能開新的夥伴");
    let gone = r.tmp.path().join("已刪除");
    std::fs::write(&f, json!({ "cwd": gone.to_string_lossy() }).to_string()).unwrap();
    *r.env.cfg.lock().unwrap() = Ok(LaunchConfig { cwd_allow: vec![canonical_launch_cwd(&gone.to_string_lossy()).unwrap()], ..launch_cfg(&[&r.work]) });
    assert!(resume(&r, "離線夥伴", SID).detail.contains("已經不存在"));
    assert_eq!(resume(&r, "T-收發室", SID).detail, PROTECTED);
    assert_eq!(resume(&r, "T-ASN", SID).detail, PROTECTED);
    assert!(r.launched().is_empty());
}

#[test]
fn 喚醒_啟動設定只有非_claude_或背景型_profile_不開() {
    let r = resume_rig(Opt::default());
    let mut cfg = launch_cfg(&[&r.work]);
    for p in cfg.profiles.values_mut() {
        p.engine = "codex".into();
    }
    *r.env.cfg.lock().unwrap() = Ok(cfg);
    assert_eq!(resume(&r, "離線夥伴", SID).status, "failed");
    assert!(r.launched().is_empty());
}

/// #2493：把標題記錄接在對話檔最後（模擬「接回前對話已被改名」）
fn add_titles(r: &Rig, titles: &[&str]) {
    let f = r.projects.join("D--Github-工作").join(format!("{SID}.jsonl"));
    let mut text = std::fs::read_to_string(&f).unwrap();
    for t in titles {
        text.push_str(&format!("\n{}", json!({ "type": "custom-title", "customTitle": t, "sessionId": SID })));
    }
    *r.env.conv_name.lock().unwrap() = titles.last().map(|t| t.to_string());
    std::fs::write(&f, text).unwrap();
}

/// 沒有任何活著的程序（sessions 目錄一開始是空的）、手機名單送來的是舊名、對話檔現名是新名：
/// 走到最後的啟動參數——不帶 -n、--remote-control 是新名、視窗名與等上線用的名字也是新名
#[test]
fn _2493_喚醒_對話已改名_冷啟動_不帶n_遙控與視窗名用現名() {
    let r = resume_rig(Opt::default());
    add_titles(&r, &["離線夥伴", "新名字"]);
    let mut cfg = launch_cfg(&[&r.work]);
    cfg.profiles.get_mut("claude").unwrap().args.extend(["--remote-control".to_string(), "{name}".to_string()]);
    *r.env.cfg.lock().unwrap() = Ok(cfg);
    let has_sid = std::fs::read_dir(&r.sessions).map(|d| d.flatten().any(|f| std::fs::read_to_string(f.path()).map(|t| t.contains(SID)).unwrap_or(false))).unwrap_or(false);
    assert!(!has_sid, "冷啟動：這段對話沒有任何活程序的記錄");
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let l = r.launched();
    let (name, _, argv) = &l[0];
    assert_eq!(name, "新名字", "視窗名＝現名：{argv:?}");
    assert!(!argv.iter().any(|a| a == "-n" || a == "--name"), "對話有名字，接回不帶 -n：{argv:?}");
    assert!(!argv.iter().any(|a| a == "離線夥伴"), "舊名不能出現在任何參數：{argv:?}");
    assert!(argv_has(argv, &["--remote-control", "新名字"]) && argv_has(argv, &["--resume", SID]), "{argv:?}");
}

#[test]
fn _2493_喚醒_對話沒有名字_照舊帶n用存檔名_讀不到對話檔也一樣() {
    // 對話檔在、但沒有標題
    let r = resume_rig(Opt::default());
    resume(&r, "離線夥伴", SID);
    let l = r.launched();
    assert!(argv_has(&l[0].2, &["-n", "離線夥伴"]), "{:?}", l[0].2);
    assert_eq!(l[0].0, "離線夥伴");
    // 讀不到對話檔：resume_argv 直接問出口，照存檔名（帶 -n）
    let cfg = launch_cfg(&[&r.work]);
    let (argv, rn) = resume_argv(&cfg, &r.tmp.path().join("沒有這個資料夾"), None, "離線夥伴", SID).unwrap();
    assert!(rn.pass_n && rn.name == "離線夥伴" && argv_has(&argv, &["-n", "離線夥伴"]), "{argv:?}");
}

/// 手機名單是舊名、對話現名是「目標」，而另一段對話的活視窗正叫「目標」：喚醒要回白話錯誤，不開第二個、不回成功
#[test]
fn _2493_喚醒_現名已被另一段對話的視窗用著_回錯誤_不開第二個() {
    let r = resume_rig(Opt::default());
    add_titles(&r, &["離線夥伴", "目標"]);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("已經有另一個視窗叫「目標」"), "{}", res.detail);
    assert!(r.launched().is_empty(), "不能開第二個同名視窗");
    assert!(res.result.is_none(), "不能回另一段對話的 pid／session_id");
    // 名字沒被佔：照常接回
    let r2 = resume_rig(Opt::default());
    add_titles(&r2, &["新名字"]);
    assert_eq!(resume(&r2, "離線夥伴", SID).status, "ok");
}

/// 等上線以對話編號為準：程序記錄回報的名字是對話自己的（不合規則的）名字、編號相同 → 喚醒成功；改回要求名字相同就會紅
#[test]
fn _2493_喚醒_等上線以對話編號為準_不要求名字相同() {
    let r = resume_rig(Opt::default());
    add_titles(&r, &["新名字"]);
    // 程序記錄回報的名字（對話自己的名字）和我們用的名字不同、編號相同
    *r.env.appear_name.lock().unwrap() = Some("含 空格".into());
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let v = res.result.unwrap();
    assert_eq!((v["pid"].as_u64(), v["session_id"].as_str()), (Some(501), Some(SID)));
    // 編號不同、名字相同（另一段對話）→ 不算
    let r = resume_rig(Opt::default());
    *r.env.appear.lock().unwrap() = Some((501, "another-session".into()));
    assert_eq!(resume(&r, "離線夥伴", SID).status, "unconfirmed");
}

/// 受保護的名字：對話現名是受保護的名字（和手機送來的名字不同）→ 喚醒回受保護的說明，不開視窗
#[test]
fn _2493_喚醒_現名是受保護的名字_不開() {
    let r = resume_rig(Opt::default());
    add_titles(&r, &["T-ASN"]);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!((res.status, res.detail.as_str()), ("failed", PROTECTED));
    assert!(r.launched().is_empty());
}

/// 存檔名也不合規則：不開，白話回報（不放名字原文）
#[test]
fn _2493_名字不合規則就不用_存檔名也不合規則_喚醒不開() {
    let r = resume_rig(Opt::default());
    let cfg = launch_cfg(&[&r.work]);
    let err = resume_argv(&cfg, &r.projects, None, "含 空格", SID).unwrap_err();
    assert!(err.contains("不合 ASN 的命名規則") && !err.contains("含 空格"), "{err}");
    // 視窗已經關了：不是「請先把視窗改名」，而是講到電腦前自己接回再改名（#2498 Q1）
    assert_eq!(err, crate::launch::resume_name::CLOSED_NAME_RULE_TEXT);
}

/// 上線要同時比對話編號：同名但編號不同的視窗不算接回成功
#[test]
fn _2493_喚醒_等上線要比對話編號_同名但別段對話不算成功() {
    let r = resume_rig(Opt::default());
    add_titles(&r, &["新名字"]);
    *r.env.appear.lock().unwrap() = Some((501, "another-session".into()));
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "unconfirmed", "{}", res.detail);
}

/// 名字不合規則就不用：現名格式不合格時，喚醒的參數裡沒有它，也沒有 -n（不去蓋對話本身的名字）
#[test]
fn _2493_名字不合規則就不用_喚醒與重組參數() {
    let r = resume_rig(Opt::default());
    add_titles(&r, &["-壞名 字"]);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let l = r.launched();
    let argv = &l[0].2;
    assert!(!argv.iter().any(|a| a.contains("壞名")), "{argv:?}");
    assert!(argv_has(argv, &["-n", "離線夥伴"]), "現名不合規則：帶 -n 存檔名，把對話名字改回來：{argv:?}");
    assert_eq!(l[0].0, "離線夥伴", "名字改用存檔名");
    assert!(res.detail.contains("接回時已改回「離線夥伴」") && !res.detail.contains("壞名"), "結果要講一句：{}", res.detail);
    // 重組參數：名字不合規則不放進 --remote-control（保留舊值）；接回不帶 -n 時它完全不出現
    let old: Vec<String> = ["claude.exe", "--remote-control", "舊名", "-n", "舊名"].iter().map(|s| s.to_string()).collect();
    let out = switch::rewrite_args_named(&old, Some("s1"), "-壞名 字", false, None, None);
    assert!(!out.iter().any(|a| a.contains("壞名")) && !out.iter().any(|a| a == "-n"), "{out:?}");
    assert!(argv_has(&out, &["--remote-control", "舊名"]), "{out:?}");
    let out = switch::rewrite_args(&old, "s1", "含 空格", "sonnet");
    assert!(argv_has(&out, &["--remote-control", "舊名"]), "{out:?}");
}

/// 名字不合規則就不用：換模型、換班時視窗現名不合規則 → 入口直接回白話錯誤，不重開、不結束任何程序；
/// 保險層：直接呼叫重組函式帶 -n 時，不合規則的名字也不出現在參數裡
#[test]
fn _2493_名字不合規則就不用_換模型與換班_視窗現名不合規則_不重開() {
    for op in ["model", "handover"] {
        let r = rig(Opt::default());
        write_session(&r.sessions, 220, "sid-220", "含 空格", "idle", r.work.to_str().unwrap());
        let extra = if op == "model" { json!({ "name": "含 空格", "model": "sonnet" }) } else { json!({ "name": "含 空格" }) };
        let res = r.run(op, extra);
        assert_eq!(res.status, "failed", "{op}：{}", res.detail);
        assert!(res.detail.contains("不合 ASN 的命名規則") && !res.detail.contains("含 空格"), "{op}：{}", res.detail);
        assert!(r.launched().is_empty() && r.terminated().is_empty(), "{op}：不重開、不結束任何程序");
    }
    let old: Vec<String> = ["claude.exe", "-n", "舊名", "--remote-control", "舊名"].iter().map(|s| s.to_string()).collect();
    for bad in ["含 空格", "-開頭", "帶;分號"] {
        let out = switch::rewrite_args(&old, "s1", bad, "sonnet");
        assert!(!out.iter().any(|a| a == bad) && !out.iter().any(|a| a == "-n"), "{bad}：{out:?}");
        assert!(argv_has(&out, &["--remote-control", "舊名"]), "{out:?}");
        let out = switch::rewrite_args_opts(&old, None, bad, None, Some("接班"));
        assert!(!out.iter().any(|a| a == bad) && !out.iter().any(|a| a == "-n"), "{bad}：{out:?}");
    }
}

/// 兄弟副本：手機改名退路、換班接手、切換模型重開時，舊命令列裡的 --remote-control 值是開窗當時的名字，要換成現在的名字
#[test]
fn _2493_重組參數時_遙控的值換成目前的名字() {
    let old: Vec<String> = ["claude.exe", "--remote-control", "舊名", "--model", "opus", "-n", "舊名", "--resume", "s0", "--flag"].iter().map(|s| s.to_string()).collect();
    let new = switch::rewrite_args(&old, "s1", "現名", "sonnet");
    assert!(argv_has(&new, &["--remote-control", "現名"]) && argv_has(&new, &["-n", "現名"]), "{new:?}");
    assert!(!new.iter().any(|a| a == "舊名"), "{new:?}");
    let handover = switch::rewrite_args_opts(&old, None, "現名", None, Some("接班"));
    assert!(argv_has(&handover, &["--remote-control", "現名"]) && !handover.iter().any(|a| a == "舊名"), "{handover:?}");
    let eq: Vec<String> = ["claude.exe", "--remote-control=舊名"].iter().map(|s| s.to_string()).collect();
    assert_eq!(switch::rewrite_args_opts(&eq, None, "現名", None, None), ["claude.exe", "-n", "現名", "--remote-control", "現名"].map(String::from).to_vec());
    // 沒有 --remote-control 的不會被多加；名字是空的不動它
    assert!(!switch::rewrite_args(&["claude.exe".to_string()], "s1", "現名", "sonnet").iter().any(|a| a == "--remote-control"));
    assert!(argv_has(&switch::rewrite_args(&old, "s1", "", "sonnet"), &["--remote-control", "舊名"]));
}

// ================================================================================================
// 信件來的 /指令（slash）
// ================================================================================================

/// 目錄裡沒有的代號
fn nobody() -> PartnerId {
    "p_00000000000000000000".parse().unwrap()
}

fn job(cmd: &str, args: &str) -> CommandJob {
    CommandJob { mail_id: "mail-1".into(), partner: nobody(), window: "目標".into(), command: cmd.into(), args: args.into(), from_node: "T".into(), from_agent: "u:3cda66252c34".into(), sender: "擁有者（本人）".into(), reply_from: "T-收發室".into() }
}

/// 給「目標」(220) 的指令：順便接上認得它的夥伴目錄
fn job_for_220(r: &Rig, cmd: &str, args: &str) -> CommandJob {
    CommandJob { partner: rig_partners(r, &[(220, "目標")]).remove(0), ..job(cmd, args) }
}

/// 第 n 次輪詢時外掛回報 control
fn reply_at(r: &Rig, n: usize, ok_: bool, detail: &str) {
    let (status, calls, detail) = (r.status.clone(), Arc::new(AtomicUsize::new(0)), detail.to_string());
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if calls.fetch_add(1, Ordering::SeqCst) == n {
            std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "mail-1", "ok": ok_, "detail": detail } }).to_string()).unwrap();
        }
    }));
}

fn with_mod(r: &Rig) {
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "busy" }));
}

#[test]
fn 指令_有外掛_控制檔欄位_等閒置後成功_內文直接放外掛的輸出_保留換行() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    let job = job_for_220(&r, "compact", "全部 重點");
    assert_eq!(r.ops.command_target(&job.partner).as_deref(), Some("sid-220"));
    let (control, seen) = (r.control.clone(), Arc::new(Mutex::new(None::<Value>)));
    let (status, calls, seen2) = (r.status.clone(), Arc::new(AtomicUsize::new(0)), seen.clone());
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if calls.fetch_add(1, Ordering::SeqCst) == 8 {
            *seen2.lock().unwrap() = serde_json::from_str(&std::fs::read_to_string(control.join("sid-220.json")).unwrap()).ok();
            std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "mail-1", "ok": true, "detail": "第一行\n第二行\r\n第三行" } }).to_string()).unwrap();
        }
    }));
    let (good, text) = r.ops.command_blocking(&job, "sid-220");
    assert!(good);
    assert_eq!(text, "第一行\n第二行\n第三行", "內文直接放 detail、保留換行");
    let c = seen.lock().unwrap().clone().expect("等待期間控制檔在");
    assert_eq!(c["id"], "mail-1");
    assert_eq!(c["op"], "command");
    assert_eq!(c["command"], "compact");
    assert_eq!(c["args"], "全部 重點");
    assert_eq!(c["at"], NOW);
    assert!(!r.control.join("sid-220.json").exists(), "結果出來就刪控制檔");
    assert!(r.launched().is_empty() && r.terminated().is_empty());
}

#[test]
fn 指令_外掛沒輸出_回已執行_輸出超過_1500_字截斷() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    reply_at(&r, 1, true, "");
    assert_eq!(r.ops.command_blocking(&job_for_220(&r, "clear", ""), "sid-220"), (true, "已執行 /clear".to_string()));
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    reply_at(&r, 1, true, &"字".repeat(1800));
    let (_, t) = r.ops.command_blocking(&job_for_220(&r, "cost", ""), "sid-220");
    assert_eq!(t.chars().count(), 1500);
}

#[test]
fn 指令_外掛回失敗_回沒執行加原因() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    reply_at(&r, 1, false, "不認得這個指令");
    assert_eq!(r.ops.command_blocking(&job_for_220(&r, "zzz", ""), "sid-220"), (false, "沒執行 /zzz：不認得這個指令".to_string()));
}

#[test]
fn 指令_等到時間視窗還在忙_回逾時說明_並收掉控制檔() {
    let r = rig(Opt { mod_wait: 30, ..Opt::default() });
    with_mod(&r);
    let (good, t) = r.ops.command_blocking(&job_for_220(&r, "compact", ""), "sid-220");
    assert!(!good);
    assert_eq!(t, "等了 0 秒 視窗還在忙，沒執行 /compact");
    assert!(!r.control.join("sid-220.json").exists(), "逾時後外掛不能再補做");
    assert_eq!(wait_text(600_000), "10 分鐘");
}

#[test]
fn 指令_外掛等待中沒了_回沒執行() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    let status = r.status.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "detail": "已結束" }).to_string()).unwrap();
    }));
    let (good, t) = r.ops.command_blocking(&job_for_220(&r, "compact", ""), "sid-220");
    assert!(!good && t.contains("沒執行 /compact") && t.contains("沒有回應"), "{t}");
}

#[test]
fn 指令_沒有外掛_過期_換成別人_收發室視窗_都不算有外掛() {
    let r = rig(Opt::default());
    let ids = rig_partners(&r, &[(220, "目標"), (240, "T-收發室")]);
    let (me, mailbox) = (&ids[0], &ids[1]);
    assert_eq!(r.ops.command_target(me), None, "沒有狀態檔");
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW - 3_600_000, "state": "idle" }));
    assert_eq!(r.ops.command_target(me).as_deref(), Some("sid-220"), "過期但視窗還活著：外掛只在狀態改變時寫檔，先試外掛");
    r.os().alive.lock().unwrap().remove(&220);
    assert_eq!(r.ops.command_target(me), None, "過期而且視窗程序已死");
    r.os().alive.lock().unwrap().insert(220);
    r.status_file("sid-220", json!({ "sessionId": "sid-999", "at": NOW, "state": "idle" }));
    assert_eq!(r.ops.command_target(me), None, "sessionId 不符");
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "detail": "已結束" }));
    assert_eq!(r.ops.command_target(me), None, "已結束");
    assert_eq!(r.ops.command_target(&nobody()), None, "目錄裡沒有這一位");
    write_session(&r.sessions, 240, "sid-240", "T-收發室", "idle", r.work.to_str().unwrap());
    r.os().alive.lock().unwrap().insert(240);
    r.os().table.lock().unwrap().push(p(240, 100, "claude.exe"));
    r.status_file("sid-240", json!({ "sessionId": "sid-240", "at": NOW, "state": "idle" }));
    assert_eq!(r.ops.command_target(mailbox), None, "收發室視窗不收");
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": NOW, "state": "idle" }));
    assert_eq!(r.ops.command_target(me).as_deref(), Some("sid-220"));
}

#[test]
fn 指令_輪到時視窗已換掉_不寫控制檔() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    with_mod(&r);
    let (good, t) = r.ops.command_blocking(&job_for_220(&r, "compact", ""), "sid-OLD");
    assert!(!good && t.contains("沒執行"), "{t}");
    assert!(!r.control.join("sid-220.json").exists() && !r.control.join("sid-OLD.json").exists());
}

// ================================================================================================
// 狀態檔過期（外掛只在狀態改變時寫檔，閒置超過 30 分鐘就老了）：控制用途不能因此退回重開
// ================================================================================================

const OLD: u64 = NOW - 3 * 3_600_000;

fn stale_status(r: &Rig, state: &str) {
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": OLD, "state": state }));
}

#[test]
fn 過期_閒置視窗的外掛還活著_照樣由外掛切換_不重開() {
    for (op, extra) in [("rename", json!({ "new_name": "新名字" })), ("model", json!({ "model": "sonnet" }))] {
        let r = rig(Opt { mod_wait: 60_000, mod_probe: PROBE_NEVER, ..Opt::default() });
        stale_status(&r, "idle");
        let (status, calls) = (r.status.clone(), Arc::new(AtomicUsize::new(0)));
        *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
            // 外掛輪詢到控制檔：執行完把結果寫進狀態檔（at 也跟著更新）
            if calls.fetch_add(1, Ordering::SeqCst) == 1 {
                std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": true, "detail": "已切換" } }).to_string()).unwrap();
            }
        }));
        let res = r.run(op, extra);
        assert_eq!(res.status, "ok", "{op}：{}", res.detail);
        assert_eq!(res.detail, "已切換");
        assert!(r.launched().is_empty() && r.terminated().is_empty(), "{op}：不可退回重開");
        assert!(!r.control.join("sid-220.json").exists());
    }
}

#[test]
fn 過期_閒置視窗_外掛完全沒動靜_短逾時就退回重開_不白等() {
    let r = rig(Opt { mod_wait: 600_000, ..Opt::default() });
    stale_status(&r, "idle");
    let t0 = std::time::Instant::now();
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert!(t0.elapsed() < std::time::Duration::from_secs(5), "探測逾時要短，不是等滿 10 分鐘：{:?}", t0.elapsed());
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1, "外掛不在才退回重開");
    assert!(!r.control.join("sid-220.json").exists(), "退回前收掉控制檔");
}

#[test]
fn 過期_外掛有動靜_狀態檔更新_就解除探測_繼續等到忙完() {
    // 探測逾時是真實時間（#994 同一類）：原本設 40ms，全套高並行時「第一次輪詢」到「外掛回應」之間只要被排程延遲
    // 超過 40ms，就在外掛接手前被當成不在、退回重開（#2311）。這裡要驗的是「外掛有動靜後，探測不再生效」，
    // 所以探測時間給 1 秒（外掛第二輪就回應，要被延遲 1 秒才會誤判），而「忙完回報」改成事件驅動：
    // 一定等到真實時間超過探測時間之後才寫，確保真的跨過探測期限（探測沒解除就會在那之前被判 Lost）。
    const PROBE: u64 = 1_000;
    let r = rig(Opt { mod_wait: 60_000, mod_probe: PROBE, ..Opt::default() });
    stale_status(&r, "idle");
    let (status, calls) = (r.status.clone(), Arc::new(AtomicUsize::new(0)));
    let t0 = std::time::Instant::now();
    let finished = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let finished2 = finished.clone();
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        std::thread::sleep(std::time::Duration::from_millis(2));
        let n = calls.fetch_add(1, Ordering::SeqCst);
        if n == 1 {
            // 外掛接手：開始執行，狀態變忙（at 變了）
            std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "busy" }).to_string()).unwrap();
        } else if n > 1 && t0.elapsed() >= std::time::Duration::from_millis(PROBE + 300) && !finished2.swap(true, Ordering::SeqCst) {
            // 超過探測時間之後才忙完回報
            std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "op-1", "ok": true, "detail": "好了" } }).to_string()).unwrap();
        }
    }));
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert!(finished.load(Ordering::SeqCst), "要等到跨過探測時間才忙完");
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.detail, "好了");
    assert!(r.launched().is_empty() && r.terminated().is_empty());
}

#[test]
fn 過期_最後狀態是忙碌_外掛可能在排隊_不探測_等滿後回失敗_不重開() {
    let r = rig(Opt { mod_wait: 300, ..Opt::default() });
    stale_status(&r, "busy");
    let res = r.run("model", json!({ "model": "sonnet" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("還在忙"), "{}", res.detail);
    assert!(r.launched().is_empty() && r.terminated().is_empty(), "重開會打斷對話");
}

#[test]
fn 過期_視窗程序已死或標了結束_不寫控制檔_直接退回() {
    let r = rig(Opt { mod_wait: 60_000, ..Opt::default() });
    stale_status(&r, "idle");
    r.status_file("sid-220", json!({ "sessionId": "sid-220", "at": OLD, "detail": "已結束" }));
    let res = r.run("rename", json!({ "new_name": "新名字" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

#[test]
fn 過期_指令_外掛還活著就送_沒動靜短逾時回沒有回應() {
    let r = rig(Opt { mod_wait: 60_000, mod_probe: PROBE_NEVER, ..Opt::default() });
    stale_status(&r, "idle");
    let (status, calls) = (r.status.clone(), Arc::new(AtomicUsize::new(0)));
    *r.os().on_sleep.lock().unwrap() = Some(Box::new(move || {
        if calls.fetch_add(1, Ordering::SeqCst) == 1 {
            std::fs::write(status.join("sid-220.json"), json!({ "sessionId": "sid-220", "at": NOW, "state": "idle", "control": { "id": "mail-1", "ok": true, "detail": "ok了" } }).to_string()).unwrap();
        }
    }));
    assert_eq!(r.ops.command_blocking(&job_for_220(&r, "compact", ""), "sid-220"), (true, "ok了".to_string()));
    let r = rig(Opt { mod_wait: 600_000, ..Opt::default() });
    stale_status(&r, "idle");
    let job = job_for_220(&r, "compact", "");
    let t0 = std::time::Instant::now();
    let (good, t) = r.ops.command_blocking(&job, "sid-220");
    assert!(!good && t.contains("沒有回應"), "{t}");
    assert!(t0.elapsed() < std::time::Duration::from_secs(5));
    assert!(!r.control.join("sid-220.json").exists());
}

// ================================================================================================
// ACP 工作者（收發室自己跑的 Gemini、agy 等）：只支援詳情、重開、換班接手
// ================================================================================================

struct FakeAcp {
    names: Vec<String>,
    calls: Mutex<Vec<String>>,
    fail_with: Mutex<Option<String>>,
}

/// 假工作者清單裡叫 `shown` 的那一位的固定編號鍵（rig 接的目錄也照這個給）
fn worker_id_of(shown: &str) -> String {
    format!("wid-{shown}")
}

impl FakeAcp {
    /// 這一把鍵是清單裡的哪一位（記呼叫用顯示名，斷言好讀）
    fn shown(&self, key: &WorkerKey) -> String {
        self.names.iter().find(|n| WorkerKey::new(&worker_id_of(n)).as_ref() == Some(key)).cloned().unwrap_or_default()
    }
}

impl AcpAdmin for FakeAcp {
    fn has_worker(&self, key: &WorkerKey) -> bool {
        !self.shown(key).is_empty()
    }
    fn name_in_use(&self, shown: &str) -> bool {
        self.names.iter().any(|n| n == shown)
    }
    fn key_of(&self, shown: &str) -> Option<WorkerKey> {
        self.name_in_use(shown).then(|| worker_id_of(shown)).and_then(|w| WorkerKey::new(&w))
    }
    fn info(&self, key: &WorkerKey) -> Option<Value> {
        self.has_worker(key).then(|| json!({ "pid": 4321, "engine": "gemini", "model": null, "cwd": "D:/w", "status": "idle", "permissions": { "read": "allow", "write": "deny", "execute": "deny", "network": "allow" }, "process_running": true, "has_session": true, "load_session": true }))
    }
    fn restart(&self, key: &WorkerKey) -> Result<Value, String> {
        self.calls.lock().unwrap().push(format!("restart {}", self.shown(key)));
        match self.fail_with.lock().unwrap().clone() {
            Some(e) => Err(e),
            None => Ok(json!({ "kind": "acp", "pid": 4321, "kept_session": true })),
        }
    }
    fn stop(&self, key: &WorkerKey) -> Result<Value, String> {
        self.calls.lock().unwrap().push(format!("stop {}", self.shown(key)));
        match self.fail_with.lock().unwrap().clone() {
            Some(e) => Err(e),
            None => Ok(json!({ "kind": "acp", "pid": 4321, "stopped": true })),
        }
    }
    fn remove(&self, key: &WorkerKey) -> Result<Value, String> {
        let shown = self.shown(key);
        self.calls.lock().unwrap().push(format!("remove {shown}"));
        if shown == "Gemini" {
            return Err("這位寫在這台電腦的 agents.json，不能從這裡移除；請在電腦上改設定檔".into());
        }
        Ok(json!({ "kind": "acp", "pid": 4321, "removed": true }))
    }
    fn set_model(&self, key: &WorkerKey, model: &str) -> Result<Value, String> {
        self.calls.lock().unwrap().push(format!("model {} {model}", self.shown(key)));
        if model == "grok-9" {
            return Err("「grok-9」不在這個工作者可選的模型裡。可選：grok-4.7".into());
        }
        Ok(json!({ "kind": "acp", "pid": 4321, "model": model, "restarted": model.starts_with("gemini"), "saved": true }))
    }
    fn rename(&self, key: &WorkerKey, new_name: &str) -> Result<Value, String> {
        let shown = self.shown(key);
        self.calls.lock().unwrap().push(format!("rename {shown} {new_name}"));
        match self.fail_with.lock().unwrap().clone() {
            Some(e) => Err(e),
            None => Ok(json!({ "kind": "acp", "pid": 4321, "old_name": shown, "new_name": new_name })),
        }
    }
    fn handover(&self, key: &WorkerKey, note: &str) -> Result<Value, String> {
        self.calls.lock().unwrap().push(format!("handover {} [{note}]", self.shown(key)));
        Ok(json!({ "kind": "acp", "pid": 4321, "handoff_done": false }))
    }
    fn adopt(&self, session_id: &str, cwd: &str) -> Result<Value, String> {
        self.calls.lock().unwrap().push(format!("adopt {session_id} {cwd}"));
        match self.fail_with.lock().unwrap().clone() {
            Some(e) => Err(e),
            None => Ok(json!({ "kind": "adopt", "name": "grok-接手-專案", "already": false })),
        }
    }
}

const GROK_SID: &str = "01a16c6d-6842-71c0-a78d-911586798d88";

/// 假的 ~/.grok：使用中對話登記（pid 7001 對 GROK_SID）與 sessions 底下的對話資料夾；假程序表加上 grok.exe(7001)
fn grok_rig(r: &Rig, active: Value, with_dir: bool) {
    let home = r.tmp.path().join("grokhome");
    std::fs::create_dir_all(home.join("sessions").join("D%3A%5C專案")).unwrap();
    if with_dir {
        std::fs::create_dir_all(home.join("sessions").join("D%3A%5C專案").join(GROK_SID)).unwrap();
    }
    std::fs::write(home.join("active_sessions.json"), active.to_string()).unwrap();
    r.ops.set_grok_home(home);
    r.os().table.lock().unwrap().push(p(7001, 100, "grok.exe"));
    r.os().alive.lock().unwrap().insert(7001);
}
fn grok_active() -> Value {
    json!([{ "session_id": GROK_SID, "pid": 7001, "cwd": "D:\\專案", "opened_at": "2026-10-24T05:41:12.4Z" }])
}
fn adopt_run(r: &Rig, name: &str) -> OpResult {
    r.run("handover", json!({ "name": name }))
}

fn with_acp(r: &Rig, names: &[&str]) -> Arc<FakeAcp> {
    let a = Arc::new(FakeAcp { names: names.iter().map(|s| s.to_string()).collect(), calls: Mutex::new(vec![]), fail_with: Mutex::new(None) });
    r.ops.set_acp(a.clone());
    a
}

#[test]
fn 接手_用_pid_查到唯一的對話_交給工作者入口_絕不碰那個_grok_程序() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(), true);
    let a = with_acp(&r, &["Grok"]);
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(*a.calls.lock().unwrap(), vec![format!("adopt {GROK_SID} D:\\專案")]);
    assert!(res.detail.contains("專屬工作者「grok-接手-專案」") && res.detail.contains("先關掉終端機那個 grok") && res.detail.contains("互相覆蓋"), "{}", res.detail);
    assert_eq!(res.result.unwrap(), json!({ "kind": "adopt", "name": "grok-接手-專案", "already": false }));
    assert!(r.terminated().is_empty() && r.os().closed.lock().unwrap().is_empty() && r.launched().is_empty(), "不結束、不關閉、不開任何視窗");
    assert!(!res.detail.contains(GROK_SID), "結果不顯示對話編號");
}

#[test]
fn 接手_做不到就不接手_回中文原因_工作者入口完全沒被呼叫() {
    let none = |r: &Rig, a: &Arc<FakeAcp>, name: &str, want: &str| {
        let res = adopt_run(r, name);
        assert_eq!(res.status, "failed", "{name}");
        assert!(res.detail.contains(want), "{name}：{}", res.detail);
        assert!(a.calls.lock().unwrap().is_empty() && r.terminated().is_empty(), "{name}");
    };
    // 沒有登記這個 pid
    let r = rig(Opt::default());
    grok_rig(&r, json!([{ "session_id": GROK_SID, "pid": 1, "cwd": "D:\\x", "opened_at": "" }]), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "找不到這個 grok 正在用的對話");
    // 同一個 pid 對到兩段不同對話
    let r = rig(Opt::default());
    grok_rig(&r, json!([{ "session_id": GROK_SID, "pid": 7001, "cwd": "D:\\x", "opened_at": "" }, { "session_id": "01a16c71-c809-7650-898d-fde24188667f", "pid": 7001, "cwd": "D:\\x", "opened_at": "" }]), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "同時對得上 2 段");
    // 對話資料夾不在
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(), false);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "找不到這段對話的紀錄資料夾");
    // 那個 pid 不是 grok（名單過期、pid 被重用）
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #231（前景）", "已經不在執行");
    // 沒有 grok 的資料夾設定、沒有 ACP 引擎
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(), true);
    *r.ops.grok_home.lock().unwrap() = None;
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", "找不到 grok 的資料夾位置");
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(), true);
    assert!(adopt_run(&r, "grok #7001（前景）").detail.contains("沒有載入內建通道功能"));
    // 遠端開關關著
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    grok_rig(&r, grok_active(), true);
    let a = with_acp(&r, &["Grok"]);
    none(&r, &a, "grok #7001（前景）", CONSENT_OFF);
}

#[test]
fn 接手_工作者載入失敗的原因原樣回報_一般名字的換班接手不受影響() {
    let r = rig(Opt::default());
    grok_rig(&r, grok_active(), true);
    let a = with_acp(&r, &["Grok"]);
    *a.fail_with.lock().unwrap() = Some("專屬工作者沒能載入那段對話，已撤掉：載入那段對話失敗：session not found".into());
    let res = adopt_run(&r, "grok #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("沒能載入那段對話"));
    // 名字不是 grok 程序條目：維持原本（找不到視窗）
    let res = adopt_run(&r, "pi #7001（前景）");
    assert_eq!(res.status, "failed");
    assert!(!res.detail.contains("grok"), "{}", res.detail);
    assert_eq!(a.calls.lock().unwrap().len(), 1);
}

fn acp_run(r: &Rig, op: &str, extra: Value) -> OpResult {
    let mut v = json!({ "name": "Gemini" });
    for (k, x) in extra.as_object().cloned().unwrap_or_default() {
        v[k] = x;
    }
    r.run(op, v)
}

#[test]
fn acp_詳情_重開_換班接手_交給工作者管理入口_不碰任何程序() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let v = acp_run(&r, "info", json!({})).result.unwrap();
    assert_eq!((v["pid"].as_u64(), v["engine"].as_str()), (Some(4321), Some("gemini")));
    let res = acp_run(&r, "restart", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap()["kept_session"], true);
    let res = acp_run(&r, "handover", json!({ "note": "別動資料庫" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap()["handoff_done"], false);
    assert_eq!(*a.calls.lock().unwrap(), vec!["restart Gemini".to_string(), "handover Gemini [別動資料庫]".to_string()]);
    assert!(r.terminated().is_empty() && r.launched().is_empty() && r.os().closed.lock().unwrap().is_empty(), "不用名稱找程序、不結束任何程序、不開視窗");
    assert!(r.env.progress.lock().unwrap().iter().any(|s| s == "stage:opening"), "換班接手有回報階段");
}

#[test]
fn acp_切換模型_交給工作者比對清單_結果寫明有沒有重開_被拒照實回() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let res = acp_run(&r, "model", json!({ "model": "gemini-3.8-flash-high" }));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已切換模型：工作者帶同一段對話重開了，對話保留"));
    let res = acp_run(&r, "model", json!({ "model": "grok-4.6" }));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已切換模型：沒有重開，對話保留"));
    let res = acp_run(&r, "model", json!({ "model": "grok-9" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("不在這個工作者可選的模型裡"), "{}", res.detail);
    assert_eq!(a.calls.lock().unwrap().len(), 3);
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "不用名稱找程序、不開視窗");
}

#[test]
fn acp_移除_交給工作者_被拒照實回_遠端開關關著不做_不是內建通道的回不支援() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini", "小葛"]);
    let res = acp_run(&r, "remove", json!({}));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("agents.json"), "{}", res.detail);
    let res = r.run("remove", json!({ "name": "小葛" }));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已移除：結束了工作者的程序，從名冊刪掉；工作資料夾的檔案留著"));
    assert_eq!(*a.calls.lock().unwrap(), vec!["remove Gemini".to_string(), "remove 小葛".to_string()]);
    let res = r.run("remove", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", UNSUPPORTED), "不是內建通道的工作者不能移除");
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    // 遠端開關：動手前再驗一次（同 close）
    let r2 = rig(Opt { allow_first: 1, ..Opt::default() });
    let a2 = with_acp(&r2, &["小葛"]);
    assert_eq!(r2.run("remove", json!({ "name": "小葛" })).detail, CONSENT_OFF);
    assert!(a2.calls.lock().unwrap().is_empty(), "開關關了就不叫工作者");
}

#[test]
fn acp_喚醒_這類夥伴不支援() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let res = acp_run(&r, "resume", json!({ "session_id": "sid-zzzzzzzz" }));
    assert_eq!((res.status, res.detail.as_str()), ("failed", UNSUPPORTED));
    assert!(a.calls.lock().unwrap().is_empty());
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn acp_改名_交給工作者管理入口_回報階段_不碰任何程序_被拒照實回() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let res = acp_run(&r, "rename", json!({ "new_name": " 小新 " }));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已改名，對話保留"));
    assert_eq!(res.result.unwrap()["new_name"], json!("小新"));
    assert_eq!(*a.calls.lock().unwrap(), vec!["rename Gemini 小新".to_string()], "名字去掉前後空白再交給工作者");
    let st = r.env.progress.lock().unwrap().clone();
    assert!(st.iter().any(|s| s == "stage:closing") && st.iter().any(|s| s == "stage:opening"), "{st:?}");
    assert!(r.terminated().is_empty() && r.launched().is_empty() && r.os().closed.lock().unwrap().is_empty(), "不用名稱找程序、不結束、不開視窗");
    *a.fail_with.lock().unwrap() = Some("設定檔裡的名字，請改設定檔".into());
    let res = acp_run(&r, "rename", json!({ "new_name": "小新" }));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "設定檔裡的名字，請改設定檔"));
}

#[test]
fn acp_改名_名字不合格_和現在一樣_只差大小寫_都不叫工作者() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    for (new, want) in [("-壞", "英數"), ("", "英數"), (&"長".repeat(61), "英數"), ("Gemini", "一樣"), ("gemini", "一樣"), ("GEMINI", "一樣")] {
        let res = acp_run(&r, "rename", json!({ "new_name": new }));
        assert!(res.status == "failed" && res.detail.contains(want), "{new}：{}", res.detail);
    }
    assert!(a.calls.lock().unwrap().is_empty());
}

#[test]
fn acp_改名_入口自己回的說明都在_20_字內() {
    let r = rig(Opt::default());
    let _a = with_acp(&r, &["Gemini"]);
    write_session(&r.sessions, 5001, "sid-5001", "Alpha", "idle", "D:/g/x");
    r.os().alive.lock().unwrap().insert(5001);
    for new in ["-壞", "gemini", "alpha", "小新"] {
        let d = acp_run(&r, "rename", json!({ "new_name": new })).detail;
        assert!(!d.is_empty() && d.chars().count() <= 20, "{new}：{d}");
    }
}

#[test]
fn acp_改名_撞到_claude_視窗_pi_收發室_asn_自己的名字_不分大小寫_都擋() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    write_session(&r.sessions, 5001, "sid-5001", "Alpha", "idle", "D:/g/x");
    r.os().alive.lock().unwrap().insert(5001);
    put_pi_window_ext(&r, "Beta", 4001, "idle");
    for new in ["Alpha", "alpha", "ALPHA", "beta", "T-收發室", "T-ASN", "別的收發室"] {
        let res = acp_run(&r, "rename", json!({ "new_name": new }));
        assert_eq!(res.status, "failed", "{new}");
        assert!(res.detail.contains("同名"), "{new}：{}", res.detail);
    }
    assert!(a.calls.lock().unwrap().is_empty(), "撞名就不叫工作者");
    // 已經結束的 Claude 視窗不算撞名
    write_session(&r.sessions, 5002, "sid-5002", "Gamma", "idle", "D:/g/x");
    assert_eq!(acp_run(&r, "rename", json!({ "new_name": "gamma" })).status, "ok");
}

#[test]
fn acp_改名_遠端開關_送出前與動手前各驗一次() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let a = with_acp(&r, &["Gemini"]);
    assert_eq!(acp_run(&r, "rename", json!({ "new_name": "小新" })).detail, CONSENT_OFF);
    let r2 = rig(Opt { allow_first: 1, ..Opt::default() });
    let a2 = with_acp(&r2, &["Gemini"]);
    assert_eq!(acp_run(&r2, "rename", json!({ "new_name": "小新" })).detail, CONSENT_OFF, "第一次驗過、動手前關掉了");
    assert!(a.calls.lock().unwrap().is_empty() && a2.calls.lock().unwrap().is_empty());
}

#[test]
fn acp_關閉_交給工作者管理入口停止_不碰任何其他程序_本機沒開放就不做() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let res = acp_run(&r, "close", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap()["stopped"], true);
    assert_eq!(*a.calls.lock().unwrap(), vec!["stop Gemini".to_string()]);
    assert!(r.terminated().is_empty() && r.launched().is_empty() && r.os().closed.lock().unwrap().is_empty(), "不用名稱找程序、不結束任何程序");
    *a.fail_with.lock().unwrap() = Some("工作者正在處理信件，等它做完再試".into());
    let res = acp_run(&r, "close", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "工作者正在處理信件，等它做完再試"));
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let a = with_acp(&r, &["Gemini"]);
    assert_eq!(acp_run(&r, "close", json!({})).detail, CONSENT_OFF);
    assert!(a.calls.lock().unwrap().is_empty());
}

#[test]
fn acp_重開與換班接手要本機開放遠端管理_詳情不用_動手前再驗一次() {
    let r = rig(Opt { allow_first: 0, ..Opt::default() });
    let a = with_acp(&r, &["Gemini"]);
    assert_eq!(acp_run(&r, "info", json!({})).status, "ok");
    for op in ["restart", "handover"] {
        let res = acp_run(&r, op, json!({}));
        assert_eq!((res.status, res.detail.as_str()), ("failed", CONSENT_OFF), "{op}");
    }
    assert!(a.calls.lock().unwrap().is_empty());
    // 第一次驗過、動手前第二次關掉了
    let r = rig(Opt { allow_first: 1, ..Opt::default() });
    let a = with_acp(&r, &["Gemini"]);
    assert_eq!(acp_run(&r, "restart", json!({})).detail, CONSENT_OFF);
    assert!(a.calls.lock().unwrap().is_empty());
}

#[test]
fn acp_名字對不上收發室管理的工作者_restart_不支援_也不會動_claude_視窗() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    // 目標是 Claude 視窗：restart 不支援，程序沒被碰
    let res = r.run("restart", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", UNSUPPORTED));
    // 沒有這個名字的工作者：照 Claude 的流程找不到視窗
    let res = acp_run(&r, "handover", json!({ "name": "幽靈" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("找不到"), "{}", res.detail);
    assert!(a.calls.lock().unwrap().is_empty() && r.terminated().is_empty());
}

#[test]
fn acp_同名的_claude_視窗還活著_不猜_收發室名字受保護() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["目標", "T-收發室"]);
    let res = r.run("restart", json!({}));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("同名"), "{}", res.detail);
    let res = acp_run(&r, "restart", json!({ "name": "T-收發室" }));
    assert_eq!(res.detail, PROTECTED);
    assert!(a.calls.lock().unwrap().is_empty() && r.terminated().is_empty(), "兩種情況都沒動手");
}

#[test]
fn acp_工作者忙碌等原因由管理入口回報_原樣當失敗() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    *a.fail_with.lock().unwrap() = Some("工作者正在處理信件，等它做完再試".into());
    let res = acp_run(&r, "restart", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("failed", "工作者正在處理信件，等它做完再試"));
}

#[test]
fn 沒接_acp_管理入口_restart_一律不支援() {
    let r = rig(Opt::default());
    let id = rig_engine(&r, "acp", "Gemini", None, None).to_string();
    let res = acp_run(&r, "restart", json!({ "partner_id": id }));
    assert_eq!((res.status, res.detail.as_str()), ("failed", UNSUPPORTED));
}

#[test]
fn 保護名單_ASN視窗名改名後跟著換() {
    let d = tempfile::tempdir().unwrap();
    let w = tempfile::tempdir().unwrap();
    let relay = Arc::new(Relay::new("http://127.0.0.1:1/".into(), "fake-test-key".into(), "T".into(), "T-ASN".into()));
    let r = relay.clone();
    let protect = move |name: &str| is_protected(name, 0, "T-收發室", &r.window_name(), 0);
    assert!(protect("T-ASN") && protect("T-收發室") && !protect("小希"));
    crate::names::rename(&relay, d.path(), w.path(), "小希", NOW).unwrap();
    assert!(protect("小希"), "改名後新的 ASN 視窗名要受保護");
    assert!(!protect("T-ASN"), "舊名不再是 ASN 視窗");
    assert!(is_protected("x", 77, "m", "a", 77) && !is_protected("x", 0, "m", "a", 0));
}

// ================================================================================================
// 關閉／換班接手後不留殘影
// ================================================================================================

/// 把 220 的 session 檔改成真實的毫秒時間戳 startedAt，並設定「程序建立時間」
fn stamp_220(r: &Rig, started_at: u64, created: Option<u64>) {
    let j = json!({ "pid": 220, "sessionId": "sid-220", "name": "目標", "status": "idle", "cwd": r.work.to_str().unwrap(), "kind": "interactive", "startedAt": started_at });
    std::fs::write(r.sessions.join("220.json"), j.to_string()).unwrap();
    match created {
        Some(c) => r.os().started.lock().unwrap().insert(220, c),
        None => r.os().started.lock().unwrap().remove(&220),
    };
}

#[test]
fn 關閉後_剛結束的視窗留下的_sessions_檔要清掉_別人的檔不碰() {
    let r = rig(Opt::default());
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(r.terminated().contains(&220));
    assert!(!r.sessions.join("220.json").exists(), "強制結束的 claude 來不及自己刪 session 檔，日後 pid 被重用就會變成幽靈視窗");
    assert!(r.sessions.join("231.json").exists(), "別人的檔不碰");
}

#[test]
fn 關閉後_session_檔的_sessionid_對不上就不刪() {
    let r = rig(Opt::default());
    // 在動手前被別的 claude 蓋成另一個 sessionId、同名：guard 會因為 target 變了而擋下，不會走到清檔；這裡直接驗清檔函式的條件
    let t = switch::Target { pid: 220, session_id: "sid-other".into(), name: "目標".into(), cwd: String::new(), status: None, args: vec![] };
    r.os().alive.lock().unwrap().remove(&220);
    r.ops.forget_session(&t);
    assert!(r.sessions.join("220.json").exists(), "sessionId 不同＝不是剛結束的那個視窗，不刪");
    let t = switch::Target { session_id: "sid-220".into(), ..t };
    r.os().alive.lock().unwrap().insert(220);
    r.ops.forget_session(&t);
    assert!(r.sessions.join("220.json").exists(), "程序還活著就不刪");
}

#[test]
fn 換班接手後_前任的_sessions_檔也清掉_新視窗的檔還在() {
    let r = rig(Opt::default());
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(!r.sessions.join("220.json").exists(), "前任的 session 檔不留，名單上不會同時有新舊兩個「目標」");
    assert!(r.sessions.join("501.json").exists(), "新視窗的檔在");
}

#[test]
fn 規則3_pid_被別的程序重用_不算活視窗_不動手() {
    let r = rig(Opt::default());
    // 現在 pid 220 對到的程序是別的程式（不是 claude）：判活不再看 startedAt，改看程序是不是 claude
    stamp_220(&r, NOW - 3_600_000, Some(NOW));
    r.os().table.lock().unwrap().iter_mut().filter(|x| x.pid == 220).for_each(|x| x.name = "notepad.exe".into());
    r.os().cmd.lock().unwrap().insert(220, "notepad.exe".into());
    let res = r.run("close", json!({}));
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("找不到"), "{}", res.detail);
    assert!(r.terminated().is_empty(), "絕不能對被重用的 pid 動手");
}

#[test]
fn 規則3_程序比_session_更早建立或查不到時間_照常當活視窗_不誤砍() {
    for created in [Some(NOW - 7_200_000), Some(NOW - 3_600_000 + 30_000), None] {
        let r = rig(Opt::default());
        stamp_220(&r, NOW - 3_600_000, created);
        let res = r.run("close", json!({}));
        assert_eq!(res.status, "ok", "{created:?}: {}", res.detail);
        assert!(r.terminated().contains(&220));
    }
}

/// 手開、從舊對話接回的視窗：sessions 記錄的 startedAt 比程序建立時間早 10 分鐘，程序是 claude、命令列沒帶 --resume。
/// 舊規則（建立時間比 startedAt 晚超過 60 秒就當 pid 被重用）會把它判成不在線
fn hand_resumed_220(r: &Rig) {
    stamp_220(r, NOW - 600_000, Some(NOW));
}

/// 同一個 pid 現在是別的程式（pid 重用）
fn reuse_220(r: &Rig) {
    r.os().table.lock().unwrap().iter_mut().filter(|x| x.pid == 220).for_each(|x| x.name = "chrome.exe".into());
    r.os().cmd.lock().unwrap().insert(220, "chrome.exe".into());
}

#[test]
fn 手開接回的視窗_交接找得到目標_不是_claude_的同號程序找不到() {
    let r = rig(Opt::default());
    hand_resumed_220(&r);
    let op = r.with_partner(mk_op("handover", json!({})));
    let t = r.ops.find_target(&op).expect("手開接回的視窗要找得到（舊程式回找不到）");
    assert_eq!((t.pid, t.session_id.as_str()), (220, "sid-220"));
    reuse_220(&r);
    let e = r.ops.find_target(&op).unwrap_err();
    assert_eq!(e, NO_PARTNER_WINDOW);
}

#[test]
fn 手開接回的視窗_指令目標找得到_同號程序不是_claude_就不算() {
    let r = rig(Opt::default());
    hand_resumed_220(&r);
    with_mod(&r);
    let me = rig_partners(&r, &[(220, "目標")]).remove(0);
    assert_eq!(r.ops.command_target(&me).as_deref(), Some("sid-220"));
    reuse_220(&r);
    assert_eq!(r.ops.command_target(&me), None);
}

#[test]
fn 手開接回的視窗_同名檢查說已經在線上_同號程序不是_claude_就不擋() {
    let r = resume_rig(Opt::default());
    hand_resumed_220(&r);
    // 舊程式：判成不在線，喚醒同名夥伴照樣開窗
    let res = resume(&r, "目標", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(res.detail, "這位夥伴已經在線上");
    assert!(r.launched().is_empty());
    reuse_220(&r);
    let res = resume(&r, "目標", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
}

#[test]
fn 手開接回的視窗_同名視窗清單照常列出_仍依開啟時間排序() {
    let r = rig(Opt::default());
    hand_resumed_220(&r);
    let cwd = r.work.to_string_lossy().to_string();
    write_session(&r.sessions, 240, "sid-220", "目標", "idle", &cwd);
    r.os().alive.lock().unwrap().insert(240);
    r.os().table.lock().unwrap().push(p(240, 100, "claude.exe"));
    r.os().cmd.lock().unwrap().insert(240, "claude.exe --resume sid-220".into());
    // 220 的 startedAt（NOW-10 分鐘）比 240 的（1240）晚：排序仍照 startedAt，不因為換判活而改變
    let w = r.ops.dup_windows(&rig_partners(&r, &[(220, "目標"), (240, "目標")]));
    assert_eq!(w.iter().map(|w| w.pid).collect::<Vec<_>>(), vec![240, 220], "{w:?}");
}

// ================================================================================================
// pi 視窗：切換模型（走擴充的控制檔管道）
// ================================================================================================

#[test]
fn pi_改名_新擴充_成功_同名拒絕_名字不合規則_忙時排隊_遠端開關() {
    let r = rig(Opt::default());
    put_pi_window_ext(&r, "小丙", 4001, "idle");
    *r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "name": "小丁", "at": NOW }));
    let res = r.run("rename", json!({ "name": "小丙", "new_name": "小丁" }));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "已改名"), "{}", res.detail);
    assert_eq!(res.result.unwrap()["new_name"], json!("小丁"));
    for (new, why) in [("-x", "英數"), ("小丙", "一樣"), ("", "英數")] {
        let res = r.run("rename", json!({ "name": "小丙", "new_name": new }));
        assert!(res.status == "failed" && res.detail.contains(why), "{new}: {}", res.detail);
    }
    // 這台電腦已經有同名的 Claude 視窗
    write_session(&r.sessions, 5001, "sid-5001", "小甲", "idle", "D:/g/x");
    r.os().alive.lock().unwrap().insert(5001);
    let res = r.run("rename", json!({ "name": "小丙", "new_name": "小甲" }));
    assert!(res.detail.contains("同名"), "{}", res.detail);
    // pi 忙：排隊
    let b = rig(Opt::default());
    put_pi_window_ext(&b, "小丙", 4001, "busy");
    let res = b.run("rename", json!({ "name": "小丙", "new_name": "小丁" }));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "pi 正在忙，已排隊：做完這一輪就會改名"));
    // 遠端開關關著
    let off = rig(Opt { allow_first: 0, ..Opt::default() });
    put_pi_window_ext(&off, "小丙", 4001, "idle");
    assert_eq!(off.run("rename", json!({ "name": "小丙", "new_name": "小丁" })).detail, CONSENT_OFF);
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "改名不關、不開任何程序");
}

/// #2471 二審：正式環境的接線（FakeEnv 換掉了它，行為測試看不到）：SystemOpsEnv::relabel_terminal 要呼叫終端服務的 relabel_partner
#[test]
fn 守門_正式環境的改名同步接到終端服務() {
    let src = crate::settings::src_scan::module_source("bridge/partner_ops.rs").replace("\r\n", "\n");
    let impl_start = src.find("impl OpsEnv for SystemOpsEnv {").expect("有 SystemOpsEnv 的實作");
    let from = &src[impl_start..];
    let f = &from[from.find("    fn relabel_terminal(&self, old: &str, new: &str) {").expect("SystemOpsEnv 有覆寫 relabel_terminal")..];
    let body = &f[..f.find("\n    }\n").unwrap()];
    assert!(body.contains("crate::launch::term::relabel_partner(old, new)"), "SystemOpsEnv::relabel_terminal 要呼叫 crate::launch::term::relabel_partner：{body}");
}

#[test]
fn _2471_pi_改名成功_要同步終端對照表_失敗不同步() {
    let r = rig(Opt::default());
    put_pi_window_ext(&r, "小丙", 4001, "idle");
    *r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "name": "小丁", "at": NOW }));
    assert_eq!(r.run("rename", json!({ "name": "小丙", "new_name": "小丁" })).status, "ok");
    assert_eq!(*r.env.relabeled.lock().unwrap(), vec![("小丙".to_string(), "小丁".to_string())], "pi 改名成功要同步終端對照表");
    // 失敗（名字不合規則、遠端開關關著）：不同步
    let f = rig(Opt::default());
    put_pi_window_ext(&f, "小丙", 4001, "idle");
    assert_eq!(f.run("rename", json!({ "name": "小丙", "new_name": "-x" })).status, "failed");
    let off = rig(Opt { allow_first: 0, ..Opt::default() });
    put_pi_window_ext(&off, "小丙", 4001, "idle");
    assert_eq!(off.run("rename", json!({ "name": "小丙", "new_name": "小丁" })).status, "failed");
    assert!(f.env.relabeled.lock().unwrap().is_empty() && off.env.relabeled.lock().unwrap().is_empty(), "改名失敗不能動終端對照表");
}

fn put_pi_window_ext(r: &Rig, name: &str, pid: u32, state: &str) {
    let d = r.env.pi_home.join(".asn").join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    let v = json!({ "v": 1, "engine": "pi", "ext": 2, "sessionId": "psid", "name": name, "pid": pid, "cwd": "D:/g/x", "state": state, "at": NOW });
    std::fs::write(d.join("psid.json"), v.to_string()).unwrap();
    r.os().alive.lock().unwrap().insert(pid);
}

fn put_pi_window(r: &Rig, name: &str, pid: u32) {
    let d = r.env.pi_home.join(".asn").join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    let v = json!({ "v": 1, "engine": "pi", "sessionId": "psid", "name": name, "pid": pid, "cwd": "D:/g/x", "state": "idle", "at": NOW });
    std::fs::write(d.join("psid.json"), v.to_string()).unwrap();
    r.os().alive.lock().unwrap().insert(pid);
}

#[test]
fn pi_模型代號_後台格式還原() {
    assert_eq!(pi_model_spec("anthropic[claude-sonnet-5]"), "anthropic/claude-sonnet-5");
    assert_eq!(pi_model_spec("claude-sonnet-5"), "claude-sonnet-5");
    assert_eq!(pi_model_spec("xai/grok-4"), "xai/grok-4");
    assert_eq!(pi_model_spec("a[b[c]]"), "a[b[c]]");
}

#[test]
fn pi_切換模型_成功_請求內容對_回中文結果() {
    let r = rig(Opt::default());
    put_pi_window(&r, "小丙", 4001);
    *r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "model": "claude-sonnet-5", "provider": "anthropic", "at": NOW }));
    let res = r.run("model", json!({ "name": "小丙", "model": "anthropic[claude-sonnet-5]" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap()["provider"], "anthropic");
    let dir = r.env.pi_home.join(".asn").join("pi-control").join("psid");
    let reqs: Vec<_> = std::fs::read_dir(&dir).unwrap().flatten().filter(|e| !e.file_name().to_string_lossy().ends_with(".result.json")).collect();
    let req: Value = serde_json::from_str(&std::fs::read_to_string(reqs[0].path()).unwrap()).unwrap();
    assert_eq!((req["op"].as_str(), req["provider"].as_str(), req["model"].as_str()), (Some("set_model"), Some("anthropic"), Some("claude-sonnet-5")));
    assert!(r.terminated().is_empty() && r.launched().is_empty(), "不碰任何程序、不開視窗");
}

#[test]
fn pi_切換模型_錯誤翻成中文_忙碌逾時_不能用的動作_遠端開關() {
    let r = rig(Opt::default());
    put_pi_window(&r, "小丙", 4001);
    for (reply, want) in [
        (json!({ "ok": false, "error": "not_found" }), "找不到這個模型"),
        (json!({ "ok": false, "error": "no_api_key" }), "沒有設定金鑰"),
        (json!({ "ok": false, "error": "ambiguous", "providers": ["a", "b"] }), "a、b"),
    ] {
        *r.env.pi_reply.lock().unwrap() = Some(reply);
        let res = r.run("model", json!({ "name": "小丙", "model": "m" }));
        assert_eq!(res.status, "failed");
        assert!(res.detail.contains(want), "{}", res.detail);
    }
    // 閒著卻沒回（擴充太舊、沒載入控制功能）：失敗，而且把請求刪掉，免得之後悄悄生效（0.2 A3）
    *r.env.pi_reply.lock().unwrap() = None;
    let res = r.run("model", json!({ "name": "小丙", "model": "m" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("擴充太舊"), "{}", res.detail);
    let ctl = r.env.pi_home.join(".asn").join("pi-control").join("psid");
    let orphans: Vec<String> = std::fs::read_dir(&ctl).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string())
        .filter(|n| n.ends_with(".json") && !n.ends_with(".result.json") && !ctl.join(n.replace(".json", ".result.json")).exists()).collect();
    assert!(orphans.is_empty(), "沒回的請求要刪掉：{orphans:?}");
    for op in ["handover", "resume", "restart", "info"] {
        let res = r.run(op, json!({ "name": "小丙", "new_name": "新名" }));
        assert_eq!(res.status, "failed", "{op}");
        assert!(res.detail.contains("只能切換模型、改名和關閉"), "{op}: {}", res.detail);
    }
    // 改名：舊擴充（登記檔沒有 ext）直接請更新
    let res = r.run("rename", json!({ "name": "小丙", "new_name": "新名" }));
    assert!(res.detail.contains("擴充太舊，不能改名"), "{}", res.detail);
    assert!(r.terminated().is_empty() && r.launched().is_empty());
    let off = rig(Opt { allow_first: 0, ..Opt::default() });
    put_pi_window(&off, "小丙", 4001);
    *off.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "model": "m", "provider": "p" }));
    assert_eq!(off.run("model", json!({ "name": "小丙", "model": "m" })).detail, CONSENT_OFF);
}

#[test]
fn pi_同名的_claude_視窗存在時_照代號分得開() {
    let r = rig(Opt::default());
    put_pi_window(&r, "目標", 4001);   // Claude 視窗也叫「目標」
    *r.env.pi_reply.lock().unwrap() = Some(json!({ "ok": true, "model": "m", "provider": "p", "at": NOW }));
    let ctl = r.env.pi_home.join(".asn").join("pi-control");
    // Claude 那一位的代號：走 Claude 那條路，pi 收不到任何請求
    let claude = rig_partner(&r, "目標");
    let res = r.ops.execute(&mk_op("info", json!({ "partner_id": claude })));
    assert_eq!(res.result.expect("有詳情")["pid"], 220, "{}", res.detail);
    assert!(!ctl.exists());
    // pi 那一位的代號：切換模型送給 pi
    let pi = rig_engine(&r, "pi", "目標", None, Some(4001)).to_string();
    let res = r.ops.execute(&mk_op("model", json!({ "partner_id": pi, "model": "m" })));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.result.unwrap()["engine"], "pi");
    assert!(ctl.join("psid").is_dir() && r.terminated().is_empty() && r.launched().is_empty());
}

#[test]
fn _2479_內建通道照目錄記的固定編號鍵找工作者_顯示名對得上不算() {
    use crate::partner::record::Observation;
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini"]);
    let with_key = |shown: &str, key: Option<String>| {
        let seen = Observation { worker_id: key, ..rig_seen(&r, "acp", shown, None, None) };
        rig_directory(&r, vec![seen]).remove(0).to_string()
    };
    let restart = |id: String| r.ops.execute(&mk_op("restart", json!({ "name": "Gemini", "partner_id": id })));
    // 目錄那一位記著的鍵不在工作者清單、或沒有鍵：顯示名和清單裡某一位一樣也不碰
    for key in [Some(worker_id_of("別把")), None] {
        let res = restart(with_key("Gemini", key));
        assert_eq!((res.status, res.detail.as_str()), ("failed", NO_WORKER));
    }
    assert!(a.calls.lock().unwrap().is_empty());
    // 目錄記的顯示名過時，鍵對得上照樣找得到
    let res = restart(with_key("舊顯示名", Some(worker_id_of("Gemini"))));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(*a.calls.lock().unwrap(), vec!["restart Gemini".to_string()]);
}

#[test]
fn _2479_pi_與內建通道照代號認人_手機帶的名字不算數() {
    let r = rig(Opt::default());
    let a = with_acp(&r, &["Gemini", "別的工作者"]);
    // 內建通道：照目錄那一位記的固定編號鍵交給工作者
    let id = rig_engine(&r, "acp", "Gemini", None, None).to_string();
    assert_eq!(r.ops.execute(&mk_op("restart", json!({ "name": "別的工作者", "partner_id": id }))).status, "ok");
    assert_eq!(*a.calls.lock().unwrap(), vec!["restart Gemini".to_string()]);
    // 沒帶代號：同名的工作者與 pi 視窗都不碰
    put_pi_window(&r, "小丙", 4001);
    for (op, shown) in [("restart", "Gemini"), ("close", "小丙")] {
        let res = r.ops.execute(&mk_op(op, json!({ "name": shown })));
        assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_ID), "{op}");
    }
    // 目錄裡那一位 pi 沒有登記著的視窗：不拿手機帶的名字找別扇
    let gone = rig_engine(&r, "pi", "小丁", None, Some(4900)).to_string();
    let res = r.ops.execute(&mk_op("close", json!({ "name": "小丙", "partner_id": gone })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", PI_WINDOW_GONE));
    // 其他引擎沒有管理項目
    let codex = rig_engine(&r, "codex", "小丙", None, None).to_string();
    let res = r.ops.execute(&mk_op("close", json!({ "name": "小丙", "partner_id": codex })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", UNSUPPORTED));
    assert!(r.terminated().is_empty() && a.calls.lock().unwrap().len() == 1);
}

#[test]
fn _2479_喚醒用目錄記的現名與對話編號_不用手機帶的() {
    let r = resume_rig(Opt::default());
    let id = rig_closed(&r, "claude", "離線夥伴", SID).to_string();
    let res = r.ops.execute(&mk_op("resume", json!({ "name": "舊名", "session_id": "sid-phone-0001", "partner_id": id })));
    assert_eq!(res.status, "ok", "{}", res.detail);
    let (shown, _, argv) = r.launched().remove(0);
    assert_eq!(shown, "離線夥伴");
    assert!(argv_has(&argv, &["--resume", SID]), "{argv:?}");
}

#[test]
fn _2479_指令帶_claude_夥伴代號_同名的_pi_視窗與內建通道工作者搶不走() {
    let r = rig(Opt::default());
    // 目錄認得的 Claude 那一位（999）沒有開著的視窗；叫同一個名字的 pi 視窗與內建通道工作者開著
    let id = rig_partners(&r, &[(999, "小丙")]).remove(0).to_string();
    put_pi_window(&r, "小丙", 4001);
    let a = with_acp(&r, &["小丙"]);
    for op in CLAUDE_PATH_OPS {
        let res = r.ops.execute(&mk_op(op, json!({ "name": "小丙", "partner_id": id, "model": "sonnet", "new_name": "新名" })));
        assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_WINDOW), "{op}");
    }
    for op in ["restart", "remove"] {
        let res = r.ops.execute(&mk_op(op, json!({ "name": "小丙", "partner_id": id })));
        assert_eq!((res.status, res.detail.as_str()), ("failed", UNSUPPORTED), "{op}");
    }
    assert!(a.calls.lock().unwrap().is_empty() && r.terminated().is_empty() && r.launched().is_empty());
    assert!(!r.env.pi_home.join(".asn").join("pi-control").exists(), "沒有送任何請求給 pi");
    // 沒帶代號：不照名字交給同名的內建通道工作者
    let res = r.ops.execute(&mk_op("info", json!({ "name": "小丙" })));
    assert_eq!((res.status, res.detail.as_str()), ("failed", NO_PARTNER_ID));
}

// ================================================================================================
// pi 視窗：關閉（0.2 A2）——守門同 Claude 視窗：只結束登記的 pi 與子孫，不碰 ASN、不碰同輩、名單過期不動
// ================================================================================================

/// 在程序表放一個 pi：parent→pi(4001, node.exe)→子程序(4002)；asn_host＝父殼是 ASN 開視窗用的承載殼
/// 使用者自己開的 pi（沒有 ASN 擴充、沒登記）：pi 程序 4001（node 跑 pi 的腳本），在 r.work 底下的「專案」資料夾；對話檔放在假的 ~/.pi/agent/sessions
fn put_user_pi(r: &Rig, sessions: &[(&str, u64)]) -> u32 {
    put_pi_proc(r, false);
    let cwd = r.work.join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let cwd_s = canonical_launch_cwd(&cwd.to_string_lossy()).unwrap().to_string_lossy().to_string();
    let os = r.os();
    os.cmd.lock().unwrap().insert(4001, "\"C:\\Program Files\\nodejs\\node.exe\" \"C:\\npm\\node_modules\\@mariozechner\\pi-coding-agent\\dist\\cli.js\"".into());
    os.cwds.lock().unwrap().insert(4001, cwd_s.clone());
    let dir = r.env.pi_home.join(".pi").join("agent").join("sessions").join("--proj--");
    std::fs::create_dir_all(&dir).unwrap();
    for (id, mtime) in sessions {
        let f = dir.join(format!("2026-10-28T00-00-00-000Z_{id}.jsonl"));
        std::fs::write(&f, format!("{}\n{{\"type\":\"message\"}}\n", json!({ "type": "session", "id": id, "cwd": cwd_s }))).unwrap();
        let t = std::time::UNIX_EPOCH + std::time::Duration::from_millis(*mtime);
        std::fs::File::options().write(true).open(&f).unwrap().set_modified(t).unwrap();
    }
    4001
}

fn pi_adopt_cfg(r: &Rig) -> LaunchConfig {
    use crate::launch::profiles::Profile;
    let mut c = launch_cfg(&[&r.work.join("專案")]);
    c.profiles.insert("pi".into(), Profile { label: "pi".into(), command: "pi".into(), args: vec![], engine: "pi".into(), mode: LaunchMode::Window, disabled: false, disabled_reason: String::new() });
    c
}

const SID_A: &str = "aaaaaaaa-1111-2222-3333-444444444444";

#[test]
fn pi_接手_先關舊的_確認結束_才帶session開新的_登記上名單才算成功() {
    let r = rig(Opt::default());
    let pid = put_user_pi(&r, &[(SID_A, NOW)]);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    let res = r.run("handover", json!({ "name": format!("pi · MiniMax #{pid}（前景）"), "new_name": "Pi妹妹" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(res.detail.contains("原本的 pi 已關閉（終端機留著）"), "{}", res.detail);
    assert_eq!(r.terminated(), vec![4002, 4001], "舊的 pi 與子孫先結束，終端機留著");
    let launched = r.env.pi_launched.lock().unwrap().clone();
    assert_eq!(launched.len(), 1);
    assert_eq!(launched[0].0, "Pi妹妹");
    assert!(launched[0].2.ends_with(&format!("{SID_A}.jsonl")), "帶 --session 接回同一段對話：{}", launched[0].2);
    let v = res.result.unwrap();
    assert_eq!((v["kind"].as_str(), v["session_id"].as_str()), (Some("pi_adopt"), Some(SID_A)));
}

#[test]
fn pi_接手_對話不唯一或還沒講話就拒絕_什麼都不關() {
    let r = rig(Opt::default());
    let pid = put_user_pi(&r, &[(SID_A, NOW), ("bbbbbbbb-1111-2222-3333-444444444444", NOW)]);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    let res = r.run("handover", json!({ "name": format!("pi #{pid}（前景）") }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("不只一段對話"), "{}", res.detail);
    assert!(r.terminated().is_empty() && r.env.pi_launched.lock().unwrap().is_empty(), "不唯一：不關也不開");
    let r2 = rig(Opt::default());
    let pid2 = put_user_pi(&r2, &[("cccccccc-1111-2222-3333-444444444444", NOW - 600_000)]);
    *r2.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r2));
    let res = r2.run("handover", json!({ "name": format!("pi #{pid2}（前景）") }));
    assert!(res.detail.contains("先在 pi 裡講一句話"), "還沒講話（對話檔早於啟動）：{}", res.detail);
    assert!(r2.terminated().is_empty());
}

#[test]
fn pi_接手_舊程序沒結束就不開新的() {
    let r = rig(Opt::default());
    let pid = put_user_pi(&r, &[(SID_A, NOW)]);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    r.os().immortal.lock().unwrap().insert(4001);
    let res = r.run("handover", json!({ "name": format!("pi #{pid}（前景）") }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("沒有開新的") || res.detail.contains("沒能關掉"), "{}", res.detail);
    assert!(r.env.pi_launched.lock().unwrap().is_empty(), "舊的還活著：不開新的");
}

#[test]
fn pi_接手_新的沒開起來或沒登記上_照實回報並附手動接回的指令() {
    for launch_fails in [true, false] {
        let r = rig(Opt::default());
        let pid = put_user_pi(&r, &[(SID_A, NOW)]);
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        if launch_fails {
            r.env.pi_launch_fail.store(true, Ordering::SeqCst);
        } else {
            r.env.pi_launch_registers.store(false, Ordering::SeqCst);
        }
        let res = r.run("handover", json!({ "name": format!("pi #{pid}（前景）") }));
        assert_eq!(res.status, "failed");
        assert!(res.detail.contains("原本的 pi 已關閉") && res.detail.contains("pi --session") && res.detail.contains(&format!("{SID_A}.jsonl")), "{}", res.detail);
    }
}

#[test]
fn pi_接手_名字不合規則_資料夾不在白名單_遠端開關關著_都不關() {
    let r = rig(Opt::default());
    let pid = put_user_pi(&r, &[(SID_A, NOW)]);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    assert!(r.run("handover", json!({ "name": format!("pi #{pid}（前景）"), "new_name": "-壞" })).detail.contains("新名字"));
    let mut c = pi_adopt_cfg(&r);
    c.cwd_allow = vec![canonical_launch_cwd(&r.handoff.to_string_lossy()).unwrap()];
    *r.env.cfg.lock().unwrap() = Ok(c);
    assert_eq!(r.run("handover", json!({ "name": format!("pi #{pid}（前景）") })).status, "failed", "資料夾不在白名單");
    assert!(r.terminated().is_empty());
    let off = rig(Opt { allow_first: 0, ..Opt::default() });
    assert_eq!(off.run("handover", json!({ "name": "pi #4001（前景）" })).detail, CONSENT_OFF);
}

fn put_pi_proc(r: &Rig, asn_host: bool) -> u32 {
    let os = r.os();
    let parent = if asn_host { 4100 } else { 4200 };
    let mut t = os.table.lock().unwrap();
    t.push(p(parent, 100, "powershell.exe"));
    t.push(p(4001, parent, "node.exe"));
    t.push(p(4002, 4001, "node.exe"));
    t.push(p(4003, parent, "notepad.exe")); // 同一個殼底下的別的程式：同輩，不准碰
    drop(t);
    os.cmd.lock().unwrap().insert(parent, if asn_host { asn_host_cmdline() } else { "powershell.exe".into() });
    os.alive.lock().unwrap().extend([parent, 4001, 4002, 4003]);
    // 啟動時間：殼最早、pi 其次、子程序再晚，都早於登記檔的心跳（NOW）
    os.started.lock().unwrap().extend([(parent, NOW - 120_000), (4001, NOW - 60_000), (4002, NOW - 30_000), (4003, NOW - 50_000)]);
    parent
}

#[test]
fn pi_關閉_使用者自己開的_只結束_pi_與子孫_留下終端機與同輩() {
    let r = rig(Opt::default());
    put_pi_window(&r, "小丙", 4001);
    let shell = put_pi_proc(&r, false);
    let res = r.run("close", json!({ "name": "小丙" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(res.detail.contains("終端機分頁會留下"), "{}", res.detail);
    assert_eq!(res.result.unwrap()["kept_terminal"], true);
    let killed = r.terminated();
    assert_eq!(killed, vec![4002, 4001], "子先孫後，只有 pi 與子孫");
    assert!(!killed.contains(&shell) && !killed.contains(&4003) && !killed.contains(&300), "終端機、同輩、ASN 都不碰");
    assert!(r.os().closed.lock().unwrap().is_empty(), "使用者自己開的不送關閉訊息（會把整個終端機關掉）");
}

#[test]
fn pi_關閉_asn_開的_連承載殼一起收() {
    let r = rig(Opt::default());
    put_pi_window(&r, "小丙", 4001);
    let host = put_pi_proc(&r, true);
    let res = r.run("close", json!({ "name": "小丙" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(res.detail, "已關閉視窗");
    let killed = r.terminated();
    assert!(killed.contains(&4001) && killed.contains(&4002) && killed.contains(&host), "{killed:?}");
    assert!(!killed.contains(&4003) && !killed.contains(&300));
}

#[test]
fn pi_關閉_登記的_pid_跑的不是_pi_就不動_遠端開關關著也不動() {
    let r = rig(Opt::default());
    put_pi_window(&r, "小丙", 4001);
    r.os().table.lock().unwrap().push(p(4001, 100, "notepad.exe")); // pid 被別的程式重用
    let res = r.run("close", json!({ "name": "小丙" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("不在執行了"), "{}", res.detail);
    assert!(r.terminated().is_empty());
    let res = r.run("close", json!({ "name": "沒這個" }));
    assert_eq!(res.status, "failed");
    let off = rig(Opt { allow_first: 0, ..Opt::default() });
    put_pi_window(&off, "小丙", 4001);
    put_pi_proc(&off, false);
    assert_eq!(off.run("close", json!({ "name": "小丙" })).detail, CONSENT_OFF);
    assert!(off.terminated().is_empty());
}

#[test]
fn pi_關閉_程序啟動時間晚於最後心跳_或查不到_就不結束() {
    // asn真 審 #433：pi 在心跳後當掉、pid 被別的 node 拿去用時，只看程序名分不出來
    let r = rig(Opt::default());
    put_pi_window(&r, "小丙", 4001);
    put_pi_proc(&r, false);
    r.os().started.lock().unwrap().insert(4001, NOW + 5_000);   // 比心跳晚啟動：不是登記的那個 pi
    let res = r.run("close", json!({ "name": "小丙" }));
    assert_eq!(res.status, "failed");
    assert!(res.detail.contains("對不上"), "{}", res.detail);
    assert!(r.terminated().is_empty(), "一個都不結束");
    r.os().started.lock().unwrap().remove(&4001);   // 查不到啟動時間：寧可關不掉
    let res = r.run("close", json!({ "name": "小丙" }));
    assert_eq!(res.status, "failed");
    assert!(r.terminated().is_empty());
    r.os().started.lock().unwrap().insert(4001, NOW);   // 剛好等於心跳：算數
    assert_eq!(r.run("close", json!({ "name": "小丙" })).status, "ok");
}

#[test]
fn pi_切換模型_pi_正在忙_馬上回已排隊_請求留著等它做完() {
    // 0.2 A3：以前等到逾時回「沒有回應」（畫面說失敗），請求卻留著、之後悄悄生效
    let r = rig(Opt::default());
    put_pi_window(&r, "小丙", 4001);
    let d = r.env.pi_home.join(".asn").join("pi-windows");
    let v = json!({ "v": 1, "engine": "pi", "sessionId": "psid", "name": "小丙", "pid": 4001, "cwd": "D:/g/x", "state": "busy", "at": NOW });
    std::fs::write(d.join("psid.json"), v.to_string()).unwrap();
    *r.env.pi_reply.lock().unwrap() = None;
    let res = r.run("model", json!({ "name": "小丙", "model": "anthropic[claude-sonnet-5]" }));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert!(res.detail.contains("已排隊"), "{}", res.detail);
    let out = res.result.unwrap();
    assert_eq!((out["queued"].as_bool(), out["model"].as_str(), out["provider"].as_str()), (Some(true), Some("claude-sonnet-5"), Some("anthropic")));
    let ctl = r.env.pi_home.join(".asn").join("pi-control").join("psid");
    let reqs: Vec<_> = std::fs::read_dir(&ctl).unwrap().flatten().filter(|e| !e.file_name().to_string_lossy().ends_with(".result.json")).collect();
    assert_eq!(reqs.len(), 1, "請求留著，pi 閒下來擴充就會處理");
    assert!(r.terminated().is_empty() && r.launched().is_empty());
}

// ================================================================================================
// pi 喚醒（#468）：關掉的 pi 用同一段對話（--session）在原資料夾重開；檢查照開新夥伴
// ================================================================================================

/// 只放對話檔（pi 已經關了，程序表裡沒有它）；header_id 給別的值＝檔名與檔頭對不上
fn put_pi_file(r: &Rig, file_id: &str, header_id: &str) -> PathBuf {
    let cwd = r.work.join("專案");
    std::fs::create_dir_all(&cwd).unwrap();
    let cwd_s = canonical_launch_cwd(&cwd.to_string_lossy()).unwrap().to_string_lossy().to_string();
    let dir = r.env.pi_home.join(".pi").join("agent").join("sessions").join("--proj--");
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join(format!("2026-10-28T00-00-00-000Z_{file_id}.jsonl"));
    std::fs::write(&f, format!("{}\n{{\"type\":\"message\"}}\n", json!({ "type": "session", "id": header_id, "cwd": cwd_s }))).unwrap();
    f
}

#[test]
fn pi_喚醒_用同一段對話與原本的名字在原資料夾開_登記上名單才算成功_不結束任何程序() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    let res = resume(&r, "Pi妹妹", SID_A);
    assert_eq!(res.status, "ok", "{}", res.detail);
    let launched = r.env.pi_launched.lock().unwrap().clone();
    assert_eq!(launched.len(), 1);
    assert_eq!(launched[0].0, "Pi妹妹", "原本的名字");
    assert!(launched[0].1.contains("專案"), "對話檔記的資料夾：{}", launched[0].1);
    assert!(launched[0].2.ends_with(&format!("{SID_A}.jsonl")), "帶 --session 接回同一段對話：{}", launched[0].2);
    assert!(r.launched().is_empty(), "不走 Claude 的開法");
    assert!(r.terminated().is_empty(), "不動任何程序");
    let v = res.result.unwrap();
    assert_eq!((v["kind"].as_str(), v["session_id"].as_str()), (Some("pi_resume"), Some(SID_A)));
}

#[test]
fn pi_喚醒_開不起來回失敗_沒登記上回未確認_都附手動接回的指令() {
    for launch_fails in [true, false] {
        let r = rig(Opt::default());
        put_pi_file(&r, SID_A, SID_A);
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        if launch_fails {
            r.env.pi_launch_fail.store(true, Ordering::SeqCst);
        } else {
            r.env.pi_launch_registers.store(false, Ordering::SeqCst);
        }
        let res = resume(&r, "Pi妹妹", SID_A);
        assert_eq!(res.status, if launch_fails { "failed" } else { "unconfirmed" }, "{}", res.detail);
        assert!(res.detail.contains("pi --session") && res.detail.contains(&format!("{SID_A}.jsonl")), "{}", res.detail);
    }
}

#[test]
fn pi_喚醒_會登記正在開_同一位已在開時第二次回正在開啟中_不開第二個() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    let id = rig_closed(&r, "pi", "Pi妹妹", SID_A);
    // 先登記（等於另一條路剛開了這一位）：pi 喚醒不能再開
    assert!(r.env.claim_opening(SID_A, &id));
    let res = resume_as(&r, &id, "Pi妹妹", SID_A);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains(crate::launch::opening::BUSY), "{}", res.detail);
    assert!(r.env.pi_launched.lock().unwrap().is_empty(), "不能呼叫開 pi");
    // 解除後開得了，而且開完登記還在：第二次喚醒被擋
    r.env.release_opening(SID_A, &id);
    assert_eq!(resume_as(&r, &id, "Pi妹妹", SID_A).status, "ok");
    assert!(!r.env.claim_opening(SID_A, &id), "pi 喚醒有登記");
}

#[test]
fn pi_喚醒_開不起來或沒上線_解除登記_之後能再喚醒() {
    for launch_fails in [true, false] {
        let r = rig(Opt::default());
        put_pi_file(&r, SID_A, SID_A);
        *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
        if launch_fails {
            r.env.pi_launch_fail.store(true, Ordering::SeqCst);
        } else {
            r.env.pi_launch_registers.store(false, Ordering::SeqCst);
        }
        let id = rig_closed(&r, "pi", "Pi妹妹", SID_A);
        assert_ne!(resume_as(&r, &id, "Pi妹妹", SID_A).status, "ok");
        assert!(r.env.claim_opening(SID_A, &id), "失敗就解除了登記，這裡才登記得到");
        r.env.release_opening(SID_A, &id);
        r.env.pi_launch_fail.store(false, Ordering::SeqCst);
        r.env.pi_launch_registers.store(true, Ordering::SeqCst);
        assert_eq!(resume_as(&r, &id, "Pi妹妹", SID_A).status, "ok", "之後再喚醒不被擋");
    }
}

#[test]
fn pi_喚醒_與_claude_共用登記_同名正在開_也被擋() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A);
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    // Claude 那條路用別的對話編號、同一位（同一個夥伴代號）登記：「這是誰」相同就擋
    let id = rig_closed(&r, "pi", "Pi妹妹", SID_A);
    assert!(r.env.claim_opening("claude-sid-other", &id));
    let res = resume_as(&r, &id, "Pi妹妹", SID_A);
    assert!(res.status == "failed" && res.detail.contains(crate::launch::opening::BUSY), "{}", res.detail);
    assert!(r.env.pi_launched.lock().unwrap().is_empty());
}

#[test]
fn pi_喚醒守門_資料夾不在白名單_沒有_pi_設定_遠端開關關著_同名在線_都不開() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A);
    let mut c = pi_adopt_cfg(&r);
    c.cwd_allow = vec![canonical_launch_cwd(&r.handoff.to_string_lossy()).unwrap_or_else(|_| { std::fs::create_dir_all(&r.handoff).unwrap(); canonical_launch_cwd(&r.handoff.to_string_lossy()).unwrap() })];
    *r.env.cfg.lock().unwrap() = Ok(c);
    let res = resume(&r, "Pi妹妹", SID_A);
    assert!(res.status == "failed" && res.detail.contains("允許清單"), "{}", res.detail);
    *r.env.cfg.lock().unwrap() = Ok(launch_cfg(&[&r.work.join("專案")]));
    assert!(resume(&r, "Pi妹妹", SID_A).detail.contains("沒有 pi"), "啟動設定沒有 pi");
    assert!(r.env.pi_launched.lock().unwrap().is_empty());

    let off = rig(Opt { allow_first: 0, ..Opt::default() });
    put_pi_file(&off, SID_A, SID_A);
    *off.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&off));
    assert_eq!(resume(&off, "Pi妹妹", SID_A).detail, CONSENT_OFF);
    assert_eq!(off.env.asked.load(Ordering::SeqCst), 1, "開關關著：execute 一開頭就擋下，沒走到讀對話檔那一步（asn真 審 #474）");
    assert!(off.env.pi_launched.lock().unwrap().is_empty());

    // 同名的 pi 已經登記在名單上（活著）
    let on = rig(Opt::default());
    put_pi_file(&on, SID_A, SID_A);
    *on.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&on));
    let d = on.env.pi_home.join(".asn").join("pi-windows");
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("othersid.json"), json!({ "v": 1, "engine": "pi", "ext": 2, "sessionId": "othersid", "name": "Pi妹妹", "pid": 4900, "cwd": "x", "state": "idle", "at": NOW }).to_string()).unwrap();
    on.os().alive.lock().unwrap().insert(4900);
    assert_eq!(resume(&on, "Pi妹妹", SID_A).status, "failed", "在線的 pi 不喚醒（後台也先擋 already_online）");
    assert!(on.env.pi_launched.lock().unwrap().is_empty());
}

#[test]
fn pi_喚醒_對話檔檔名與檔頭對不上_或同一個編號有兩個檔_當作找不到() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, "bbbbbbbb-1111-2222-3333-444444444444");
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    assert!(resume(&r, "Pi妹妹", SID_A).detail.contains("找不到原本的對話紀錄"));
    let r2 = rig(Opt::default());
    put_pi_file(&r2, SID_A, SID_A);
    let other = r2.env.pi_home.join(".pi").join("agent").join("sessions").join("--other--");
    std::fs::create_dir_all(&other).unwrap();
    std::fs::copy(put_pi_file(&r2, SID_A, SID_A), other.join(format!("2026-10-27T00-00-00-000Z_{SID_A}.jsonl"))).unwrap();
    *r2.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r2));
    assert!(resume(&r2, "Pi妹妹", SID_A).detail.contains("找不到原本的對話紀錄"), "不唯一不猜");
    assert!(r.env.pi_launched.lock().unwrap().is_empty() && r2.env.pi_launched.lock().unwrap().is_empty());
}

#[test]
fn 執行端認得的操作與送出前的白名單同一份() {
    let mut known = KNOWN_OPS.to_vec();
    known.sort();
    let mut sent = crate::relay::PARTNER_OPS.to_vec();
    sent.sort();
    assert_eq!(known, sent, "bridge/partner_ops.rs 的 KNOWN_OPS 要與 relay.rs 的 PARTNER_OPS 一致");
}

// ---------- #593：喚醒找不到對話紀錄，pi 的兩種情況分開講 ----------
const SID_PI: &str = "01a19067-d6cf-72d2-8995-c9e714ffa73b";

#[test]
fn 對話編號像不像_pi() {
    assert!(looks_like_pi_sid(SID_PI));
    assert!(!looks_like_pi_sid("aaaaaaaa-1111-4222-8333-444444444444"), "v4 是 Claude 的");
    assert!(!looks_like_pi_sid(SID_A) && !looks_like_pi_sid(SID));
    assert!(!looks_like_pi_sid("01a19067-d6cf-72d2-8995-c9e714ffa73"), "長度不對");
    assert!(!looks_like_pi_sid("01a19067-d6cf-72d2-8995-c9e714ffa7zz"), "不是十六進位");
}

#[test]
fn pi_喚醒_還沒講過話_說沒有紀錄檔_不說壞掉() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_A, SID_A); // sessions 資料夾在，只是沒有這個編號
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    let res = resume(&r, "Pi妹妹", SID_PI);
    assert_eq!((res.status, res.detail.as_str()), ("failed", PI_NEVER_TALKED));
    assert!(res.detail.contains("還沒講過話") && res.detail.contains("開新的夥伴"));
    assert!(r.env.pi_launched.lock().unwrap().is_empty());
}

#[test]
fn pi_喚醒_設定資料夾不在_說找不到設定資料夾並提示環境變數() {
    let r = rig(Opt::default());
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    assert!(!r.env.pi_home.join(".pi").join("agent").join("sessions").exists());
    let res = resume(&r, "Pi妹妹", SID_PI);
    assert_eq!(res.detail, PI_NO_AGENT_DIR);
    assert!(res.detail.contains("PI_CODING_AGENT_DIR"));
}

#[test]
fn pi_喚醒_有這個編號的檔但接不回_照舊說找不到原本的對話紀錄() {
    let r = rig(Opt::default());
    put_pi_file(&r, SID_PI, "bbbbbbbb-1111-2222-3333-444444444444"); // 檔頭對不上
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    assert_eq!(resume(&r, "Pi妹妹", SID_PI).detail, NO_RECORD);
}

#[test]
fn claude_的編號找不到紀錄_照舊一句() {
    let r = rig(Opt::default());
    *r.env.cfg.lock().unwrap() = Ok(pi_adopt_cfg(&r));
    assert_eq!(resume(&r, "離線夥伴", "aaaaaaaa-1111-4222-8333-444444444444").detail, NO_RECORD, "不是 pi 的編號就不提 pi");
}

mod dup;
mod compact;
mod names;
mod resume_names;
mod lock_identity; mod corr_names;


/// #735：讀一次就判斷完。半份、空檔要算「正在寫」，不能算外掛沒了
#[test]
fn 讀狀態檔_半份和空檔算正在寫_沒檔和內容不對算沒有外掛() {
    let r = rig(Opt::default());
    let (sid, pid) = ("sid-220", 220);
    assert!(matches!(r.ops.read_status(sid, pid), StatusRead::Gone), "沒檔案");
    std::fs::create_dir_all(&r.status).unwrap();
    let file = r.status.join(format!("{sid}.json"));
    for torn in ["", "{", "{\"sessionId\":\"sid-220\",\"at\":"] {
        std::fs::write(&file, torn).unwrap();
        assert!(matches!(r.ops.read_status(sid, pid), StatusRead::Torn), "寫到一半：{torn:?}");
    }
    r.status_file(sid, json!({ "sessionId": "別人", "at": NOW, "state": "idle" }));
    assert!(matches!(r.ops.read_status(sid, pid), StatusRead::Gone), "不是這個視窗的");
    r.status_file(sid, json!({ "sessionId": sid, "state": "idle" }));
    assert!(matches!(r.ops.read_status(sid, pid), StatusRead::Gone), "沒有時間");
    r.status_file(sid, json!({ "sessionId": sid, "at": NOW, "state": "idle" }));
    assert!(matches!(r.ops.read_status(sid, pid), StatusRead::Live(_)), "完整的");
    assert!(matches!(r.ops.read_status("../壞", pid), StatusRead::Gone), "視窗編號不合法");
}

/// 在程序表裡加一個命令列帶 `--resume <sid>` 的 claude 程序（視窗剛開、session 檔還沒寫出來的樣子）
fn add_resuming_process(r: &Rig, pid: u32, sid: &str, alive: bool) {
    let os = r.os();
    os.table.lock().unwrap().push(p(pid, 100, "claude.exe"));
    os.cmd.lock().unwrap().insert(pid, format!(r#""C:\Program Files\Claude\claude.exe" --dangerously-skip-permissions -n "離線夥伴" --resume {sid}"#));
    if alive {
        os.alive.lock().unwrap().insert(pid);
    }
}

#[test]
fn 喚醒守門_有帶_resume_的活程序已啟動超過五分鐘_提示可能卡住() {
    let r = resume_rig(Opt::default());
    add_resuming_process(&r, 400, SID, true);
    r.os().started.lock().unwrap().insert(400, NOW - 6 * 60_000);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("可能卡住了"), "{}", res.detail);
    assert!(res.detail.contains("先關掉那個終端"), "{}", res.detail);
    assert!(!res.detail.contains("工作管理員"), "{}", res.detail);
    assert!(r.launched().is_empty(), "不能開窗");
    assert!(r.terminated().is_empty() && r.os().closed.lock().unwrap().is_empty(), "不動任何程序");
}

/// 讓 400 號程序掛在終端服務 4100 底下（建立時間 1000），對照表也記著這一列：ASN 開的、卡在接回中的樣子
fn anchor_resuming_to_mux(r: &Rig) {
    let os = r.os();
    {
        let mut t = os.table.lock().unwrap();
        t.push(p(4100, 1, crate::launch::switch::MUX_SERVER));
        for x in t.iter_mut().filter(|x| x.pid == 400) {
            x.ppid = 4100;
        }
    }
    os.started.lock().unwrap().insert(4100, 1000);
    *r.env.partners.lock().unwrap() = vec![crate::launch::stuck_resume::PartnerRef { id: "7".into(), name: "離線夥伴".into(), session_id: SID.into(), mux: true, gui_pid: 4100, started_ms: Some(1000), cwd: String::new() }];
}

#[test]
fn 喚醒守門_ASN開的卡住接回_滿五分鐘_提示到工作管理員停止() {
    let r = resume_rig(Opt::default());
    add_resuming_process(&r, 400, SID, true);
    r.os().started.lock().unwrap().insert(400, NOW - 6 * 60_000);
    anchor_resuming_to_mux(&r);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(res.detail, "可能卡住了，到工作管理員停止它");
    assert!(r.launched().is_empty() && r.terminated().is_empty(), "不開窗、不動程序");
}

#[test]
fn 喚醒守門_ASN開的接回_未滿五分鐘_維持請稍候() {
    let r = resume_rig(Opt::default());
    add_resuming_process(&r, 400, SID, true);
    r.os().started.lock().unwrap().insert(400, NOW - 60_000);
    anchor_resuming_to_mux(&r);
    assert!(resume(&r, "離線夥伴", SID).detail.contains("已經在線上或正在啟動"));
}

#[test]
fn 喚醒守門_滿五分鐘但不是對照表裡的視窗_維持先關掉那個終端() {
    let r = resume_rig(Opt::default());
    add_resuming_process(&r, 400, SID, true);
    r.os().started.lock().unwrap().insert(400, NOW - 6 * 60_000);
    let res = resume(&r, "離線夥伴", SID);
    assert!(res.detail.contains("先關掉那個終端") && !res.detail.contains("工作管理員"), "{}", res.detail);
}

#[test]
fn 喚醒守門_有帶_resume_的活程序才啟動一分鐘_維持原句() {
    let r = resume_rig(Opt::default());
    add_resuming_process(&r, 400, SID, true);
    r.os().started.lock().unwrap().insert(400, NOW - 60_000);
    let res = resume(&r, "離線夥伴", SID);
    assert!(res.detail.contains("已經在線上或正在啟動"), "{}", res.detail);
}

#[test]
fn 喚醒守門_session檔與登記都空_但有帶_resume_的活程序_不開第二個() {
    let r = resume_rig(Opt::default());
    add_resuming_process(&r, 400, SID, true);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert!(res.detail.contains("已經在線上或正在啟動"), "{}", res.detail);
    assert!(!res.detail.contains(SID), "訊息不放內部識別碼：{}", res.detail);
    assert!(r.launched().is_empty(), "不能開窗");
    assert!(r.terminated().is_empty() && r.os().closed.lock().unwrap().is_empty(), "不動任何程序");
}

#[test]
fn 喚醒守門_帶_resume_的程序已結束或是別的對話_照常開() {
    let r = resume_rig(Opt::default());
    add_resuming_process(&r, 400, SID, false);
    add_resuming_process(&r, 401, "sid-other-9", true);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

// ================================================================================================
// 同一段對話已有別的活視窗（手開、被改過名字）：喚醒與換班接手都不能再開第二個（#1614）
// ================================================================================================

/// 手開的視窗（沒帶 -n、沒帶 --resume）：sessions 記錄的 startedAt 比程序建立時間早 5 分鐘，名字被改成別的。
/// proc_name 是程序名（claude.exe＝真的 Claude；chrome.exe＝pid 被別的程式重用）
fn add_alias_window(r: &Rig, pid: u32, sid: &str, name: &str, proc_name: &str) {
    let j = json!({ "pid": pid, "sessionId": sid, "name": name, "status": "idle", "cwd": r.work.to_string_lossy(), "kind": "interactive", "startedAt": NOW - 5 * 60_000 });
    std::fs::write(r.sessions.join(format!("{pid}.json")), j.to_string()).unwrap();
    let os = r.os();
    os.table.lock().unwrap().push(p(pid, 100, proc_name));
    os.cmd.lock().unwrap().insert(pid, format!("{proc_name} --dangerously-skip-permissions"));
    os.alive.lock().unwrap().insert(pid);
    os.started.lock().unwrap().insert(pid, NOW);
}

#[test]
fn guard_1614_喚醒守門_同一段對話有別名的手開視窗_擋下並說出視窗名_不開第二個() {
    let r = resume_rig(Opt::default());
    // 舊規則（程序建立時間比 startedAt 晚超過 60 秒＝pid 被重用）把這個還活著的視窗判成不活，會照樣開出第二個
    add_alias_window(&r, 13148, SID, "改過的名字", "claude.exe");
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(res.detail, "原本的視窗還開著（視窗名「改過的名字」），同一段對話不能同時開兩個。請直接切到那個視窗繼續用；要重開，先把那個視窗結束再喚醒。");
    assert!(r.launched().is_empty(), "不能開窗");
    assert!(r.terminated().is_empty() && r.os().closed.lock().unwrap().is_empty(), "不動任何程序");
}

#[test]
fn guard_1614_喚醒守門_記錄的_pid_被別的程式重用_不擋() {
    let r = resume_rig(Opt::default());
    add_alias_window(&r, 13148, SID, "改過的名字", "chrome.exe");
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

#[test]
fn guard_1614_換班接手_同一段對話還有別名視窗開著_不交接_不開下一任() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    // 目標「目標」(220, sid-220) 之外，還有手開、名字被改過的另一個視窗(13148)接著同一段對話
    add_alias_window(&r, 13148, "sid-220", "別名視窗", "claude.exe");
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "failed", "{}", res.detail);
    assert_eq!(res.detail, "這段對話還有另一個視窗（別名視窗）開著，請先關掉再交接");
    assert!(r.launched().is_empty(), "不能開下一任");
    assert!(r.terminated().is_empty() && r.env.told.lock().unwrap().is_empty(), "連前任都還沒動、也沒請它寫交接");
}

#[test]
fn guard_1614_換班接手_另一個同編號的記錄已不是_claude_程序_照常交接() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    add_alias_window(&r, 13148, "sid-220", "別名視窗", "chrome.exe");
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

/// 殘留的 sessions 記錄，pid 被 Claude Desktop（claude.exe，命令列帶 --type=renderer）接手
fn add_desktop_reuse(r: &Rig, pid: u32, sid: &str) {
    add_alias_window(r, pid, sid, "殘留視窗", "claude.exe");
    r.os().cmd.lock().unwrap().insert(pid, r#""C:\Users\u\AppData\Local\AnthropicClaude\app-1.2.3\claude.exe" --type=renderer"#.into());
}

#[test]
fn 喚醒守門_殘留記錄的_pid_被_claude_desktop_接手_不擋() {
    let r = resume_rig(Opt::default());
    add_desktop_reuse(&r, 13148, SID);
    let res = resume(&r, "離線夥伴", SID);
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

#[test]
fn 換班接手_殘留記錄的_pid_被_claude_desktop_接手_照常交接() {
    let r = rig(Opt::default());
    write_old_transcript(&r);
    add_desktop_reuse(&r, 13148, "sid-220");
    let res = r.run("handover", json!({}));
    assert_eq!(res.status, "ok", "{}", res.detail);
    assert_eq!(r.launched().len(), 1);
}

#[test]
fn 重開後不說原視窗已關閉_當這段對話還有別的視窗() {
    let r = rig(Opt::default());
    let t = switch::Target { pid: 220, session_id: "sid-220".into(), name: "目標".into(), cwd: String::new(), status: None, args: vec![] };
    assert_eq!(r.ops.still_open_note(&t), None, "只有目標自己：維持「原視窗已關閉」的說法");
    add_alias_window(&r, 13148, "sid-220", "別名視窗", "claude.exe");
    let note = r.ops.still_open_note(&t).unwrap();
    assert!(note.contains("還有另一個視窗（別名視窗）開著") && !note.contains("原視窗已關閉"), "{note}");
}

#[test]
fn t1867_換班接手退到系統終端_結果多選填欄位_畫面補一句_沒退路就跟以前一樣() {
    // 開在自帶終端：結果沒有新欄位、句子不變
    let r = rig(Opt::default());
    write_old_transcript(&r);
    let res = r.run("handover", json!({}));
    assert_eq!((res.status, res.detail.as_str()), ("ok", "新視窗已出現"));
    let v = res.result.unwrap();
    assert!(v.get("term").is_none() && v.get("reason").is_none(), "沒退路就不帶新欄位：{v}");
    // 退到系統終端：舊欄位不動，多 term／reason，畫面補一句、原因不放畫面
    for why in ["設定關掉", "等不到服務"] {
        let r = rig(Opt::default());
        write_old_transcript(&r);
        *r.env.native.lock().unwrap() = Some(why);
        let res = r.run("handover", json!({}));
        assert_eq!(res.status, "ok", "{}", res.detail);
        assert_eq!(res.detail, "新視窗已出現（這次用系統終端開的）");
        assert!(!res.detail.contains(why), "原因只進結果欄位與 log：{}", res.detail);
        let v = res.result.unwrap();
        assert_eq!((v["session_id"].as_str(), v["handoff_done"].as_bool()), (Some("sid-new"), Some(true)), "換班的舊欄位不動");
        assert_eq!((v["term"].as_str(), v["reason"].as_str()), (Some("native"), Some(why)));
    }
}
