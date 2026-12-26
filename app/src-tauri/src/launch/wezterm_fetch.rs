//! Linux：按需取得 WezTerm（#893 第 3 張）。無畫面主機沒有 Windows 那樣的安裝檔可以附帶，本人又未必裝了 wezterm，
//! 所以在「開了夥伴共用終端服務、卻找不到 wezterm」時，從本 repo 自建的 GitHub release（上游版本加 ASN 修補）下載固定版本的 tar.xz 到使用者資料夾。
//!
//! 版本與雜湊的唯一來源是 `build/wezterm-pins.json`（編譯時讀入；Windows 的 fetch-wezterm.mjs 與 CI 探測腳本也讀同一份）。
//! 流程：判斷發行版 → 檢查磁碟空間 → 下載到私有暫存資料夾（有大小上限與逾時，只跟官方 GitHub 主機往來）→ **核對 SHA-256**
//! → 解 xz（有大小上限）→ 只取兩個固定成員（一般檔案）→ 跑 `--version` 確認能執行 → 原子改名到正式位置。
//! 任何一步失敗都清掉暫存資料夾，不自動重試。優先順序見 `wezterm::locate`：ASN_WEZTERM_DIR → PATH → 這裡取得的。
#![cfg(desktop)]

use crate::hex_lower::hex_of;
use crate::nowin::NoWindow;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const PINS_JSON: &str = include_str!("../../../../build/wezterm-pins.json");
/// 下載基底網址（本 repo 自建的 release）。pins 裡的 `release_base` 必須等於它，網址不接受環境變數覆寫
pub(crate) const DOWNLOAD_BASE: &str = "https://github.com/Yooliang/asn/releases/download";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const TOTAL_TIMEOUT: Duration = Duration::from_secs(600);
const VERSION_TIMEOUT: Duration = Duration::from_secs(10);
const MIB: u64 = 1024 * 1024;
/// 開始前至少要有這麼多可用空間（下載 + 解開的 tar + 取出的兩個檔，留餘裕）
const NEED_FREE: u64 = 512 * MIB;
/// 要取的成員（tar 裡的路徑 → 存成的檔名）。自建包是平的結構；其餘成員一律略過，不展開
const WANTED: [(&str, &str); 2] = [("wezterm", "wezterm"), ("wezterm-mux-server", "wezterm-mux-server")];

#[derive(Debug, Deserialize)]
pub(crate) struct Pins {
    pub version: String,
    pub release_base: String,
    /// 自建 release 的 tag：`wezterm-<version>-asn.<N>`。安裝資料夾名稱帶 `asn.<N>`，換了修補版就不會沿用舊的
    pub linux_tag: String,
    pub linux: crate::key_tables::DistroTable<Pin>,
    /// ARM 版（aarch64）的表，與 `linux` 同形。只有 ubuntu-22.04 與 debian-12，缺鍵的發行版＝ARM 還沒有支援（#2863）。舊資料沒有這一欄也當空表
    #[serde(default)]
    pub linux_aarch64: crate::key_tables::DistroTable<Pin>,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct Pin {
    pub tarball: String,
    pub sha256: String,
    pub size: u64,
}

fn pins() -> Result<Pins, String> {
    serde_json::from_str(PINS_JSON).map_err(|e| format!("內建的 WezTerm 版本資料壞了：{e}"))
}

/// 各種大小上限。超過就中止（防下載被換成超大檔、解壓炸彈、成員宣稱的大小與實際不符）
#[derive(Debug, Clone, Copy)]
pub(crate) struct Limits {
    /// 下載的 tar.xz
    pub max_tarball: u64,
    /// 解壓縮後的 tar
    pub max_tar: u64,
    /// 單一成員
    pub max_member: u64,
    /// 取出的成員總和
    pub max_total: u64,
    /// tar 成員個數
    pub max_entries: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { max_tarball: 64 * MIB, max_tar: 384 * MIB, max_member: 96 * MIB, max_total: 128 * MIB, max_entries: 20_000 }
    }
}

// ---------- 發行版 ----------

#[derive(Debug, Default, PartialEq)]
pub(crate) struct OsRelease {
    pub id: String,
    pub version_id: String,
    pub pretty: String,
}

