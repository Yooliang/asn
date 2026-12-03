//! 取得終端程式前後的檔案系統處理：磁碟空間檢查、暫存資料夾、檔案權限與清掉殘留。
use super::*;

// ---------- 磁碟空間 ----------

/// statvfs 的結果 → 可用位元組（非 root 可用的區塊數 × 區塊大小）
pub(crate) fn avail_bytes(frsize: u64, bsize: u64, bavail: u64) -> u64 {
    let unit = if frsize > 0 { frsize } else { bsize };
    bavail.saturating_mul(unit)
}

/// x86_64 Linux 的 `struct statvfs`（glibc 的 <bits/statvfs.h>、musl 的 <sys/statvfs.h> 欄位順序與大小相同，共 112 位元組）。
/// 前 11 個欄位都是 unsigned long／fsblkcnt_t／fsfilcnt_t＝8 位元組；最後 24 位元組是保留位（glibc 是 int __f_spare[6]，
/// musl 是 unsigned f_type + int __reserved[5]），這裡一律當 6 個 int 的保留位
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[repr(C)]
pub(super) struct StatVfs {
    pub(super) f_bsize: u64,
    pub(super) f_frsize: u64,
    pub(super) f_blocks: u64,
    pub(super) f_bfree: u64,
    pub(super) f_bavail: u64,
    pub(super) f_files: u64,
    pub(super) f_ffree: u64,
    pub(super) f_favail: u64,
    pub(super) f_fsid: u64,
    pub(super) f_flag: u64,
    pub(super) f_namemax: u64,
    pub(super) f_spare: [i32; 6],
}

/// 該資料夾所在檔案系統的可用位元組；查不到回 None。直接呼叫 libc 的 `statvfs`（和 wezterm.rs 呼叫 setsid 同樣的寫法，
/// 不新增相依、不跑外部指令）。只在 x86_64 Linux 做，其他平台回 None（呼叫端照放行處理）
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub(super) fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    extern "C" {
        fn statvfs(path: *const std::os::raw::c_char, buf: *mut StatVfs) -> i32;
    }
    let path = std::ffi::CString::new(dir.as_os_str().as_bytes()).ok()?;
    // SAFETY: path 是以 NUL 結尾的 C 字串；全部欄位都是整數，全 0 是合法值；statvfs 只寫進這個大小正確的結構
    let mut v: StatVfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { statvfs(path.as_ptr(), &mut v) };
    (rc == 0).then(|| avail_bytes(v.f_frsize, v.f_bsize, v.f_bavail))
}

#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
pub(super) fn free_bytes(_dir: &Path) -> Option<u64> {
    None
}

/// 查不到就放行（真的不夠時，寫檔失敗會清掉暫存）；查得到而不夠就在下載前擋下
pub(crate) fn check_space(free: Option<u64>, need: u64) -> Result<(), String> {
    match free {
        Some(f) if f < need => Err(format!("磁碟空間不夠：取得終端程式需要約 {} MB，這個位置只剩約 {} MB，請清出空間後再試", need.div_ceil(MIB), f / MIB)),
        _ => Ok(()),
    }
}

// ---------- 暫存資料夾 ----------

/// 離開時（成功、失敗、提早 return 都一樣）整個刪掉
pub(super) struct TmpDir(pub(super) PathBuf);

impl Drop for TmpDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) fn make_tmp(root: &Path) -> Result<TmpDir, String> {
    std::fs::create_dir_all(root).map_err(|e| format!("建立資料夾失敗：{e}"))?;
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let path = root.join(format!(".tmp-{}-{nanos}", std::process::id()));
    std::fs::create_dir(&path).map_err(|e| format!("建立暫存資料夾失敗：{e}"))?;
    let guard = TmpDir(path);
    set_private(&guard.0)?;
    Ok(guard)
}

#[cfg(unix)]
pub(super) fn set_private(p: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o700)).map_err(|e| format!("設定暫存資料夾權限失敗：{e}"))
}

#[cfg(not(unix))]
pub(super) fn set_private(_p: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(unix)]
pub(super) fn set_exec(p: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o755)).map_err(|e| format!("設定執行權限失敗：{e}"))
}

#[cfg(not(unix))]
pub(super) fn set_exec(_p: &Path) -> Result<(), String> {
    Ok(())
}

/// 上次當掉留下超過一小時的暫存資料夾，順手清掉
pub(super) fn clean_stale(root: &Path) {
    let Ok(rd) = std::fs::read_dir(root) else { return };
    for e in rd.flatten() {
        let name = e.file_name();
        if !name.to_string_lossy().starts_with(".tmp-") {
            continue;
        }
        let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > Duration::from_secs(3600));
        if old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}
