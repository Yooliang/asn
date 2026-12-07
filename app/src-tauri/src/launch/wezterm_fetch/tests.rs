use super::*;

pub(crate) const GOOD: &[u8] = include_bytes!("../wezterm_fetch_fixtures/good.tar.xz");
const BADSYM: &[u8] = include_bytes!("../wezterm_fetch_fixtures/badsym.tar.xz");
/// `xz` 壓的 b"hello"（十六進位）
const HELLO_XZ_HEX: &str = "fd377a585a0000016922de360200210116000000742fe5a301000468656c6c6f0000000086a6103600011905bce8eccb9042990d010000000001595a";

fn hello_xz() -> Vec<u8> {
    (0..HELLO_XZ_HEX.len()).step_by(2).map(|i| u8::from_str_radix(&HELLO_XZ_HEX[i..i + 2], 16).unwrap()).collect()
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

pub(crate) fn ok_check(_: &Path) -> CheckResult {
    Ok(())
}

pub(crate) fn lim() -> Limits {
    Limits::default()
}

#[test]
fn pins_讀得懂_版本與探測腳本_windows_腳本一致() {
    let p = pins().unwrap();
    assert_eq!(p.version, "20240203-110809-5046fc22");
    for (k, pin) in &p.linux {
        assert!(pin.sha256.len() == 64 && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase()), "{k}");
        assert!(pin.tarball.starts_with(&format!("wezterm-{}-asn.", p.version)) && pin.tarball.ends_with(".tar.xz"), "{k}");
        assert!(pin.size > 1_000_000 && pin.size < 64 * MIB, "{k}");
        assert!(download_url(&p.release_base, &p.linux_tag, &pin.tarball).is_ok());
        assert!(pin.tarball.starts_with(&format!("{}.", p.linux_tag)), "{k}：檔名要以 tag 開頭");
    }
    // 探測腳本（CI）用同一組版本與雜湊，不能漂開
    let probe = include_str!("../../../../../build/wezterm/linux-wezterm-probe.sh");
    let u = &p.linux["ubuntu-22.04"];
    assert!(probe.contains(&format!("WEZTERM_VERSION='{}'", p.version)), "探測腳本的版本要等於 pins");
    assert!(probe.contains(&format!("TAR_SHA256='{}'", u.sha256)), "探測腳本的雜湊要等於 pins");
    assert!(probe.contains(&format!("WEZTERM_TAG='{}'", p.linux_tag)), "探測腳本的 tag 要等於 pins");
    assert!(probe.contains("github.com/Yooliang/asn/releases/download"), "探測腳本也取自建 release");
    assert!(!probe.contains("github.com/wezterm/wezterm"), "探測腳本不再取上游");
    build_stem(&p).expect("linux_tag 要是 wezterm-<版本>-asn.<N>");
    // Windows 的腳本讀同一份（版本、網址都不手抄）
    let mjs = include_str!("../../../../../build/fetch-wezterm.mjs");
    assert!(mjs.contains("wezterm-pins.json") && !mjs.contains(&p.version), "fetch-wezterm.mjs 不能再手抄版本");
    assert!(!mjs.contains("github.com/wez/") && !mjs.contains("githubusercontent.com/wez/"), "網址統一用 wezterm/wezterm，且放在 pins 裡");
    // 全部取自本 repo 自建 release
    assert_eq!(p.release_base, DOWNLOAD_BASE);
}

#[test]
fn 網址只組官方_github_前綴_檔名不合法就拒絕() {
    assert_eq!(download_url(DOWNLOAD_BASE, "v1", "a.tar.xz").unwrap(), "https://github.com/Yooliang/asn/releases/download/v1/a.tar.xz");
    for bad in ["", "../x", "a/b", "a b", "a?b", "a#b", "a%2f"] {
        assert!(download_url(DOWNLOAD_BASE, "v1", bad).is_err(), "{bad}");
        assert!(download_url(DOWNLOAD_BASE, bad, "a.tar.xz").is_err(), "{bad}");
    }
    // pins 裡的基底網址被改成別處也不行
    assert!(download_url("https://example.com/x", "v1", "a.tar.xz").is_err());
    assert!(download_url("https://github.com/wez/wezterm/releases/download", "v1", "a.tar.xz").is_err());
    // 上游官方的下載路徑現在不接受了
    assert!(download_url("https://github.com/wezterm/wezterm/releases/download", "v1", "a.tar.xz").is_err());
    for ok in ["github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com"] {
        assert!(allowed_redirect_host(ok), "{ok}");
    }
    for bad in ["evilgithub.com", "github.com.evil.com", "example.com", "githubusercontent.com.evil.io", ""] {
        assert!(!allowed_redirect_host(bad), "{bad}");
    }
}

