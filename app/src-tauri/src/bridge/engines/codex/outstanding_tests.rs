use super::Out;

#[test]
fn _1917_codex_舊視窗關掉後還沒再看過一次_信不能搬() {
    let waiting = |closed_at: Option<u64>, text: Option<&str>| Out { closed_at, text: text.map(String::from), ..Out::default() }.left_behind();
    assert_eq!(waiting(None, Some("還沒輪到的")), None, "剛看到關掉，那封可能才做完，要再讀一次紀錄才算數");
    assert_eq!(waiting(Some(1), Some("還沒輪到的")).as_deref(), Some("還沒輪到的"));
    assert_eq!(waiting(Some(1), None), None, "重開過，內文不在了");
}
