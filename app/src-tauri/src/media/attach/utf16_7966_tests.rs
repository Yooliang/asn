use super::*;

#[test]
fn _7966_存成_utf16_的文字檔傳得出去_假的照擋() {
    let file = |text: &str, big: bool| -> Vec<u8> { std::iter::once(0xFEFF).chain(text.encode_utf16()).flat_map(|u| if big { u.to_be_bytes() } else { u.to_le_bytes() }).collect() };
    let exe = [&[0xFF, 0xFE][..], b"MZ\x90\x00\x03\x00\x00\x00\x04\x00\x00\x00"].concat();
    for mime in ["text/plain", "text/csv", "application/json", "text/markdown"] {
        for big in [false, true] {
            let good = file("name,數量\r\n\u{1b}[31m甲😀Ø,3\r\n", big);
            assert!(content_ok(mime, &good));
            assert!(!content_ok(mime, &good[..good.len() - 1]));
        }
        assert!(!content_ok(mime, &exe));
        assert!(!content_ok(mime, &exe[2..]));
    }
    assert!(!content_ok("application/pdf", &file("%PDF-", false)));
    let sent = parse_photo(&json!({ "kind": "file", "to_node": "W", "name": "數量.csv", "data": STANDARD.encode(file("a,b\r\n", false)), "caption": "" })).unwrap();
    assert_eq!(sent.bytes, file("a,b\r\n", false));
}
