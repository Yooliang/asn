use image::codecs::webp::WebPEncoder;
use image::{imageops::FilterType, metadata::Orientation, DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use std::io::Cursor;

const ROUNDS: [(f64, f64); 5] = [(2048.0, 1280.0), (1600.0, 1000.0), (2048.0, 0.0), (1600.0, 0.0), (1200.0, 0.0)];
const MAX_PIXELS: f64 = 8_000_000.0;
const HARD_EDGE: f64 = 8192.0;
const MAX_SIDE: u32 = 20_000;
const MAX_ALLOC: u64 = 512 * 1024 * 1024;

fn fit(w: u32, h: u32, (long, short): (f64, f64)) -> (u32, u32) {
    let (w, h) = (f64::from(w), f64::from(h));
    let (hi, lo) = (w.max(h), w.min(h));
    let want = (long / hi).max(short / lo).min(1.0);
    let cap = (MAX_PIXELS / (w * h)).sqrt().min(HARD_EDGE / hi);
    let side = |v: f64| if want <= cap { (v * want).round() } else { (v * cap).floor() }.max(1.0) as u32;
    (side(w), side(h))
}

fn sizes(w: u32, h: u32) -> Vec<(u32, u32)> {
    let mut out: Vec<(u32, u32)> = vec![];
    let area = |(w, h): (u32, u32)| u64::from(w) * u64::from(h);
    for s in ROUNDS.map(|r| fit(w, h, r)) {
        if out.last().is_none_or(|l| area(s) < area(*l)) {
            out.push(s);
        }
    }
    out
}

fn open(bytes: &[u8]) -> Result<DynamicImage, String> {
    let broken = |e: image::ImageError| format!("打不開這張圖（檔案壞了或太大）：{e}");
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format().map_err(|e| e.to_string())?;
    if !matches!(reader.format(), Some(ImageFormat::Png | ImageFormat::Jpeg)) {
        return Err("內容不是 png 或 jpg".into());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_ALLOC);
    decode_oriented(reader, limits).map_err(broken)
}

pub fn decode_oriented(mut reader: ImageReader<Cursor<&[u8]>>, mut limits: Limits) -> Result<DynamicImage, image::ImageError> {
    reader.limits(limits.clone());
    let mut decoder = reader.into_decoder()?;
    limits.reserve(decoder.total_bytes())?;
    decoder.set_limits(limits)?;
    let turned = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(turned);
    Ok(img)
}

fn encode(img: &DynamicImage) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let flat = if img.color().has_alpha() { DynamicImage::ImageRgba8(img.to_rgba8()) } else { DynamicImage::ImageRgb8(img.to_rgb8()) };
    flat.write_with_encoder(WebPEncoder::new_lossless(&mut out)).map_err(|e| format!("轉不成 webp：{e}"))?;
    Ok(out)
}

pub fn to_webp(bytes: &[u8], limit: usize) -> Result<Vec<u8>, String> {
    let img = open(bytes)?;
    let full = (img.width(), img.height());
    for (w, h) in sizes(full.0, full.1) {
        let out = if (w, h) == full { encode(&img)? } else { encode(&img.resize_exact(w, h, FilterType::Lanczos3))? };
        if out.len() <= limit {
            return Ok(out);
        }
    }
    Err(format!("這張圖太複雜，縮小後還是超過 {} MB", limit / 1024 / 1024))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 縮放跟手機和電腦版同一套() {
        assert_eq!(sizes(800, 600), [(800, 600)]);
        assert_eq!(sizes(4000, 3000), [(2048, 1536), (1600, 1200), (1200, 900)]);
        assert_eq!(sizes(1080, 9000)[0], (979, 8164));
        assert_eq!(sizes(12_000, 9_000)[0], (2048, 1536));
        assert_eq!(fit(1, 30_000, ROUNDS[0]), (1, 8192));
    }

    #[test]
    fn 共用解碼在解碼前先擋超過記憶體上限的圖() {
        let mut png = Vec::new();
        DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(100, 100, image::Rgba([0, 0, 0, 255]))).write_with_encoder(image::codecs::png::PngEncoder::new(&mut png)).unwrap();
        let mut limits = Limits::default();
        limits.max_alloc = Some(1_000);
        assert!(decode_oriented(ImageReader::with_format(Cursor::new(&png[..]), ImageFormat::Png), limits.clone()).is_err());
        limits.max_alloc = Some(1_000_000);
        assert!(decode_oriented(ImageReader::with_format(Cursor::new(&png[..]), ImageFormat::Png), limits).is_ok());
    }
}