pub(crate) fn parse_os_release(text: &str) -> OsRelease {
    let mut o = OsRelease::default();
    let mut base = None;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once('=') else { continue };
        let v = v.trim().trim_matches(|c| c == '"' || c == '\'');
        match k.trim() {
            "ID" => o.id = v.to_ascii_lowercase(),
            "VERSION_ID" => o.version_id = v.to_string(),
            "PRETTY_NAME" => o.pretty = v.to_string(),
            field @ ("UBUNTU_CODENAME" | "DEBIAN_CODENAME") => base = pick::base_of(field, v).or(base),
            _ => {}
        }
    }
    if let Some((id, ver)) = base.filter(|_| !matches!(o.id.as_str(), "ubuntu" | "debian")) {
        o.id = id.into();
        o.version_id = ver.into();
    }
    o
}

const MANUAL_HINT: &str = "請用套件管理員安裝 wezterm，或設定 ASN_WEZTERM_DIR 指到已安裝的資料夾";

// ---------- 網址 ----------

/// 下載網址：tarball 檔名只准英數與 `._-`，tag 同理，免得資料被改壞時組出奇怪的網址
pub(crate) fn download_url(release_base: &str, tag: &str, tarball: &str) -> Result<String, String> {
    let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    if release_base != DOWNLOAD_BASE || !ok(tag) || !ok(tarball) {
        return Err("內建的 WezTerm 版本資料不合法".into());
    }
    Ok(format!("{DOWNLOAD_BASE}/{tag}/{tarball}"))
}

/// 安裝資料夾名稱的版本段：`<version>-asn.<N>`。tag 必須是 `wezterm-<version>-asn.<N>`（N 為數字），否則資料不合法。
/// 納入 `asn.<N>` 是為了讓舊命名（上游版、不含 asn）的資料夾不會被當成已安裝而沿用
pub(crate) fn build_stem(pins: &Pins) -> Result<String, String> {
    let bad = || "內建的 WezTerm 版本資料不合法".to_string();
    let stem = pins.linux_tag.strip_prefix("wezterm-").ok_or_else(bad)?;
    let n = stem.strip_prefix(&format!("{}-asn.", pins.version)).ok_or_else(bad)?;
    if n.is_empty() || !n.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad());
    }
    Ok(stem.to_string())
}

/// 重新導向只跟 GitHub 自己的主機（release 檔實際放在 githubusercontent.com）
pub(crate) fn allowed_redirect_host(host: &str) -> bool {
    ["github.com", "githubusercontent.com"].iter().any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

// ---------- 核對、解壓、取出 ----------

fn sha256_file(p: &Path) -> Result<String, String> {
    let mut f = std::fs::File::open(p).map_err(|e| format!("讀不到下載的檔案：{e}"))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| format!("讀下載的檔案失敗：{e}"))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(hex_of(&h.finalize()))
}

/// 寫入量超過上限就報錯（解壓縮炸彈）；底層寫入失敗（多半是磁碟）另外記下，好分辨是檔案問題還是磁碟問題
struct Capped<W: Write> {
    inner: W,
    left: u64,
    write_failed: bool,
}
impl<W: Write> Write for Capped<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if buf.len() as u64 > self.left {
            return Err(std::io::Error::other("解開後的大小超過上限"));
        }
        match self.inner.write(buf) {
            Ok(n) => {
                self.left -= n as u64;
                Ok(n)
            }
            Err(e) => {
                self.write_failed = true;
                Err(e)
            }
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

/// tar 成員路徑（略過開頭的 `./`）是不是我們要的；回存成的檔名。有 `..` 或絕對路徑的一律不要
fn wanted_name(path: &Path) -> Option<&'static str> {
    use std::path::Component;
    let mut parts: Vec<String> = vec![];
    for c in path.components() {
        match c {
            Component::CurDir => {}
            Component::Normal(s) => parts.push(s.to_string_lossy().into_owned()),
            _ => return None,
        }
    }
    let joined = parts.join("/");
    WANTED.iter().find(|(p, _)| *p == joined).map(|(_, n)| *n)
}