#[test]
fn os_release_讀_id_版本_名稱_對應表() {
    let t = "# c\nNAME=\"Ubuntu\"\nID=ubuntu\nID_LIKE=debian\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\n";
    let o = parse_os_release(t);
    assert_eq!((o.id.as_str(), o.version_id.as_str(), o.pretty.as_str()), ("ubuntu", "24.04", "Ubuntu 24.04.1 LTS"));
    let p = pins().unwrap();
    let key = |id: &str, v: &str| pin_key(&p, &OsRelease { id: id.into(), version_id: v.into(), pretty: format!("{id} {v}") }, "x86_64").map(|p| p.key);
    assert_eq!(key("ubuntu", "22.04"), Ok("ubuntu-22.04"));
    assert_eq!(key("ubuntu", "24.04"), Ok("ubuntu-22.04"));
    assert_eq!(key("ubuntu", "20.04"), Ok("ubuntu-20.04"));
    assert_eq!(key("debian", "12"), Ok("debian-12"));
    assert_eq!(key("debian", "11"), Ok("debian-11"));
    assert_eq!(key("debian", "10"), Ok("debian-10"));
    for k in ["ubuntu-22.04", "ubuntu-20.04", "debian-12", "debian-11", "debian-10"] {
        assert!(p.linux.contains_key(k), "{k}");
    }
    let e = key("fedora", "39").unwrap_err();
    assert!(e.contains("fedora 39") && e.contains("套件管理員") && e.contains("ASN_WEZTERM_DIR"), "{e}");
    assert!(key("ubuntu", "18.04").is_err());
    let e = pin_key(&p, &parse_os_release(""), "x86_64").unwrap_err();
    assert!(e.contains("不明的發行版"), "{e}");
    assert!(pin_key(&p, &OsRelease { id: "ubuntu".into(), version_id: "20.04".into(), pretty: String::new() }, "aarch64").unwrap_err().contains("aarch64"), "ARM 沒有 20.04 的包：還沒有支援");
}

#[test]
fn 磁碟空間_換算_不夠就擋_查不到放行() {
    assert_eq!(avail_bytes(4096, 512, 1000), 4_096_000);
    assert_eq!(avail_bytes(0, 512, 1000), 512_000, "沒有 frsize 用 bsize");
    assert_eq!(avail_bytes(u64::MAX, 1, 2), u64::MAX, "不溢位");
    assert!(check_space(Some(100 * MIB), NEED_FREE).unwrap_err().contains("磁碟空間不夠"));
    assert!(check_space(Some(NEED_FREE), NEED_FREE).is_ok());
    assert!(check_space(None, NEED_FREE).is_ok());
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
#[test]
fn 磁碟空間_statvfs_真的讀得到_不存在的路徑是_none() {
    assert_eq!(std::mem::size_of::<StatVfs>(), 112, "和 glibc／musl 的 struct statvfs 一樣大");
    let d = tempfile::tempdir().unwrap();
    let free = free_bytes(d.path()).expect("暫存資料夾所在的檔案系統查得到");
    assert!(free > 0 && free < (1u64 << 60), "{free}");
    assert_eq!(free_bytes(&d.path().join("不存在")), None);
    assert_eq!(free_bytes(Path::new("/proc/self/不存在")), None);
}

#[test]
fn 要不要去取_只在開了_沒明講關_找不到時() {
    assert!(should_fetch(true, None, None, false));
    assert!(should_fetch(false, None, Some("1"), false), "環境變數明講開");
    assert!(!should_fetch(false, None, None, false), "沒開絕不連網");
    assert!(!should_fetch(true, None, None, true), "找得到就不取");
    assert!(!should_fetch(true, None, Some("0"), false));
    assert!(!should_fetch(true, Some("0"), None, false));
}

#[test]
fn 失敗原因_缺函式庫點名() {
    let e = explain_run_failure("./wezterm: error while loading shared libraries: libssl.so.1.1: cannot open shared object file: No such file or directory");
    assert!(e.contains("libssl.so.1.1") && e.contains("套件管理員"), "{e}");
    assert!(explain_run_failure("libssl.so.3 not found").contains("libssl"));
    assert!(explain_run_failure("boom").contains("跑不起來"));
}

#[test]
fn xz_解壓縮_有大小上限() {
    let mut out = Vec::new();
    lzma_rs::xz_decompress(&mut std::io::Cursor::new(hello_xz()), &mut Capped { inner: &mut out, left: 5, write_failed: false }).unwrap();
    assert_eq!(out, b"hello");
    let mut out = Vec::new();
    let e = lzma_rs::xz_decompress(&mut std::io::Cursor::new(hello_xz()), &mut Capped { inner: &mut out, left: 4, write_failed: false }).unwrap_err();
    assert!(e.to_string().contains("上限"), "{e}");
}

#[test]
fn 取出成員_只收兩個一般檔案_略過其他_連結被略過() {
    let d = tempfile::tempdir().unwrap();
    let mut raw = Vec::new();
    lzma_rs::xz_decompress(&mut std::io::Cursor::new(GOOD), &mut raw).unwrap();
    extract_members(std::io::Cursor::new(raw), d.path(), &lim()).unwrap();
    assert!(dir_usable(d.path()));
    let mut names: Vec<String> = std::fs::read_dir(d.path()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    assert_eq!(names, ["wezterm", "wezterm-mux-server"], "不取 gui、不取連結");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(d.path().join("wezterm")).unwrap().permissions().mode() & 0o777, 0o755);
    }
}

