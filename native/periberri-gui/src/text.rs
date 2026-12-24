//! Measures and rasterizes one line of text with the fonts of the system and of the game, for `NativeTextRasterizer` in
//! `pkgs/gui/src/native.ts`.

use std::cell::RefCell;
use std::collections::HashMap;

use cosmic_text::{Attrs, Buffer, Family, FontSystem, Metrics, Shaping, Stretch, Style, Weight, Wrap, fontdb};
use serde_json::Value;
use swash::scale::image::Content;
use swash::scale::{Render, ScaleContext, Source, StrikeWith};
use swash::zeno::{Cap, Format, Join, Stroke, Vector};

/// The font and text of a request, as `NativeTextRasterizer` encodes them.
pub struct TextRequest {
    text: String,
    family: String,
    size: f32,
    weight: u16,
    italic: bool,
    letter_spacing: f32,
}

impl TextRequest {
    pub fn parse(json: &Value) -> Option<Self> {
        Some(Self {
            text: json.get("text")?.as_str()?.to_owned(),
            family: json.get("family")?.as_str()?.to_owned(),
            size: json.get("size")?.as_f64()? as f32,
            weight: json.get("weight")?.as_u64()? as u16,
            italic: json.get("italic")?.as_bool()?,
            letter_spacing: json.get("letterSpacing")?.as_f64()? as f32,
        })
    }
}

/// How `TextBitmap::data` holds a pixel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PixelFormat {
    /// One coverage byte, tinted with the text colour when drawn.
    Coverage,
    /// Four bytes of straight-alpha sRGB, drawn as they are. Lines with colour glyphs come back this way.
    Rgba,
}

impl PixelFormat {
    pub fn bytes_per_pixel(self) -> usize {
        match self {
            Self::Coverage => 1,
            Self::Rgba => 4,
        }
    }
}

/// One rasterized line. Lengths are in layout units, measured from the pen and the middle line.
pub struct TextBitmap {
    pub format: PixelFormat,
    pub data: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub left: f32,
    pub top: f32,
    pub advance: f32,
}

struct Shaper {
    fonts: FontSystem,
    scale: ScaleContext,
    /// By the CSS font-family list, the weight and whether it is italic.
    choices: HashMap<(String, u16, bool), FontChoice>,
}

struct FontChoice {
    family: String,
    weight: Weight,
    /// The font has no bold, so its glyphs are made bolder, as browsers do.
    is_emboldened: bool,
}

/// How much bolder `FontChoice::is_emboldened` makes glyphs, in parts of the font size.
const EMBOLDEN: f32 = 1.0 / 32.0;

thread_local! {
    static SHAPER: RefCell<Shaper> = RefCell::new(Shaper { fonts: system_fonts(), scale: ScaleContext::new(), choices: HashMap::new() });
}

#[cfg(not(any(target_os = "ios", target_os = "linux")))]
fn system_fonts() -> FontSystem {
    FontSystem::new()
}

/// `cosmic-text` names fonts for the generic families that a Linux system may not have, and then takes any other. This
/// asks fontconfig for the ones that the player's other programs use.
#[cfg(target_os = "linux")]
fn system_fonts() -> FontSystem {
    let find = |generic: &str| {
        let output = std::process::Command::new("fc-match").args(["--format=%{family[0]}", generic]).output().ok()?;
        String::from_utf8(output.stdout).ok().filter(|family| output.status.success() && !family.is_empty())
    };
    let mut fonts = FontSystem::new();
    let db = fonts.db_mut();
    if let Some(family) = find("sans-serif") {
        db.set_sans_serif_family(family);
    }
    if let Some(family) = find("serif") {
        db.set_serif_family(family);
    }
    if let Some(family) = find("monospace") {
        db.set_monospace_family(family);
    }
    fonts
}

#[cfg(target_os = "ios")]
use crate::ios_fonts::system_fonts;

/// Adds the fonts of a font file to those of the system. Returns how many the file had.
pub fn add_font(file: &[u8]) -> usize {
    SHAPER.with_borrow_mut(|shaper| {
        shaper.choices.clear();
        let db = shaper.fonts.db_mut();
        let before = db.len();
        db.load_font_data(file.to_vec());
        db.len() - before
    })
}

fn to_family(name: &str) -> Family<'_> {
    match name {
        "serif" => Family::Serif,
        "monospace" => Family::Monospace,
        "cursive" => Family::Cursive,
        "fantasy" => Family::Fantasy,
        "sans-serif" | "system-ui" => Family::SansSerif,
        name => Family::Name(name),
    }
}