/// 從 tar 取出要的成員到 `out`。成員必須是一般檔案（連結、裝置檔等一律中止）；個數、單檔、總和都有上限；每個要的成員剛好一個
pub(crate) fn extract_members<R: Read>(reader: R, out: &Path, lim: &Limits) -> Result<(), String> {
    let mut ar = tar::Archive::new(reader);
    let entries = ar.entries().map_err(|e| format!("壓縮檔讀不懂：{e}"))?;
    let mut got: Vec<&'static str> = vec![];
    let mut total = 0u64;
    let mut count = 0usize;
    for entry in entries {
        count += 1;
        if count > lim.max_entries {
            return Err("壓縮檔的成員太多，已中止".into());
        }
        let mut e = entry.map_err(|e| format!("壓縮檔讀不懂：{e}"))?;
        let path = e.path().map_err(|e| format!("壓縮檔裡有看不懂的路徑：{e}"))?.into_owned();
        let Some(name) = wanted_name(&path) else { continue };
        if e.header().entry_type() != tar::EntryType::Regular {
            return Err(format!("壓縮檔裡的 {name} 不是一般檔案，已中止"));
        }
        if got.contains(&name) {
            return Err(format!("壓縮檔裡的 {name} 重複出現，已中止"));
        }
        let size = e.header().size().map_err(|e| format!("壓縮檔讀不懂：{e}"))?;
        if size == 0 || size > lim.max_member {
            return Err(format!("壓縮檔裡的 {name} 大小不合理（{size} 位元組），已中止"));
        }
        total += size;
        if total > lim.max_total {
            return Err("壓縮檔要取的檔案總量太大，已中止".into());
        }
        let dest = out.join(name);
        let mut f = open_new(&dest).map_err(|e| format!("寫入 {name} 失敗：{e}"))?;
        let copied = std::io::copy(&mut e.by_ref().take(lim.max_member + 1), &mut f).map_err(|e| format!("寫入 {name} 失敗：{e}"))?;
        f.flush().map_err(|e| format!("寫入 {name} 失敗：{e}"))?;
        drop(f);
        if copied != size {
            return Err(format!("壓縮檔裡的 {name} 實際大小和標示不符，已中止"));
        }
        set_exec(&dest)?;
        got.push(name);
    }
    for (_, name) in WANTED {
        if !got.contains(&name) {
            return Err(format!("壓縮檔裡找不到 {name}"));
        }
    }
    Ok(())
}

#[cfg(unix)]
fn open_new(p: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().write(true).create_new(true).mode(0o700).open(p)
}
#[cfg(not(unix))]
fn open_new(p: &Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new().write(true).create_new(true).open(p)
}

// ---------- 能不能跑 ----------

/// 缺的函式庫名最長幾個字元（過長的當作看不懂）
const LIB_NAME_MAX: usize = 40;

/// 只留安全的函式庫名：英數開頭，其餘只准英數與 `. _ + -`，長度有上限。路徑、空白、控制字元等一律不要
pub(crate) fn sanitize_lib_name(raw: &str) -> Option<String> {
    let s = raw.trim();
    let first_ok = s.chars().next().is_some_and(|c| c.is_ascii_alphanumeric());
    let all_ok = s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'));
    (first_ok && all_ok && s.len() <= LIB_NAME_MAX).then(|| s.to_string())
}

/// `error while loading shared libraries: libssl.so.3: cannot open…` → `libssl.so.3`（過濾後）。
/// 顯示原本的 soname 而不換算成套件名：soname 是 stderr 裡真實的字，各發行版的套件名不一樣（libssl.so.3 在 Debian 是 libssl3，
/// libz.so.1 卻是 zlib1g），猜錯會誤導；soname 用套件管理員的「搜尋檔案」功能一定找得到。看不懂回 None
pub(crate) fn parse_missing_lib(stderr: &str) -> Option<String> {
    const KEY: &str = "error while loading shared libraries: ";
    let i = stderr.find(KEY)?;
    sanitize_lib_name(stderr[i + KEY.len()..].split(':').next().unwrap_or(""))
}

/// `--version` 失敗時的 stderr → 一句話（缺函式庫要點名）。這句話只進 log；畫面上的字在前端
pub(crate) fn explain_run_failure(stderr: &str) -> String {
    if let Some(lib) = parse_missing_lib(stderr) {
        return format!("缺少系統函式庫 {lib}，請用套件管理員安裝後再試");
    }
    if stderr.contains("libssl") {
        return "缺少系統函式庫 libssl，請用套件管理員安裝後再試".into();
    }
    format!("取得的終端程式在這台電腦跑不起來，{MANUAL_HINT}")
}

