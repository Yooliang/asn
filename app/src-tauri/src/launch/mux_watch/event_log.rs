//! Windows 事件記錄裡的當機紀錄：查詢、解析與整理成一行說明。
use super::*;

/// 事件記錄（Application，事件 1000）裡終端服務的當機紀錄。只取這幾項，其他欄位不讀不記
#[derive(Debug, Clone, PartialEq)]
pub struct CrashEvent {
    pub app: String,
    pub module: String,
    pub code: String,
    pub offset: String,
    /// 當機程序編號（只拿來和我們握著的 mux 對照，不寫進紀錄）
    pub pid: String,
    pub at_ms: u64,
}

/// 事件記錄的來源（正式用 Windows API，測試用假的）。None＝讀不到
pub trait EventSource {
    fn crashes(&self) -> Option<Vec<CrashEvent>>;
}

/// 只找這個程式的當機
pub const CRASH_APP: &str = "wezterm-mux-server.exe";

/// 只查 Application 記錄、事件 1000、程式名稱完全相符、最近 5 分鐘
pub const EVENT_QUERY: &str = "*[System[(EventID=1000) and TimeCreated[timediff(@SystemTime) <= 300000]] and EventData[Data[@Name='AppName']='wezterm-mux-server.exe']]";

/// 只讀這幾個欄位（依序：程式名稱、出錯模組、例外碼、偏移、程序編號、事件時間）。用欄位名稱，不用位置：EvtCreateRenderContext 不接受 Data[1] 這種寫法（實機回 15001）
pub const EVENT_FIELDS: [&str; 6] = ["Event/EventData/Data[@Name='AppName']", "Event/EventData/Data[@Name='ModuleName']", "Event/EventData/Data[@Name='ExceptionCode']", "Event/EventData/Data[@Name='FaultingOffset']", "Event/EventData/Data[@Name='ProcessId']", "Event/System/TimeCreated/@SystemTime"];

/// 「0xC00000FD」「0x0000000000032CC6」「c00000fd」→「0xc00000fd」「0x32cc6」；不是十六進位回 None
pub(super) fn hex_text(s: &str) -> Option<String> {
    let t = s.trim();
    let t = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")).unwrap_or(t);
    if t.is_empty() || t.len() > 16 || !t.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let t = t.trim_start_matches('0').to_ascii_lowercase();
    Some(format!("0x{}", if t.is_empty() { "0" } else { &t }))
}

/// 程序編號：「0x1a2c」或十進位
pub(super) fn parse_pid(s: &str) -> Option<u32> {
    let t = s.trim();
    match t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        Some(h) => u32::from_str_radix(h, 16).ok(),
        None => t.parse().ok(),
    }
}

/// 從讀到的事件挑出這次的：程式名稱要完全相符；我們握著 mux 的程序編號時，編號也要一樣；取最新的
pub fn pick_event(events: &[CrashEvent], pid: Option<u32>) -> Option<&CrashEvent> {
    events.iter().filter(|e| e.app == CRASH_APP && pid.is_none_or(|p| parse_pid(&e.pid) == Some(p))).max_by_key(|e| e.at_ms)
}

/// 事件記錄那一段的白話（純函式）：讀不到、沒有紀錄、找到
pub fn crash_event_text(found: Option<Option<&CrashEvent>>) -> String {
    match found {
        None => "事件記錄讀不到".to_string(),
        Some(None) => "事件記錄沒有這次的紀錄".to_string(),
        Some(Some(e)) => format!(
            "事件記錄：{} 崩潰，出錯模組 {}，例外碼 {}，偏移 {}，{}（台北）",
            e.app,
            e.module,
            hex_text(&e.code).unwrap_or_else(|| "不明".into()),
            hex_text(&e.offset).unwrap_or_else(|| "不明".into()),
            taipei_hms(e.at_ms)
        ),
    }
}

/// 查事件記錄並寫成白話；任何失敗都只是文字，不影響其他流程
pub fn lookup_crash_text(src: &dyn EventSource, pid: Option<u32>) -> String {
    let events = src.crashes();
    crash_event_text(events.as_ref().map(|v| pick_event(v, pid)))
}

#[cfg(windows)]
pub(super) struct EvtH(pub(super) isize);

#[cfg(windows)]
impl Drop for EvtH {
    fn drop(&mut self) {
        // SAFETY: 只在這裡關一次
        unsafe { windows_sys::Win32::System::EventLog::EvtClose(self.0) };
    }
}

#[cfg(windows)]
pub(super) fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// 用 Windows 事件記錄 API 查（不開別的程式）
#[cfg(windows)]
pub struct WinEventLog;

