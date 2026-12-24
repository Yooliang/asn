pub const DIR: &str = "commands";
pub const MAX_BYTES: u64 = 65_536;

#[cfg(any(test, all(feature = "gui", desktop)))]
mod read;
#[cfg(any(test, all(feature = "gui", desktop)))]
pub use read::{read_for, CommandList};

#[cfg(test)]
mod tests;
