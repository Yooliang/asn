//! #2863：依處理器選表與鍵、安裝資料夾名稱帶架構。ARM 表只有 ubuntu-22.04 與 debian-12，其餘發行版「還沒有支援」；x86_64 行為與改前相同。
use super::tests::{FakeHttp, GOOD, NOW, ok_check, plan, root_of};
use super::*;
use std::collections::BTreeMap;

fn os(id: &str, ver: &str) -> OsRelease {
    OsRelease { id: id.into(), version_id: ver.into(), pretty: format!("{id} {ver}") }
}

fn pin_of(tarball: &str, sha: &str) -> Pin {
    Pin { tarball: tarball.into(), sha256: sha.into(), size: GOOD.len() as u64 }
}

fn sha_good() -> String {
    super::tests::hex(GOOD)
}

/// 測試專用的固定版本：x86_64 只有 ubuntu-22.04；ARM 表由呼叫端給
fn fixture(arm: &[(&str, &str)]) -> Pins {
    let mut linux = BTreeMap::new();
    linux.insert("ubuntu-22.04".to_string(), pin_of("wezterm-v1-asn.1.Ubuntu22.04.tar.xz", &sha_good()));
    let mut linux_aarch64 = BTreeMap::new();
    for (k, t) in arm {
        linux_aarch64.insert(k.to_string(), pin_of(t, &sha_good()));
    }
    Pins { version: "v1".into(), release_base: DOWNLOAD_BASE.into(), linux_tag: "wezterm-v1-asn.1".into(), linux, linux_aarch64 }
}

fn plan_with(pins: Pins, os: OsRelease, arch: &str) -> Plan<'static> {
    let mut p = plan("ubuntu", "22.04", &ok_check);
    p.pins = pins;
    p.os = os;
    p.arch = arch.into();
    p
}

/// 記下網址的假下載（成功時寫入 GOOD）
struct UrlHttp {
    urls: std::cell::RefCell<Vec<String>>,
}
impl Downloader for UrlHttp {
    async fn fetch(&self, url: &str, dest: &Path, _max: u64, _size: u64) -> Result<(), FetchError> {
        self.urls.borrow_mut().push(url.to_string());
        std::fs::write(dest, GOOD).unwrap();
        Ok(())
    }
}

const MSG_HINT: &str = "請用套件管理員安裝 wezterm，或設定 ASN_WEZTERM_DIR 指到已安裝的資料夾";

#[test]
fn _2863_x86_64_發行版對照與改前逐一相同_寫死的對照不讀新表() {
    // 改前的對照（寫死）：發行版 → 鍵；None＝不支援
    const BEFORE: [(&str, &str, Option<&str>); 12] = [
        ("ubuntu", "22.04", Some("ubuntu-22.04")),
        ("ubuntu", "24.04", Some("ubuntu-22.04")),
        ("ubuntu", "20.04", Some("ubuntu-20.04")),
        ("debian", "12", Some("debian-12")),
        ("debian", "11", Some("debian-11")),
        ("debian", "10", Some("debian-10")),
        ("ubuntu", "18.04", None),
        ("ubuntu", "26.04", None),
        ("debian", "13", None),
        ("debian", "9", None),
        ("fedora", "39", None),
        ("", "", None),
    ];
    let p = pins().unwrap();
    for (id, ver, want) in BEFORE {
        let got = pin_key(&p, &os(id, ver), "x86_64").map(|x| (x.key, x.arch));
        match want {
            Some(k) => assert_eq!(got, Ok((k, Arch::X86_64)), "{id} {ver}"),
            None => assert!(got.is_err(), "{id} {ver}"),
        }
    }
}

