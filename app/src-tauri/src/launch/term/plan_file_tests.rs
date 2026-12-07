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
    for outside in ["~/.claude/plans/../secret.md", "~/.claude/secret.md", "~/.claude/plans/a.txt", "~/.claude/plans/sub/b.md", "~/.claude/plans/none.md", ".claude/plans/a.md"] {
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

#[test]
fn 超過後台上限就不給() {
    let tmp = tempfile::tempdir().unwrap();
    let plans = tmp.path().join(".claude").join("plans");
    std::fs::create_dir_all(&plans).unwrap();
    std::fs::write(plans.join("a.md"), format!("{PLAN}{}", "長".repeat(PHONE_TEXT_MAX))).unwrap();
    assert_eq!(plan_prompt(&RealFs, &screen_with("~/.claude/plans/a.md"), tmp.path(), None), None);
}
