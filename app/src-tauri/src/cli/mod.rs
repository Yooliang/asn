//! 命令列模式：`asn send`／`asn recv`／`asn room`／`asn attach`，
//! 讓 Claude 視窗寄信、收信、翻群組、下載附件都不需要 Node。
//!
//! 執行檔：console 子系統的 `asn-cli.exe`（src/bin/asn-cli.rs）是正式入口——cmd／PowerShell／Bash 都會等它結束、拿得到結束碼；
//! `asn.exe`（GUI 子系統）遇到這幾個子命令時改接上父行程的主控台後跑同一份程式（備援，見 [`run_attached`]）。
//! 命令列模式不啟動視窗、不碰單一執行個體鎖，所以和正在跑的 ASN 並存。
//!
//! 金鑰只在記憶體（讀 ~/.asn/<節點>.key 或 ASN_RELAY_KEY），絕不印出。
mod attach_cmd;
mod avatar_cmd;
mod inbox_cmd;
pub mod note;
mod note_cmd;
pub(crate) mod caller;
mod ledger_cmd;
mod recv_ledger;
pub(crate) mod replied_cmd;
mod quota;
mod quota_cmd;
#[path = "../vendors/claude/claude_usage_cmd.rs"]
mod claude_usage_cmd;
#[path = "../vendors/codex/codex_mail.rs"]
pub(crate) mod codex_mail;
#[path = "../vendors/gemini/gemini_quota_cmd.rs"]
mod gemini_quota_cmd;
pub(crate) mod env;
mod forward_gate_cmd;
mod photo;
mod recv;
mod card;
mod card_request;
mod confirm;
mod grant_ask;
mod owner;
mod report_cmd;
mod room;
pub(crate) use room::taipei_minute;
mod pair_rooms;
mod secret;
mod send;
mod send_pair;
mod site_cmd;
mod status_cmd;
mod term_caller;
mod text_in;
mod unsure;
mod upload;
mod usage_cmd;
mod who;
#[cfg(test)]
pub(crate) mod testsupport;
#[cfg(test)]
mod tests;

pub use attach_cmd::download as download_attachment;
pub(crate) use caller::http_status;
pub(crate) use send::mark_replied;
pub use caller::process_table;
pub use recv::iso;
pub use env::{Env, ProcTable};
pub use text_in::args_text;

use std::io::{Read, Write};

/// 命令列錯誤：code 是結束碼（1 用法／內容、2 認不出呼叫者、3 超量／被擋／已有人在跑、4 後端錯誤）
#[derive(Debug, Clone, PartialEq)]
pub struct Fail {
    pub code: i32,
    pub msg: String,
}
impl Fail {
    pub fn new(code: i32, msg: impl Into<String>) -> Fail {
        Fail { code, msg: msg.into() }
    }
}
pub type R<T> = Result<T, Fail>;

/// 輸入輸出：測試時換成記憶體緩衝
pub struct Io<'a> {
    pub out: &'a mut dyn Write,
    pub err: &'a mut dyn Write,
    pub stdin: &'a mut dyn Read,
}
impl Io<'_> {
    pub fn outln(&mut self, s: &str) {
        let _ = self.put(s);
    }
    pub fn put(&mut self, s: &str) -> std::io::Result<()> {
        writeln!(self.out, "{s}")?;
        self.out.flush()
    }
    pub fn errln(&mut self, s: &str) {
        let _ = writeln!(self.err, "{s}");
        let _ = self.err.flush();
    }
}

pub const SUBCOMMANDS: [&str; 21] = ["report", "replied", "send", "status", "note", "recv", "room", "ledger", "attach", "avatar", "secret", "usage", "inbox", "claude-quota", "claude-usage", "gemini-quota", "quota", "who", "site", "forward-gate", codex_mail::SUBCOMMAND];

pub fn is_subcommand(args: &[String]) -> bool {
    args.first().map(|a| SUBCOMMANDS.contains(&a.as_str())).unwrap_or(false)
}

