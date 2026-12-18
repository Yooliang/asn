#[cfg(desktop)]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(asn_lib::askpass::run_process(&args));
}

asn_lib::desktop_only_empty_main!();