/// 取得後的檢查失敗：`log` 給 log 看（可以帶 stderr 的片段）；`lib` 是過濾過的缺少函式庫名，會帶到設定頁
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct CheckFail {
    pub log: String,
    pub lib: Option<String>,
}

impl From<String> for CheckFail {
    fn from(log: String) -> Self {
        CheckFail { log, lib: None }
    }
}

pub(crate) type CheckResult = Result<(), CheckFail>;

/// stderr 的片段（給 log）：換行變空白、最多 300 字元
fn stderr_excerpt(stderr: &str) -> String {
    stderr.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(300).collect()
}

/// 兩個程式都跑一次 `--version`（核對雜湊之後才會到這裡）。環境清空、有逾時
pub(crate) fn run_version_check(dir: &Path) -> CheckResult {
    for (_, name) in WANTED {
        let mut child = Command::new(dir.join(name)).no_window().arg("--version").env_clear().stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| CheckFail::from(format!("取得的終端程式在這台電腦跑不起來（{e}），{MANUAL_HINT}")))?;
        let start = Instant::now();
        let status = loop {
            match child.try_wait() {
                Ok(Some(s)) => break s,
                Ok(None) if start.elapsed() < VERSION_TIMEOUT => std::thread::sleep(Duration::from_millis(50)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(CheckFail::from(format!("取得的終端程式在這台電腦跑不起來（等不到回應），{MANUAL_HINT}")));
                }
            }
        };
        if !status.success() {
            let out = child.wait_with_output().map_err(|e| CheckFail::from(format!("讀不到終端程式的輸出：{e}")))?;
            let stderr = String::from_utf8_lossy(&out.stderr);
            return Err(CheckFail { log: format!("{name}：{}（輸出：{}）", explain_run_failure(&stderr), stderr_excerpt(&stderr)), lib: parse_missing_lib(&stderr) });
        }
    }
    Ok(())
}

// ---------- 安裝 ----------

/// 已下載的 tar.xz → 核對大小與雜湊 → 解壓 → 取出兩個檔 → `check` → 原子改名成 `final_dir`。
/// `work` 是呼叫端管理的暫存資料夾（失敗時由它清）；大小或雜湊不符會連 tarball 一起刪掉。
pub(crate) fn install_tarball(tarball: &Path, sha256: &str, size: u64, work: &Path, final_dir: &Path, lim: &Limits, check: &dyn Fn(&Path) -> CheckResult) -> Result<(), FetchError> {
    let disk = |what: &str, e: std::io::Error| FetchError::new(FailKind::Disk, format!("{what}：{e}"));
    let have = std::fs::metadata(tarball).map_err(|e| disk("讀不到下載的檔案", e))?.len();
    if have != size {
        let _ = std::fs::remove_file(tarball);
        // 比預期短＝沒下載完整（算網路）；比預期長＝檔案不是我們要的（算不符）
        let kind = if have < size { FailKind::Network } else { FailKind::Mismatch };
        return Err(FetchError::new(kind, format!("下載的檔案大小不符（預期 {size}，實際 {have}），已刪除，沒有安裝")));
    }
    let got = sha256_file(tarball).map_err(|e| FetchError::new(FailKind::Disk, e))?;
    if !got.eq_ignore_ascii_case(sha256) {
        let _ = std::fs::remove_file(tarball);
        return Err(FetchError::new(FailKind::Mismatch, "下載的檔案和預期的不一樣（雜湊不符），已刪除，沒有安裝"));
    }
    let tar_path = work.join("wezterm.tar");
    {
        let mut input = std::io::BufReader::new(std::fs::File::open(tarball).map_err(|e| disk("讀不到下載的檔案", e))?);
        let file = std::fs::File::create(&tar_path).map_err(|e| disk("寫入暫存檔失敗", e))?;
        let mut out = Capped { inner: std::io::BufWriter::new(file), left: lim.max_tar, write_failed: false };
        if let Err(e) = lzma_rs::xz_decompress(&mut input, &mut out) {
            // 寫暫存檔失敗（多半是空間不夠）算磁碟；其餘（壞檔、超過上限）算檔案不符
            let kind = if out.write_failed { FailKind::Disk } else { FailKind::Mismatch };
            return Err(FetchError::new(kind, format!("解壓縮失敗：{e}")));
        }
        out.flush().map_err(|e| disk("寫入暫存檔失敗", e))?;
    }
    let _ = std::fs::remove_file(tarball);
    let staged = work.join("out");
    std::fs::create_dir(&staged).map_err(|e| disk("建立暫存資料夾失敗", e))?;
    let tar_file = std::fs::File::open(&tar_path).map_err(|e| disk("讀不到暫存檔", e))?;
    extract_members(std::io::BufReader::new(tar_file), &staged, lim).map_err(|e| FetchError::new(FailKind::Mismatch, e))?;
    let _ = std::fs::remove_file(&tar_path);
    check(&staged).map_err(|e| FetchError { lib: e.lib, ..FetchError::new(FailKind::Unrunnable, e.log) })?;
    if let Some(parent) = final_dir.parent() {
        std::fs::create_dir_all(parent).map_err(|e| disk("建立資料夾失敗", e))?;
    }
    if dir_usable(final_dir) {
        return Ok(()); // 別的程序剛裝好同一份
    }
    std::fs::rename(&staged, final_dir).or_else(|e| if dir_usable(final_dir) { Ok(()) } else { Err(disk("放進正式位置失敗", e)) })
}

