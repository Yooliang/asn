use super::*;
use image::{DynamicImage, GenericImageView, ImageFormat, Rgb, RgbImage};

fn put_file(d: &Path, file: &str, b: &[u8]) -> String {
    let p = d.join(file);
    std::fs::write(&p, b).unwrap();
    p.to_string_lossy().to_string()
}

fn left_red(w: u32, h: u32) -> DynamicImage {
    DynamicImage::ImageRgb8(RgbImage::from_fn(w, h, |x, _| if x < w / 2 { Rgb([220, 20, 20]) } else { Rgb([20, 20, 220]) }))
}

fn bytes_of(img: &DynamicImage, as_: ImageFormat) -> Vec<u8> {
    let mut out = std::io::Cursor::new(vec![]);
    img.write_to(&mut out, as_).unwrap();
    out.into_inner()
}

fn shot_sideways(jpg: Vec<u8>) -> Vec<u8> {
    let mut exif = b"\xff\xe1\x00\x22Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0".to_vec();
    exif.splice(0..0, jpg[..2].to_vec());
    exif.extend(&jpg[2..]);
    exif
}

fn send(f: &Fx, file: &str) -> (i32, String) {
    let (c, _, err) = go(&f.env, &["send", "--to", "PC1", "--body", "畫面", "--no-reply", "--file", file], "");
    (c, err)
}

fn sent_photo(b: &Fake) -> DynamicImage {
    let put = b.reqs.lock().unwrap().iter().find(|r| r.method == "PUT").cloned().unwrap();
    assert!(!put.body.windows(4).any(|w| w == b"EXIF"));
    image::load_from_memory_with_format(&put.body, ImageFormat::WebP).unwrap()
}

#[test]
fn 截圖是_png_自動轉成_webp_寄出() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let p = put_file(&f.home, "截圖.PNG", &bytes_of(&left_red(800, 600), ImageFormat::Png));
    let (c, err) = send(&f, &p);
    assert_eq!(c, 0, "{err}");
    let init = b.of("attach_init")[0].json();
    assert_eq!((init["kind"].as_str(), init["mime"].as_str(), init["name"].as_str()), (Some("image"), Some("image/webp"), Some("截圖.webp")));
    assert_eq!((init["width"].as_u64(), init["height"].as_u64()), (Some(800), Some(600)));
    assert_eq!(b.of("send")[0].json()["body"], "〔照片〕截圖.webp\n畫面");
    let got = sent_photo(&b);
    assert_eq!(got.dimensions(), (800, 600));
    assert_eq!((got.get_pixel(10, 10).0[0], got.get_pixel(790, 10).0[2]), (220, 220));
}

#[test]
fn 透明的_png_照樣透明() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let clear = DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(40, 40, image::Rgba([9, 9, 9, 0])));
    let p = put_file(&f.home, "a.png", &bytes_of(&clear, ImageFormat::Png));
    assert_eq!(send(&f, &p).0, 0);
    assert_eq!(sent_photo(&b).get_pixel(5, 5).0[3], 0);
}

#[test]
fn 相機照片縮小_照拍攝方向轉正_拍攝資訊不帶過去() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let p = put_file(&f.home, "IMG_1.jpeg", &shot_sideways(bytes_of(&left_red(2400, 1800), ImageFormat::Jpeg)));
    let (c, err) = send(&f, &p);
    assert_eq!(c, 0, "{err}");
    let got = sent_photo(&b);
    assert_eq!(got.dimensions(), (1536, 2048));
    let (top, bottom) = (got.get_pixel(700, 20).0, got.get_pixel(700, 2000).0);
    assert!(top[0] > 180 && bottom[2] > 180, "{top:?} {bottom:?}");
}

#[test]
fn 壓不進上限就再縮一級() {
    let mut seed = 7u32;
    let noise = RgbImage::from_fn(1500, 300, |_, _| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        Rgb([(seed >> 24) as u8, (seed >> 16) as u8, (seed >> 8) as u8])
    });
    let png = bytes_of(&DynamicImage::ImageRgb8(noise), ImageFormat::Png);
    let limit = 1_100_000;
    assert!(png.len() > limit);
    let out = crate::cli::photo::to_webp(&png, limit).unwrap();
    assert!(out.len() <= limit);
    assert_eq!(image::load_from_memory(&out).unwrap().dimensions(), (1200, 240));
    assert!(crate::cli::photo::to_webp(&png, 1000).unwrap_err().contains("太複雜"));
}

#[test]
fn 壞掉的圖_假的_png_其他格式_說清楚不寄信() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let whole = bytes_of(&left_red(300, 200), ImageFormat::Png);
    for (file, body, why) in [
        ("cut.png", &whole[..whole.len() / 2], "打不開這張圖"),
        ("fake.png", b"GIF89a......".as_slice(), "內容不是 png 或 jpg"),
        ("a.gif", b"GIF89a......".as_slice(), "先轉成 png 或 jpg"),
        ("empty.jpg", b"".as_slice(), "檔案是空的"),
    ] {
        let (c, err) = send(&f, &put_file(&f.home, file, body));
        assert_eq!(c, 1, "{file}");
        assert!(err.contains(why), "{file} → {err}");
    }
    assert_eq!(b.count(), 0);
}

#[test]
fn 截圖本身比照片上限大_先轉小再寄() {
    let b = backend(200);
    let f = fx(&b.url(), Some("T-視窗甲"));
    let mut big = bytes_of(&left_red(800, 600), ImageFormat::Png);
    big.resize(crate::media::attach::MAX_BYTES + 1, 0);
    let p = put_file(&f.home, "大截圖.png", &big);
    let (c, err) = send(&f, &p);
    assert_eq!(c, 0, "{err}");
    assert_eq!(sent_photo(&b).dimensions(), (800, 600));
}
