use super::*;
use std::os::unix::fs::PermissionsExt;

fn mode(p: &std::path::Path) -> u32 {
    std::fs::metadata(p).unwrap().permissions().mode() & 0o777
}

#[tokio::test]
async fn _893_待寄的回信檔只有本人讀得到_舊版留下的下次存檔也一樣_重開讀得回來() {
    let mut h = rig().await;
    std::fs::write(outbox_file(&h), r#"{"version":1,"items":[]}"#).unwrap();
    std::fs::set_permissions(outbox_file(&h), std::fs::Permissions::from_mode(0o644)).unwrap();
    set_fail(&h, 5, 503);
    reply(&mut h, SECRET, T0 + 3_000).await;
    assert_eq!(file_items(&h), 1, "前提：這封還沒寄出去，存在檔裡");
    assert_eq!(mode(&outbox_file(&h)), 0o600);
    let c2 = new_core(&h.fr, h.work.path(), h.sessions.path(), Arc::new(FakeSink::default()), T0 + 4_000);
    assert_eq!(c2.outbox_ids().len(), 1);
}
