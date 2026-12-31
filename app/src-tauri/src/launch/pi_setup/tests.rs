use super::*;
use std::cell::RefCell;

const EXT: &str = r"C:\ASN\pi-extension";

/// 假檔案系統：settings.json 的 packages 與記錄檔都在記憶體裡
struct FakeFiles {
    packages: RefCell<Vec<String>>,
    alive: Vec<String>,
    marker: RefCell<Option<String>>,
    no_settings: bool,
}
impl FakeFiles {
    fn new(packages: &[&str], alive: &[&str]) -> Self {
        FakeFiles { packages: RefCell::new(packages.iter().map(|s| s.to_string()).collect()), alive: alive.iter().map(|s| s.to_string()).collect(), marker: RefCell::new(None), no_settings: false }
    }
}
impl Files for FakeFiles {
    fn settings(&self) -> Option<String> {
        (!self.no_settings).then(|| json!({ "theme": "dark", "packages": *self.packages.borrow() }).to_string())
    }
    fn exists(&self, p: &str) -> bool {
        self.alive.iter().any(|a| norm(a) == norm(p))
    }
    fn read_marker(&self) -> Option<String> {
        self.marker.borrow().clone()
    }
    fn write_marker(&self, path: &str) -> Result<(), String> {
        *self.marker.borrow_mut() = Some(path.to_string());
        Ok(())
    }
    fn clear_marker(&self) {
        *self.marker.borrow_mut() = None;
    }
}
/// 假的 pi：install／remove 直接改 FakeFiles 的 packages；可模擬失敗與「說成功但沒生效」
struct FakePi<'a> {
    files: &'a FakeFiles,
    calls: RefCell<Vec<Vec<String>>>,
    fail_install: bool,
    lie: bool,
    fail_remove: bool,
}
impl<'a> Runner for FakePi<'a> {
    fn run(&self, _p: &Path, args: &[String]) -> Result<(i32, String), String> {
        self.calls.borrow_mut().push(args.to_vec());
        match args[0].as_str() {
            "install" if self.fail_install => Ok((1, "EACCES: permission denied".into())),
            "install" => {
                if !self.lie {
                    let mut p = self.files.packages.borrow_mut();
                    if !p.iter().any(|e| norm(e) == norm(&args[1])) {
                        p.push(args[1].clone());
                    }
                }
                Ok((0, "Installed".into()))
            }
            "remove" if self.fail_remove => Ok((1, "locked".into())),
            "remove" => {
                self.files.packages.borrow_mut().retain(|e| norm(e) != norm(&args[1]));
                Ok((0, "Removed".into()))
            }
            _ => Err("不認得的指令".into()),
        }
    }
}
fn pi_for(files: &FakeFiles) -> FakePi<'_> {
    FakePi { files, calls: RefCell::new(vec![]), fail_install: false, lie: false, fail_remove: false }
}
fn ext() -> &'static Path {
    Path::new(EXT)
}
fn exists_none(_: &str) -> bool {
    false
}

#[test]
fn 設定位置_環境變數優先_否則家目錄() {
    assert_eq!(agent_dir(Some("D:/x/agent"), Path::new("C:/h")), PathBuf::from("D:/x/agent"));
    assert_eq!(agent_dir(Some("  "), Path::new("C:/h")), Path::new("C:/h").join(".pi").join("agent"));
    assert_eq!(agent_dir(None, Path::new("C:/h")), Path::new("C:/h").join(".pi").join("agent"));
}

