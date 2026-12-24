//! Solves the layout spec written by `pkgs/gui/src/yogaLayout.ts` with Yoga.
//!
//! Field offsets and flag values mirror `pkgs/gui/src/yogaSpec.ts`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;

// Links the Yoga C++ library that the crate builds. Its Rust wrapper is not used, because it does
// not expose the point scale factor.
use yoga as _;

const NODE_FLOATS: usize = 35;
const BOX_FLOATS: usize = 6;
/// Floats per entry of the measurement table: node index, width mode, offered width, width, height.
const MEASURE_FLOATS: usize = 5;
/// Floats per reported miss: node index, width mode, offered width.
pub const MISS_FLOATS: usize = 3;

const FIELD_FLAGS: usize = 0;
const FIELD_ALIGN_ITEMS: usize = 1;
const FIELD_JUSTIFY_CONTENT: usize = 2;
const FIELD_GAP: usize = 3;
const FIELD_PADDING: usize = 4;
const FIELD_MARGIN: usize = 8;
const FIELD_DIMENSIONS: usize = 12;
const FIELD_FLEX_GROW: usize = 32;
const FIELD_FLEX_SHRINK: usize = 33;
const FIELD_CHILD_COUNT: usize = 34;

const FLAG_ROW: u32 = 1;
const FLAG_SCROLL: u32 = 2;
const FLAG_ABSOLUTE: u32 = 4;
const FLAG_TEXT: u32 = 8;
const FLAG_ZERO_BASIS: u32 = 16;

const DIM_WIDTH: usize = 0;
const DIM_HEIGHT: usize = 1;
const DIM_MIN_WIDTH: usize = 2;
const DIM_MAX_WIDTH: usize = 3;
const DIM_MIN_HEIGHT: usize = 4;
const DIM_MAX_HEIGHT: usize = 5;
const DIM_LEFT: usize = 6;
const DIM_RIGHT: usize = 7;
const DIM_TOP: usize = 8;
const DIM_BOTTOM: usize = 9;

const UNIT_POINT: u32 = 1;
const UNIT_PERCENT: u32 = 2;
const UNIT_AUTO: u32 = 3;

// Values of the Yoga C enums.
const YG_ALIGN: [i32; 4] = [1, 2, 3, 4];
const YG_DIRECTION_LTR: i32 = 1;
const YG_EDGE_LEFT: i32 = 0;
const YG_EDGE_TOP: i32 = 1;
const YG_EDGE_RIGHT: i32 = 2;
const YG_EDGE_BOTTOM: i32 = 3;
/// Spec order of the four edges: top, right, bottom, left.
const YG_EDGES: [i32; 4] = [YG_EDGE_TOP, YG_EDGE_RIGHT, YG_EDGE_BOTTOM, YG_EDGE_LEFT];
const YG_FLEX_DIRECTION_COLUMN: i32 = 0;
const YG_FLEX_DIRECTION_ROW: i32 = 2;
const YG_GUTTER_ALL: i32 = 2;
const YG_OVERFLOW_SCROLL: i32 = 2;
const YG_POSITION_RELATIVE: i32 = 1;
const YG_POSITION_ABSOLUTE: i32 = 2;

type YgNode = *mut c_void;
type YgConfig = *mut c_void;

#[repr(C)]
struct YgSize {
    width: f32,
    height: f32,
}

type YgMeasure = extern "C" fn(YgNode, f32, i32, f32, i32) -> YgSize;
type YgSetLength = unsafe extern "C" fn(YgNode, f32);

