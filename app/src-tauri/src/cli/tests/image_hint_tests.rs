use super::*;

fn put_webp(d: &Path, file: &str, w: u32, h: u32) -> String {
    let p = d.join(file);
    image::DynamicImage::ImageRgb8(image::RgbImage::new(w, h)).save(&p).unwrap();
    p.to_string_lossy().to_string()
}

#[test]
fn 又窄又長的圖寄出後提醒一行_一般的圖不提醒() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let tall = put_webp(&f.home, "tall.webp", 890, 2179);
    let shot = put_webp(&f.home, "shot.webp", 1080, 2400);
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "x", "--no-reply", "--file", &tall, "--file", &shot], "");
    assert_eq!(c, 0, "{err}");
    assert!(err.contains("tall.webp 是又窄又長的圖（890×2179）"), "{err}");
    assert!(!err.contains("shot.webp"), "{err}");
}