#[test]
fn 取出成員_要的成員是連結_缺成員_超過上限都中止() {
    let mut raw = Vec::new();
    lzma_rs::xz_decompress(&mut std::io::Cursor::new(BADSYM), &mut raw).unwrap();
    let d = tempfile::tempdir().unwrap();
    let e = extract_members(std::io::Cursor::new(&raw), d.path(), &lim()).unwrap_err();
    assert!(e.contains("不是一般檔案"), "{e}");
    let mut good = Vec::new();
    lzma_rs::xz_decompress(&mut std::io::Cursor::new(GOOD), &mut good).unwrap();
    let tiny = Limits { max_member: 8, ..lim() };
    assert!(extract_members(std::io::Cursor::new(&good), tempfile::tempdir().unwrap().path(), &tiny).unwrap_err().contains("大小不合理"));
    let few = Limits { max_entries: 2, ..lim() };
    assert!(extract_members(std::io::Cursor::new(&good), tempfile::tempdir().unwrap().path(), &few).unwrap_err().contains("成員太多"));
    let total = Limits { max_total: 30, ..lim() };
    assert!(extract_members(std::io::Cursor::new(&good), tempfile::tempdir().unwrap().path(), &total).unwrap_err().contains("總量"));
    // 只有一個要的成員 → 缺另一個
    let mut b = tar::Builder::new(Vec::new());
    let mut h = tar::Header::new_gnu();
    h.set_size(1);
    h.set_cksum();
    b.append_data(&mut h, "wezterm", &b"x"[..]).unwrap();
    let e = extract_members(std::io::Cursor::new(b.into_inner().unwrap()), tempfile::tempdir().unwrap().path(), &lim()).unwrap_err();
    assert!(e.contains("找不到 wezterm-mux-server"), "{e}");
    // 路徑穿越不算要的成員
    assert_eq!(wanted_name(Path::new("./wezterm")), Some("wezterm"));
    assert_eq!(wanted_name(Path::new("../wezterm")), None);
    assert_eq!(wanted_name(Path::new("/wezterm")), None);
    assert_eq!(wanted_name(Path::new("wezterm-gui")), None);
    // 上游舊包的巢狀路徑現在不算要的成員
    assert_eq!(wanted_name(Path::new("wezterm/usr/bin/wezterm")), None);
}

#[test]
fn 安裝_大小與雜湊都對_全程成功_暫存放進正式位置() {
    let root = tempfile::tempdir().unwrap();
    let tmp = make_tmp(root.path()).unwrap();
    let tarball = tmp.0.join("download.tar.xz");
    std::fs::write(&tarball, GOOD).unwrap();
    let fin = root.path().join("v-key");
    install_tarball(&tarball, &hex(GOOD), GOOD.len() as u64, &tmp.0, &fin, &lim(), &ok_check).unwrap();
    assert!(dir_usable(&fin));
    drop(tmp);
    let left: Vec<String> = std::fs::read_dir(root.path()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    assert_eq!(left, ["v-key"], "暫存資料夾清掉了");
}

#[test]
fn 安裝_大小不符_當失敗_刪檔_什麼都不執行() {
    let root = tempfile::tempdir().unwrap();
    let fin = root.path().join("v-key");
    {
        let tmp = make_tmp(root.path()).unwrap();
        let tarball = tmp.0.join("download.tar.xz");
        std::fs::write(&tarball, GOOD).unwrap();
        // 雜湊是對的，只有大小不符：也要失敗（和雜湊不符同樣處理）。實際比預期長＝檔案不是我們要的
        let e = install_tarball(&tarball, &hex(GOOD), GOOD.len() as u64 - 1, &tmp.0, &fin, &lim(), &|_: &Path| panic!("大小不符不可以執行任何東西")).unwrap_err();
        assert_eq!(e.kind, FailKind::Mismatch, "大小超過算檔案不符");
        assert!(e.detail.contains("大小不符"), "{}", e.detail);
        assert!(!tarball.exists(), "刪掉下載的檔");
    }
    assert!(!fin.exists());
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0, "暫存資料夾清掉了");
}

#[test]
fn 安裝_雜湊不符_刪檔報錯_什麼都沒裝_暫存清乾淨() {
    let root = tempfile::tempdir().unwrap();
    let fin = root.path().join("v-key");
    {
        let tmp = make_tmp(root.path()).unwrap();
        let tarball = tmp.0.join("download.tar.xz");
        std::fs::write(&tarball, GOOD).unwrap();
        let e = install_tarball(&tarball, &"0".repeat(64), GOOD.len() as u64, &tmp.0, &fin, &lim(), &|_: &Path| panic!("雜湊不符不可以執行任何東西")).unwrap_err();
        assert_eq!(e.kind, FailKind::Mismatch);
        assert!(e.detail.contains("雜湊不符"), "{}", e.detail);
        assert!(!tarball.exists(), "刪掉下載的檔");
    }
    assert!(!fin.exists());
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0, "暫存資料夾清掉了");
}

