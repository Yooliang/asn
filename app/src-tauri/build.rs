// gui（預設）：照 Tauri 的規矩建置。沒有 gui（--no-default-features，無視窗橋）：不碰 tauri-build，
// 只補上原本由它宣告的 `desktop` 條件，讓電腦端共用的收發室核心照樣編進去。
//
// Windows 安裝檔會附帶 WezTerm（tauri.windows.conf.json 列了 resources/wezterm 底下的檔案，由 build/fetch-wezterm.mjs 取得）。
// Tauri 建置時檔案不存在就會報錯，連 cargo test 都過不了；所以沒取過時先放空檔占位（不進 git）。
// 空檔不算就緒——發版腳本會重新取得；占位的空檔若被打進安裝檔，ASN 執行時也會因為檔案是空的而判成找不到。
#[cfg(feature = "gui")]
fn ensure_wezterm_placeholders() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join("wezterm");
    let _ = std::fs::create_dir_all(&dir);
    for f in ["wezterm.exe", "wezterm-mux-server.exe", "conpty.dll", "OpenConsole.exe", "LICENSE.md", "SOURCE.txt"] {
        let p = dir.join(f);
        if !p.exists() {
            let _ = std::fs::write(&p, b"");
        }
    }
}

include!("build_guard.rs");

/// 內建終端服務的兩個條件（#2863），只在這裡定義一次：
/// `term_host`＝這個建置要接內建終端服務（視窗版，或 Linux 無視窗版）；`headless_term`＝Linux 無視窗版（開窗只走內建終端）。
fn declare_term_cfgs() {
    println!("cargo:rustc-check-cfg=cfg(term_host)");
    println!("cargo:rustc-check-cfg=cfg(headless_term)");
    println!("cargo:rustc-check-cfg=cfg(linux_term)");
    let linux = std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux");
    if cfg!(feature = "gui") || linux {
        println!("cargo:rustc-cfg=term_host");
    }
    if linux {
        println!("cargo:rustc-cfg=linux_term");
    }
    if linux && !cfg!(feature = "gui") {
        println!("cargo:rustc-cfg=headless_term");
    }
}

fn bundled_pairs(conf: &str) -> Vec<(String, String)> {
    let Some(at) = conf.find("\"resources\"") else { return Vec::new() };
    let body = &conf[at..];
    let (Some(open), Some(close)) = (body.find('{'), body.find('}')) else { return Vec::new() };
    let quoted: Vec<&str> = body[open + 1..close].split('"').skip(1).step_by(2).collect();
    quoted.chunks(2).filter(|c| c.len() == 2).map(|c| (c[0].to_string(), c[1].to_string())).collect()
}

fn embed_bundled() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let conf_path = dir.join("tauri.conf.json");
    println!("cargo:rerun-if-changed={}", conf_path.display());
    let conf = std::fs::read_to_string(&conf_path).expect("讀不到 tauri.conf.json");
    let mut out = String::from("pub(crate) const PACKED: &[(&str, &[u8])] = &[\n");
    let pairs = bundled_pairs(&conf);
    assert!(!pairs.is_empty(), "tauri.conf.json 的 bundle.resources 讀不出任何檔");
    for (from, to) in pairs {
        let src = dir.join(&from);
        assert!(src.is_file(), "安裝檔要附的 {from} 找不到");
        println!("cargo:rerun-if-changed={}", src.display());
        out.push_str(&format!("    ({to:?}, include_bytes!({:?})),\n", src.display().to_string()));
    }
    out.push_str("];\n");
    let to = std::path::Path::new(&std::env::var("OUT_DIR").expect("沒有 OUT_DIR")).join("bundled_files.rs");
    std::fs::write(&to, out).expect("寫不出附帶檔案的清單");
}

fn main() {
    println!("cargo:rerun-if-env-changed=ASN_SHIPPING_BUILD");
    println!("cargo:rerun-if-changed=build_guard.rs");
    let hooks = std::env::var_os("CARGO_FEATURE_TEST_HOOKS").is_some();
    if let Some(msg) = shipping_with_hooks_error(std::env::var("ASN_SHIPPING_BUILD").ok().as_deref(), hooks) {
        panic!("{msg}");
    }
    declare_term_cfgs();
    embed_bundled();
    #[cfg(feature = "gui")]
    {
        ensure_wezterm_placeholders();
        tauri_build::build();
    }
    #[cfg(not(feature = "gui"))]
    {
        println!("cargo:rustc-check-cfg=cfg(desktop)");
        println!("cargo:rustc-check-cfg=cfg(mobile)");
        let target = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
        if target != "android" && target != "ios" {
            println!("cargo:rustc-cfg=desktop");
        } else {
            println!("cargo:rustc-cfg=mobile");
        }
    }
}