/// Picks the first entry of a CSS font-family list that there is a font for. Fonts for other scripts come from the
/// fallback of `cosmic-text`.
fn choose_family(fonts: &FontSystem, list: &str) -> String {
    list.split(',')
        .map(|entry| entry.trim().trim_matches(['"', '\'']))
        .find(|name| match to_family(name) {
            Family::Name(name) => fonts.db().faces().any(|face| face.families.iter().any(|(family, _)| family == name)),
            _ => true,
        })
        .unwrap_or("sans-serif")
        .to_owned()
}

/// Finds the font for a request. A font that lacks the weight is used in the one closest to it, since `cosmic-text`
/// would take another font instead.
fn choose_font(fonts: &mut FontSystem, list: &str, weight: Weight, style: Style) -> FontChoice {
    let family = choose_family(fonts, list);
    let query = fontdb::Query { families: &[to_family(&family)], weight, stretch: Stretch::Normal, style };
    let closest = fonts.db().query(&query).and_then(|id| Some((id, fonts.db().face(id)?.weight)));
    let Some((id, closest)) = closest else {
        return FontChoice { family, weight, is_emboldened: false };
    };
    let is_variable = fonts
        .get_font(id, weight)
        .is_some_and(|font| font.as_swash().variations().find_by_tag(swash::tag_from_bytes(b"wght")).is_some());
    if is_variable {
        return FontChoice { family, weight, is_emboldened: false };
    }
    FontChoice { family, weight: closest, is_emboldened: weight >= Weight::SEMIBOLD && closest < Weight::SEMIBOLD }
}

/// Shapes the line, and tells whether its glyphs are to be made bolder than the font has them.
fn shape(Shaper { fonts, choices, .. }: &mut Shaper, request: &TextRequest) -> (Buffer, bool) {
    let style = if request.italic { Style::Italic } else { Style::Normal };
    let choice = choices
        .entry((request.family.clone(), request.weight, request.italic))
        .or_insert_with(|| choose_font(fonts, &request.family, Weight(request.weight), style));
    let mut buffer = Buffer::new_empty(Metrics::new(request.size, request.size));
    buffer.set_wrap(Wrap::None);
    let attrs = Attrs::new().family(to_family(&choice.family)).weight(choice.weight).style(style);
    buffer.set_text(&request.text, &attrs, Shaping::Advanced, None);
    buffer.shape_until_scroll(fonts, false);
    (buffer, choice.is_emboldened)
}

/// The pen advance of the line. Every glyph is followed by the letter spacing, as in Canvas 2D.
fn advance(buffer: &Buffer, letter_spacing: f32) -> f32 {
    buffer
        .layout_runs()
        .flat_map(|run| run.glyphs.iter())
        .enumerate()
        .map(|(i, glyph)| glyph.x + glyph.w + (i + 1) as f32 * letter_spacing)
        .fold(0.0, f32::max)
}

pub fn measure(request: &TextRequest) -> f32 {
    if request.size <= 0.0 {
        return 0.0;
    }
    SHAPER.with_borrow_mut(|shaper| advance(&shape(shaper, request).0, request.letter_spacing))
}

/// Widths of the three box blurs that approximate a Gaussian of `sigma` pixels.
fn box_widths(sigma: f32) -> [usize; 3] {
    let ideal = (12.0 * sigma * sigma / 3.0 + 1.0).sqrt();
    let mut lower = ideal.floor() as usize;
    if lower % 2 == 0 {
        lower -= 1;
    }
    let lower = lower.max(1);
    let split = ((12.0 * sigma * sigma - (3 * lower * lower + 12 * lower + 9) as f32) / (-4.0 * lower as f32 - 4.0)).round();
    [0.0, 1.0, 2.0].map(|i| if i < split { lower } else { lower + 2 })
}

/// Blurs `len` samples that are `stride` apart, starting at `start`, with a box of `width` samples.
fn box_blur_line(data: &mut [u8], scratch: &mut Vec<u8>, start: usize, stride: usize, len: usize, width: usize) {
    let radius = width / 2;
    scratch.clear();
    scratch.extend((0..len).map(|i| data[start + i * stride]));
    let mut sum: u32 = scratch.iter().take(radius + 1).map(|&v| u32::from(v)).sum();
    for i in 0..len {
        data[start + i * stride] = (sum / width as u32) as u8;
        if i + radius + 1 < len {
            sum += u32::from(scratch[i + radius + 1]);
        }
        if i >= radius {
            sum -= u32::from(scratch[i - radius]);
        }
    }
}