#[test]
fn 安裝_解壓縮壞掉_檢查失敗_都不留東西_分類正確() {
    let root = tempfile::tempdir().unwrap();
    let fin = root.path().join("v-key");
    let junk = b"not an xz file at all, but with a known hash".to_vec();
    {
        let tmp = make_tmp(root.path()).unwrap();
        let tarball = tmp.0.join("download.tar.xz");
        std::fs::write(&tarball, &junk).unwrap();
        let e = install_tarball(&tarball, &hex(&junk), junk.len() as u64, &tmp.0, &fin, &lim(), &ok_check).unwrap_err();
        assert_eq!(e.kind, FailKind::Mismatch);
        assert!(e.detail.contains("解壓縮失敗"), "{}", e.detail);
    }
    {
        let tmp = make_tmp(root.path()).unwrap();
        let tarball = tmp.0.join("download.tar.xz");
        std::fs::write(&tarball, GOOD).unwrap();
        let e = install_tarball(&tarball, &hex(GOOD), GOOD.len() as u64, &tmp.0, &fin, &lim(), &|_: &Path| Err("缺少系統函式庫 libssl.so.3，請用套件管理員安裝後再試".to_string().into())).unwrap_err();
        assert_eq!(e.kind, FailKind::Unrunnable);
        assert!(e.detail.contains("libssl"), "{}", e.detail);
    }
    assert!(!fin.exists());
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0, "暫存資料夾清掉了");
}

#[tokio::test]
async fn 下載失敗_連不上_暫存資料夾也清掉_分類是網路() {
    let root = tempfile::tempdir().unwrap();
    let fin = root.path().join("v-key");
    let pin = Pin { tarball: "x.tar.xz".into(), sha256: "0".repeat(64), size: 10 };
    let e = fetch_into(&RealHttp, root.path(), "https://127.0.0.1:1/x.tar.xz", &pin, &fin, &lim(), &ok_check).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Network);
    assert!(e.detail.contains("下載失敗"), "{}", e.detail);
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0, "暫存資料夾清掉了");
}

#[test]
fn 過期的暫存資料夾被清_新的不動() {
    let root = tempfile::tempdir().unwrap();
    let fresh = root.path().join(".tmp-1-1");
    std::fs::create_dir(&fresh).unwrap();
    clean_stale(root.path());
    assert!(fresh.exists(), "剛建的不能清（可能有人正在下載）");
}

// ---------- 失敗紀錄與退避 ----------