/// 兩個檔都在而且不是空的
pub(crate) fn dir_usable(dir: &Path) -> bool {
    WANTED.iter().all(|(_, n)| std::fs::metadata(dir.join(n)).is_ok_and(|m| m.is_file() && m.len() > 0))
}

// ---------- 下載 ----------

/// 下載的介面：正式用 `RealHttp`；測試注入假的，驗證退避期間完全不連網
pub(crate) trait Downloader {
    /// 把 `url` 下載到 `dest`；實收位元組數必須剛好等於 `size`（超過 `max` 或不等都算失敗）
    async fn fetch(&self, url: &str, dest: &Path, max: u64, size: u64) -> Result<(), FetchError>;
}

pub(crate) struct RealHttp;

impl Downloader for RealHttp {
    async fn fetch(&self, url: &str, dest: &Path, max: u64, size: u64) -> Result<(), FetchError> {
        download(url, dest, max, size).await
    }
}

async fn download(url: &str, dest: &Path, max: u64, size: u64) -> Result<(), FetchError> {
    let net = |what: &str, e: reqwest::Error| FetchError::new(FailKind::Network, format!("{what}：{e}"));
    let policy = reqwest::redirect::Policy::custom(|a| {
        if a.previous().len() > 5 {
            return a.error("轉址太多次");
        }
        if a.url().scheme() == "https" && a.url().host_str().is_some_and(allowed_redirect_host) {
            a.follow()
        } else {
            a.stop()
        }
    });
    let client = reqwest::Client::builder().redirect(policy).connect_timeout(CONNECT_TIMEOUT).timeout(TOTAL_TIMEOUT).user_agent("asn").build().map_err(|e| net("無法連線", e))?;
    let mut res = client.get(url).send().await.map_err(|e| net("下載失敗（連不上或逾時）", e))?;
    if !res.status().is_success() {
        return Err(FetchError::new(FailKind::Network, format!("下載失敗：伺服器回 {}", res.status().as_u16())));
    }
    if res.content_length().is_some_and(|n| n > max || n != size) {
        return Err(FetchError::new(FailKind::Mismatch, format!("下載的檔案大小和預期的不一樣（預期 {size}，伺服器說 {:?}），已中止", res.content_length())));
    }
    let disk = |e: std::io::Error| FetchError::new(FailKind::Disk, format!("寫入暫存檔失敗：{e}"));
    let mut file = std::fs::File::create(dest).map_err(disk)?;
    let mut total = 0u64;
    while let Some(chunk) = res.chunk().await.map_err(|e| net("下載中斷", e))? {
        total += chunk.len() as u64;
        if total > max || total > size {
            return Err(FetchError::new(FailKind::Mismatch, "下載的檔案比預期大，已中止"));
        }
        file.write_all(&chunk).map_err(disk)?;
    }
    file.flush().map_err(disk)?;
    if total != size {
        // 連線在中途結束、實收比預期短：算網路。（比預期長的前面就以不符中止了）
        return Err(FetchError::new(FailKind::Network, format!("下載中斷，只收到一部分（預期 {size}，實收 {total}）")));
    }
    Ok(())
}