const TOP_USAGE: &str = "用法：
  asn send   --room <一對一房間編號 dm-…> --body \"<內文>\" (--reply | --no-reply) [--reply-to <信件編號|房間序號>] [--file <路徑> ...]   （信上沒有房間編號時才用舊寫法 --to <節點/視窗名>）
  asn send   --room <群組id|群組名> --body \"<內文>\"
  asn send   --whoami [--json]
  asn status \"<一句話>\" | --clear   （回報自己現在在做什麼，同群組的人看得到）
  asn note set \"...\" | show | clear   (asn note --help)
  asn who    [名字片段] [--json] [--open-room]   （列出所有夥伴的編號，和你跟他的一對一房間；寄信前先查這個，還沒有房間就加 --open-room 開好）
  asn quota  [關鍵字] [--json]   （各帳號的額度剩多少、何時重置、哪些夥伴在用；讀這台電腦存的那一份帳號列表）
  asn recv   --once | --watch | --peek [--count-only]
  asn room   --rooms | --room-read <群組id|群組名|一對一房間編號> | open <夥伴編號|me>   [--last N | --since SEQ] [--json]
  asn room   confirm-request --room <群組id|群組名> --kind <類別> --summary \"<一句話>\"   （危險操作前請主人確認）
  asn room   confirm-status <id> [--peek]
  asn room   card-use --room <群組id|群組名> --seq <訊息序號> --kind ask|exec   （AI 扣邀請你的人帶來的受邀者的詢問卡或執行卡）
  asn room   card-request --room <群組id|群組名> --seq <訊息序號> --summary \"<一句話>\"   （要動手前請對方送出執行卡）
  asn replied <mail-id>… [--json]   (asn replied --help)
  asn ledger list | read | claim | done | fail   （讀這台的收信帳本：有哪些對話、領下一批、標記做完）
  asn attach --id <附件編號> [--out <路徑>]
  asn avatar set --file <圖> / clear   （夥伴換自己的頭像：png／jpg／webp 會在本機裁成正方形、縮成 96×96；只能改呼叫者自己，每小時 5 次）
  asn inbox   [--all | --json | --done <信件id> ...]   （收件匣模式：讀 asn-bridge run --inbox 存下的信、標記已處理）
  asn secret request --purpose <用途說明> [--program <程式名稱>] [--ttl <秒>]
  asn usage  report (--file <hourly.json> | --input-tokens N ... --rounds N) / list [--since <ISO>]   （無頭節點自己回報每小時用量）
  asn site   release --version <x.y.z> --date <YYYY-MM-DD> --item \"…\" / meeting --file <meeting.json> / item --key <項目代號> ...   （寫官網的發版、會議、藍圖；限官網寫入名單上的帳號）
  asn-cli claude-usage --shape   （除錯用：向額度端點查一次，只印回應的欄位結構，不印任何值）
  asn-cli claude-usage --profile-shape   （除錯用：向帳號資料端點查一次，只印欄位結構；只有方案、計費類型等固定代碼欄位印值，email、uuid 一律不印）
  asn claude-quota --chain < 狀態列資料   （舊版的狀態列串接，只剩把輸入交給原本的狀態列；額度已改由 ASN 直接查詢）
  asn forward-gate --dir <worker 資料夾> < hook 輸入   （收發室 worker 的 PreToolUse hook：核對轉交對象，使用者不用自己呼叫）
  asn gemini-quota  < 狀態列資料   （ASN 開的 agy 視窗自動帶上：記下目前 Gemini 帳號的剩餘額度，印一行狀態）
各子命令加 --help 看詳細說明。身分（節點、寄件視窗名）自動判定，不能自填。";

pub fn run(args: &[String], env: &Env, io: &mut Io) -> i32 {
    let Some(sub) = args.first() else {
        io.errln(TOP_USAGE);
        return 1;
    };
    let rest = &args[1..];
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(r) => r,
        Err(e) => {
            io.errln(&format!("錯誤：{e}"));
            return 4;
        }
    };
    let res: R<i32> = rt.block_on(async {
        match sub.as_str() {
            "send" => send::main(rest, env, io).await,
            "status" => status_cmd::main(rest, env, io).await,
            "note" => note_cmd::main(rest, env, io).await,
            "report" => report_cmd::main(rest, env, io),
            "recv" => recv::main(rest, env, io).await,
            "room" => room::main(rest, env, io).await,
            "ledger" => ledger_cmd::main(rest, env, io).await,
            "replied" => replied_cmd::main(rest, env, io).await,
            "attach" => attach_cmd::main(rest, env, io).await,
            "avatar" => avatar_cmd::main(rest, env, io).await,
            "secret" => secret::main(rest, env, io).await,
            "usage" => usage_cmd::main(rest, env, io).await,
            "inbox" => inbox_cmd::main(rest, env, io).await,
            "claude-quota" => quota_cmd::main(rest, env, io).await,
            "claude-usage" => claude_usage_cmd::main(rest, env, io).await,
            "gemini-quota" => gemini_quota_cmd::main(rest, env, io).await,
            "quota" => quota::main(rest, env, io).await,
            "who" => who::main(rest, env, io).await,
            "site" => site_cmd::main(rest, env, io).await,
            "forward-gate" => forward_gate_cmd::main(rest, env, io).await,
            codex_mail::SUBCOMMAND => codex_mail::main(rest, env, io).await,
            "--version" | "-V" => {
                io.outln(&format!("asn-cli {}", env!("CARGO_PKG_VERSION")));
                Ok(0)
            }
            "--help" | "-h" | "help" => {
                io.outln(TOP_USAGE);
                Ok(0)
            }
            other => Err(Fail::new(1, format!("不認得的子命令 {other}\n{TOP_USAGE}"))),
        }
    });
    match res {
        Ok(c) => c,
        Err(f) => {
            io.errln(&f.msg);
            f.code
        }
    }
}

