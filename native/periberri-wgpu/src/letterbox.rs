//! Where a game with a fixed aspect ratio goes in a window of another shape, and the color of the bars beside it.

/// A part of the window in physical pixels, from its top left corner.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

impl Rect {
    /// Turns a position in the window into one from the corner of this area. Both are in layout units of `scale` pixels.
    pub fn to_inside(&self, (x, y): (f64, f64), scale: f64) -> (f64, f64) {
        (x - f64::from(self.x) / scale, y - f64::from(self.y) / scale)
    }

    /// The inverse of `to_inside`.
    pub fn to_window(&self, (x, y): (f64, f64), scale: f64) -> (f64, f64) {
        (x + f64::from(self.x) / scale, y + f64::from(self.y) / scale)
    }

    /// Whether a position in the window, in layout units of `scale` pixels, is in this area.
    pub fn contains(&self, position: (f64, f64), scale: f64) -> bool {
        let (x, y) = self.to_inside(position, scale);
        (0.0..f64::from(self.width) / scale).contains(&x) && (0.0..f64::from(self.height) / scale).contains(&y)
    }
}

/// The largest area of `aspect_ratio`, which is width over height, in the middle of a window of `width` x `height`.
/// It is the whole window without an `aspect_ratio`, and when the width or the height is less than a layout unit of
/// `scale` pixels away from the ratio, because a window opened in that shape is off by the rounding of its size.
pub fn fit_aspect_ratio(width: u32, height: u32, scale: f64, aspect_ratio: Option<f64>) -> Rect {
    let whole = Rect { x: 0, y: 0, width, height };
    let Some(aspect_ratio) = aspect_ratio else { return whole };
    let (outer_width, outer_height) = (f64::from(width), f64::from(height));
    let (matching_width, matching_height) = (outer_height * aspect_ratio, outer_width / aspect_ratio);
    if (outer_width - matching_width).abs() < scale || (outer_height - matching_height).abs() < scale {
        return whole;
    }
    // A texture cannot be empty.
    let inner_width = (outer_width.min(matching_width).round() as u32).max(1);
    let inner_height = (outer_height.min(matching_height).round() as u32).max(1);
    Rect {
        x: width.saturating_sub(inner_width) / 2,
        y: height.saturating_sub(inner_height) / 2,
        width: inner_width,
        height: inner_height,
    }
}

/// The area of a game in a window whose top `inset` pixels are kept free: `fit_aspect_ratio` of what is left.
pub fn fit_below(width: u32, height: u32, scale: f64, aspect_ratio: Option<f64>, inset: u32) -> Rect {
    // A texture cannot be empty.
    let inset = inset.min(height.saturating_sub(1));
    let area = fit_aspect_ratio(width, height - inset, scale, aspect_ratio);
    Rect { y: area.y + inset, ..area }
}

/// Red, green and blue of `0xrrggbb` from 0 to 1, as a render pass takes them to clear a target that is sRGB or not.
pub fn clear_color(rgb: u32, is_srgb: bool) -> [f64; 3] {
    [16, 8, 0].map(|shift| {
        let value = f64::from((rgb >> shift) & 0xff) / 255.0;
        if !is_srgb {
            value
        } else if value <= 0.04045 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect(x: u32, y: u32, width: u32, height: u32) -> Rect {
        Rect { x, y, width, height }
    }

    #[test]
    fn puts_bars_on_the_sides_that_are_too_long() {
        let wide = Some(16.0 / 9.0);
        assert_eq!(fit_aspect_ratio(2000, 720, 1.0, wide), rect(360, 0, 1280, 720));
        assert_eq!(fit_aspect_ratio(1280, 1000, 1.0, wide), rect(0, 140, 1280, 720));
        assert_eq!(fit_aspect_ratio(1280, 720, 1.0, Some(9.0 / 16.0)), rect(437, 0, 405, 720));
    }

    #[test]
    fn fills_a_window_of_the_same_shape_or_without_a_ratio() {
        assert_eq!(fit_aspect_ratio(1920, 1080, 2.0, Some(16.0 / 9.0)), rect(0, 0, 1920, 1080));
        assert_eq!(fit_aspect_ratio(1000, 300, 1.0, None), rect(0, 0, 1000, 300));
    }

    #[test]
    fn a_window_opened_in_the_ratio_has_no_bars() {
        for aspect_ratio in [16.0 / 9.0, 16.0 / 10.0, 4.0 / 3.0, 21.0 / 9.0, 9.0 / 16.0, 9.0 / 19.5] {
            let opened = fit_aspect_ratio(1280, 720, 1.0, Some(aspect_ratio));
            for scale in [1.0, 1.25, 1.5, 2.0, 3.0] {
                let [width, height] = [opened.width, opened.height].map(|size| (f64::from(size) * scale).round() as u32);
                assert_eq!(
                    fit_aspect_ratio(width, height, scale, Some(aspect_ratio)),
                    rect(0, 0, width, height),
                    "{aspect_ratio} at {scale}"
                );
            }
        }
    }

    #[test]
    fn keeps_the_top_of_the_window_free() {
        assert_eq!(fit_below(1280, 752, 1.0, Some(16.0 / 9.0), 32), rect(0, 32, 1280, 720));
        assert_eq!(fit_below(2000, 752, 1.0, Some(16.0 / 9.0), 32), rect(360, 32, 1280, 720));
        assert_eq!(fit_below(1280, 720, 1.0, None, 0), rect(0, 0, 1280, 720));
        assert_eq!(fit_below(100, 20, 1.0, None, 32), rect(0, 19, 100, 1));
        assert_eq!(fit_below(0, 0, 1.0, None, 32), rect(0, 0, 0, 0));
    }

    #[test]
    fn keeps_a_pixel_of_the_game_in_the_thinnest_window() {
        assert_eq!(fit_aspect_ratio(0, 0, 1.0, Some(1.0)), rect(0, 0, 0, 0));
        assert_eq!(fit_aspect_ratio(100, 0, 1.0, Some(1.0)), rect(49, 0, 1, 1));
    }

    #[test]
    fn measures_positions_from_the_corner_of_the_game() {
        let content = rect(360, 0, 1280, 720);
        assert_eq!(content.to_inside((180.0, 10.0), 2.0), (0.0, 10.0));
        assert_eq!(content.to_inside((100.0, 10.0), 2.0), (-80.0, 10.0));
        assert!(content.contains((180.0, 0.0), 2.0) && content.contains((819.0, 359.0), 2.0));
        assert!(!content.contains((179.0, 0.0), 2.0) && !content.contains((820.0, 0.0), 2.0));
    }

    #[test]
    fn makes_the_color_linear_only_for_srgb_targets() {
        assert_eq!(clear_color(0xff0033, false), [1.0, 0.0, 0.2]);
        let [red, green, blue] = clear_color(0xff8000, true);
        assert_eq!((red, blue), (1.0, 0.0));
        assert!((green - 0.21586).abs() < 1e-5);
    }
}
