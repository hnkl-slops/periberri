# `@periberri/website`

The landing page and documentation for PeriBerri.

- **Landing page (`#/`)**: four small demos, a feature list, code samples and an embedded PeriBerri Studio.
- **Documentation (`#/docs/<slug>`)**: chapters with search. The text is in `src/data/docsContent.ts`.

The demos run engine packages (`src/lib/liveEngineDemo.ts`). Their pictures are drawn with Canvas 2D in `EngineCanvasShowcase.tsx`, not with `@periberri/render`'s 3D renderers.

The tests compile every `.pbtalk` sample. They do not type-check the TypeScript samples, which are stored as strings.

## Development

```bash
pnpm website:dev
pnpm website:build
pnpm vitest run pkgs/website
```
