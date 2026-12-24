pub const MAX_IMAGE_BYTES: usize = 300 * 1024;

pub fn image_data_uri(b: &[u8]) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    if b.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let mime = if b.starts_with(&[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]) {
        "image/png"
    } else if b.len() > 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        "image/webp"
    } else {
        return None;
    };
    Some(format!("data:{mime};base64,{}", STANDARD.encode(b)))
}
