use super::*;

#[test]
fn _4528_官方這一對主機互認_其他照舊() {
    let signed = "https://etccgmkrosbzpltudlgt.supabase.co/storage/v1/object/upload/sign/attachments/x?token=t";
    assert!(same_host(signed, "https://relay.myasn.app"), "新預設網址收到 Supabase 簽的上傳網址");
    assert!(same_host(signed, "https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay"));
    assert!(same_host("https://relay.myasn.app/storage/v1/object/sign/attachments/x?token=t", "https://etccgmkrosbzpltudlgt.supabase.co/functions/v1/relay"));
    for bad in ["https://evil.example.com/x", "https://relay.myasn.app.evil.com/x", "https://etccgmkrosbzpltudlgt.supabase.co.evil.com/x", "http://relay.myasn.app/x", "https://relay.myasn.app:8443/x", "https://other.supabase.co/x"] {
        assert!(!same_host(bad, "https://relay.myasn.app"), "{bad}");
    }
    assert!(!same_host(signed, "https://relay.example.test"), "自訂網址不認官方這一對");
    assert!(!same_host(signed, "http://relay.myasn.app"), "base 不是 https 不認");
}
