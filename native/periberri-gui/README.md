# `periberri-gui`

Layout and text for `@periberri/gui` in games compiled with PerryTS. `pkgs/gui/src/native.ts` and `pkgs/gui/src/yogaSolver.native.ts` call it.

Everything is built only with the `gui-native` feature, which adds `yoga`, `cosmic-text`, `swash` and `serde_json`. The `yoga` crate compiles Yoga 3.2.1 from C++ and runs `bindgen`, so the build needs a C++ compiler and libclang.

```bash
cargo test --manifest-path native/Cargo.toml -p periberri-gui --features gui-native
```

## Layout (`layout.rs`)

Solves the numeric spec that `pkgs/gui/src/yogaLayout.ts` writes. The field offsets are duplicated from `pkgs/gui/src/yogaSpec.ts`; change both together.

Yoga asks for the size of each text node through a callback, and Rust cannot call back into the TypeScript that measures and wraps text. A solve therefore takes a table of the sizes known so far. When Yoga asks for a size that is not in the table, the solve returns the requests it could not answer instead of boxes, and the caller measures them and solves again.

## Text (`text.rs`)

Measures and rasterizes one line with `cosmic-text`, the system fonts and those that `periberri_gui_add_font` added. Scripts the requested family lacks, such as Japanese, come from its font fallback. The result is a coverage bitmap, optionally outlined or blurred. A filled line with colour glyphs such as emoji comes back as RGBA instead, with its other glyphs painted in the requested colour.

- `cosmic-text` does not find the fonts of iOS. `ios_fonts.rs` loads them and names the ones for other scripts.
- Of a CSS font-family list, the first entry that there is a font for is used. A font without the requested weight is used in the closest one it has, and made bolder for a bold text.

## Linking

`package.json` declares the exported functions under `perry.nativeLibrary`. The targets are macOS, iOS, Windows and Linux. `perry/` is the wrapper crate that Perry builds as a static library, and `libs` adds the C++ standard library that Yoga needs.
