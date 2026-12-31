use super::*;

fn screen() -> ClaudeScreen {
    let opt = |n, l: &str| ClaudeOption { n, label: l.to_string() };
    ClaudeScreen {
        kind: ClaudeScreenKind::Permission,
        question: "Do you want to proceed?".into(),
        options: vec![opt(1, "Yes"), opt(2, "Yes, and don't ask again"), opt(3, "No")],
        cursor: 0,
        allow_once: Some(1),
        deny: Some(3),
        pickable: false,
        arrows: false,
        submit: None,
    }
}

#[test]
fn 手機只給這一次和拒絕() {
    let n: Vec<u32> = phone_options(&screen(), true).iter().map(|o| o.n).collect();
    assert_eq!(n, vec![1, 3]);
}

#[test]
fn 手機的權限按鈕用中文_編號照原本() {
    let o = phone_options(&screen(), true);
    let got: Vec<(u32, &str)> = o.iter().map(|o| (o.n, o.label.as_str())).collect();
    assert_eq!(got, vec![(1, PHONE_ALLOW_ONCE), (3, PHONE_DENY)], "按鈕字不是 Claude 的英文原文");
    let o = phone_options(&screen(), false);
    assert_eq!(o.iter().map(|o| (o.n, o.label.as_str())).collect::<Vec<_>>(), vec![(3, PHONE_DENY)]);
}

#[test]
fn 內容不完整只能拒絕() {
    let n: Vec<u32> = phone_options(&screen(), false).iter().map(|o| o.n).collect();
    assert_eq!(n, vec![3]);
}
