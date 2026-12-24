# `@periberri/addons-gltf`

Reads GLB files, the binary form of glTF 2.0. The engine itself knows no model format: `@periberri/render` draws its own meshes and materials, and an addon turns a file into them.

```ts
import { parseGlbMeshAndSkin } from '@periberri/addons-gltf';

const { meshes, skins, nodes, animations, materials, images, extensions } = parseGlbMeshAndSkin(bytes);
```

- `animations` hold the keys as they are in the file. `VrmAnimation` of `@periberri/addons-vrm` plays those of a humanoid.
- `images` are still encoded. `decodePng` of `@periberri/asset` decodes PNG.
- `extensions` of the file and of each material are passed on as they are. `KHR_texture_transform` is the only one interpreted.
- The result can be given to `SkinnedMeshPass.registerModel` of `@periberri/render`, which draws the first mesh with the first skin.
- `buildGlbBuffer` packs a JSON object and a binary buffer into a GLB, for tests and tools.

Not read: sparse accessors, textures other than the base colour and whether there is an emissive one, and files that a `.gltf` refers to.
