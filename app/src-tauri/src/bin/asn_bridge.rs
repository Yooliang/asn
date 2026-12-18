#[cfg(desktop)]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(asn_lib::headless::main_with(&args));
}

#[cfg(not(desktop))]
fn main() {}