#[test]
fn _2863_x86_64_的_linux_表位元組不變_逐鍵比對現值() {
    // 這份快照就是 build/wezterm-pins.json 的 linux 表。換 WezTerm 版本（新的自建 release）時，同一張 PR 要一起更新這裡
    const SNAPSHOT: [(&str, &str, &str, u64); 5] = [
        ("ubuntu-22.04", "wezterm-20240203-110809-5046fc22-asn.4.Ubuntu22.04.tar.xz", "c057cdeed782e2f0cb18e94d0a8a28293441f74ad0dab8e2cd976da3e4926aa1", 15821164),
        ("ubuntu-20.04", "wezterm-20240203-110809-5046fc22-asn.4.Ubuntu20.04.tar.xz", "b45486476110c4c4754dcb3548a12485d4fa28cffc7d60c7bad9fcd05f323206", 15777640),
        ("debian-12", "wezterm-20240203-110809-5046fc22-asn.4.Debian12.tar.xz", "46949a6bf1ef0d748bd41cf64e9e482958610232e72dd83a6c3013a33653a99e", 15829624),
        ("debian-11", "wezterm-20240203-110809-5046fc22-asn.4.Debian11.tar.xz", "45c55778f8363e7dc4c88d4389c18362beea9acb1d808e0df8f13e7cfab5b602", 15747708),
        ("debian-10", "wezterm-20240203-110809-5046fc22-asn.4.Debian10.tar.xz", "3568854077374ac5ebe9228b40e19599d5c1a47ef0692bf1dbc751298df29ea8", 15715460),
    ];
    let p = pins().unwrap();
    assert_eq!(p.linux.len(), SNAPSHOT.len(), "linux 表的鍵不能多也不能少");
    for (k, tarball, sha, size) in SNAPSHOT {
        let got = p.linux.get(k).unwrap_or_else(|| panic!("缺 {k}"));
        assert_eq!((got.tarball.as_str(), got.sha256.as_str(), got.size), (tarball, sha, size), "{k}");
    }
}

#[test]
fn _2863_x86_64_安裝資料夾名稱與改前相同_不含架構() {
    let p = fixture(&[]);
    assert_eq!(install_stem(&p, Arch::X86_64).unwrap(), "v1-asn.1");
    assert_eq!(install_stem(&p, Arch::X86_64).unwrap(), build_stem(&p).unwrap(), "x86_64 的名稱就是改前的 build_stem");
    let real = pins().unwrap();
    assert_eq!(install_stem(&real, Arch::X86_64).unwrap(), build_stem(&real).unwrap());
    assert!(!install_stem(&real, Arch::X86_64).unwrap().contains("aarch64"));
}

#[tokio::test]
async fn _2863_x86_64_實際安裝的資料夾名稱與改前相同() {
    let base = tempfile::tempdir().unwrap();
    let http = FakeHttp::ok();
    let dir = ensure_with(&http, base.path(), false, NOW, &plan("ubuntu", "22.04", &ok_check)).await.unwrap();
    assert_eq!(dir, root_of(base.path()).join("v1-asn.1-ubuntu-22.04"));
}

#[test]
fn _2863_arm_表逐鍵比對現值() {
    // 這份快照就是 build/wezterm-pins.json 的 linux_aarch64 表。換 WezTerm 版本時，同一張 PR 要一起更新這裡
    const SNAPSHOT: [(&str, &str, &str, u64); 2] = [
        ("ubuntu-22.04", "wezterm-20240203-110809-5046fc22-asn.4.Ubuntu22.04.aarch64.tar.xz", "d8cdb9de751689cd2c71587e61f7574c631fbc47d35d4a7eaa98a41deb5077c3", 15190772),
        ("debian-12", "wezterm-20240203-110809-5046fc22-asn.4.Debian12.aarch64.tar.xz", "05b3fefdbf586432baa423e25595d11cccfa5207ed0295a3d73ee2a22a0313a5", 15172780),
    ];
    let p = pins().unwrap();
    assert_eq!(p.linux_aarch64.len(), SNAPSHOT.len(), "linux_aarch64 表的鍵不能多也不能少");
    for (k, tarball, sha, size) in SNAPSHOT {
        let got = p.linux_aarch64.get(k).unwrap_or_else(|| panic!("缺 {k}"));
        assert_eq!((got.tarball.as_str(), got.sha256.as_str(), got.size), (tarball, sha, size), "{k}");
    }
}

