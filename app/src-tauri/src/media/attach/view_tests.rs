//! #3000：在 ASN 裡看附件只放行圖片、md、pdf；其他型別照舊請使用者另存。
//! 還原驗證：`view_data_url` 只放行圖片 → 第一支紅；一律放行 → 第二支紅。
use super::*;

#[test]
fn _3000_md_與_pdf_可以拿到內容_前綴照自己的型別() {
    let url = view_data_url("text/markdown", "# 標題".as_bytes()).unwrap();
    assert_eq!(url, format!("data:text/markdown;base64,{}", STANDARD.encode("# 標題".as_bytes())));
    assert!(view_data_url("application/pdf", b"%PDF-1.7").unwrap().starts_with("data:application/pdf;base64,JVBER"));
    assert!(view_data_url("image/webp", b"RIFF").unwrap().starts_with(THUMB_PREFIX), "圖片的前綴不變");
}

#[test]
fn _3000_其他型別不給內容_訊息講得出怎麼辦() {
    for mime in ["application/zip", "text/plain", "text/html", ""] {
        let e = view_data_url(mime, b"x").unwrap_err();
        assert!(e.contains("另存"), "{mime}：{e}");
    }
}
