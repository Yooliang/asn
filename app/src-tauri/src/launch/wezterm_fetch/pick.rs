//! 依處理器與發行版，從固定版本檔挑出要下載的那一包，並決定安裝資料夾名稱（#2863 2a）。
//! 這裡是唯一的出口：x86_64 走 `linux` 表、aarch64（`std::env::consts::ARCH` 寫 aarch64，uname 在部分系統寫 arm64）走 `linux_aarch64` 表；
//! 表裡沒有該發行版的鍵＝還沒有支援，不下載、不退回別種處理器或別的發行版的檔。
use super::*;

/// 支援的處理器種類
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Arch {
    X86_64,
    Aarch64,
}

impl Arch {
    /// 認 `std::env::consts::ARCH` 與 uname 兩種寫法；不認得的回 None
    pub(crate) fn parse(raw: &str) -> Option<Arch> {
        match raw {
            "x86_64" => Some(Arch::X86_64),
            "aarch64" | "arm64" => Some(Arch::Aarch64),
            _ => None,
        }
    }
}

/// 挑出的結果：表裡的鍵、那一包的資料、處理器種類
#[derive(Debug)]
pub(crate) struct Picked<'a> {
    pub key: &'static str,
    pub pin: &'a Pin,
    pub arch: Arch,
}

fn distro_name(os: &OsRelease) -> &str {
    if os.pretty.is_empty() { "不明的發行版" } else { os.pretty.as_str() }
}

fn distro_key(os: &OsRelease) -> Result<&'static str, String> {
    match (os.id.as_str(), os.version_id.as_str()) {
        ("ubuntu", "22.04" | "24.04" | "26.04") => Ok("ubuntu-22.04"),
        ("ubuntu", "20.04") => Ok("ubuntu-20.04"),
        ("debian", "12" | "13") => Ok("debian-12"),
        ("debian", "11") => Ok("debian-11"),
        ("debian", "10") => Ok("debian-10"),
        _ => Err(format!("這台 Linux（{}）還沒有支援自動取得終端程式，{MANUAL_HINT}", distro_name(os))),
    }
}

pub(super) fn base_of(field: &str, codename: &str) -> Option<(&'static str, &'static str)> {
    match (field, codename) {
        ("UBUNTU_CODENAME", "focal") => Some(("ubuntu", "20.04")),
        ("UBUNTU_CODENAME", "jammy") => Some(("ubuntu", "22.04")),
        ("UBUNTU_CODENAME", "noble") => Some(("ubuntu", "24.04")),
        ("UBUNTU_CODENAME", "resolute") => Some(("ubuntu", "26.04")),
        ("DEBIAN_CODENAME", "buster") => Some(("debian", "10")),
        ("DEBIAN_CODENAME", "bullseye") => Some(("debian", "11")),
        ("DEBIAN_CODENAME", "bookworm") => Some(("debian", "12")),
        ("DEBIAN_CODENAME", "trixie") => Some(("debian", "13")),
        _ => None,
    }
}

pub(crate) fn pin_key<'a>(pins: &'a Pins, os: &OsRelease, arch: &str) -> Result<Picked<'a>, String> {
    let Some(kind) = Arch::parse(arch) else {
        return Err(format!("這台電腦的處理器（{arch}）還沒有支援自動取得終端程式，{MANUAL_HINT}"));
    };
    let key = distro_key(os)?;
    let table = match kind {
        Arch::X86_64 => &pins.linux,
        Arch::Aarch64 => &pins.linux_aarch64,
    };
    match table.get(key) {
        Some(pin) => Ok(Picked { key, pin, arch: kind }),
        None => Err(format!("這台 Linux（{}）在這種處理器（{arch}）上還沒有支援自動取得終端程式，{MANUAL_HINT}", distro_name(os))),
    }
}

/// 安裝資料夾名稱的版本段。x86_64 就是 `build_stem`（`<version>-asn.<N>`，與改前完全相同，現有用戶不會重新下載）；
/// aarch64 加上架構段 `<version>-asn.<N>-aarch64`，兩種處理器不會共用同一個資料夾
pub(crate) fn install_stem(pins: &Pins, arch: Arch) -> Result<String, String> {
    let stem = build_stem(pins)?;
    Ok(match arch {
        Arch::X86_64 => stem,
        Arch::Aarch64 => format!("{stem}-aarch64"),
    })
}

/// 這台已經取得過的資料夾（某種處理器、版本相符的）。x86_64 的前綴 `<stem>-` 也會吃到 `<stem>-aarch64-…`，要排除
pub(crate) fn fetched_dirs_for(base: &Path, arch: Arch) -> Vec<PathBuf> {
    let Ok(pins) = pins() else { return vec![] };
    let (Ok(mine), Ok(arm)) = (install_stem(&pins, arch), install_stem(&pins, Arch::Aarch64)) else { return vec![] };
    let prefix = format!("{mine}-");
    let arm_prefix = format!("{arm}-");
    let Ok(rd) = std::fs::read_dir(base.join("ASN").join("wezterm")) else { return vec![] };
    let mut v: Vec<PathBuf> = rd
        .flatten()
        .filter(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            n.starts_with(&prefix) && (arch == Arch::Aarch64 || !n.starts_with(&arm_prefix))
        })
        .map(|e| e.path())
        .filter(|p| dir_usable(p))
        .collect();
    v.sort();
    v
}