#[test]
fn 路徑比對_斜線_大小寫_尾端斜線_verbatim_前綴() {
    assert_eq!(norm(r"\\?\C:\ASN\pi-extension\"), norm("c:/asn/pi-extension"));
    assert!(looks_like_ext(r"D:\Github\Yooliang\asn\relay\pi-extension"));
    assert!(!looks_like_ext("npm:@foo/pi-extension-tools"));
    assert!(!looks_like_ext("D:/x/other"));
}

#[test]
fn 設定檔的_packages_字串與物件都認_壞檔當沒有() {
    let t = r#"{"packages":["a/pi-extension",{"source":"b/c"},5,{"x":1}]}"#;
    assert_eq!(package_entries(Some(t)), vec!["a/pi-extension", "b/c"]);
    assert!(package_entries(Some("{壞")).is_empty());
    assert!(package_entries(None).is_empty());
    assert!(package_entries(Some(r#"{"packages":"x"}"#)).is_empty());
}

#[test]
fn 狀態_沒裝_裝了現在這個_自動載入資料夾_別處裝的_舊的已不存在() {
    let s = |pkgs: &[&str], auto: bool, ex: &dyn Fn(&str) -> bool| {
        let t = json!({ "packages": pkgs }).to_string();
        compute_state(true, Some(ext()), Some(&t), auto, ex)
    };
    assert!(!s(&[], false, &exists_none).installed);
    assert!(s(&[EXT], false, &exists_none).installed, "裝了現在這個");
    assert!(s(&["c:/asn/PI-EXTENSION/"], false, &exists_none).installed, "大小寫與斜線不同也算");
    assert!(s(&[], true, &exists_none).installed, "放在 pi 的自動載入資料夾");
    let dev = s(&[r"D:\dev\relay\pi-extension"], false, &|p| p.contains("dev"));
    assert!(dev.installed && dev.stale.is_empty(), "別的資料夾裝的、路徑還在＝視為已安裝");
    let dead = s(&[r"D:\old\pi-extension"], false, &exists_none);
    assert!(!dead.installed && dead.stale == vec![r"D:\old\pi-extension"], "路徑已不存在＝舊的，要清");
    assert!(!s(&["npm:other"], false, &exists_none).installed, "別人的套件不算");
    let none = compute_state(false, None, None, false, &exists_none);
    assert_eq!((none.pi_found, none.ext_found, none.installed), (false, false, false));
    assert_eq!(none.to_json(), json!({ "pi": false, "ext": false, "installed": false, "stale": 0 }));
}

#[test]
fn 安裝_成功_改設定_記下裝了哪一筆_重複安裝不會變兩筆() {
    let f = FakeFiles::new(&["npm:other"], &[]);
    let pi = pi_for(&f);
    install(Path::new("pi"), ext(), false, &pi, &f).unwrap();
    assert_eq!(*f.packages.borrow(), vec!["npm:other".to_string(), EXT.to_string()], "別人的套件原封不動");
    assert_eq!(f.read_marker().as_deref(), Some(EXT));
    install(Path::new("pi"), ext(), false, &pi, &f).unwrap();
    assert_eq!(f.packages.borrow().len(), 2, "重複安裝不重複寫入");
    assert_eq!(pi.calls.borrow()[0], vec!["install".to_string(), EXT.to_string()]);
}

#[test]
fn 安裝_先清掉路徑已不存在的舊安裝_清不掉也不影響這次() {
    let f = FakeFiles::new(&[r"D:\old\pi-extension", r"D:\alive\pi-extension"], &[r"D:\alive\pi-extension"]);
    let pi = pi_for(&f);
    install(Path::new("pi"), ext(), false, &pi, &f).unwrap();
    let calls = pi.calls.borrow();
    assert_eq!(calls[0], vec!["remove".to_string(), r"D:\old\pi-extension".to_string()], "先清死掉的");
    assert!(!f.packages.borrow().iter().any(|e| e.contains("old")));
    assert!(f.packages.borrow().iter().any(|e| e.contains("alive")), "路徑還在的別處安裝不動");
    let f2 = FakeFiles::new(&[r"D:\old\pi-extension"], &[]);
    let mut pi2 = pi_for(&f2);
    pi2.fail_remove = true;
    install(Path::new("pi"), ext(), false, &pi2, &f2).unwrap();
    assert!(f2.packages.borrow().iter().any(|e| e == EXT), "舊的清不掉，新的照樣裝上");
}

#[test]
fn 安裝_失敗情形_pi_回錯_說成功但沒生效() {
    let f = FakeFiles::new(&[], &[]);
    let mut pi = pi_for(&f);
    pi.fail_install = true;
    let e = install(Path::new("pi"), ext(), false, &pi, &f).unwrap_err();
    assert!(e.contains("安裝擴充失敗") && e.contains("permission denied"), "{e}");
    assert!(f.read_marker().is_none(), "失敗不留記錄");
    let mut liar = pi_for(&f);
    liar.lie = true;
    assert!(install(Path::new("pi"), ext(), false, &liar, &f).unwrap_err().contains("設定裡找不到"));
    assert!(f.read_marker().is_none());
    let mut f_nosettings = FakeFiles::new(&[], &[]);
    f_nosettings.no_settings = true;
    let pi3 = pi_for(&f_nosettings);
    assert!(install(Path::new("pi"), ext(), false, &pi3, &f_nosettings).is_err(), "讀不到設定就不能確認，不算成功");
}

#[test]
fn 移除_只移除我們裝的那一筆_別人的套件與別處安裝都不動_還原記錄() {
    let f = FakeFiles::new(&["npm:other", r"D:\dev\pi-extension"], &[r"D:\dev\pi-extension"]);
    let pi = pi_for(&f);
    install(Path::new("pi"), ext(), false, &pi, &f).unwrap();
    assert!(f.packages.borrow().iter().any(|e| e == EXT));
    remove(Path::new("pi"), Some(ext()), &pi, &f).unwrap();
    assert_eq!(*f.packages.borrow(), vec!["npm:other".to_string(), r"D:\dev\pi-extension".to_string()], "只拿掉我們裝的");
    assert!(f.read_marker().is_none(), "記錄清掉");
    // 沒有記錄時用現在的擴充資料夾；本來就沒裝，pi 回成功也算成功
    remove(Path::new("pi"), Some(ext()), &pi, &f).unwrap();
    assert!(remove(Path::new("pi"), None, &pi, &f).unwrap_err().contains("不知道要移除哪一筆"));
}

#[test]
fn 相對路徑_依_pi_設定資料夾解成絕對_其餘原樣() {
    // 家目錄用 temp_dir 組（Linux 不認 C:\ 是絕對路徑）；相對路徑照真機寫法留反斜線，兩個平台都要解得開
    let home = std::env::temp_dir().join("u");
    let base = home.join(".pi").join("agent");
    let base = base.as_path();
    let at = |p: PathBuf| norm(&p.to_string_lossy());
    assert_eq!(norm(&resolve_entry(base, r"..\..\AppData\Local\ASN\pi-extension")), at(home.join("AppData").join("Local").join("ASN").join("pi-extension")));
    assert_eq!(norm(&resolve_entry(base, "../x/pi-extension")), at(home.join(".pi").join("x").join("pi-extension")));
    assert_eq!(norm(&resolve_entry(base, r".\local\pi-extension")), at(home.join(".pi").join("agent").join("local").join("pi-extension")));
    for same in [r"C:\ASN\pi-extension", "npm:some-pkg", "git:github.com/a/b", "/opt/pi-extension"] {
        assert_eq!(resolve_entry(base, same), same, "{same}");
    }
}

#[test]
fn 設定裡存相對路徑_也認得是現在這個擴充_不會誤判沒裝或失效() {
    // 真機上 pi 存的就是這種相對於 pi 設定資料夾的寫法（#305）
    let home = std::env::temp_dir().join("u");
    let base = home.join(".pi").join("agent");
    let base = base.as_path();
    let ext = home.join("AppData").join("Local").join("ASN").join("pi-extension");
    let ext = ext.as_path();
    let text = r#"{"packages":["..\\..\\AppData\\Local\\ASN\\pi-extension"]}"#.to_string();
    let resolved = resolve_settings(base, text.clone()).unwrap();
    let st = compute_state(true, Some(ext), Some(&resolved), false, &exists_none);
    assert!(st.installed && st.stale.is_empty(), "{st:?}");
    // 沒解的話（舊行為）會被當成失效的舊擴充、而且不算裝了
    let old = compute_state(true, Some(ext), Some(&text), false, &exists_none);
    assert!(!old.installed && old.stale.len() == 1);
    // 物件寫法一樣處理；沒有 packages、壞檔原樣不動
    let obj = resolve_settings(base, r#"{"packages":[{"source":"../../AppData/Local/ASN/pi-extension"}]}"#.into()).unwrap();
    assert!(compute_state(true, Some(ext), Some(&obj), false, &exists_none).installed);
    assert_eq!(resolve_settings(base, "{壞掉".into()).unwrap(), "{壞掉");
    assert_eq!(resolve_settings(base, r#"{"a":1}"#.into()).unwrap(), r#"{"a":1}"#);
}

/// 設定檔存相對路徑、而且 pi 只認原樣字串的情形（模擬）
struct RelFiles {
    raw: String,
    abs: String,
    present: RefCell<bool>,
}
impl Files for RelFiles {
    fn settings(&self) -> Option<String> {
        Some(json!({ "packages": if *self.present.borrow() { vec![self.abs.clone()] } else { vec![] } }).to_string())
    }
    fn exists(&self, _: &str) -> bool {
        true
    }
    fn read_marker(&self) -> Option<String> {
        Some(self.abs.clone())
    }
    fn write_marker(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn clear_marker(&self) {}
    fn raw_entry_for(&self, path: &str) -> Option<String> {
        (norm(path) == norm(&self.abs)).then(|| self.raw.clone())
    }
}
struct RelPi<'a> {
    files: &'a RelFiles,
    calls: RefCell<Vec<String>>,
}
impl Runner for RelPi<'_> {
    fn run(&self, _p: &Path, args: &[String]) -> Result<(i32, String), String> {
        self.calls.borrow_mut().push(args[1].clone());
        if args[1] == self.files.raw {
            *self.files.present.borrow_mut() = false;
            Ok((0, "Removed".into()))
        } else {
            Ok((1, "No matching package found".into()))
        }
    }
}

#[test]
fn 移除_pi_只認設定檔裡的原樣字串時_改用原樣字串再試一次_只移除同一筆() {
    let f = RelFiles { raw: r"..\..\AppData\Local\ASN\pi-extension".into(), abs: r"C:\Users\u\AppData\Local\ASN\pi-extension".into(), present: RefCell::new(true) };
    let pi = RelPi { files: &f, calls: RefCell::new(vec![]) };
    remove(Path::new("pi"), None, &pi, &f).unwrap();
    assert_eq!(*pi.calls.borrow(), vec![f.abs.clone(), f.raw.clone()], "先用絕對路徑，沒移掉再用原樣字串");
    assert!(!*f.present.borrow());
    // 原樣字串也移不掉：照實回 pi 的錯誤，不謊稱成功
    let f2 = RelFiles { raw: "never".into(), abs: f.abs.clone(), present: RefCell::new(true) };
    struct Stuck;
    impl Runner for Stuck {
        fn run(&self, _: &Path, _: &[String]) -> Result<(i32, String), String> {
            Ok((1, "locked".into()))
        }
    }
    let e = remove(Path::new("pi"), None, &Stuck, &f2).unwrap_err();
    assert!(e.contains("locked"), "{e}");
}

fn st(pi: bool, ext: bool, installed: bool) -> SetupState {
    SetupState { pi_found: pi, ext_found: ext, installed, stale: vec![] }
}

#[test]
fn 自動安裝偏好_預設允許且未處理_壞檔用預設() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().to_path_buf(); // 偏好檔所在的資料夾
    assert_eq!(auto_read(&p), (true, false));
    auto_write(&p, false, true);
    assert_eq!(auto_read(&p), (false, true));
    std::fs::write(p.join("pi-auto.json"), "{壞掉").unwrap();
    assert_eq!(auto_read(&p), (true, false));
}

#[test]
fn 自動安裝_該裝才裝_找不到_pi_或擴充_已經裝了_都不動() {
    assert!(should_auto(true, false, &st(true, true, false)));
    assert!(!should_auto(true, false, &st(false, true, false)), "沒有 pi");
    assert!(!should_auto(true, false, &st(true, false, false)), "沒有 ASN 的擴充");
    assert!(!should_auto(true, false, &st(true, true, true)), "已經裝了");
    assert!(!should_auto(false, false, &st(true, true, false)), "使用者關掉");
    assert!(!should_auto(true, true, &st(true, true, false)), "處理過了");
}

#[test]
fn 自動安裝_第一次裝並記下_之後使用者關掉就不再裝回() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().to_path_buf(); // 偏好檔所在的資料夾
    let mut calls = 0;
    assert_eq!(auto_step(&p, &st(true, true, false), || { calls += 1; Ok(()) }), AutoOutcome::Installed);
    assert_eq!((calls, auto_read(&p)), (1, (true, true)));
    // 再啟動一次（即使現在沒裝）也不會又裝
    assert_eq!(auto_step(&p, &st(true, true, false), || { calls += 1; Ok(()) }), AutoOutcome::Skipped);
    assert_eq!(calls, 1);
    // 使用者關掉
    auto_write(&p, false, true);
    assert_eq!(auto_step(&p, &st(true, true, false), || panic!("不該裝")), AutoOutcome::Skipped);
    // 沒有紀錄檔、使用者一開始就關掉：不裝
    let p2 = d.path().join("other");
    auto_write(&p2, false, false);
    assert_eq!(auto_step(&p2, &st(true, true, false), || panic!("不該裝")), AutoOutcome::Skipped);
}

#[test]
fn 自動安裝_本來就裝了記下已處理_失敗不記下次再試_沒有_pi_不動() {
    let d = tempfile::tempdir().unwrap();
    let p = d.path().to_path_buf(); // 偏好檔所在的資料夾
    assert_eq!(auto_step(&p, &st(false, true, false), || panic!("不該裝")), AutoOutcome::Skipped);
    assert_eq!(auto_read(&p), (true, false), "沒有 pi：不留紀錄，之後裝了 pi 還能自動裝");
    assert_eq!(auto_step(&p, &st(true, true, false), || Err("壞了".into())), AutoOutcome::Failed("壞了".into()));
    assert_eq!(auto_read(&p), (true, false), "失敗不記，下次啟動再試");
    assert_eq!(auto_step(&p, &st(true, true, true), || panic!("不該裝")), AutoOutcome::Skipped);
    assert_eq!(auto_read(&p), (true, true), "本來就裝了：記下，之後被手動拿掉也不裝回");
}

#[test]
fn 移除_用記錄裡的路徑_即使_asn_搬了家() {
    let f = FakeFiles::new(&[r"D:\old\pi-extension"], &[r"D:\old\pi-extension"]);
    f.write_marker(r"D:\old\pi-extension").unwrap();
    let pi = pi_for(&f);
    remove(Path::new("pi"), Some(ext()), &pi, &f).unwrap();
    assert!(f.packages.borrow().is_empty());
    assert_eq!(pi.calls.borrow()[0], vec!["remove".to_string(), r"D:\old\pi-extension".to_string()]);
}

#[test]
fn 移除_失敗情形() {
    let f = FakeFiles::new(&[EXT], &[EXT]);
    f.write_marker(EXT).unwrap();
    let mut pi = pi_for(&f);
    pi.fail_remove = true;
    assert!(remove(Path::new("pi"), Some(ext()), &pi, &f).unwrap_err().contains("移除擴充失敗"));
    assert!(f.read_marker().is_some(), "失敗不清記錄，使用者可以再試");
}

#[test]
fn _7751_失敗時畫面只有白話_pi_的原文不帶出來() {
    let f = FakeFiles::new(&[EXT], &[EXT]);
    f.write_marker(EXT).unwrap();
    let mut pi = pi_for(&f);
    pi.fail_remove = true;
    assert_eq!(remove_in_words(Path::new("pi"), Some(ext()), &pi, &f), Err(REMOVE_FAILED.to_string()));
    let f = FakeFiles::new(&[], &[]);
    let mut pi = pi_for(&f);
    pi.fail_install = true;
    assert_eq!(install_in_words(Path::new("pi"), ext(), false, &pi, &f), Err(INSTALL_FAILED.to_string()));
    let mut liar = pi_for(&f);
    liar.lie = true;
    assert_eq!(install_in_words(Path::new("pi"), ext(), false, &liar, &f), Err(INSTALL_FAILED.to_string()), "資料夾位置也不帶出來");
    assert_eq!(install_in_words(Path::new("pi"), ext(), false, &pi_for(&f), &f), Ok(()));
}

#[cfg(windows)]
fn ps(script: &str) -> Vec<String> {
    vec!["-NoProfile".into(), "-Command".into(), script.into()]
}

#[cfg(windows)]
#[test]
fn 真執行器_輸出遠超管線緩衝區也能正常結束_輸出只留上限() {
    // 30000 行 × 50 字 ≈ 1.5MB，遠大於管線緩衝區（Windows 預設只有 4KB）
    // 上限放寬到 120 秒：負載高時光啟動 PowerShell 就可能超過 30 秒（#656）；卡死一樣會逾時，抓得到
    let r = RealRunner { timeout: std::time::Duration::from_secs(120) };
    let started = std::time::Instant::now();
    let (code, out) = r.run(Path::new("powershell"), &ps("1..30000 | ForEach-Object { 'x' * 50 }")).expect("大量輸出也要能跑完，不能卡到逾時");
    assert_eq!(code, 0);
    assert!(started.elapsed() < std::time::Duration::from_secs(100), "不該等到逾時：{:?}", started.elapsed());
    assert!(!out.is_empty() && out.len() <= OUT_CAP, "輸出要有內容、而且最多留上限：{}", out.len());
}

#[cfg(windows)]
#[test]
fn 真執行器_stderr_也一起收_結束碼照實回() {
    let r = RealRunner { timeout: std::time::Duration::from_secs(30) };
    let (code, out) = r.run(Path::new("powershell"), &ps("[Console]::Error.WriteLine('boom-err'); Write-Output 'ok-out'; exit 3")).unwrap();
    assert_eq!(code, 3);
    assert!(out.contains("ok-out") && out.contains("boom-err"), "{out}");
}

#[cfg(windows)]
#[test]
fn 真執行器_逾時會收掉程序並回原因() {
    let r = RealRunner { timeout: std::time::Duration::from_secs(2) };
    let started = std::time::Instant::now();
    let e = r.run(Path::new("powershell"), &ps("Start-Sleep -Seconds 60")).unwrap_err();
    assert!(e.contains("超過 2 秒"), "{e}");
    assert!(started.elapsed() < std::time::Duration::from_secs(20), "逾時後要馬上回來：{:?}", started.elapsed());
}

#[cfg(windows)]
#[test]
fn 真執行器_起不來回原因() {
    let r = RealRunner::default();
    assert!(r.run(Path::new("Z:/不存在/pi.exe"), &[]).is_err());
}

/// 用真的 pi 與真的執行器端到端跑一次（`cargo test --lib -- --ignored pi_setup_real`）。
/// 設定資料夾與 ASN 資料夾都指到臨時資料夾，不碰使用者真正的 pi 設定；需要這台電腦的 PATH 找得到 pi
#[test]
#[ignore = "需要真的 pi"]
fn pi_setup_real_安裝與移除_臨時設定資料夾() {
    let d = tempfile::tempdir().unwrap();
    let agent = d.path().join("agent");
    let asn = d.path().join("asn");
    std::fs::create_dir_all(&agent).unwrap();
    std::fs::create_dir_all(&asn).unwrap();
    std::env::set_var("PI_CODING_AGENT_DIR", &agent);
    std::env::set_var("ASN_HOME", &asn);
    let settings = || std::fs::read_to_string(agent.join("settings.json")).unwrap_or_default();
    assert_eq!(status_real()["installed"], json!(false));
    let st = install_real().expect("安裝");
    assert_eq!(st["installed"], json!(true), "{st}");
    assert!(norm(&settings()).contains("pi-extension"), "設定裡有擴充：{}", settings());
    assert!(asn.join(MARKER).is_file(), "記下了裝了哪一筆");
    assert_eq!(status_real()["installed"], json!(true));
    install_real().expect("重複安裝");
    assert_eq!(package_entries(Some(&settings())).len(), 1, "不重複");
    let st = remove_real().expect("移除");
    assert_eq!(st["installed"], json!(false), "{st}");
    assert!(package_entries(Some(&settings())).is_empty());
    assert!(!asn.join(MARKER).exists(), "記錄清掉");
}

#[cfg(unix)]
#[test]
fn 剛裝好的_pi_寫入端還開著_忙碌時等一下再試_不當成失敗() {
    use std::io::Write;
    use std::os::unix::fs::PermissionsExt;
    let d = tempfile::tempdir().unwrap();
    let exe = d.path().join("pi");
    let mut writer = std::fs::File::create(&exe).unwrap();
    writer.write_all(b"#!/bin/sh\necho 1.2.3\n").unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
    let closer = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(300));
        drop(writer);
    });
    let r = RealRunner { timeout: std::time::Duration::from_secs(10) }.run(&exe, &[]);
    closer.join().unwrap();
    let (code, out) = r.expect("忙碌是暫時的，要等到能跑");
    assert_eq!((code, out.trim()), (0, "1.2.3"));
}

#[test]
fn 自動安裝的結果_電腦版和沒畫面的橋記同一行_原因帶著_8607() {
    assert_eq!(install_note(&Some(Ok(json!({})))).as_deref(), Some("pi 與 ASN 互通：已自動安裝擴充"));
    assert_eq!(install_note(&Some(Err("找不到 pi".into()))).as_deref(), Some("pi 與 ASN 互通：自動安裝沒成功：找不到 pi"));
    assert_eq!(install_note(&None), None);
}