unsafe extern "C" {
    fn YGConfigNew() -> YgConfig;
    fn YGConfigSetPointScaleFactor(config: YgConfig, factor: f32);
    fn YGNodeNewWithConfig(config: YgConfig) -> YgNode;
    fn YGNodeFreeRecursive(node: YgNode);
    fn YGNodeInsertChild(node: YgNode, child: YgNode, index: usize);
    fn YGNodeGetChild(node: YgNode, index: usize) -> YgNode;
    fn YGNodeGetChildCount(node: YgNode) -> usize;
    fn YGNodeSetContext(node: YgNode, context: *mut c_void);
    fn YGNodeGetContext(node: YgNode) -> *mut c_void;
    fn YGNodeSetMeasureFunc(node: YgNode, measure: Option<YgMeasure>);
    fn YGNodeCalculateLayout(node: YgNode, width: f32, height: f32, direction: i32);
    fn YGNodeStyleSetFlexDirection(node: YgNode, value: i32);
    fn YGNodeStyleSetAlignItems(node: YgNode, value: i32);
    fn YGNodeStyleSetJustifyContent(node: YgNode, value: i32);
    fn YGNodeStyleSetGap(node: YgNode, gutter: i32, value: f32);
    fn YGNodeStyleSetOverflow(node: YgNode, value: i32);
    fn YGNodeStyleSetPadding(node: YgNode, edge: i32, value: f32);
    fn YGNodeStyleSetMargin(node: YgNode, edge: i32, value: f32);
    fn YGNodeStyleSetWidth(node: YgNode, value: f32);
    fn YGNodeStyleSetWidthPercent(node: YgNode, value: f32);
    fn YGNodeStyleSetWidthAuto(node: YgNode);
    fn YGNodeStyleSetHeight(node: YgNode, value: f32);
    fn YGNodeStyleSetHeightPercent(node: YgNode, value: f32);
    fn YGNodeStyleSetHeightAuto(node: YgNode);
    fn YGNodeStyleSetMinWidth(node: YgNode, value: f32);
    fn YGNodeStyleSetMinWidthPercent(node: YgNode, value: f32);
    fn YGNodeStyleSetMaxWidth(node: YgNode, value: f32);
    fn YGNodeStyleSetMaxWidthPercent(node: YgNode, value: f32);
    fn YGNodeStyleSetMinHeight(node: YgNode, value: f32);
    fn YGNodeStyleSetMinHeightPercent(node: YgNode, value: f32);
    fn YGNodeStyleSetMaxHeight(node: YgNode, value: f32);
    fn YGNodeStyleSetMaxHeightPercent(node: YgNode, value: f32);
    fn YGNodeStyleSetPositionType(node: YgNode, value: i32);
    fn YGNodeStyleSetPosition(node: YgNode, edge: i32, value: f32);
    fn YGNodeStyleSetPositionPercent(node: YgNode, edge: i32, value: f32);
    fn YGNodeStyleSetFlexGrow(node: YgNode, value: f32);
    fn YGNodeStyleSetFlexShrink(node: YgNode, value: f32);
    fn YGNodeStyleSetFlexBasis(node: YgNode, value: f32);
    fn YGNodeLayoutGetLeft(node: YgNode) -> f32;
    fn YGNodeLayoutGetTop(node: YgNode) -> f32;
    fn YGNodeLayoutGetWidth(node: YgNode) -> f32;
    fn YGNodeLayoutGetHeight(node: YgNode) -> f32;
    fn YGNodeLayoutGetMargin(node: YgNode, edge: i32) -> f32;
    fn YGNodeLayoutGetPadding(node: YgNode, edge: i32) -> f32;
}

/// A measurement request: node index, width mode, and the bits of the offered width.
type MeasureKey = (u32, i32, u32);

/// Text sizes known for the current solve, and the requests that were not among them.
#[derive(Default)]
struct Measurements {
    known: HashMap<MeasureKey, (f32, f32)>,
    missed: Vec<MeasureKey>,
}

thread_local! {
    static CONFIG: YgConfig = {
        // SAFETY: plain constructor and setter of the Yoga C API.
        unsafe {
            let config = YGConfigNew();
            // Layout stays in fractional units: the render targets pick the pixel grid.
            YGConfigSetPointScaleFactor(config, 0.0);
            config
        }
    };
    static MEASUREMENTS: RefCell<Measurements> = RefCell::default();
}

