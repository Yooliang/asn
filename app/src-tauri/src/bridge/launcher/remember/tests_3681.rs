use super::super::*;
use super::remember_opened;
use crate::launch::config::LaunchConfig;
use std::cell::RefCell;

const SID: &str = "cccccccc-3681-4681-8681-cccccccccccc";

struct Scene {
    _base: tempfile::TempDir,
    data: PathBuf,
    file: PathBuf,
    projects: PathBuf,
    base_dir: PathBuf,
    cand_a: PathBuf,
    cand_b: PathBuf,
}

fn scene() -> Scene {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().to_path_buf();
    let (base_dir, cand_a, cand_b) = (root.join("基底"), root.join("候選 甲"), root.join("候選乙"));
    for d in [&base_dir, &cand_a, &cand_b] {
        std::fs::create_dir_all(d).unwrap();
    }
    let data = root.join("資料");
    std::fs::create_dir_all(&data).unwrap();
    let projects = root.join("projects");
    let file = root.join("launcher.json");
    let j = json!({
        "profiles": { "claude": { "label": "Claude", "command": "claude", "args": ["-n", "{name}"], "engine": "claude" } },
        "cwd_allow": [base_dir.display().to_string()],
        "max_per_hour": 6
    });
    std::fs::write(&file, j.to_string()).unwrap();
    Scene { _base: base, data, file, projects, base_dir, cand_a, cand_b }
}

impl Scene {
    fn remote_open_config(&self) -> LaunchConfig {
        let extra = vec![self.cand_a.to_string_lossy().into_owned(), self.cand_b.to_string_lossy().into_owned()];
        build_remote_config(&self.file, None, extra, true).unwrap()
    }
    fn resume(&self, cwd: &Path) -> Result<crate::launch::local::ResumedPlan, String> {
        let mut config = crate::launch::config::load_launch_config_from(&self.file, None).unwrap();
        crate::launch::cwds::allow_consented(&mut config, &cwd.to_string_lossy(), &self.data);
        crate::launch::local::plan_resumed_window(&config, Some(&self.projects), "夥伴", &cwd.to_string_lossy(), SID, &[])
    }
    fn prefs_allow(&self) -> Vec<String> {
        let prefs = crate::launch::prefs::launch_prefs_get_sync(&self.data).unwrap();
        prefs.get("cwdAllow").and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
    }
}

fn quiet(_: &str) {}

#[test]
fn _3681_從別台開在候選資料夾_開成功後重開接得回來() {
    let s = scene();
    let opened = s.remote_open_config();
    assert!(opened.cwd_allow.iter().any(|p| p.ends_with("候選 甲")), "開窗當下候選資料夾有併進這次的白名單：{:?}", opened.cwd_allow);
    let err = s.resume(&s.cand_a).err().expect("還沒記下來時接不回");
    assert!(err.contains("不在允許清單內"), "{err}");
    assert_eq!(remember_opened(&s.data, &s.cand_a.to_string_lossy(), Ok(4242), &quiet), Ok(4242));
    let dir = s.projects.join(crate::launch::resume::project_dir_name(&s.cand_a.to_string_lossy()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{SID}.jsonl")), "{\"type\":\"user\"}\n").unwrap();
    let plan = s.resume(&s.cand_a).unwrap_or_else(|e| panic!("開成功的資料夾重開後要接得回來：{e}"));
    assert!(plan.args.windows(2).any(|w| w[0] == "--resume" && w[1] == SID), "{:?}", plan.args);
}

#[test]
fn _3681_開失敗的不記() {
    let s = scene();
    let r = remember_opened(&s.data, &s.cand_a.to_string_lossy(), Err("開不起來".into()), &quiet);
    assert_eq!(r, Err("開不起來".to_string()));
    assert!(s.prefs_allow().is_empty(), "{:?}", s.prefs_allow());
    assert!(s.resume(&s.cand_a).is_err());
}

#[test]
fn _3681_沒開過的候選不記_只記開成功的那一個() {
    let s = scene();
    remember_opened(&s.data, &s.cand_a.to_string_lossy(), Ok(1), &quiet).unwrap();
    let allow = s.prefs_allow();
    assert_eq!(allow.len(), 1, "{allow:?}");
    assert!(allow[0].ends_with("候選 甲"), "{allow:?}");
    let err = s.resume(&s.cand_b).err().expect("只是候選、沒開過的資料夾仍接不回");
    assert!(err.contains("不在允許清單內"), "{err}");
    assert!(!allow.iter().any(|p| p.contains("基底")), "啟動設定檔的資料夾也不跟著記：{allow:?}");
}

#[test]
fn _3681_記不進去時開啟照常成功_並留一行白話與原文的紀錄() {
    let s = scene();
    let blocker = s.data.join("擋住");
    std::fs::write(&blocker, "x").unwrap();
    let broken = blocker.join("子資料夾");
    let lines = RefCell::new(Vec::<String>::new());
    let r = remember_opened(&broken, &s.cand_a.to_string_lossy(), Ok(77), &|m| lines.borrow_mut().push(m.to_string()));
    assert_eq!(r, Ok(77), "記不進去不能讓這次開啟失敗");
    let lines = lines.into_inner();
    assert_eq!(lines.len(), 1, "{lines:?}");
    assert!(lines[0].contains("沒有記下來") && lines[0].contains("接不回來"), "要有白話：{}", lines[0]);
    assert!(lines[0].contains("候選 甲") && lines[0].contains("設定資料夾建不起來"), "要有資料夾與寫檔的原文：{}", lines[0]);
}

#[test]
fn _3681_不在偏好裡的資料夾仍被擋_規則沒放寬() {
    let s = scene();
    let mut config = crate::launch::config::load_launch_config_from(&s.file, None).unwrap();
    let before = config.cwd_allow.clone();
    crate::launch::cwds::allow_consented(&mut config, &s.cand_b.to_string_lossy(), &s.data);
    assert_eq!(config.cwd_allow, before);
    let err = s.resume(&s.cand_b).err().expect("擋");
    assert!(err.contains("不在允許清單內"), "{err}");
    assert!(s.base_dir.is_dir());
}

#[test]
fn _3681_正式開窗的出口經過記下來這一步() {
    let src = crate::settings::src_scan::module_source("bridge/launcher.rs");
    let open = src.split("fn open(&self").nth(1).expect("有 open").split("/// agy 型號清單核對").next().unwrap();
    assert!(open.contains("remember::remember_opened(&self.data_dir, cwd, crate::launch::local::start_remote_window("), "開窗本體要把開窗結果交給 remember_opened：{open}");
}
