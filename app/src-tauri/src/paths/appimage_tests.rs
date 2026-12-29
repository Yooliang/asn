use super::*;
use crate::nowin::NoWindow;

const DIR: &str = "/tmp/.mount_ASN_0aBcDe";

fn real_vars() -> Vec<(OsString, OsString)> {
    [
        ("HOME", "/home/me"),
        ("LANG", "zh_TW.UTF-8"),
        ("APPDIR", DIR),
        ("APPIMAGE", "/home/me/ASN.AppImage"),
        ("ARGV0", "./ASN.AppImage"),
        ("OWD", "/home/me"),
        ("PYTHONHOME", "/tmp/.mount_ASN_0aBcDe/usr/"),
        ("PYTHONPATH", "/tmp/.mount_ASN_0aBcDe/usr/share/pyshared/:"),
        ("PERLLIB", "/tmp/.mount_ASN_0aBcDe/usr/share/perl5/:/tmp/.mount_ASN_0aBcDe/usr/lib/perl5/:/home/me/perl"),
        ("LD_LIBRARY_PATH", "/tmp/.mount_ASN_0aBcDe/usr/lib/:/tmp/.mount_ASN_0aBcDe/usr/lib/x86_64-linux-gnu/:/opt/cuda/lib"),
        ("PATH", "/tmp/.mount_ASN_0aBcDe/usr/bin/:/tmp/.mount_ASN_0aBcDe/usr/sbin/:/usr/local/bin:/usr/bin"),
        ("XDG_DATA_DIRS", "/tmp/.mount_ASN_0aBcDe/usr/share/:/usr/share:"),
        ("GTK_PATH", "/tmp/.mount_ASN_0aBcDe//usr/lib/gtk-3.0"),
        ("GTK_THEME", "Adwaita:light"),
        ("NOTE", "/tmp/.mount_ASN_0aBcDeX/other:keep"),
    ]
    .map(|(k, v)| (k.into(), v.into()))
    .to_vec()
}

fn as_map(v: Vec<(OsString, OsString)>) -> std::collections::BTreeMap<String, String> {
    v.into_iter().map(|(k, v)| (k.into_string().unwrap(), v.into_string().unwrap())).collect()
}

fn expected() -> std::collections::BTreeMap<String, String> {
    [
        ("HOME", "/home/me"),
        ("LANG", "zh_TW.UTF-8"),
        ("PERLLIB", "/home/me/perl"),
        ("LD_LIBRARY_PATH", "/opt/cuda/lib"),
        ("PATH", "/usr/local/bin:/usr/bin"),
        ("XDG_DATA_DIRS", "/usr/share"),
        ("NOTE", "/tmp/.mount_ASN_0aBcDeX/other:keep"),
    ]
    .map(|(k, v)| (k.to_string(), v.to_string()))
    .into()
}

#[test]
fn 指到暫時資料夾的拿掉_使用者自己的留著() {
    assert_eq!(as_map(kept_vars(Some(Path::new(DIR)), real_vars().into_iter())), expected());
}

#[test]
fn 不是從_appimage_開的_一個字都不變() {
    assert_eq!(kept_vars(None, real_vars().into_iter()), real_vars());
}

#[test]
fn 執行檔不在那個資料夾裡就不算() {
    let d = tempfile::tempdir().unwrap();
    let exe = d.path().join("usr/bin/asn");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, "x").unwrap();
    assert_eq!(mounted(&exe, Some(d.path().as_os_str())), Some(d.path().to_path_buf()));
    assert_eq!(mounted(Path::new("/usr/bin/asn"), Some(d.path().as_os_str())), None);
    assert_eq!(mounted(&exe, None), None);
    assert_eq!(mounted(&exe, Some(OsStr::new(""))), None);
}

