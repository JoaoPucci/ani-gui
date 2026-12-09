//! Sources asked by MyAnimeList number.

pub mod kept;
pub mod pacer;
pub mod reach;
pub mod site;
mod source;
#[cfg(test)]
pub(crate) mod testing;
pub mod walk;

pub use source::ByNumber;
