use super::*;

#[test]
fn _9227_minimax_要開一次程式才問得到_失敗十分鐘後才再問_沒登入的照舊一分鐘() {
    let kept = |v: Vendor, code: Code| ttl_for(&Slot { at: Instant::now(), ok_at: Instant::now(), value: VendorModels::error(v, code, "") });
    assert_eq!((kept(Vendor::Minimax, Code::Timeout), kept(Vendor::Minimax, Code::NotLoggedIn), kept(Vendor::Grok, Code::Timeout)), (NOT_INSTALLED_TTL, FAIL_TTL, FAIL_TTL));
}

#[test]
fn _9227_按重新讀取要傳到問_mcode_那一支_背景重查不算使用者按的() {
    let src = include_str!("../../agent_tools/models/mod.rs").replace("\r\n", "\n");
    let body = |from: &str| src.split_once(from).unwrap().1.split_once("\n}\n").unwrap().0;
    assert!(body("pub async fn probe(v").contains("probe_uncached(v, force)"));
    assert!(body("pub fn snapshot(v").contains("probe_uncached(v, false)"));
    assert!(body("pub async fn probe_uncached(").contains("read(asked_by_user).await"));
    let own = include_str!("minimax_models.rs");
    assert!(own.contains("Reads::Itself(|asked_by_user| Box::pin(read_aside(asked_by_user)))") && own.contains("read(PROBE_TIMEOUT, asked_by_user)"));
}
