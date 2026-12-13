use crate::bridge::known::{test_id, Known, WindowFacts, KNOWN_FILE};

const SESSION: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

fn saved_file() -> (tempfile::TempDir, std::path::PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let mut k = Known::default();
    let id = test_id("my partner");
    let now = crate::heartbeat::now_ms();
    k.touch(&id, "my partner", "claude", now);
    k.set_facts(&id, WindowFacts { session: SESSION.into(), cwd: "D:/w".into(), asn_opened: true, ..Default::default() });
    k.assign_all(&[]);
    let file = dir.path().join(KNOWN_FILE);
    k.save_if_dirty(&file, now).unwrap();
    (dir, file)
}

#[test]
fn _2622_存檔讀得到轉好的名字_路徑給了就讀_沒給就沒有() {
    let (_dir, file) = saved_file();
    let k = Known::load_at(Some(file.as_path())).expect("給了路徑就讀");
    assert_eq!(k.alias_for_session(SESSION).as_deref(), Some("my-partner"));
    assert_eq!(k.asn_name_for_session(SESSION, "my partner"), "my-partner");
    assert!(Known::load_at(None).is_none(), "沒登記路徑：不讀");
}

#[test]
fn _2622_守門_開窗前撞名與手機喚醒的存檔都經_load_at_壓縮轉呼叫也要帶() {
    let ops = crate::settings::src_scan::module_source("bridge/partner_ops.rs").replace("\r\n", "\n");
    let system = &ops[ops.find("impl OpsEnv for SystemOpsEnv {").expect("有 SystemOpsEnv")..];
    let known = &system[system.find("    fn known_names(&self)").expect("SystemOpsEnv 有 known_names")..];
    assert!(known[..known.find("\n    }\n").unwrap()].contains("Known::load_at(crate::launch::term::known_file()"), "{known}");
    let local = crate::settings::src_scan::prod_source(crate::settings::src_scan::module_source("launch/local.rs")).replace("\r\n", "\n");
    let start = local.split("pub fn start_resumed_window(").nth(1).unwrap().split("\n}\n").next().unwrap().to_string();
    assert!(start.contains("Known::load_at(Some(work_dir.join(crate::bridge::known::KNOWN_FILE).as_path()))"), "{start}");
    let compact = crate::settings::src_scan::module_source("bridge/partner_ops/compact.rs").replace("\r\n", "\n");
    let env = &compact[compact.find("impl OpsEnv for LocalEnv {").expect("有 LocalEnv")..];
    let f = &env[env.find("    fn known_names(&self)").expect("LocalEnv 有轉 known_names")..];
    assert!(f[..f.find("\n    }\n").unwrap()].contains("self.0.known_names()"));
    let term = crate::settings::src_scan::module_source("launch/term.rs").replace("\r\n", "\n");
    let of = term.split("fn default_asn_name_of() -> AsnNameOf {").nth(1).expect("有 default_asn_name_of").split("\n}\n").next().unwrap().to_string();
    assert!(of.contains("Known::load_at(known_file()"), "{of}");
}

#[test]
fn _2622_存檔暫時讀不到或版本較新_讀存檔的入口留一行紀錄() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join(KNOWN_FILE);
    std::fs::create_dir(&file).unwrap();
    let k = Known::load_at(Some(file.as_path())).expect("給了路徑就回一份");
    assert!(k.load_note().is_some(), "前提：讀不進來時有原因");
    let alias = crate::settings::src_scan::module_source("bridge/known/alias.rs").replace("\r\n", "\n");
    let body = &alias[alias.find("pub fn load_at(").expect("有 load_at")..];
    let body = &body[..body.find("\n    }\n").unwrap()];
    assert!(body.contains("load_note()") && body.contains("elog!("), "讀不進來的原因要寫 log：{body}");
}