/// Yoga's measure callback. A size that is not in the table is recorded as missed and answered
/// with zero, which makes the layout of this solve unusable.
extern "C" fn measure_text(node: YgNode, width: f32, width_mode: i32, _: f32, _: i32) -> YgSize {
    // SAFETY: `node` is the live node Yoga is measuring. Its context holds the node index.
    let index = unsafe { YGNodeGetContext(node) } as usize as u32;
    let key = (index, width_mode, width.to_bits());
    MEASUREMENTS.with_borrow_mut(|m| match m.known.get(&key) {
        Some(&(width, height)) => YgSize { width, height },
        None => {
            if !m.missed.contains(&key) {
                m.missed.push(key);
            }
            YgSize { width: 0.0, height: 0.0 }
        }
    })
}

/// Reads the nodes of the spec in depth-first order.
struct Builder<'a> {
    spec: &'a [f32],
    config: YgConfig,
    cursor: usize,
}

impl Builder<'_> {
    fn length(&self, node: YgNode, at: usize, which: usize, point: YgSetLength, percent: YgSetLength) {
        let slot = at + FIELD_DIMENSIONS + which * 2;
        let value = self.spec[slot + 1];
        // SAFETY: `node` is live, and both setters take a node and a float.
        unsafe {
            match self.spec[slot] as u32 {
                UNIT_POINT => point(node, value),
                UNIT_PERCENT => percent(node, value),
                _ => {}
            }
        }
    }

    fn position(&self, node: YgNode, at: usize, which: usize, edge: i32) {
        let slot = at + FIELD_DIMENSIONS + which * 2;
        let value = self.spec[slot + 1];
        // SAFETY: `node` is live.
        unsafe {
            match self.spec[slot] as u32 {
                UNIT_POINT => YGNodeStyleSetPosition(node, edge, value),
                UNIT_PERCENT => YGNodeStyleSetPositionPercent(node, edge, value),
                _ => {}
            }
        }
    }

    fn is_auto(&self, at: usize, which: usize) -> bool {
        self.spec[at + FIELD_DIMENSIONS + which * 2] as u32 == UNIT_AUTO
    }

    fn build(&mut self) -> YgNode {
        let index = self.cursor;
        self.cursor += 1;
        let at = index * NODE_FLOATS;
        let spec = self.spec;
        let flags = spec[at + FIELD_FLAGS] as u32;
        // SAFETY: every call passes the node created here, which stays live until the tree is freed.
        unsafe {
            let node = YGNodeNewWithConfig(self.config);
            let direction = if flags & FLAG_ROW != 0 { YG_FLEX_DIRECTION_ROW } else { YG_FLEX_DIRECTION_COLUMN };
            YGNodeStyleSetFlexDirection(node, direction);
            YGNodeStyleSetAlignItems(node, YG_ALIGN[spec[at + FIELD_ALIGN_ITEMS] as usize]);
            YGNodeStyleSetJustifyContent(node, spec[at + FIELD_JUSTIFY_CONTENT] as i32);
            YGNodeStyleSetGap(node, YG_GUTTER_ALL, spec[at + FIELD_GAP]);
            if flags & FLAG_SCROLL != 0 {
                YGNodeStyleSetOverflow(node, YG_OVERFLOW_SCROLL);
            }
            for (i, edge) in YG_EDGES.into_iter().enumerate() {
                YGNodeStyleSetPadding(node, edge, spec[at + FIELD_PADDING + i]);
                YGNodeStyleSetMargin(node, edge, spec[at + FIELD_MARGIN + i]);
            }

            if self.is_auto(at, DIM_WIDTH) {
                YGNodeStyleSetWidthAuto(node);
            }
            if self.is_auto(at, DIM_HEIGHT) {
                YGNodeStyleSetHeightAuto(node);
            }
            self.length(node, at, DIM_WIDTH, YGNodeStyleSetWidth, YGNodeStyleSetWidthPercent);
            self.length(node, at, DIM_HEIGHT, YGNodeStyleSetHeight, YGNodeStyleSetHeightPercent);
            self.length(node, at, DIM_MIN_WIDTH, YGNodeStyleSetMinWidth, YGNodeStyleSetMinWidthPercent);
            self.length(node, at, DIM_MAX_WIDTH, YGNodeStyleSetMaxWidth, YGNodeStyleSetMaxWidthPercent);
            self.length(node, at, DIM_MIN_HEIGHT, YGNodeStyleSetMinHeight, YGNodeStyleSetMinHeightPercent);
            self.length(node, at, DIM_MAX_HEIGHT, YGNodeStyleSetMaxHeight, YGNodeStyleSetMaxHeightPercent);

            let position = if flags & FLAG_ABSOLUTE != 0 { YG_POSITION_ABSOLUTE } else { YG_POSITION_RELATIVE };
            YGNodeStyleSetPositionType(node, position);
            self.position(node, at, DIM_LEFT, YG_EDGE_LEFT);
            self.position(node, at, DIM_RIGHT, YG_EDGE_RIGHT);
            self.position(node, at, DIM_TOP, YG_EDGE_TOP);
            self.position(node, at, DIM_BOTTOM, YG_EDGE_BOTTOM);

            YGNodeStyleSetFlexGrow(node, spec[at + FIELD_FLEX_GROW]);
            YGNodeStyleSetFlexShrink(node, spec[at + FIELD_FLEX_SHRINK]);
            if flags & FLAG_ZERO_BASIS != 0 {
                YGNodeStyleSetFlexBasis(node, 0.0);
            }

            if flags & FLAG_TEXT != 0 {
                YGNodeSetContext(node, index as *mut c_void);
                YGNodeSetMeasureFunc(node, Some(measure_text));
                return node;
            }
            for i in 0..spec[at + FIELD_CHILD_COUNT] as usize {
                YGNodeInsertChild(node, self.build(), i);
            }
            node
        }
    }
}

