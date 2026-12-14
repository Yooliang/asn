use super::*;

fn counting(command: &str, clock: &str, always: &str) -> String {
    format!(
        "{}\n Bash command\n   {command}\n\n Claude Code will automatically block this request in {clock}, to avoid holding up an unattended session\n Do you want to proceed?\n ❯ 1. Yes\n   2. {always}\n   3. No\n\n Esc to cancel\n",
        "─".repeat(120)
    )
}

fn narrow(clock: &str) -> String {
    counting("mkdir d1", clock, "Yes, always").replace(", to avoid holding up", ", to\n avoid holding up")
}

fn show(rig: &Rig, screen: String) {
    *rig.runner.inner.screen.borrow_mut() = screen;
}

fn showing(screen: String) -> Rig {
    let rig = permission_rig();
    show(&rig, screen);
    rig
}

fn first() -> String {
    counting("mkdir d1", "1:46", "Yes, always")
}

fn phone(rig: &Rig) -> PhoneOffer {
    rig.svc.phone_offer_with(&code_of("小乙"), Some(SESSION_PID)).unwrap()
}

fn desk(rig: &Rig) -> PermissionPrompt {
    rig.svc.permission_prompt_with(&code_of("小乙"), Some(SESSION_PID)).unwrap()
}

fn press_all(rig: &Rig, offer: &PhoneOffer, prompt: &PermissionPrompt) -> Vec<Result<(), String>> {
    let who = code_of("小乙");
    vec![
        rig.svc.phone_answer_with(&who, &offer.hash, 1, Some(SESSION_PID)),
        rig.svc.permission_choose_with(&who, &prompt.choice_hash, 2, Some(SESSION_PID)),
        rig.svc.permission_answer_with(&who, &prompt.hash, false, Some(SESSION_PID)),
    ]
}

#[test]
fn 倒數秒數變了_手機和電腦照樣送出() {
    let rig = showing(first());
    let (offer, prompt) = (phone(&rig), desk(&rig));
    assert!(offer.text.contains("in 1:46") && prompt.text.contains("in 1:46"), "顯示照舊");
    show(&rig, counting("mkdir d1", "0:09", "Yes, always"));
    assert_eq!(press_all(&rig, &offer, &prompt), vec![Ok(()), Ok(()), Ok(())]);
    assert_eq!(sent(&rig), vec!["1", "2", "3"]);
    assert_eq!(phone(&rig).hash, offer.hash);
    assert_eq!(desk(&rig).choice_hash, prompt.choice_hash);
}

#[test]
fn 換行的倒數_秒數變了照樣送出() {
    let rig = showing(narrow("1:46"));
    let (offer, prompt) = (phone(&rig), desk(&rig));
    show(&rig, narrow("0:59"));
    assert_eq!(press_all(&rig, &offer, &prompt), vec![Ok(()), Ok(()), Ok(())]);
}

#[test]
fn 倒數那一行後來才出現_照樣送出() {
    let without = first().lines().filter(|l| !l.contains("unattended")).collect::<Vec<_>>().join("\n");
    let rig = showing(without);
    let (offer, prompt) = (phone(&rig), desk(&rig));
    show(&rig, first());
    assert_eq!(press_all(&rig, &offer, &prompt), vec![Ok(()), Ok(()), Ok(())]);
}

fn sentence(clock: &str) -> String {
    format!(" Claude Code will automatically block this request in {clock}, to avoid holding up an unattended session")
}

fn refused(rig: &Rig, offer: &PhoneOffer, prompt: &PermissionPrompt) {
    for result in press_all(rig, offer, prompt) {
        assert!(result.unwrap_err().contains("變了"));
    }
    assert!(sent(rig).is_empty());
}

#[test]
fn 指令區塞滿倒數句_照原長度判不完整_不給只有這一次() {
    let filler = format!("{}\n", sentence("1:00")).repeat(200);
    let rig = showing(counting(&format!("true\n{filler}   rm -rf d1"), "1:46", "Yes, always"));
    let offer = phone(&rig);
    assert!(!offer.complete);
    assert_eq!(offer.options.iter().map(|o| o.n).collect::<Vec<_>>(), vec![3]);
    assert!(offer.full_len > PHONE_TEXT_MAX);
    assert!(desk(&rig).text.contains("rm -rf d1"));
}

#[test]
fn 續行反斜線中間插倒數句_雜湊不同_三條路都不送() {
    let plain = counting("echo hi \\\n   rm -rf d1", "1:46", "Yes, always");
    let split = counting(&format!("echo hi \\\n{}\n   rm -rf d1", sentence("1:46")), "1:46", "Yes, always");
    let rig = showing(plain);
    let (offer, prompt) = (phone(&rig), desk(&rig));
    show(&rig, split);
    assert_ne!(phone(&rig).hash, offer.hash);
    assert_ne!(desk(&rig).hash, prompt.hash);
    refused(&rig, &offer, &prompt);
}

#[test]
fn 兩個倒數句_只有問句上方那個不算() {
    let both = |inside: &str, above: &str| counting(&format!("echo\n{}\n   rm d1", sentence(inside)), above, "Yes, always");
    let rig = showing(both("1:00", "1:46"));
    let (offer, prompt) = (phone(&rig), desk(&rig));
    show(&rig, both("1:01", "1:46"));
    refused(&rig, &offer, &prompt);
    show(&rig, both("1:00", "0:09"));
    assert_eq!(press_all(&rig, &offer, &prompt), vec![Ok(()), Ok(()), Ok(())]);
}

#[test]
fn 指令只差一個數字_選項換字_像倒數的別行_都不送() {
    let lookalike = |n: u32| first().replace("   mkdir d1", &format!("   mkdir d1\n block this request in 1:4{n}"));
    for (before, after) in [
        (first(), counting("mkdir d2", "1:45", "Yes, always")),
        (first(), counting("mkdir d1", "1:45", "Yes, never")),
        (lookalike(1), lookalike(2)),
    ] {
        let rig = showing(before);
        let (offer, prompt) = (phone(&rig), desk(&rig));
        show(&rig, after.clone());
        for result in press_all(&rig, &offer, &prompt) {
            assert!(result.unwrap_err().contains("變了"), "{after}");
        }
        assert!(sent(&rig).is_empty());
    }
}

fn iconed(clock: &str) -> String {
    let dash = "╌".repeat(120);
    format!(
        "{}\n Bash command\n Remove the nonexistent directory C:/asn-3317-nonexistent\n{dash}\n rm -rf C:/asn-3317-nonexistent\n{dash}\n Dangerous rm operation on critical path: C:/asn-3317-nonexistent\n ⚠ Claude Code will automatically block this request in {clock}, to avoid holding up an unattended session\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n tab to amend · ctrl+x r to report unwanted prompt · esc to cancel\n",
        "─".repeat(120)
    )
}

#[test]
fn _3317_倒數行前面有警告符號的真框_秒數跳了手機照樣送出() {
    let rig = showing(iconed("1:56"));
    let offer = phone(&rig);
    assert!(offer.text.contains("⚠ Claude Code will automatically block this request in 1:56"), "顯示照舊：{}", offer.text);
    show(&rig, iconed("1:43"));
    assert_eq!(phone(&rig).hash, offer.hash);
    assert_eq!(rig.svc.phone_answer_with(&code_of("小乙"), &offer.hash, 2, Some(SESSION_PID)), Ok(()));
    assert_eq!(sent(&rig), vec!["2"]);
}
