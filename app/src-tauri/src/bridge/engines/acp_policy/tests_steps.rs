use super::*;

fn s(p: &Path) -> String {
    p.display().to_string()
}

fn link(link: &Path, target: &Path) {
    use crate::home::Ops;
    crate::home::RealOps.make_link(link, target).unwrap();
}

fn step_output(brain: &Path, conv: &str, n: &str) -> PathBuf {
    let dir = brain.join(conv).join(".system_generated").join("steps").join(n);
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("output.txt");
    std::fs::write(&f, "long").unwrap();
    f
}

#[test]
fn _3823_讀這段對話自己的指令長輸出放行() {
    let d = tempfile::tempdir().unwrap();
    let brain = agy_brain(d.path());
    let own = step_output(&brain, "c1", "3");
    assert!(agy_own_step_output(&[s(&own)], &brain, "c1", d.path()));
    assert!(agy_own_step_output(&[s(&own), s(&step_output(&brain, "c1", "12"))], &brain, "c1", d.path()));
}

#[test]
fn _3823_別段對話_其他系統檔_格式不對_沒帶路徑都不放行() {
    let d = tempfile::tempdir().unwrap();
    let brain = agy_brain(d.path());
    let base = d.path();
    let own = step_output(&brain, "c1", "3");
    let other = step_output(&brain, "c2", "3");
    let sys = brain.join("c1").join(".system_generated");
    std::fs::write(sys.join("steps").join("3").join("input.txt"), "x").unwrap();
    std::fs::write(sys.join("state.json"), "x").unwrap();
    assert!(!agy_own_step_output(&[s(&other)], &brain, "c1", base), "別段對話的長輸出");
    assert!(!agy_own_step_output(&[s(&own), s(&other)], &brain, "c1", base), "夾一個別段的就不行");
    assert!(!agy_own_step_output(&[s(&sys.join("steps").join("3").join("input.txt"))], &brain, "c1", base), "同一步的其他檔");
    assert!(!agy_own_step_output(&[s(&sys.join("state.json"))], &brain, "c1", base), ".system_generated 其他檔");
    assert!(!agy_own_step_output(&[s(&sys.join("steps").join("3"))], &brain, "c1", base), "步驟資料夾本身");
    assert!(!agy_own_step_output(&[s(&sys.join("steps").join("x3").join("output.txt"))], &brain, "c1", base), "步驟編號不是數字");
    assert!(!agy_own_step_output(&[s(&brain.join("c1").join("output.txt"))], &brain, "c1", base), "不在 steps 底下");
    assert!(!agy_own_step_output(&[], &brain, "c1", base), "沒帶路徑");
    assert!(!agy_own_step_output(&[s(&own)], &brain, "", base), "還不知道是哪一段對話");
    assert!(!agy_own_step_output(&[s(&own)], &brain, "..", base), "對話編號格式不對");
    assert!(!agy_own_step_output(&[s(&own)], &d.path().join("nope"), "c1", base), "brain 不存在");
}

#[test]
fn _3823_用點點或捷徑繞進別段的長輸出不放行() {
    let d = tempfile::tempdir().unwrap();
    let brain = agy_brain(d.path());
    let base = d.path();
    step_output(&brain, "c1", "3");
    let other = step_output(&brain, "c2", "7");
    let dots = brain.join("c1").join(".system_generated").join("steps").join("3").join("..").join("..").join("..").join("..").join("c2").join(".system_generated").join("steps").join("7").join("output.txt");
    assert!(!agy_own_step_output(&[s(&dots)], &brain, "c1", base), "用 .. 繞到別段");
    link(&brain.join("c1").join(".system_generated").join("steps").join("9"), other.parent().unwrap());
    assert!(!agy_own_step_output(&[s(&brain.join("c1").join(".system_generated").join("steps").join("9").join("output.txt"))], &brain, "c1", base), "步驟資料夾是捷徑指到別段");
    let out = d.path().join("elsewhere");
    std::fs::create_dir_all(&out).unwrap();
    std::fs::write(out.join("output.txt"), "x").unwrap();
    link(&brain.join("c1").join(".system_generated").join("steps").join("10"), &out);
    assert!(!agy_own_step_output(&[s(&brain.join("c1").join(".system_generated").join("steps").join("10").join("output.txt"))], &brain, "c1", base), "步驟資料夾是捷徑指到 brain 外面");
    link(&brain.join("c3"), &brain.join("c2"));
    assert!(!agy_own_step_output(&[s(&brain.join("c3").join(".system_generated").join("steps").join("7").join("output.txt"))], &brain, "c3", base), "對話資料夾本身是捷徑");
}

