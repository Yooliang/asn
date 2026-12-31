#[cfg(desktop)]
fn main() {
    std::process::exit(match asn_lib::cli::args_text(std::env::args_os().skip(1)) {
        Ok(args) => asn_lib::cli::run_process(&args),
        Err(why) => {
            eprintln!("{why}");
            1
        }
    });
}

asn_lib::desktop_only_empty_main!();