/// 假的下載：數被呼叫幾次；成功時寫入 GOOD
pub(crate) struct FakeHttp {
    pub(crate) calls: std::cell::Cell<usize>,
    fail: Option<(FailKind, &'static str)>,
}
impl FakeHttp {
    pub(crate) fn ok() -> Self {
        FakeHttp { calls: std::cell::Cell::new(0), fail: None }
    }
    fn failing(kind: FailKind) -> Self {
        FakeHttp { calls: std::cell::Cell::new(0), fail: Some((kind, "假的失敗（含 https://example.invalid/x 與錯誤碼 7）")) }
    }
}
impl Downloader for FakeHttp {
    async fn fetch(&self, _url: &str, dest: &Path, _max: u64, _size: u64) -> Result<(), FetchError> {
        self.calls.set(self.calls.get() + 1);
        match self.fail {
            Some((k, d)) => Err(FetchError::new(k, d)),
            None => {
                std::fs::write(dest, GOOD).unwrap();
                Ok(())
            }
        }
    }
}

pub(crate) const NOW: u64 = 1_800_000_000_000;
pub(crate) const HOUR: u64 = 3_600_000;

pub(crate) fn plan(os_id: &str, os_ver: &str, check: &'static dyn Fn(&Path) -> CheckResult) -> Plan<'static> {
    let mut linux = std::collections::BTreeMap::new();
    linux.insert("ubuntu-22.04".to_string(), Pin { tarball: "wezterm-v1.Ubuntu22.04.tar.xz".into(), sha256: hex(GOOD), size: GOOD.len() as u64 });
    let pins = Pins { version: "v1".into(), release_base: DOWNLOAD_BASE.into(), linux_tag: "wezterm-v1-asn.1".into(), linux, linux_aarch64: std::collections::BTreeMap::new() };
    Plan { pins, os: OsRelease { id: os_id.into(), version_id: os_ver.into(), pretty: format!("{os_id} {os_ver}") }, arch: "x86_64".into(), check, lim: lim() }
}

fn ubuntu() -> Plan<'static> {
    plan("ubuntu", "22.04", &ok_check)
}

pub(crate) fn root_of(base: &Path) -> PathBuf {
    base.join("ASN").join("wezterm")
}

#[test]
fn 失敗紀錄_讀寫清除_看不懂的當沒有() {
    let d = tempfile::tempdir().unwrap();
    assert_eq!(read_fail(d.path()), None);
    write_fail(d.path(), FailKind::Disk, 123);
    assert_eq!(read_fail(d.path()), Some((FailKind::Disk, 123)));
    std::fs::write(d.path().join(STATE_FILE), "壞的").unwrap();
    assert_eq!(read_fail(d.path()), None);
    write_fail(d.path(), FailKind::Network, 5);
    clear_fail(d.path());
    assert_eq!(read_fail(d.path()), None);
    for k in [FailKind::Network, FailKind::Disk, FailKind::Mismatch, FailKind::Unsupported, FailKind::Unrunnable, FailKind::Other] {
        assert_eq!(FailKind::parse(k.as_str()), k);
    }
    assert_eq!(FailKind::parse("不認得"), FailKind::Other);
}

#[test]
fn 退避時間_一天內算在退避_剛好一天就過期_時鐘被調過也會過期() {
    assert!(backoff_active(NOW, NOW));
    assert!(backoff_active(NOW - 23 * HOUR, NOW));
    assert!(!backoff_active(NOW - 24 * HOUR, NOW));
    assert!(!backoff_active(NOW - 48 * HOUR, NOW));
    assert!(backoff_active(NOW + HOUR, NOW), "紀錄在不久的未來：保守當作還在退避");
    assert!(!backoff_active(NOW + 48 * HOUR, NOW), "紀錄在很久以後的未來：時鐘被調過，不能永遠不重下");
}

#[tokio::test]
async fn 退避期間不連網_完全沒有呼叫下載() {
    let base = tempfile::tempdir().unwrap();
    let root = root_of(base.path());
    write_fail(&root, FailKind::Network, NOW - HOUR);
    let http = FakeHttp::ok();
    let e = ensure_with(&http, base.path(), false, NOW, &ubuntu()).await.unwrap_err();
    assert!(e.skipped && e.kind == FailKind::Network, "{e:?}");
    assert_eq!(http.calls.get(), 0, "退避期間不能呼叫下載");
    assert_eq!(read_fail(&root), Some((FailKind::Network, NOW - HOUR)), "沒有連網，就不更新紀錄");
    assert!(!root.join(".tmp-0").exists() && std::fs::read_dir(&root).unwrap().flatten().all(|e| e.file_name() == STATE_FILE), "也沒有建暫存資料夾");
}

#[tokio::test]
async fn 退避過了一天_會再去取() {
    let base = tempfile::tempdir().unwrap();
    write_fail(&root_of(base.path()), FailKind::Network, NOW - 25 * HOUR);
    let http = FakeHttp::ok();
    let dir = ensure_with(&http, base.path(), false, NOW, &ubuntu()).await.unwrap();
    assert_eq!(http.calls.get(), 1);
    assert!(dir_usable(&dir));
}

#[tokio::test]
async fn 舊命名_上游版_的資料夾不沿用_會去取自建版() {
    let base = tempfile::tempdir().unwrap();
    let root = root_of(base.path());
    let old = root.join("v1-ubuntu-22.04");
    std::fs::create_dir_all(&old).unwrap();
    for n in ["wezterm", "wezterm-mux-server"] {
        std::fs::write(old.join(n), b"old").unwrap();
    }
    assert!(dir_usable(&old));
    let http = FakeHttp::ok();
    let dir = ensure_with(&http, base.path(), false, NOW, &ubuntu()).await.unwrap();
    assert_eq!(http.calls.get(), 1, "舊命名的資料夾不能當成已安裝");
    assert_eq!(dir, root.join("v1-asn.1-ubuntu-22.04"));
    assert_eq!(std::fs::read(dir.join("wezterm")).unwrap(), b"#!/bin/sh
echo wezterm
", "裝的是新包的內容");
    // 第二次就沿用新的
    assert_eq!(ensure_with(&http, base.path(), false, NOW, &ubuntu()).await.unwrap(), dir);
    assert_eq!(http.calls.get(), 1);
}

#[test]
fn 已取得清單只認帶_asn_編號的資料夾() {
    let base = tempfile::tempdir().unwrap();
    let p = pins().unwrap();
    let root = base.path().join("ASN").join("wezterm");
    let new = root.join(format!("{}-ubuntu-22.04", build_stem(&p).unwrap()));
    let old = root.join(format!("{}-ubuntu-22.04", p.version));
    for d in [&new, &old] {
        std::fs::create_dir_all(d).unwrap();
        for n in ["wezterm", "wezterm-mux-server"] {
            std::fs::write(d.join(n), b"x").unwrap();
        }
    }
    assert_eq!(fetched_dirs_for(base.path(), Arch::X86_64), vec![new]);
}

#[test]
fn tag_要是_wezterm_版本_asn_數字() {
    let mk = |t: &str| Pins { version: "v1".into(), release_base: DOWNLOAD_BASE.into(), linux_tag: t.into(), linux: std::collections::BTreeMap::new(), linux_aarch64: std::collections::BTreeMap::new() };
    assert_eq!(build_stem(&mk("wezterm-v1-asn.12")).unwrap(), "v1-asn.12");
    for bad in ["", "v1-asn.1", "wezterm-v1", "wezterm-v1-asn.", "wezterm-v1-asn.x", "wezterm-v2-asn.1", "wezterm-v1-asn.1-x", "wezterm-v1-asn.1/.."] {
        assert!(build_stem(&mk(bad)).is_err(), "{bad}");
    }
}

#[tokio::test]
async fn 按重試_忽略退避馬上連網() {
    let base = tempfile::tempdir().unwrap();
    let root = root_of(base.path());
    write_fail(&root, FailKind::Disk, NOW - HOUR);
    let http = FakeHttp::ok();
    let dir = ensure_with(&http, base.path(), true, NOW, &ubuntu()).await.unwrap();
    assert_eq!(http.calls.get(), 1, "force＝重試：退避期間也連網");
    assert!(dir_usable(&dir));
}

#[tokio::test]
async fn 失敗會記下分類與時間_之後一天內不再連網_重試才再連() {
    let base = tempfile::tempdir().unwrap();
    let root = root_of(base.path());
    let http = FakeHttp::failing(FailKind::Network);
    let e = ensure_with(&http, base.path(), false, NOW, &ubuntu()).await.unwrap_err();
    assert!(!e.skipped && e.kind == FailKind::Network);
    assert_eq!(http.calls.get(), 1);
    assert_eq!(read_fail(&root), Some((FailKind::Network, NOW)), "記下分類與時間");
    // 一天內自動再試：不連網
    let e = ensure_with(&http, base.path(), false, NOW + 2 * HOUR, &ubuntu()).await.unwrap_err();
    assert!(e.skipped);
    assert_eq!(http.calls.get(), 1, "退避期間沒有再連網");
    // 本人按重試：連網（這次還是失敗，紀錄更新成新的時間）
    let e = ensure_with(&http, base.path(), true, NOW + 3 * HOUR, &ubuntu()).await.unwrap_err();
    assert!(!e.skipped);
    assert_eq!(http.calls.get(), 2);
    assert_eq!(read_fail(&root), Some((FailKind::Network, NOW + 3 * HOUR)));
    // 滿一天之後自動再試
    let _ = ensure_with(&http, base.path(), false, NOW + 3 * HOUR + 25 * HOUR, &ubuntu()).await;
    assert_eq!(http.calls.get(), 3);
}

#[tokio::test]
async fn 各種原因都記得下來_不支援的發行版也一樣不連網() {
    // 下載階段的磁碟問題、檔案不符
    for kind in [FailKind::Disk, FailKind::Mismatch, FailKind::Other] {
        let base = tempfile::tempdir().unwrap();
        let http = FakeHttp::failing(kind);
        ensure_with(&http, base.path(), false, NOW, &ubuntu()).await.unwrap_err();
        assert_eq!(read_fail(&root_of(base.path())), Some((kind, NOW)));
    }
    // 取得後跑不起來
    let base = tempfile::tempdir().unwrap();
    static BAD_CHECK: fn(&Path) -> CheckResult = |_| Err(CheckFail { log: "缺少系統函式庫 libssl.so.3（stderr 片段）".to_string(), lib: Some("libssl.so.3".to_string()) });
    let http = FakeHttp::ok();
    let e = ensure_with(&http, base.path(), false, NOW, &plan("ubuntu", "22.04", &BAD_CHECK)).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Unrunnable);
    assert_eq!(read_fail(&root_of(base.path())), Some((FailKind::Unrunnable, NOW)));
    assert!(!root_of(base.path()).join("v1-asn.1-ubuntu-22.04").exists(), "跑不起來的不留在正式位置");
    // 不支援的發行版：不連網
    let base = tempfile::tempdir().unwrap();
    let http = FakeHttp::ok();
    let e = ensure_with(&http, base.path(), false, NOW, &plan("fedora", "39", &ok_check)).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Unsupported);
    assert_eq!(http.calls.get(), 0);
    assert_eq!(read_fail(&root_of(base.path())), Some((FailKind::Unsupported, NOW)));
}