/// 下載 + 安裝。暫存資料夾在任何結果下都會清掉
async fn fetch_into<H: Downloader>(http: &H, root: &Path, url: &str, pin: &Pin, final_dir: &Path, lim: &Limits, check: &dyn Fn(&Path) -> CheckResult) -> Result<(), FetchError> {
    let tmp = make_tmp(root).map_err(|e| FetchError::new(FailKind::Disk, e))?;
    let tarball = tmp.0.join("download.tar.xz");
    http.fetch(url, &tarball, lim.max_tarball, pin.size).await?;
    install_tarball(&tarball, &pin.sha256, pin.size, &tmp.0, final_dir, lim, check)
}

use crate::heartbeat::now_ms;

/// 下載的紀錄：標準錯誤（視窗版另進 ui.log）；無視窗版另寫 bridge.log
fn note(line: &str) {
    elog!("{line}");
    #[cfg(headless_term)]
    super::term::file_log(line);
}

/// 取得用的資料夾（下載暫存、正式位置、失敗紀錄都在裡面）。`base` 是 mux 檔案的上層資料夾
fn fetch_root(base: &Path) -> PathBuf {
    base.join("ASN").join("wezterm")
}

/// 取得（已經有就直接回）。成功回正式位置，裡面有 `wezterm`、`wezterm-mux-server`，並清掉失敗紀錄。
/// 失敗會記下原因分類與時間；`force` 為假時，上次失敗在一天內就不連網（`skipped`）。
/// `base` 是 mux 檔案的上層資料夾（`mux::default_base()`）
pub(crate) async fn ensure_with<H: Downloader>(http: &H, base: &Path, force: bool, now_ms: u64, plan: &Plan<'_>) -> Result<PathBuf, FetchError> {
    let root = fetch_root(base);
    let result = ensure_inner(http, &root, force, now_ms, plan).await;
    match &result {
        Ok(_) => clear_fail(&root),
        Err(e) if e.skipped => note("取得 WezTerm 暫不重試（上次失敗，一天內不自動重下）"),
        Err(e) => {
            note(&format!("取得 WezTerm 失敗：{}", e.detail));
            write_fail_with(&root, e.kind, now_ms, e.lib.as_deref());
        }
    }
    result
}

async fn ensure_inner<H: Downloader>(http: &H, root: &Path, force: bool, now_ms: u64, plan: &Plan<'_>) -> Result<PathBuf, FetchError> {
    let pins = &plan.pins;
    let Picked { key, pin, arch } = pin_key(pins, &plan.os, &plan.arch).map_err(|e| FetchError::new(FailKind::Unsupported, e))?;
    let stem = install_stem(pins, arch).map_err(|e| FetchError::new(FailKind::Other, e))?;
    let final_dir = root.join(format!("{stem}-{key}"));
    if dir_usable(&final_dir) {
        return Ok(final_dir);
    }
    if !force {
        if let Some((kind, at)) = read_fail(root) {
            if kind != FailKind::Unsupported && backoff_active(at, now_ms) {
                return Err(FetchError { kind, detail: "退避期間".into(), skipped: true, lib: None });
            }
        }
    }
    let url = download_url(&pins.release_base, &pins.linux_tag, &pin.tarball).map_err(|e| FetchError::new(FailKind::Other, e))?;
    std::fs::create_dir_all(root).map_err(|e| FetchError::new(FailKind::Disk, format!("建立資料夾失敗：{e}")))?;
    clean_stale(root);
    check_space(free_bytes(root), NEED_FREE).map_err(|e| FetchError::new(FailKind::Disk, e))?;
    note(&format!("取得 WezTerm 開始：{url}"));
    fetch_into(http, root, &url, pin, &final_dir, &plan.lim, plan.check).await?;
    note("取得 WezTerm 完成");
    Ok(final_dir)
}

/// 取得時用到的環境：版本資料、發行版、處理器、取得後的檢查、大小上限。正式用 `system_plan()`；測試注入
pub(crate) struct Plan<'a> {
    pub pins: Pins,
    pub os: OsRelease,
    pub arch: String,
    pub check: &'a dyn Fn(&Path) -> CheckResult,
    pub lim: Limits,
}