fn gaussian_blur(data: &mut [u8], width: usize, height: usize, sigma: f32) {
    let mut scratch = Vec::new();
    for box_width in box_widths(sigma) {
        for row in 0..height {
            box_blur_line(data, &mut scratch, row * width, 1, width, box_width);
        }
        for column in 0..width {
            box_blur_line(data, &mut scratch, column, width, height, box_width);
        }
    }
}

/// Paints the plain glyphs of a line with colour glyphs in `fill`, under the colour glyphs, and
/// returns straight-alpha RGBA bytes.
fn compose_rgba(coverage: &[u8], colors: &[[f32; 4]], fill: [f32; 3]) -> Vec<u8> {
    let fill_bytes = fill.map(|channel| (channel * 255.0).round() as u8);
    let mut data = Vec::with_capacity(coverage.len() * 4);
    for (&covered, color) in coverage.iter().zip(colors) {
        let plain = f32::from(covered) / 255.0 * (1.0 - color[3]);
        let alpha = color[3] + plain;
        if alpha <= 0.0 {
            // The fill colour keeps filtering at the glyph edges from pulling them toward black.
            data.extend([fill_bytes[0], fill_bytes[1], fill_bytes[2], 0]);
            continue;
        }
        for channel in 0..3 {
            data.push(((color[channel] + fill[channel] * plain) / alpha * 255.0).round() as u8);
        }
        data.push((alpha * 255.0).round() as u8);
    }
    data
}