#[tokio::test]
async fn 成功會清掉失敗紀錄() {
    let base = tempfile::tempdir().unwrap();
    let root = root_of(base.path());
    write_fail(&root, FailKind::Network, NOW - 30 * HOUR);
    let http = FakeHttp::ok();
    ensure_with(&http, base.path(), false, NOW, &ubuntu()).await.unwrap();
    assert_eq!(read_fail(&root), None, "取得成功：失敗紀錄清掉");
    // 已經取得過：直接沿用，也不留舊的失敗紀錄，而且不連網
    write_fail(&root, FailKind::Disk, NOW);
    let http2 = FakeHttp::ok();
    ensure_with(&http2, base.path(), false, NOW + HOUR, &ubuntu()).await.unwrap();
    assert_eq!(http2.calls.get(), 0);
    assert_eq!(read_fail(&root), None);
}

#[test]
fn 設定頁狀態_取得中_失敗_沒事() {
    let st = |state: &'static str, kind: &'static str| FetchStatus { state, kind, detail: String::new() };
    assert_eq!(status_from(true, Some(FailKind::Disk), false), st("fetching", ""));
    assert_eq!(status_from(false, Some(FailKind::Disk), false), st("failed", "disk"));
    assert_eq!(status_from(false, Some(FailKind::Network), true), st("", ""), "已經有可用的：不顯示舊的失敗");
    assert_eq!(status_from(false, None, false), st("", ""));
}