fn system_plan() -> Result<Plan<'static>, FetchError> {
    let pins = pins().map_err(|e| FetchError::new(FailKind::Other, e))?;
    let os = parse_os_release(&std::fs::read_to_string("/etc/os-release").unwrap_or_default());
    Ok(Plan { pins, os, arch: std::env::consts::ARCH.to_string(), check: &run_version_check, lim: Limits::default() })
}

pub(crate) async fn ensure(base: &Path, force: bool) -> Result<PathBuf, FetchError> {
    let plan = system_plan().inspect_err(|e| note(&format!("取得 WezTerm 失敗：{}", e.detail)))?;
    ensure_with(&RealHttp, base, force, now_ms(), &plan).await
}

/// 這台已經取得過的資料夾（版本相符的）。給 `wezterm::locate` 當第三順位
pub(crate) fn fetched_dirs(base: &Path) -> Vec<PathBuf> {
    // 這台的處理器不在支援範圍＝不可能取得過
    Arch::parse(std::env::consts::ARCH).map_or(vec![], |arch| fetched_dirs_for(base, arch))
}

/// 要不要去取：本人開了（或環境變數 `=1`）、環境變數沒有明講關、而且目前找不到
pub(crate) fn should_fetch(user_on: bool, env_wez: Option<&str>, env_mux: Option<&str>, found: bool) -> bool {
    !found && env_wez != Some("0") && env_mux != Some("0") && (user_on || env_mux == Some("1") || env_wez == Some("1"))
}

/// 這台能不能自動取得（發行版與處理器在支援表裡）。設定頁據此決定要不要顯示開關
pub(crate) fn can_fetch() -> bool {
    let os = parse_os_release(&std::fs::read_to_string("/etc/os-release").unwrap_or_default());
    pins().is_ok_and(|p| pin_key(&p, &os, std::env::consts::ARCH).is_ok())
}

static IN_FLIGHT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 設定頁要顯示的取得狀態
#[derive(Debug, PartialEq)]
pub(crate) struct FetchStatus {
    /// ""（沒事）／"fetching"／"failed"
    pub state: &'static str,
    /// state 是 "failed" 時的原因分類（`FailKind::as_str`），否則空
    pub kind: &'static str,
    /// 失敗時的短細節（目前只有缺少的系統函式庫名，已過濾）；沒有就空字串
    pub detail: String,
}

pub(crate) fn status(base: &Path) -> FetchStatus {
    status_with(&IN_FLIGHT, base)
}

fn status_with(flag: &std::sync::atomic::AtomicBool, base: &Path) -> FetchStatus {
    let root = fetch_root(base);
    let mut st = status_from(flag.load(std::sync::atomic::Ordering::SeqCst), read_fail(&root).map(|(k, _)| k), !fetched_dirs(base).is_empty());
    if st.state == "failed" {
        st.detail = read_fail_lib(&root).unwrap_or_default();
    }
    st
}

pub(crate) fn status_from(fetching: bool, failed: Option<FailKind>, have: bool) -> FetchStatus {
    match (fetching, failed, have) {
        (true, _, _) => FetchStatus { state: "fetching", kind: "", detail: String::new() },
        (false, Some(k), false) => FetchStatus { state: "failed", kind: k.as_str(), detail: String::new() },
        _ => FetchStatus { state: "", kind: "", detail: String::new() },
    }
}

/// 背景取得整件事最多做這麼久（下載本身上限 `TOTAL_TIMEOUT`，再加解壓縮與版本檢查）。超過就放棄這一次：
/// 記一筆網路失敗（設定頁顯示失敗與重試鈕）、放掉旗標；一天後自動再試，本人按重試則馬上試（#3201）
const FETCH_CAP: Duration = Duration::from_secs(20 * 60);

/// 背景取得（同時只跑一個）。`force`＝本人按了「重試」，忽略退避。完成後要重開 ASN 才會用上；結果只寫 log 與失敗紀錄
pub(crate) fn spawn_background(force: bool) {
    let Some(base) = super::mux::default_base() else { return };
    spawn_fetch(&IN_FLIGHT, FETCH_CAP, base, move |base| async move {
        let _ = ensure(&base, force).await;
    });
}