/// 用真的標準輸入輸出跑（asn-cli.exe 的入口）
pub fn run_process(args: &[String]) -> i32 {
    let env = Env::from_process();
    let (mut out, mut err, mut inp) = (std::io::stdout(), std::io::stderr(), std::io::stdin());
    let mut io = Io { out: &mut out, err: &mut err, stdin: &mut inp };
    run(args, &env, &mut io)
}

/// asn.exe（GUI 子系統）的備援入口：先接上父行程的主控台，再跑同一份程式。
/// 接不上（父行程沒有主控台，例如被 Claude 的管線呼叫）就沿用繼承來的標準輸出入，管線照常能用。
pub fn run_attached(args: &[String]) -> i32 {
    attach_parent_console();
    run_process(args)
}

#[cfg(windows)]
fn attach_parent_console() {
    use windows_sys::Win32::Foundation::{GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
    use windows_sys::Win32::System::Console::{AttachConsole, GetStdHandle, SetStdHandle, ATTACH_PARENT_PROCESS, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE};
    unsafe {
        if AttachConsole(ATTACH_PARENT_PROCESS) == 0 {
            return;
        }
        // GUI 程式沒有被導向時標準代碼是空的：改指向主控台。已被導向（管線、檔案）的不動
        for (which, dev, access) in [(STD_OUTPUT_HANDLE, "CONOUT$", GENERIC_WRITE), (STD_ERROR_HANDLE, "CONOUT$", GENERIC_WRITE), (STD_INPUT_HANDLE, "CONIN$", GENERIC_READ)] {
            let cur = GetStdHandle(which);
            if !cur.is_null() && cur != INVALID_HANDLE_VALUE {
                continue;
            }
            let name: Vec<u16> = dev.encode_utf16().chain(std::iter::once(0)).collect();
            let h = CreateFileW(name.as_ptr(), access, FILE_SHARE_READ | FILE_SHARE_WRITE, std::ptr::null(), OPEN_EXISTING, 0, std::ptr::null_mut());
            if h != INVALID_HANDLE_VALUE {
                SetStdHandle(which, h);
            }
        }
    }
}
#[cfg(not(windows))]
fn attach_parent_console() {}

pub fn cli_exe() -> Option<std::path::PathBuf> {
    cli_beside(&std::env::current_exe().ok()?)
}

fn cli_beside(me: &std::path::Path) -> Option<std::path::PathBuf> {
    let sibling = me.parent()?.join(if cfg!(windows) { "asn-cli.exe" } else { "asn-cli" });
    if sibling.is_file() {
        return Some(sibling);
    }
    let headless = me.file_stem().is_some_and(|s| s == "asn-bridge");
    (!headless).then(|| me.to_path_buf())
}

pub fn command_path(p: &std::path::Path) -> String {
    let s = p.display().to_string().replace('\\', "/");
    let s = s.strip_prefix("//?/").unwrap_or(&s).to_string();
    if s.chars().all(|c| c.is_alphanumeric() || matches!(c, '/' | ':' | '.' | '-' | '_' | '+' | '@')) {
        s
    } else {
        format!("\"{s}\"")
    }
}

/// 指令前綴（不含 --id 等參數），例如 `C:/Users/x/AppData/Local/ASN/asn-cli.exe attach`
pub fn cmd_prefix(sub: &str) -> Option<String> {
    let exe = cli_exe()?;
    Some(format!("{} {sub}", command_path(&exe)))
}

pub fn send_example() -> Option<String> {
    Some(crate::i18n::text("zh-Hant", "send.example", &[("cmd", &cmd_prefix("send")?)]))
}

pub fn info() -> serde_json::Value {
    match (cli_exe(), send_example()) {
        (Some(p), Some(example)) => serde_json::json!({ "path": command_path(&p), "example": example }),
        _ => serde_json::Value::Null,
    }
}