#[test]
fn _2863_aarch64_支援的發行版選到_arm_的鍵_真資料() {
    let p = pins().unwrap();
    for (id, ver, key) in [("ubuntu", "22.04", "ubuntu-22.04"), ("ubuntu", "24.04", "ubuntu-22.04"), ("debian", "12", "debian-12")] {
        for arch in ["aarch64", "arm64"] {
            let got = pin_key(&p, &os(id, ver), arch).unwrap();
            assert_eq!((got.key, got.arch), (key, Arch::Aarch64), "{id} {ver} {arch}");
            assert_eq!(got.pin.tarball, p.linux_aarch64[key].tarball);
            assert!(got.pin.tarball.ends_with(".aarch64.tar.xz"), "{}", got.pin.tarball);
        }
    }
}

#[tokio::test]
async fn _2863_aarch64_沒有包的發行版_白話錯誤_網路零次_不退回_x64_真資料() {
    for (id, ver) in [("ubuntu", "20.04"), ("debian", "11"), ("debian", "10")] {
        for arch in ["aarch64", "arm64"] {
            let p = pins().unwrap();
            assert!(pin_key(&p, &os(id, ver), "x86_64").is_ok(), "{id} {ver}：x64 有包，才驗得到「不退回」");
            let base = tempfile::tempdir().unwrap();
            let http = FakeHttp::ok();
            let e = ensure_with(&http, base.path(), false, NOW, &plan_with(p, os(id, ver), arch)).await.unwrap_err();
            assert_eq!(e.kind, FailKind::Unsupported, "{id} {ver} {arch}");
            assert!(e.detail.contains("還沒有支援") && e.detail.contains(arch) && e.detail.contains(MSG_HINT), "{}", e.detail);
            assert_eq!(http.calls.get(), 0, "{id} {ver} {arch}：不能連網");
        }
    }
}

#[tokio::test]
async fn _2863_aarch64_加空表_白話錯誤_網路零次() {
    for arch in ["aarch64", "arm64"] {
        let base = tempfile::tempdir().unwrap();
        let http = FakeHttp::ok();
        let e = ensure_with(&http, base.path(), false, NOW, &plan_with(fixture(&[]), os("ubuntu", "22.04"), arch)).await.unwrap_err();
        assert_eq!(e.kind, FailKind::Unsupported);
        assert!(e.detail.contains("還沒有支援") && e.detail.contains(MSG_HINT), "{}", e.detail);
        assert_eq!(http.calls.get(), 0, "{arch}：不能連網");
        assert!(!root_of(base.path()).join("v1-asn.1-aarch64-ubuntu-22.04").exists());
    }
}

#[tokio::test]
async fn _2863_aarch64_夾具表有鍵_選到_arm_表_網址帶_aarch64_資料夾名稱帶架構且不同於_x64() {
    let arm = [("ubuntu-22.04", "wezterm-v1-asn.1.Ubuntu22.04.aarch64.tar.xz"), ("debian-12", "wezterm-v1-asn.1.Debian12.aarch64.tar.xz")];
    for arch in ["aarch64", "arm64"] {
        let pins = fixture(&arm);
        let picked = pin_key(&pins, &os("ubuntu", "24.04"), arch).unwrap();
        assert_eq!((picked.key, picked.arch), ("ubuntu-22.04", Arch::Aarch64));
        assert_eq!(picked.pin.tarball, "wezterm-v1-asn.1.Ubuntu22.04.aarch64.tar.xz", "選的是 ARM 表的那包，不是 x64 的");
        let base = tempfile::tempdir().unwrap();
        let http = UrlHttp { urls: Default::default() };
        let dir = ensure_with(&http, base.path(), false, NOW, &plan_with(pins, os("ubuntu", "22.04"), arch)).await.unwrap();
        let urls = http.urls.borrow().clone();
        assert_eq!(urls, ["https://github.com/Yooliang/asn/releases/download/wezterm-v1-asn.1/wezterm-v1-asn.1.Ubuntu22.04.aarch64.tar.xz"]);
        assert_eq!(dir, root_of(base.path()).join("v1-asn.1-aarch64-ubuntu-22.04"));
        assert_ne!(dir, root_of(base.path()).join("v1-asn.1-ubuntu-22.04"), "不與 x64 共用資料夾");
        assert!(dir_usable(&dir));
    }
}

