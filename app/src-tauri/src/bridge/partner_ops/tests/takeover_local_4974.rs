#[test]
fn _4974_接手只有本機畫面的指令叫得到_別台經收發室叫不到() {
    fn walk(dir: &std::path::Path, root: &std::path::Path, source_files: &mut Vec<String>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let rel = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            if rel.contains("tests") {
                continue;
            }
            if path.is_dir() {
                walk(&path, root, source_files);
            } else if rel.ends_with(".rs") {
                let src = std::fs::read_to_string(&path).unwrap();
                if ["takeover_claude(", "takeover_at(", "partner_ops::takeover", "claude_takeover_"].iter().any(|n| src.contains(n)) {
                    source_files.push(rel);
                }
            }
        }
    }
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut source_files = Vec::new();
    walk(&root, &root, &mut source_files);
    let local = ["bridge/name_gate.rs", "bridge/partner_ops/takeover.rs", "lib.rs", "lib/partner_cmds.rs"];
    assert!(source_files.iter().all(|f| local.contains(&f.as_str())), "接手只能從本機畫面叫：{source_files:?}");
    for entry in std::fs::read_dir(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities")).unwrap() {
        assert!(!std::fs::read_to_string(entry.unwrap().path()).unwrap().contains("\"remote\""), "本機指令不開放給遠端網頁");
    }
}
