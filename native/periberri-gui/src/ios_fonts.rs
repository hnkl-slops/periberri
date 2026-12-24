//! The system fonts of iOS, which `cosmic-text` neither finds nor knows the names of.

use cosmic_text::{Fallback, FontSystem, PlatformFallback, fontdb};
use unicode_script::Script;

const FONT_DIRS: [&str; 2] = [
    "/System/Library/Fonts",
    // Where PingFang, the font for Chinese, is.
    "/System/Library/PrivateFrameworks/FontServices.framework/CorePrivate",
];

struct IosFallback;

impl Fallback for IosFallback {
    fn common_fallback(&self) -> &[&'static str] {
        &[".SF UI", "Helvetica Neue", "Apple Color Emoji"]
    }

    fn forbidden_fallback(&self) -> &[&'static str] {
        &[".LastResort"]
    }

    fn script_fallback(&self, script: Script, locale: &str) -> &[&'static str] {
        match script {
            Script::Hiragana | Script::Katakana => &["Hiragino Sans"],
            Script::Han if locale.starts_with("zh") => &["PingFang SC", "PingFang TC"],
            Script::Han => &["Hiragino Sans"],
            Script::Hangul => &["Apple SD Gothic Neo"],
            _ => PlatformFallback.script_fallback(script, locale),
        }
    }
}

pub fn system_fonts() -> FontSystem {
    let mut db = fontdb::Database::new();
    // In the simulator these paths are on the Mac, and the files of iOS are below this folder.
    let root = std::env::var("SIMULATOR_ROOT").unwrap_or_default();
    for dir in FONT_DIRS {
        db.load_fonts_dir(format!("{root}{dir}"));
    }
    db.set_sans_serif_family(".SF UI");
    db.set_serif_family("Times New Roman");
    db.set_monospace_family("Menlo");
    let locale = sys_locale::get_locale().unwrap_or_else(|| "en-US".to_owned());
    FontSystem::new_with_locale_and_db_and_fallback(locale, db, IosFallback)
}