#[test]
fn _3823_agy_自己的系統目錄才算可以請它換方法_登入資料與一般檔不算() {
    let d = tempfile::tempdir().unwrap();
    let brain = agy_brain(d.path());
    let base = d.path();
    let other = step_output(&brain, "c2", "7");
    std::fs::create_dir_all(brain.join("c1")).unwrap();
    assert!(agy_internal_read(&[s(&other)], &brain, base));
    assert!(agy_internal_read(&[s(&brain.join("c1").join(".system_generated").join("state.json"))], &brain, base));
    assert!(!agy_internal_read(&[s(&d.path().join(".gemini").join("oauth_creds.json"))], &brain, base), "登入資料");
    assert!(!agy_internal_read(&[s(&brain.join("c1").join("notes.md"))], &brain, base), "對話資料夾裡的一般檔");
    assert!(!agy_internal_read(&[s(&brain.join("x.md"))], &brain, base), "brain 底下直接放的檔");
    assert!(!agy_internal_read(&[s(&other), s(&d.path().join(".ssh").join("id"))], &brain, base), "夾一個外面的就不算");
    assert!(!agy_internal_read(&[], &brain, base));
}

#[test]
fn _3823_捷徑加點點_檢查的位置和實際開啟的位置一致才放行() {
    let d = tempfile::tempdir().unwrap();
    let brain = agy_brain(d.path());
    let base = d.path();
    let own = step_output(&brain, "c1", "1");
    std::fs::write(&own, "c1").unwrap();
    let other = step_output(&brain, "c2", "1");
    std::fs::write(&other, "c2").unwrap();
    let c2_steps = other.parent().unwrap().parent().unwrap();
    std::fs::create_dir_all(c2_steps.join("999")).unwrap();
    let steps = brain.join("c1").join(".system_generated").join("steps");
    link(&steps.join("k"), &c2_steps.join("999"));
    let tricky = [format!("{}/k/../1/output.txt", s(&steps))];
    let opened = std::fs::read_to_string(&tricky[0]).unwrap();
    assert_eq!(agy_own_step_output(&tricky, &brain, "c1", base), opened == "c1", "放行與否要跟實際開到的檔一致");
    #[cfg(unix)]
    {
        assert_eq!(opened, "c2", "這台系統照捷徑解點點，實際開到別段");
        assert!(!agy_internal_read(&tricky, &brain, base), "檢查與開啟的位置不一致就整輪中止，不降成換方法");
    }
}

#[test]
fn _3823_捷徑加點點_跳到登入資料不降成換方法() {
    let d = tempfile::tempdir().unwrap();
    let brain = agy_brain(d.path());
    let base = d.path();
    step_output(&brain, "c1", "1");
    let creds = d.path().join(".gemini").join("x").join("y");
    std::fs::create_dir_all(&creds).unwrap();
    std::fs::write(creds.parent().unwrap().join("oauth_creds.json"), "secret").unwrap();
    let steps = brain.join("c1").join(".system_generated").join("steps");
    std::fs::write(steps.join("oauth_creds.json"), "inner").unwrap();
    link(&steps.join("k"), &creds);
    let tricky = format!("{}/k/../oauth_creds.json", s(&steps));
    let opened = std::fs::read_to_string(&tricky).unwrap();
    assert_eq!(agy_internal_read(&[tricky], &brain, base), opened == "inner", "只有實際開到 agy 自己的系統檔才給換方法");
}

#[cfg(unix)]
#[test]
fn _3823_長輸出是硬連結就不放行也不給換方法() {
    let d = tempfile::tempdir().unwrap();
    let brain = agy_brain(d.path());
    let base = d.path();
    let own = step_output(&brain, "c1", "2");
    std::fs::remove_file(&own).unwrap();
    let key = d.path().join(".ssh").join("id");
    std::fs::create_dir_all(key.parent().unwrap()).unwrap();
    std::fs::write(&key, "secret").unwrap();
    std::fs::hard_link(&key, &own).unwrap();
    assert!(!agy_own_step_output(&[s(&own)], &brain, "c1", base));
    assert!(!agy_internal_read(&[s(&own)], &brain, base));
}