#[test]
fn 安裝_實際比預期短_算網路_不是檔案不符() {
    let root = tempfile::tempdir().unwrap();
    let tmp = make_tmp(root.path()).unwrap();
    let tarball = tmp.0.join("download.tar.xz");
    std::fs::write(&tarball, GOOD).unwrap();
    let e = install_tarball(&tarball, &hex(GOOD), GOOD.len() as u64 + 1, &tmp.0, &root.path().join("v-key"), &lim(), &|_: &Path| panic!("不完整不可以執行任何東西")).unwrap_err();
    assert_eq!(e.kind, FailKind::Network, "沒下載完整：網路");
    assert!(!tarball.exists());
}

#[test]
fn 大小對但雜湊錯_算檔案不符() {
    let root = tempfile::tempdir().unwrap();
    let tmp = make_tmp(root.path()).unwrap();
    let tarball = tmp.0.join("download.tar.xz");
    std::fs::write(&tarball, GOOD).unwrap();
    let e = install_tarball(&tarball, &"f".repeat(64), GOOD.len() as u64, &tmp.0, &root.path().join("v-key"), &lim(), &ok_check).unwrap_err();
    assert_eq!(e.kind, FailKind::Mismatch);
}

/// 本機假伺服器：照 `script` 回一段原始 HTTP 回應就關線。回網址
fn serve_once(script: Vec<u8>) -> String {
    use std::io::Read as _;
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        if let Ok((mut c, _)) = listener.accept() {
            let mut buf = [0u8; 2048];
            let _ = c.read(&mut buf);
            let _ = c.write_all(&script);
            let _ = c.flush();
        }
    });
    format!("http://127.0.0.1:{port}/x.tar.xz")
}

fn http_ok(headers: &str, body: &[u8]) -> Vec<u8> {
    let mut v = format!("HTTP/1.1 200 OK\r\n{headers}Connection: close\r\n\r\n").into_bytes();
    v.extend_from_slice(body);
    v
}

#[tokio::test]
async fn 下載_連線中途斷掉_長度不足_算網路() {
    let d = tempfile::tempdir().unwrap();
    // 說有 100 位元組，只送 40 就關線
    let url = serve_once(http_ok("Content-Length: 100\r\n", &[7u8; 40]));
    let e = download(&url, &d.path().join("a"), MIB, 100).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Network, "{}", e.detail);
    // 分段傳輸（沒有 Content-Length）正常結束，但實收只有 30，比預期的 40 短
    let mut chunked = b"1e\r\n".to_vec();
    chunked.extend([7u8; 30]);
    chunked.extend(b"\r\n0\r\n\r\n");
    let url = serve_once(http_ok("Transfer-Encoding: chunked\r\n", &chunked));
    let e = download(&url, &d.path().join("b"), MIB, 40).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Network, "實收比預期短：{}", e.detail);
    assert!(e.detail.contains("下載中斷"), "{}", e.detail);
}

#[tokio::test]
async fn 下載_伺服器宣告的長度不對_或實收超過預期_算檔案不符() {
    let d = tempfile::tempdir().unwrap();
    // 伺服器說 50，預期 40：宣告就不對，還沒下載就中止
    let url = serve_once(http_ok("Content-Length: 50\r\n", &[7u8; 50]));
    let e = download(&url, &d.path().join("a"), MIB, 40).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Mismatch, "{}", e.detail);
    // 沒宣告長度（分段傳輸），實收 60 超過預期 40
    let url = serve_once(http_ok("Transfer-Encoding: chunked\r\n", format!("3c\r\n{}\r\n0\r\n\r\n", "x".repeat(60)).as_bytes()));
    let e = download(&url, &d.path().join("b"), MIB, 40).await.unwrap_err();
    assert_eq!(e.kind, FailKind::Mismatch, "實收比預期長：{}", e.detail);
    // 長度剛好：成功，內容完整
    let url = serve_once(http_ok("Content-Length: 40\r\n", &[9u8; 40]));
    download(&url, &d.path().join("c"), MIB, 40).await.unwrap();
    assert_eq!(std::fs::read(d.path().join("c")).unwrap(), vec![9u8; 40]);
}

