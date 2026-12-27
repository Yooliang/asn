use std::path::Path;

pub fn is_receiver_dir(p: &str) -> bool {
    let p = Path::new(p);
    p.file_name().is_some_and(|n| n == "cwd") && p.parent().and_then(Path::file_name).and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("machine-"))
}

pub fn without_receiver(list: Vec<String>) -> Vec<String> {
    list.into_iter().filter(|p| !is_receiver_dir(p)).collect()
}