#[cfg(windows)]
impl EventSource for WinEventLog {
    fn crashes(&self) -> Option<Vec<CrashEvent>> {
        use windows_sys::Win32::System::EventLog::{EvtCreateRenderContext, EvtNext, EvtQuery, EvtQueryChannelPath, EvtQueryReverseDirection, EvtRenderContextValues};
        const ERROR_NO_MORE_ITEMS: i32 = 259;
        let (path, query) = (wide("Application"), wide(EVENT_QUERY));
        // SAFETY: 參數都是以 0 結尾的寬字串，活到呼叫結束
        let rs = unsafe { EvtQuery(0, path.as_ptr(), query.as_ptr(), EvtQueryChannelPath | EvtQueryReverseDirection) };
        if rs == 0 {
            return None;
        }
        let rs = EvtH(rs);
        let fields: Vec<Vec<u16>> = EVENT_FIELDS.iter().map(|f| wide(f)).collect();
        let ptrs: Vec<*const u16> = fields.iter().map(|f| f.as_ptr()).collect();
        // SAFETY: ptrs 指向上面的字串
        let ctx = unsafe { EvtCreateRenderContext(ptrs.len() as u32, ptrs.as_ptr(), EvtRenderContextValues) };
        if ctx == 0 {
            return None;
        }
        let ctx = EvtH(ctx);
        let mut handles = [0isize; 16];
        let mut got = 0u32;
        // 最多等 1 秒
        // SAFETY: handles 有 16 格
        let ok = unsafe { EvtNext(rs.0, 16, handles.as_mut_ptr(), 1000, 0, &mut got) } != 0;
        if !ok {
            return if std::io::Error::last_os_error().raw_os_error() == Some(ERROR_NO_MORE_ITEMS) { Some(Vec::new()) } else { None };
        }
        let events: Vec<EvtH> = handles.iter().take(got as usize).map(|h| EvtH(*h)).collect();
        Some(events.iter().filter_map(|e| render_crash(&ctx, e)).collect())
    }
}

/// 把一筆事件的六個欄位讀出來；任何一項不對就當沒這筆
#[cfg(windows)]
pub(super) fn render_crash(ctx: &EvtH, ev: &EvtH) -> Option<CrashEvent> {
    use windows_sys::Win32::System::EventLog::{EvtRender, EvtRenderEventValues, EvtVarTypeFileTime, EvtVarTypeHexInt32, EvtVarTypeHexInt64, EvtVarTypeString, EvtVarTypeUInt32, EvtVarTypeUInt64, EVT_VARIANT};
    let (mut used, mut count) = (0u32, 0u32);
    // 先問需要多大的緩衝區
    // SAFETY: 緩衝區給空的，只拿大小
    unsafe { EvtRender(ctx.0, ev.0, EvtRenderEventValues, 0, std::ptr::null_mut(), &mut used, &mut count) };
    if used == 0 || used > 65_536 {
        return None;
    }
    let mut buf = vec![0u64; (used as usize).div_ceil(8)];
    // SAFETY: 緩衝區夠大、8 位元組對齊
    let ok = unsafe { EvtRender(ctx.0, ev.0, EvtRenderEventValues, (buf.len() * 8) as u32, buf.as_mut_ptr().cast(), &mut used, &mut count) } != 0;
    if !ok || count < EVENT_FIELDS.len() as u32 {
        return None;
    }
    let vars = buf.as_ptr().cast::<EVT_VARIANT>();
    // 欄位可能是字串，也可能是數字（實機：ProcessId 是 EvtVarTypeHexInt32）；數字一律寫成十六進位字串，後面照字串解析
    let text = |i: usize| -> Option<String> {
        // SAFETY: i < count；依 Type 讀對應的聯合欄位，字串指標指在 buf 內、以 0 結尾
        unsafe {
            let v = &*vars.add(i);
            match v.Type {
                t if t == EvtVarTypeString as u32 => {
                    let p = v.Anonymous.StringVal;
                    if p.is_null() {
                        return None;
                    }
                    // 只在緩衝區內找結尾的 0（西川 #1104 意見）：字串指標要落在 buf 裡，最多掃到 buf 結尾，也不超過 512 個字元
                    let (start, end) = (buf.as_ptr() as usize, buf.as_ptr() as usize + buf.len() * 8);
                    let at = p as usize;
                    if at < start || at >= end {
                        return None;
                    }
                    let room = ((end - at) / 2).min(512);
                    let len = (0..room).take_while(|&k| *p.add(k) != 0).count();
                    Some(String::from_utf16_lossy(std::slice::from_raw_parts(p, len)))
                }
                t if t == EvtVarTypeUInt32 as u32 || t == EvtVarTypeHexInt32 as u32 => Some(format!("0x{:x}", v.Anonymous.UInt32Val)),
                t if t == EvtVarTypeUInt64 as u32 || t == EvtVarTypeHexInt64 as u32 => Some(format!("0x{:x}", v.Anonymous.UInt64Val)),
                _ => None,
            }
        }
    };
    // SAFETY: 第 6 個是時間
    let ft = unsafe {
        let v = &*vars.add(5);
        if v.Type != EvtVarTypeFileTime as u32 {
            return None;
        }
        v.Anonymous.FileTimeVal
    };
    // FILETIME（1601 年起、100 奈秒）→ Unix 毫秒
    let at_ms = ft.checked_sub(116_444_736_000_000_000)? / 10_000;
    Some(CrashEvent { app: text(0)?, module: text(1)?, code: text(2)?, offset: text(3)?, pid: text(4)?, at_ms })
}

/// 事故時查事件記錄（只有 Windows 有；其他平台整段省略）
#[cfg(all(windows, feature = "gui"))]
pub(super) fn event_log_text(pid: Option<u32>) -> Option<String> {
    Some(lookup_crash_text(&WinEventLog, pid))
}

#[cfg(all(not(windows), feature = "gui"))]
pub(super) fn event_log_text(_pid: Option<u32>) -> Option<String> {
    None
}
