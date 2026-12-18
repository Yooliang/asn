use super::*;

#[tokio::test]
async fn _4927_mail_門鈴只收信_不拉群組_全拉才拉() {
    let mut h = harness(&[("T-甲", "idle")]).await;
    h.fr.st.lock().unwrap().rooms = vec![json!({"id": "R1", "name": "專案群", "last_seq": 2, "mine": [{"member": "T~T-甲", "read_seq": 1}], "messages": [{"seq": 2, "from": "W~W-政策", "from_name": "政策", "trust": "member", "body": "群組內文", "mentions": [], "at": "t", "forMe": {"T-甲": true}}]})];
    h.core.pull_mail("bell-mail", T0 + 1).await;
    {
        let s = h.fr.st.lock().unwrap();
        assert_eq!(s.inbox_queries.len(), 1, "mail 門鈴要收信");
        assert!(s.room_reads.is_empty(), "mail 門鈴不拉群組訊息");
        assert_eq!(s.launch_pending_calls, 0, "mail 門鈴不領開視窗待辦");
    }
    h.core.pull("bell", T0 + 2).await;
    assert!(!h.fr.st.lock().unwrap().room_reads.is_empty(), "沒帶種類的門鈴照舊全拉群組");
}