/// Writes the box of `node` and of its descendants in depth-first order and returns the next free index.
fn read_boxes(node: YgNode, boxes: &mut [f32], index: usize) -> usize {
    let at = index * BOX_FLOATS;
    // SAFETY: `node` belongs to the tree that was just laid out.
    let child_count = unsafe {
        boxes[at] = YGNodeLayoutGetLeft(node);
        boxes[at + 1] = YGNodeLayoutGetTop(node);
        boxes[at + 2] = YGNodeLayoutGetWidth(node);
        boxes[at + 3] = YGNodeLayoutGetHeight(node);
        boxes[at + 4] = YGNodeLayoutGetMargin(node, YG_EDGE_BOTTOM);
        boxes[at + 5] = YGNodeLayoutGetPadding(node, YG_EDGE_BOTTOM);
        YGNodeGetChildCount(node)
    };
    let mut next = index + 1;
    for i in 0..child_count {
        // SAFETY: `i` is below the child count.
        next = read_boxes(unsafe { YGNodeGetChild(node, i) }, boxes, next);
    }
    next
}

/// Outcome of one solve.
pub enum Solved {
    /// `BOX_FLOATS` floats per node, in spec order.
    Boxes(Vec<f32>),
    /// Text sizes the caller has to add to `measures` before solving again, `MISS_FLOATS` floats each.
    Missing(Vec<f32>),
}