#[test]
fn 缺少的函式庫名_從_stderr_解析_過濾_只留安全字元() {
    let e = "/x/wezterm: error while loading shared libraries: libssl.so.3: cannot open shared object file: No such file or directory";
    assert_eq!(parse_missing_lib(e), Some("libssl.so.3".to_string()));
    assert_eq!(parse_missing_lib("error while loading shared libraries: libz.so.1: cannot open"), Some("libz.so.1".to_string()));
    assert_eq!(parse_missing_lib("error while loading shared libraries: libstdc++.so.6: x"), Some("libstdc++.so.6".to_string()));
    assert_eq!(parse_missing_lib("boom"), None, "看不懂就沒有");
    // 怪字元、路徑、空白、控制字元、太長：全部不要
    for bad in ["/usr/lib/libssl.so.3", "libssl.so.3 && rm -rf", "lib<script>.so", "lib\nssl", "../libssl.so.3", "", " ", "-libssl", ".so", "libé.so.1"] {
        assert_eq!(sanitize_lib_name(bad), None, "{bad:?}");
        assert_eq!(parse_missing_lib(&format!("error while loading shared libraries: {bad}: x")), None, "{bad:?}");
    }
    assert_eq!(sanitize_lib_name(&format!("lib{}.so.1", "a".repeat(LIB_NAME_MAX))), None, "太長");
    assert_eq!(sanitize_lib_name(&format!("l{}", "a".repeat(LIB_NAME_MAX - 1))), Some(format!("l{}", "a".repeat(LIB_NAME_MAX - 1))), "剛好上限");
    // 解析不出名字：維持原本那句
    assert!(explain_run_failure("boom").contains("跑不起來"));
    assert!(explain_run_failure("error while loading shared libraries: /bad path: x").contains("跑不起來"));
}

#[tokio::test]
async fn 缺函式庫的名稱會記進失敗紀錄_帶到狀態_stderr_原文不進狀態() {
    let base = tempfile::tempdir().unwrap();
    let root = root_of(base.path());
    static BAD_CHECK: fn(&Path) -> CheckResult = |_| Err(CheckFail { log: "wezterm：缺少系統函式庫 libssl.so.3（輸出：/secret/path/wezterm: error while loading…）".to_string(), lib: Some("libssl.so.3".to_string()) });
    let http = FakeHttp::ok();
    let e = ensure_with(&http, base.path(), false, NOW, &plan("ubuntu", "22.04", &BAD_CHECK)).await.unwrap_err();
    assert_eq!((e.kind, e.lib.as_deref()), (FailKind::Unrunnable, Some("libssl.so.3")));
    assert!(e.detail.contains("/secret/path"), "原文只在 log 的細節裡");
    assert_eq!(read_fail_lib(&root), Some("libssl.so.3".to_string()));
    let record = std::fs::read_to_string(root.join(STATE_FILE)).unwrap();
    assert!(!record.contains("secret"), "紀錄檔不存 stderr 原文：{record}");
    // 檔案被改壞：讀出來再過濾，怪字不會帶到畫面
    std::fs::write(root.join(STATE_FILE), r#"{"kind":"unrunnable","at_ms":1,"lib":"x; rm -rf /"}"#).unwrap();
    assert_eq!(read_fail_lib(&root), None);
    assert_eq!(read_fail(&root), Some((FailKind::Unrunnable, 1)));
    // 舊版沒有 lib 欄的紀錄照讀
    std::fs::write(root.join(STATE_FILE), r#"{"kind":"disk","at_ms":2}"#).unwrap();
    assert_eq!(read_fail(&root), Some((FailKind::Disk, 2)));
    assert_eq!(read_fail_lib(&root), None);
    // 成功就清掉（含 lib）
    write_fail_with(&root, FailKind::Unrunnable, NOW, Some("libssl.so.3"));
    let ok = ensure_with(&FakeHttp::ok(), base.path(), true, NOW, &ubuntu()).await;
    assert!(ok.is_ok());
    assert_eq!(read_fail_lib(&root), None);
}

/// 真的連 GitHub 取得固定版本（要網路，預設不跑；CI 的 headless-test 明跑）：
/// 空的資料夾 → ensure → 兩個檔都在 → 再呼叫一次直接沿用 → locate 找得到（ASN_WEZTERM_DIR 沒設、PATH 沒有 wezterm）。
/// `XDG_DATA_HOME` 由呼叫端指定好（CI 後面的步驟要用同一個位置）
#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore]
async fn linux_real_fetch_wezterm() {
    let base = PathBuf::from(std::env::var_os("XDG_DATA_HOME").expect("要設 XDG_DATA_HOME 指到空的資料夾"));
    assert!(fetched_dirs(&base).is_empty(), "要從空的開始");
    let dir = ensure(&base, false).await.expect("取得 WezTerm");
    assert!(dir_usable(&dir), "{dir:?}");
    assert_eq!(read_fail(&base.join("ASN").join("wezterm")), None, "成功沒有失敗紀錄");
    assert_eq!(ensure(&base, false).await.unwrap(), dir, "第二次直接沿用");
    // 測試裡的 default_base 是暫存位置（test_guard），所以明確指定這次下載用的 base（CI 設的 $XDG_DATA_HOME）
    let found = super::super::wezterm::locate_in(&super::super::wezterm::RealFs, Some(base.clone())).expect("locate 要找得到取得的");
    assert!(found.cli.starts_with(&base), "{:?}", found.cli);
    assert_eq!(found.gui, None, "沒有桌面版");
    for name in ["wezterm", "wezterm-mux-server"] {
        let o = std::process::Command::new(dir.join(name)).no_window().arg("--version").env_clear().output().expect("跑 --version");
        assert!(o.status.success(), "{name} --version 失敗");
        println!("--version {name}：{}", String::from_utf8_lossy(&o.stdout).trim());
    }
    println!("取得完成：{}", dir.display());
}
