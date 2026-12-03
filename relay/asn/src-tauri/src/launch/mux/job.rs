//! ASN 停掉終端服務的記號、啟動方式（Job Object）的風險判斷、伺服器程式的辨認。
use super::*;

/// ASN 上一次自己停 mux 的記號：（程序編號, 毫秒）。沒有或看不懂就是 None
/// pid 檔裡記的（程序編號, 建立時間），給只有資料夾、沒有 `Mux` 的呼叫端用（心跳讀取）
pub fn recorded_at(paths: &MuxPaths) -> Option<(u32, u64)> {
    read_pid(&paths.pid)
}

pub fn stopped_mark(dir: &Path) -> Option<(u32, u64)> {
    read_pid(&dir.join(STOPPED_FILE))
}

/// 記一行到 `<資料夾>\\mux.log`，事後查得到（視窗程式的 stderr 沒人收）。超過上限就只留後半，寫不進去就算了
pub fn note(dir: &Path, line: &str) {
    const MAX: usize = 64 * 1024;
    let _ = std::fs::create_dir_all(dir);
    let p = dir.join("mux.log");
    let mut old = std::fs::read_to_string(&p).unwrap_or_default();
    if old.len() > MAX {
        let mut cut = old.len() - MAX / 2;
        while !old.is_char_boundary(cut) {
            cut += 1;
        }
        old = old[cut..].to_string();
    }
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let _ = std::fs::write(&p, format!("{old}{at} {line}\n"));
}

/// 工作群組會帶走 mux 或讀不到旗標時，不用 mux：回（用不用 mux, 給人看的原因）。
/// `earlier_mux`：上次開的 mux 還活著。裡面的夥伴照常跑、不會多開一份（開新夥伴前查的是工作階段，不看 mux），但這次切不到前景
pub fn mux_after_job(want: bool, inside: Option<bool>, limit: Option<u32>, earlier_mux: bool) -> (bool, Option<String>) {
    if !want {
        return (false, None);
    }
    let why = match job_risk(inside, limit) {
        JobRisk::Safe => return (true, None),
        JobRisk::TakesMuxDown => "這次的啟動方式會讓夥伴跟著 ASN 一起關閉，所以夥伴開在一般視窗",
        JobRisk::Unknown => "查不到這次的啟動方式會不會讓夥伴跟著 ASN 一起關閉，保險起見，夥伴開在一般視窗",
    };
    let more = if earlier_mux { "。先前開的夥伴還在背景跑，這次切不到前景；用平常的方式重開 ASN 就能接回" } else { "" };
    (false, Some(format!("{why}{more}")))
}

/// ASN 自己所在的工作群組（Job Object）對 mux 的影響
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum JobRisk {
    /// 不在工作群組裡，或工作群組關閉時不會結束成員、或准許脫離
    Safe,
    /// 不准脫離、又會在關閉時結束成員：ASN 一結束 mux 和所有夥伴就跟著結束（實測）
    TakesMuxDown,
    /// 讀不到：當成不確定
    Unknown,
}

pub(super) const JOB_KILL_ON_CLOSE: u32 = 0x2000;

pub(super) const JOB_BREAKAWAY_OK: u32 = 0x800;

pub(super) const JOB_SILENT_BREAKAWAY_OK: u32 = 0x1000;

/// `in_job`＝在不在工作群組裡（None＝查不到），`limit`＝限制旗標（None＝查不到）
pub fn job_risk(in_job: Option<bool>, limit: Option<u32>) -> JobRisk {
    match (in_job, limit) {
        (Some(false), _) => JobRisk::Safe,
        (Some(true), Some(l)) if l & JOB_KILL_ON_CLOSE != 0 && l & (JOB_BREAKAWAY_OK | JOB_SILENT_BREAKAWAY_OK) == 0 => JobRisk::TakesMuxDown,
        (Some(true), Some(_)) => JobRisk::Safe,
        _ => JobRisk::Unknown,
    }
}

/// 這個程序現在的工作群組：（在不在裡面, 限制旗標）
#[cfg(windows)]
pub fn own_job() -> (Option<bool>, Option<u32>) {
    use windows_sys::Win32::System::JobObjects::{IsProcessInJob, JobObjectExtendedLimitInformation, QueryInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION};
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    unsafe {
        let mut inside = 0;
        if IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut inside) == 0 {
            return (None, None);
        }
        if inside == 0 {
            return (Some(false), None);
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        let ok = QueryInformationJobObject(std::ptr::null_mut(), JobObjectExtendedLimitInformation, &mut info as *mut _ as *mut _, std::mem::size_of_val(&info) as u32, std::ptr::null_mut());
        (Some(true), (ok != 0).then_some(info.BasicLimitInformation.LimitFlags))
    }
}

#[cfg(not(windows))]
pub fn own_job() -> (Option<bool>, Option<u32>) {
    (Some(false), None)
}

/// 工作群組狀況的一行紀錄
pub fn job_line(in_job: Option<bool>, limit: Option<u32>) -> String {
    let risk = match job_risk(in_job, limit) {
        JobRisk::Safe => "不影響終端服務",
        JobRisk::TakesMuxDown => "ASN 結束時終端服務和夥伴會跟著結束",
        JobRisk::Unknown => "不確定",
    };
    format!("工作群組：在裡面={in_job:?} 限制旗標={limit:?}（{risk}）")
}

pub(super) fn same_path(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
}

/// 是不是這個資料夾的 mux 執行檔。更新時占用中的檔會被改名成 `.old`、`.old1`…（見 [`clean_old`]），舊 mux 繼續跑，也算。
/// 比的一律是**完整路徑**（Linux 讀 `/proc/<pid>/exe` 的連結），不看會被截成 15 字元的行程名
pub(super) fn is_server_image(p: &Path, server: &Path) -> bool {
    if is_server_image_text(p, server) {
        return true;
    }
    #[cfg(unix)]
    {
        is_server_image_unix(p, server)
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// Linux：`/proc/<pid>/exe` 指到的檔被換掉（升級）後，連結尾巴會多 " (deleted)"，舊 mux 還在跑；
/// 另外套件管理員常把執行檔放在連結後面，所以兩邊都解開連結再比
#[cfg(unix)]
pub(super) fn is_server_image_unix(p: &Path, server: &Path) -> bool {
    let s = p.to_string_lossy();
    let stripped = Path::new(s.strip_suffix(" (deleted)").unwrap_or(&s));
    if is_server_image_text(stripped, server) {
        return true;
    }
    matches!((std::fs::canonicalize(stripped), std::fs::canonicalize(server)), (Ok(a), Ok(b)) if a == b)
}

pub(super) fn is_server_image_text(p: &Path, server: &Path) -> bool {
    if same_path(p, server) {
        return true;
    }
    let (Some(dir), Some(want), Some(name)) = (p.parent(), server.file_name(), p.file_name()) else { return false };
    if !server.parent().is_some_and(|d| same_path(dir, d)) {
        return false;
    }
    let (name, want) = (name.to_string_lossy().to_ascii_lowercase(), want.to_string_lossy().to_ascii_lowercase());
    name.strip_prefix(&want).and_then(|r| r.strip_prefix(".old")).is_some_and(|n| n.chars().all(|c| c.is_ascii_digit()))
}