#[tokio::test]
async fn _2863_aarch64_夾具表缺該發行版的鍵_不下載_也不退回_x64_的檔() {
    // 夾具的 ARM 表只有 debian-12；系統是 ubuntu 22.04（x64 表有 ubuntu-22.04，但 ARM 不能退回去用）
    let pins = fixture(&[("debian-12", "wezterm-v1-asn.1.Debian12.aarch64.tar.xz")]);
    let base = tempfile::tempdir().unwrap();
    let http = FakeHttp::ok();
    let e = ensure_with(&http, base.path(), false, NOW, &plan_with(pins, os("ubuntu", "22.04"), "aarch64")).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Unsupported);
    assert!(e.detail.contains("還沒有支援"), "{}", e.detail);
    assert_eq!(http.calls.get(), 0, "缺鍵不能連網");
    // 同一份夾具、系統是 debian 12 就有
    let pins = fixture(&[("debian-12", "wezterm-v1-asn.1.Debian12.aarch64.tar.xz")]);
    assert_eq!(pin_key(&pins, &os("debian", "12"), "aarch64").unwrap().key, "debian-12");
}

#[tokio::test]
async fn _2863_aarch64_雜湊對不上_拒絕且不留檔() {
    let mut pins = fixture(&[("ubuntu-22.04", "wezterm-v1-asn.1.Ubuntu22.04.aarch64.tar.xz")]);
    pins.linux_aarch64.get_mut("ubuntu-22.04").unwrap().sha256 = "0".repeat(64);
    let base = tempfile::tempdir().unwrap();
    let http = FakeHttp::ok();
    let e = ensure_with(&http, base.path(), false, NOW, &plan_with(pins, os("ubuntu", "22.04"), "aarch64")).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Mismatch);
    assert!(e.detail.contains("雜湊不符"), "{}", e.detail);
    let root = root_of(base.path());
    let left: Vec<String> = std::fs::read_dir(&root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    assert!(left.iter().all(|n| n.ends_with(".json")), "只剩失敗紀錄，沒有安裝資料夾或殘留的暫存檔：{left:?}");
}

#[test]
fn _2863_其他處理器維持原本的白話錯誤() {
    let p = pins().unwrap();
    for arch in ["riscv64", "armv7l", "i686", "ppc64le", ""] {
        let e = pin_key(&p, &os("ubuntu", "22.04"), arch).unwrap_err();
        assert_eq!(e, format!("這台電腦的處理器（{arch}）還沒有支援自動取得終端程式，{MSG_HINT}"));
    }
}

#[test]
fn _2863_arm64_與_aarch64_兩種寫法都認() {
    assert_eq!(Arch::parse("aarch64"), Some(Arch::Aarch64));
    assert_eq!(Arch::parse("arm64"), Some(Arch::Aarch64));
    assert_eq!(Arch::parse("x86_64"), Some(Arch::X86_64));
    assert_eq!(Arch::parse("amd64"), None, "x86_64 的規則一字不改：只認 x86_64");
    let pins = fixture(&[("ubuntu-22.04", "wezterm-v1-asn.1.Ubuntu22.04.aarch64.tar.xz")]);
    for arch in ["aarch64", "arm64"] {
        assert_eq!(pin_key(&pins, &os("ubuntu", "22.04"), arch).unwrap().arch, Arch::Aarch64, "{arch}");
    }
}

#[test]
fn _2863_已取得清單依處理器分開_x64_看不到_arm_的資料夾() {
    let base = tempfile::tempdir().unwrap();
    let p = pins().unwrap();
    let root = base.path().join("ASN").join("wezterm");
    let x64 = root.join(format!("{}-ubuntu-22.04", install_stem(&p, Arch::X86_64).unwrap()));
    let arm = root.join(format!("{}-ubuntu-22.04", install_stem(&p, Arch::Aarch64).unwrap()));
    assert_ne!(x64, arm);
    for d in [&x64, &arm] {
        std::fs::create_dir_all(d).unwrap();
        for n in ["wezterm", "wezterm-mux-server"] {
            std::fs::write(d.join(n), b"x").unwrap();
        }
    }
    assert_eq!(fetched_dirs_for(base.path(), Arch::X86_64), vec![x64]);
    assert_eq!(fetched_dirs_for(base.path(), Arch::Aarch64), vec![arm]);
}