#[test]
fn 交給指令的只改有問題的_呼叫端自己設的不蓋掉() {
    let mut c = std::process::Command::new("x");
    c.no_window().env("LD_LIBRARY_PATH", "/opt/engine");
    clean_for(Some(Path::new(DIR)), real_vars().into_iter(), &mut c);
    let got: std::collections::BTreeMap<_, _> = c.get_envs().map(|(k, v)| (k.to_str().unwrap(), v.map(|v| v.to_str().unwrap()))).collect();
    let want: std::collections::BTreeMap<_, _> = [
        ("APPDIR", None),
        ("APPIMAGE", None),
        ("ARGV0", None),
        ("OWD", None),
        ("PYTHONHOME", None),
        ("PYTHONPATH", None),
        ("GTK_PATH", None),
        ("GTK_THEME", None),
        ("PERLLIB", Some("/home/me/perl")),
        ("PATH", Some("/usr/local/bin:/usr/bin")),
        ("XDG_DATA_DIRS", Some("/usr/share")),
        ("LD_LIBRARY_PATH", Some("/opt/engine")),
    ]
    .into();
    assert_eq!(got, want);
    let mut same = std::process::Command::new("x");
    clean_for(None, real_vars().into_iter(), same.no_window());
    assert_eq!(same.get_envs().count(), 0);
}

#[test]
fn 再開一次_asn_開的是安裝檔本身() {
    let d = tempfile::tempdir().unwrap();
    let image = d.path().join("ASN.AppImage");
    std::fs::write(&image, "x").unwrap();
    let exe = PathBuf::from("/tmp/.mount_ASN_0aBcDe/usr/bin/asn");
    assert_eq!(file_from(Some(Path::new(DIR)), Some(image.clone().into()), exe.clone()), image);
    assert_eq!(file_from(None, Some(image.into()), exe.clone()), exe);
    assert_eq!(file_from(Some(Path::new(DIR)), None, exe.clone()), exe);
    assert_eq!(file_from(Some(Path::new(DIR)), Some(d.path().join("不在了").into()), exe.clone()), exe);
}

fn reads_env(src: &str) -> bool {
    src.contains("env::vars") || src.split("env::{").skip(1).any(|part| part.split('}').next().unwrap().contains("vars"))
}

#[test]
fn 讀整份環境的幾種寫法都認得() {
    for bad in ["std::env::vars()", "use std::env;\nfn a() { env::vars_os(); }", "use std::env::vars;", "use std::env::{self, vars_os};"] {
        assert!(reads_env(bad), "{bad}");
    }
    for fine in ["std::env::var(\"HOME\")", "crate::appimage::vars()", "use std::env::{self, temp_dir};\nlet vars = 1;"] {
        assert!(!reads_env(fine), "{fine}");
    }
}

#[test]
fn 交給子程式的環境只從這裡讀() {
    fn walk(d: &Path, out: &mut Vec<PathBuf>) {
        for e in std::fs::read_dir(d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(&p, out);
            } else if p.extension().is_some_and(|x| x == "rs") {
                out.push(p);
            }
        }
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    walk(&root, &mut files);
    let bad: Vec<String> = files
        .iter()
        .map(|f| (f.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/"), f))
        .filter(|(rel, _)| rel != "paths/appimage.rs" && !rel.contains("test"))
        .filter(|(_, f)| reads_env(&crate::settings::src_scan::prod_source(std::fs::read_to_string(f).unwrap())))
        .map(|(rel, _)| rel)
        .collect();
    assert!(bad.is_empty(), "這些地方要改用 crate::appimage::vars／vars_os：{bad:?}");
    for (file, needle) in [("lib/system_cmds.rs", "::new(\"xdg-open\")"), ("agent_tools/login_terminal.rs", "::new(terminal)")] {
        let src = std::fs::read_to_string(root.join(file)).unwrap();
        assert!(src.contains(needle), "{file} 找不到 {needle}：搬家或改寫法時這裡要跟著改");
        for part in src.split(needle).skip(1) {
            assert!(part.split(".spawn()").next().unwrap().contains("appimage::clean("), "{file} 的 {needle} 要先清環境");
        }
    }
}