/// Lays out the first `node_count` nodes of `spec`. `measures` lists the text sizes known so far,
/// `MEASURE_FLOATS` floats each. Yoga cannot call back into TypeScript, so a size that is not listed
/// ends the solve with `Solved::Missing`.
pub fn solve(spec: &[f32], node_count: usize, viewport_width: f32, viewport_height: f32, measures: &[f32]) -> Solved {
    if node_count == 0 || spec.len() < node_count * NODE_FLOATS {
        return Solved::Boxes(Vec::new());
    }
    MEASUREMENTS.with_borrow_mut(|m| {
        m.known.clear();
        m.missed.clear();
        for entry in measures.chunks_exact(MEASURE_FLOATS) {
            m.known.insert((entry[0] as u32, entry[1] as i32, entry[2].to_bits()), (entry[3], entry[4]));
        }
    });
    let config = CONFIG.with(|config| *config);
    let root = Builder { spec, config, cursor: 0 }.build();
    // SAFETY: `root` is the tree built above.
    unsafe { YGNodeCalculateLayout(root, viewport_width, viewport_height, YG_DIRECTION_LTR) };

    let missed = MEASUREMENTS.with_borrow(|m| m.missed.clone());
    let solved = if missed.is_empty() {
        let mut boxes = vec![0.0; node_count * BOX_FLOATS];
        read_boxes(root, &mut boxes, 0);
        Solved::Boxes(boxes)
    } else {
        Solved::Missing(
            missed
                .into_iter()
                .flat_map(|(index, mode, width)| [index as f32, mode as f32, f32::from_bits(width)])
                .collect(),
        )
    };
    // SAFETY: nothing refers to the tree after this.
    unsafe { YGNodeFreeRecursive(root) };
    solved
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(flags: u32, child_count: usize) -> [f32; NODE_FLOATS] {
        let mut node = [0.0; NODE_FLOATS];
        node[FIELD_FLAGS] = flags as f32;
        node[FIELD_ALIGN_ITEMS] = 3.0;
        node[FIELD_FLEX_SHRINK] = 1.0;
        node[FIELD_CHILD_COUNT] = child_count as f32;
        node
    }

    fn set(node: &mut [f32; NODE_FLOATS], which: usize, unit: u32, value: f32) {
        node[FIELD_DIMENSIONS + which * 2] = unit as f32;
        node[FIELD_DIMENSIONS + which * 2 + 1] = value;
    }

    #[test]
    fn a_growing_child_takes_the_space_left_in_a_row() {
        let mut root = node(FLAG_ROW, 2);
        set(&mut root, DIM_WIDTH, UNIT_POINT, 300.0);
        set(&mut root, DIM_HEIGHT, UNIT_POINT, 100.0);
        root[FIELD_GAP] = 10.0;
        let mut fixed = node(0, 0);
        set(&mut fixed, DIM_WIDTH, UNIT_POINT, 90.5);
        let mut growing = node(FLAG_ZERO_BASIS, 0);
        growing[FIELD_FLEX_GROW] = 1.0;
        let spec = [root, fixed, growing].concat();

        let Solved::Boxes(boxes) = solve(&spec, 3, 300.0, 100.0, &[]) else {
            panic!("a spec without text has nothing to measure");
        };
        assert_eq!(&boxes[6..10], &[0.0, 0.0, 90.5, 100.0]);
        assert_eq!(&boxes[12..16], &[100.5, 0.0, 199.5, 100.0]);
    }

    #[test]
    fn text_is_solved_once_its_sizes_are_listed() {
        let mut root = node(0, 1);
        set(&mut root, DIM_WIDTH, UNIT_POINT, 200.0);
        set(&mut root, DIM_HEIGHT, UNIT_POINT, 100.0);
        root[FIELD_ALIGN_ITEMS] = 0.0;
        let spec = [root, node(FLAG_TEXT, 0)].concat();

        let Solved::Missing(missing) = solve(&spec, 2, 200.0, 100.0, &[]) else {
            panic!("the text has not been measured yet");
        };
        assert_eq!(missing.len(), MISS_FLOATS);
        assert_eq!(missing[0], 1.0);

        let measures = [missing[0], missing[1], missing[2], 64.0, 20.0];
        let Solved::Boxes(boxes) = solve(&spec, 2, 200.0, 100.0, &measures) else {
            panic!("every size Yoga asks for is listed");
        };
        assert_eq!(&boxes[6..10], &[0.0, 0.0, 64.0, 20.0]);
    }
}
