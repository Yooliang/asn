//! 計畫檔的守門（#2439 ④）：只讀 Claude 設定資料夾 plans 裡的 .md。
use super::plan_file::plan_prompt;
use super::*;
use crate::launch::wezterm::RealFs;
use std::collections::HashMap;

const SCREEN: &str = include_str!("../../../tests/fixtures/term-screens/claude-plan-approval.txt");
const PLAN: &str = "# 計畫\n\n## Context\n\n把設定頁的字改短。\n";

fn screen_with(path: &str) -> String {
    SCREEN.replace(r"~\.claude\plans\<plan>.md", path)
}

fn root() -> PathBuf {
    PathBuf::from(if cfg!(windows) { "C:/h" } else { "/h" })
}

/// 連結表：問哪個路徑、解開後是哪裡
struct Links(HashMap<PathBuf, PathBuf>);
impl Fs for Links {
    fn exists(&self, p: &Path) -> bool {
        self.0.contains_key(p)
    }
    fn read_text(&self, _p: &Path) -> Option<String> {
        Some(PLAN.into())
    }
    fn real_path(&self, p: &Path) -> Option<PathBuf> {
        self.0.get(p).cloned()
    }
}

#[test]
fn 真的檔案_在_plans_裡才讀() {
    let tmp = tempfile::tempdir().unwrap();
    let plans = tmp.path().join(".claude").join("plans");
    std::fs::create_dir_all(plans.join("sub")).unwrap();
    for f in [plans.join("a.md"), plans.join("a.txt"), plans.join("sub").join("b.md"), tmp.path().join(".claude").join("secret.md")] {
        std::fs::write(f, PLAN).unwrap();
    }
    let read = |path: &str| plan_prompt(&RealFs, &screen_with(path), tmp.path(), None);
    assert!(read("~/.claude/plans/a.md").unwrap().text.contains("把設定頁的字改短。"));
    assert!(read(r"~\.claude\plans\a.md").is_some(), "Windows 畫面寫反斜線");
    for outside in ["~/.claude/plans/../secret.md", "~/.claude/secret.md", "~/.claude/plans/a.txt", "~/.claude/plans/sub/b.md", "~/.claude/plans/none.md"] {
        assert_eq!(read(outside), None, "{outside}");
    }
    // 換了設定資料夾：舊資料夾裡的檔不算
    assert_eq!(plan_prompt(&RealFs, &screen_with("~/.claude/plans/a.md"), tmp.path(), Some(tmp.path().join("other").into())), None);
}

#[test]
fn 連結指到_plans_外面不讀() {
    let home = root();
    let plans = home.join(".claude").join("plans");
    let shown = plans.join("a.md");
    let screen = screen_with("~/.claude/plans/a.md");
    let linked = |to: PathBuf| Links(HashMap::from([(plans.clone(), plans.clone()), (shown.clone(), to)]));
    assert!(plan_prompt(&linked(shown.clone()), &screen, &home, None).is_some());
    assert_eq!(plan_prompt(&linked(home.join(".ssh").join("key.md")), &screen, &home, None), None);
}

/// 記下被拿去解析的路徑
#[derive(Default)]
struct Asked(std::cell::RefCell<Vec<PathBuf>>);
impl Fs for Asked {
    fn exists(&self, _p: &Path) -> bool {
        true
    }
    fn read_text(&self, _p: &Path) -> Option<String> {
        Some(PLAN.into())
    }
    fn real_path(&self, p: &Path) -> Option<PathBuf> {
        self.0.borrow_mut().push(p.to_path_buf());
        Some(p.to_path_buf())
    }
}

#[test]
fn 不照寫法的路徑_不拿去解析() {
    let home = root();
    let unasked = |shown: &str, home: &Path| {
        let fs = Asked::default();
        assert_eq!(plan_prompt(&fs, &screen_with(shown), home, None), None, "{shown}");
        assert!(fs.0.borrow().is_empty(), "{shown}：{:?}", fs.0.borrow());
    };
    for shown in ["//host/share/.claude/plans/a.md", r"\\host\share\a.md", "~//host/share/a.md", "~/.claude/plans/../a.md", "~/other/a.md", "D:/elsewhere/a.md"] {
        unasked(shown, &home);
    }
    // 就算和 plans 的字面對得上，兩個斜線開頭的也不收
    unasked("//host/share/.claude/plans/a.md", Path::new("//host/share"));
    // 照寫法的兩種：`~` 開頭、完整的 plans 路徑
    for shown in ["~/.claude/plans/a.md".to_string(), format!("{}/.claude/plans/a.md", home.display())] {
        let fs = Asked::default();
        assert!(plan_prompt(&fs, &screen_with(&shown), &home, None).is_some(), "{shown}");
        assert_eq!(fs.0.borrow().len(), 2, "{shown}");
    }
}

#[test]
fn _8026_工作資料夾包住計畫檔_畫面寫從工作資料夾算起的路徑_照樣讀得到() {
    let home = root();
    let plans = home.join(".claude").join("plans");
    for shown in [".claude/plans/a.md", r".claude\plans\a.md", "plans/a.md", "h/.claude/plans/a.md"] {
        let fs = Asked::default();
        assert!(plan_prompt(&fs, &screen_with(shown), &home, None).is_some(), "{shown}");
        assert_eq!(*fs.0.borrow(), [plans.clone(), plans.join("a.md")], "{shown}");
    }
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join(".claude").join("plans");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("a.md"), PLAN).unwrap();
    let read = |path: &str| plan_prompt(&RealFs, &screen_with(path), tmp.path(), None);
    assert!(read(".claude/plans/a.md").unwrap().text.contains("把設定頁的字改短。"));
    assert_eq!(read(".claude/plans/none.md"), None);
}

#[test]
fn _8026_不是_plans_尾巴的相對路徑_不拿去解析() {
    let home = root();
    for shown in ["a.md", "docs/a.md", "docs/plans/a.md", "claude/plans/a.md", ".claude/a.md", ".claude/plans/sub/a.md", ".claude/plans/../plans/a.md", "./.claude/plans/a.md", "~.claude/plans/a.md"] {
        let fs = Asked::default();
        assert_eq!(plan_prompt(&fs, &screen_with(shown), &home, None), None, "{shown}");
        assert!(fs.0.borrow().is_empty(), "{shown}：{:?}", fs.0.borrow());
    }
}

#[cfg(unix)]
#[test]
fn 真的檔案系統_指到外面的連結不讀() {
    let tmp = tempfile::tempdir().unwrap();
    let plans = tmp.path().join(".claude").join("plans");
    std::fs::create_dir_all(&plans).unwrap();
    let outside = tmp.path().join("outside.md");
    std::fs::write(&outside, PLAN).unwrap();
    std::os::unix::fs::symlink(&outside, plans.join("link.md")).unwrap();
    assert_eq!(RealFs.real_path(&plans.join("link.md")), RealFs.real_path(&outside), "要解開成指到的那個檔");
    assert_eq!(plan_prompt(&RealFs, &screen_with("~/.claude/plans/link.md"), tmp.path(), None), None);
}

#[test]
fn 超過後台上限就不給() {
    let tmp = tempfile::tempdir().unwrap();
    let plans = tmp.path().join(".claude").join("plans");
    std::fs::create_dir_all(&plans).unwrap();
    std::fs::write(plans.join("a.md"), format!("{PLAN}{}", "長".repeat(PHONE_TEXT_MAX))).unwrap();
    assert_eq!(plan_prompt(&RealFs, &screen_with("~/.claude/plans/a.md"), tmp.path(), None), None);
}