/// Rasterizes the line at `scale` pixels per layout unit. A positive `stroke_width` outlines the
/// glyphs instead of filling them, and `blur` softens the result like a Canvas 2D `shadowBlur`.
/// `fill` is the colour of a fill with `stroke_width` and `blur` 0. Given it, a line with colour
/// glyphs comes back as `Rgba`, with the other glyphs in `fill`. Without it, only the glyph shapes
/// come back, as outlines and shadows need.
pub fn rasterize(request: &TextRequest, scale: f32, stroke_width: f32, blur: f32, fill: Option<[f32; 3]>) -> Option<TextBitmap> {
    if request.size <= 0.0 || scale <= 0.0 {
        return None;
    }
    SHAPER.with_borrow_mut(|shaper| {
        let (buffer, is_emboldened) = shape(shaper, request);
        let advance = advance(&buffer, request.letter_spacing);
        // Room for italic overhang, the outline and the blur on every side.
        let margin = (request.size * 0.3 + stroke_width + blur * 2.0 + 2.0).ceil();
        let box_height = (request.size * 1.6).ceil() + margin * 2.0;
        let width = ((advance + margin * 2.0) * scale).ceil() as usize;
        let height = (box_height * scale).ceil() as usize;
        let mut coverage = vec![0u8; width * height];
        // Premultiplied colour glyphs, made when the first one turns up.
        let mut colors: Option<Vec<[f32; 4]>> = None;

        let glyphs: Vec<_> = buffer.layout_runs().flat_map(|run| run.glyphs.iter()).collect();
        for (i, glyph) in glyphs.into_iter().enumerate() {
            let Some(font) = shaper.fonts.get_font(glyph.font_id, glyph.font_weight) else {
                continue;
            };
            let font = font.as_swash();
            let metrics = font.metrics(&[]).scale(glyph.font_size);
            // The middle line of the em box sits half the box height below the top of the bitmap.
            let baseline = box_height * 0.5 + (metrics.ascent - metrics.descent) * 0.5;
            let pen_x = (margin + glyph.x + glyph.font_size * glyph.x_offset + i as f32 * request.letter_spacing) * scale;
            let pen_y = ((baseline + glyph.y - glyph.font_size * glyph.y_offset) * scale).round();

            // The system font of macOS is one file for all weights. A font without this axis ignores the setting.
            let mut scaler = shaper
                .scale
                .builder(font)
                .size(glyph.font_size * scale)
                .variations([("wght", f32::from(glyph.font_weight.0))])
                .build();
            let mut render =
                Render::new(&[Source::ColorOutline(0), Source::ColorBitmap(StrikeWith::BestFit), Source::Outline]);
            render.format(Format::Alpha).offset(Vector::new(pen_x.fract(), 0.0));
            if is_emboldened {
                render.embolden(glyph.font_size * scale * EMBOLDEN);
            }
            let mut stroke = Stroke::new(stroke_width * scale);
            stroke.join(Join::Round).cap(Cap::Round);
            if stroke_width > 0.0 {
                render.style(&stroke);
            }
            let Some(image) = render.render(&mut scaler, glyph.glyph_id) else {
                continue;
            };
            let bytes_per_pixel = match image.content {
                Content::Mask => 1,
                Content::Color => 4,
                Content::SubpixelMask => continue,
            };
            let left = pen_x.floor() as i64 + i64::from(image.placement.left);
            let top = pen_y as i64 - i64::from(image.placement.top);
            let glyph_width = image.placement.width as usize;
            for (row, line) in image.data.chunks_exact((glyph_width * bytes_per_pixel).max(1)).enumerate() {
                let y = top + row as i64;
                if y < 0 || y >= height as i64 {
                    continue;
                }
                for (column, pixel) in line.chunks_exact(bytes_per_pixel).enumerate() {
                    let x = left + column as i64;
                    if x < 0 || x >= width as i64 {
                        continue;
                    }
                    let at = y as usize * width + x as usize;
                    if bytes_per_pixel == 1 {
                        coverage[at] = coverage[at].saturating_add(pixel[0]);
                        continue;
                    }
                    let [r, g, b, a] = [pixel[0], pixel[1], pixel[2], pixel[3]];
                    if fill.is_none() {
                        // A colour glyph has no outline to stroke, so its strokes and shadows take the shape of its alpha.
                        coverage[at] = coverage[at].saturating_add(a);
                        continue;
                    }
                    let layer = colors.get_or_insert_with(|| vec![[0.0; 4]; width * height]);
                    let alpha = f32::from(a) / 255.0;
                    let dst = &mut layer[at];
                    for (channel, value) in [r, g, b].into_iter().enumerate() {
                        dst[channel] = f32::from(value) / 255.0 * alpha + dst[channel] * (1.0 - alpha);
                    }
                    dst[3] = alpha + dst[3] * (1.0 - alpha);
                }
            }
        }

        if blur > 0.0 {
            // Canvas 2D defines the blur radius as twice the standard deviation.
            gaussian_blur(&mut coverage, width, height, blur * scale * 0.5);
        }
        let (format, data) = match (colors, fill) {
            (Some(colors), Some(fill)) => (PixelFormat::Rgba, compose_rgba(&coverage, &colors, fill)),
            _ => (PixelFormat::Coverage, coverage),
        };
        Some(TextBitmap {
            format,
            data,
            width: width as u32,
            height: height as u32,
            left: -margin,
            top: -box_height * 0.5,
            advance,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const WHITE: [f32; 3] = [1.0, 1.0, 1.0];
    const YELLOW: [f32; 3] = [1.0, 0.8, 0.0];

    fn request(text: &str, letter_spacing: f32) -> TextRequest {
        TextRequest { text: text.to_owned(), family: "sans-serif".to_owned(), size: 20.0, weight: 400, italic: false, letter_spacing }
    }

    #[test]
    fn a_longer_line_measures_wider() {
        let short = measure(&request("Pel", 0.0));
        assert!(short > 0.0);
        assert!(measure(&request("PeriBerri", 0.0)) > short);
        assert_eq!(measure(&request("Pel", 2.0)), short + 6.0);
    }

    #[test]
    fn a_font_that_is_missing_gives_way_to_the_next_one() {
        let width = |family: &str| measure(&TextRequest { family: family.to_owned(), ..request("PeriBerri iiii", 0.0) });
        assert_ne!(width("monospace"), width("sans-serif"));
        assert_eq!(width("\"No Such Font\", monospace"), width("monospace"));
        assert_eq!(width("\"No Such Font\""), width("sans-serif"));
    }

    /// Apple Chancery comes with macOS and has no bold.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_font_without_bold_is_made_bolder_rather_than_replaced() {
        let line = |family: &str, weight| TextRequest { family: family.to_owned(), weight, ..request("PeriBerri", 0.0) };
        let regular = line("Apple Chancery", 400);
        let bold = line("Apple Chancery", 700);
        assert_ne!(measure(&regular), measure(&line("sans-serif", 400)));
        assert_eq!(measure(&regular), measure(&bold));
        let ink = |request| {
            let bitmap = rasterize(request, 2.0, 0.0, 0.0, None).expect("a visible line");
            bitmap.data.iter().map(|&v| u64::from(v)).sum::<u64>()
        };
        assert!(ink(&bold) * 10 > ink(&regular) * 11);
    }

    #[test]
    fn a_file_without_a_font_adds_none() {
        assert_eq!(add_font(b"not a font"), 0);
    }

    #[test]
    fn japanese_text_gets_glyphs_from_a_fallback_font() {
        let bitmap = rasterize(&request("こんにちは", 0.0), 2.0, 0.0, 0.0, Some(WHITE)).expect("a visible line");
        assert_eq!(bitmap.format, PixelFormat::Coverage);
        assert_eq!(bitmap.data.len(), (bitmap.width * bitmap.height) as usize);
        assert!(bitmap.advance > 60.0);
        let covered = bitmap.data.iter().filter(|&&v| v > 128).count();
        assert!(covered > 500, "only {covered} covered pixels");
    }

    #[test]
    fn a_heavier_weight_covers_more() {
        let ink = |weight| {
            let request = TextRequest { weight, ..request("PeriBerri", 0.0) };
            let bitmap = rasterize(&request, 2.0, 0.0, 0.0, None).expect("a visible line");
            bitmap.data.iter().map(|&v| u64::from(v)).sum::<u64>()
        };
        let (regular, bold) = (ink(400), ink(700));
        assert!(bold * 10 > regular * 12, "regular {regular}, bold {bold}");
    }

    #[test]
    fn blur_spreads_coverage_without_adding_any() {
        let sharp = rasterize(&request("A", 0.0), 1.0, 0.0, 0.0, None).expect("a visible line");
        let soft = rasterize(&request("A", 0.0), 1.0, 0.0, 4.0, None).expect("a visible line");
        let peak = |bitmap: &TextBitmap| bitmap.data.iter().copied().max().unwrap_or(0);
        assert!(peak(&soft) < peak(&sharp));
        assert!(soft.data.iter().filter(|&&v| v > 0).count() > sharp.data.iter().filter(|&&v| v > 0).count());
    }

    /// Opaque pixels of an RGBA bitmap, as `[r, g, b]`.
    fn opaque_pixels(bitmap: &TextBitmap) -> Vec<[u8; 3]> {
        bitmap.data.chunks_exact(4).filter(|pixel| pixel[3] == 255).map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect()
    }

    #[test]
    fn emoji_keep_their_own_colours() {
        let bitmap = rasterize(&request("🔫💥", 0.0), 2.0, 0.0, 0.0, Some(WHITE)).expect("a visible line");
        assert_eq!(bitmap.format, PixelFormat::Rgba);
        assert_eq!(bitmap.data.len(), (bitmap.width * bitmap.height * 4) as usize);
        let colourful = opaque_pixels(&bitmap).iter().filter(|[r, g, b]| r.max(g).max(b) - r.min(g).min(b) > 64).count();
        assert!(colourful > 200, "only {colourful} colourful pixels");
    }

    #[test]
    fn plain_glyphs_beside_emoji_take_the_fill_colour() {
        let bitmap = rasterize(&request("撃て🔫", 0.0), 2.0, 0.0, 0.0, Some(YELLOW)).expect("a visible line");
        assert_eq!(bitmap.format, PixelFormat::Rgba);
        let yellow = opaque_pixels(&bitmap).iter().filter(|&&pixel| pixel == [255, 204, 0]).count();
        assert!(yellow > 200, "only {yellow} pixels in the fill colour");
    }

    #[test]
    fn transparent_pixels_of_an_rgba_line_hold_the_fill_colour() {
        let bitmap = rasterize(&request("撃て🔫", 0.0), 2.0, 0.0, 0.0, Some(YELLOW)).expect("a visible line");
        let transparent: Vec<_> = bitmap.data.chunks_exact(4).filter(|pixel| pixel[3] == 0).collect();
        assert!(!transparent.is_empty());
        assert!(transparent.iter().all(|pixel| pixel[..3] == [255, 204, 0]));
    }

    #[test]
    fn the_shape_of_an_emoji_is_coverage() {
        for (stroke_width, blur) in [(0.0, 0.0), (0.0, 3.0), (2.0, 0.0), (2.0, 3.0)] {
            let bitmap = rasterize(&request("🔫", 0.0), 2.0, stroke_width, blur, None).expect("a visible line");
            assert_eq!(bitmap.format, PixelFormat::Coverage);
            let covered = bitmap.data.iter().filter(|&&v| v > 64).count();
            assert!(covered > 200, "only {covered} covered pixels with stroke {stroke_width} and blur {blur}");
        }
    }
}
