use super::*;

#[test]
fn _9227_minimax_要開一次程式才問得到_失敗十分鐘後才再問_沒登入的照舊一分鐘() {
    let kept = |v: Vendor, code: Code| ttl_for(&Slot { at: Instant::now(), ok_at: Instant::now(), value: VendorModels::error(v, code, "") });
    assert_eq!((kept(Vendor::Minimax, Code::Timeout), kept(Vendor::Minimax, Code::NotLoggedIn), kept(Vendor::Grok, Code::Timeout)), (NOT_INSTALLED_TTL, FAIL_TTL, FAIL_TTL));
}