/// 背景取得的接線：`spawn_job` 加上「超時就補寫一筆網路失敗紀錄」。超時時 `ensure` 整個被取消，沒有機會自己寫失敗紀錄；
/// 設定頁的取得狀態只認失敗紀錄（沒有紀錄，旗標一放掉畫面就什麼都不顯示、也沒有重試鈕），所以要在放掉旗標之前補寫。
/// 之後照一般失敗走一天的退避，本人按重試才馬上再試（#3201）
fn spawn_fetch<Fut: std::future::Future<Output = ()>>(flag: &'static std::sync::atomic::AtomicBool, cap: Duration, base: PathBuf, make: impl FnOnce(PathBuf) -> Fut + Send + 'static) {
    let root = fetch_root(&base);
    spawn_job(flag, cap, move || make(base), move || write_fail_with(&root, FailKind::Network, now_ms(), None));
}

/// 背景取得的骨架：旗標 `flag` 先搶、另開執行緒跑 `make()` 做出來的工作、跑完（或超過 `cap`）一定放掉旗標；
/// 超過 `cap` 時，先做 `on_timeout`（放掉旗標之前），再寫一行 log。
/// 不會讓旗標永遠卡著：一次性 runtime 用 `shutdown_background` 收掉（一般丟棄會等卡住的網址解析，旗標就永遠不放，之後不再查）；
/// 整件事再包一層時限，超過就取消這一輪（#3201，同 #3197 的寫法）。工作在新執行緒裡才做出來，所以不要求它能跨執行緒。
/// 這裡刻意不用 `rt::run_bounded`：它逾時只是「不等了」，工作還留在背景繼續跑；旗標放掉後就會有第二個取得同時開始，
/// 重複下載、兩邊同時裝進同一個正式資料夾、同寫一份失敗紀錄。`timeout` 是真的把這一輪取消掉
fn spawn_job<Fut: std::future::Future<Output = ()>>(
    flag: &'static std::sync::atomic::AtomicBool,
    cap: Duration,
    make: impl FnOnce() -> Fut + Send + 'static,
    on_timeout: impl FnOnce() + Send + 'static,
) {
    use std::sync::atomic::Ordering::SeqCst;
    if flag.swap(true, SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new().name("asn-wezterm-fetch".into()).spawn(move || {
        match crate::rt::block_on_oneshot(async move { tokio::time::timeout(cap, make()).await }) {
            Ok(Ok(())) => {}
            Ok(Err(_)) => {
                on_timeout();
                note(&format!("取得 WezTerm 超過 {} 分鐘沒做完，這次放棄、記為失敗；一天後會再自動試，或在設定頁按重試", cap.as_secs() / 60));
            }
            Err(e) => note(&format!("取得 WezTerm 失敗：{e}")),
        }
        flag.store(false, SeqCst);
    });
    if let Err(e) = spawned {
        flag.store(false, SeqCst);
        note(&format!("取得 WezTerm 的背景工作開不了：{e}"));
    }
}

#[cfg(test)]
mod tests;

mod disk_tmp;
mod fail_state;
mod fallback;
pub(crate) use self::fallback::status_with_fallback;
mod pick;
#[cfg(test)]
mod pick_tests;
#[cfg(test)]
mod inflight_tests;
#[cfg(test)]
mod order_2460_tests;
#[allow(unused_imports)]
use self::pick::{Arch, Picked, fetched_dirs_for, install_stem, pin_key};
#[allow(unused_imports)]
use self::disk_tmp::{TmpDir, clean_stale, make_tmp};
#[allow(unused_imports)]
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
use self::disk_tmp::{StatVfs, free_bytes};
#[allow(unused_imports)]
#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
use self::disk_tmp::{free_bytes};
#[allow(unused_imports)]
#[cfg(not(unix))]
use self::disk_tmp::{set_exec, set_private};
#[allow(unused_imports)]
#[cfg(unix)]
use self::disk_tmp::{set_exec, set_private};
#[allow(unused_imports)]
pub(crate) use self::disk_tmp::{avail_bytes, check_space};
#[allow(unused_imports)]
use self::fail_state::{FailRecord, STATE_FILE, clear_fail, read_fail, read_fail_lib, write_fail, write_fail_with};
#[allow(unused_imports)]
pub(crate) use self::fail_state::{BACKOFF_MS, FailKind, FetchError, REOPEN_GAP_MS, backoff_active, retry_on_open};
