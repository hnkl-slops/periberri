# `@periberri/addons-vrm`

Loads VRM 0.x and 1.0 characters into the `Scene3D` of `@periberri/render`. Only games that import it carry it.

## Usage

```ts
import { loadVrm, VrmInstance } from '@periberri/addons-vrm';

const model = await loadVrm(assets.getSlice('content/main/assets/models/hero.vrm')!);
const hero = new VrmInstance(model);
scene.add(hero.object);

// Every frame
hero.humanoid.resetNormalizedPose();
hero.humanoid.getNormalizedBoneNode('leftUpperArm')?.rotation.set(0, 0, -1.2);
hero.update();
```

- `VrmModel` holds the geometry and textures. Any number of `VrmInstance`s share it, each with bones of its own.
- `VrmHumanoid` poses the character through normalized bones. Their axes are those of a model that faces +Z in a T-pose, so one pose fits every model of either version. A bone turns by Euler angles; `rotation.setFromQuaternion()` and `toQuaternion()` are for poses worked out as quaternions.
- `VrmInstance.object` faces -Z. Put things the character holds into `rig`, the frame of the humanoid, at `humanoid.placeOf('rightHand')`.
- `VrmInstance.update(dt)` swings hair and clothes for `dt` seconds after the pose and the movement of `object`. Leave `dt` out for a body that is out of view or far off, which is cheaper. Call `settle()` when a body jumps somewhere else.
- `loadVrmAnimation` reads the motion of the bones from a `.vrma` file. `VrmAnimation.pose(humanoid, seconds, weight)` puts it on any model, over the pose it is in. `CUBICSPLINE` keys are not read, and neither are its expressions and its look-at.
- `parseVrmMeta` reads the title, the humanoid bones and the shape keys of the preset expressions.

## What is not drawn

- **Limits on spring bones**, `VRMC_springBone_limit`, and the extra collider shapes of `VRMC_springBone_extended_collider`.
- **Expressions.** The shape keys are read, but the face does not move.
- **MToon.** Its shade colour, rim light and outline are left out. The two-step shading of `Material3D` takes its place.
- **Normal and emissive textures.**
- **Textures other than PNG.** `loadVrm` throws for them.

The license conditions in a VRM file are checked by release builds of `@periberri/builder`, not here.

## Credits

- [`@pixiv/three-vrm`](https://github.com/pixiv/three-vrm) by pixiv Inc. The normalized humanoid bones, and how their pose is carried over to the bones of the model, follow its `VRMHumanoidRig`. The swinging of the spring bones follows its `VRMSpringBoneJoint`. Copyright (c) 2019-2026 pixiv Inc., [MIT License](./LICENSE-three-vrm).
- [The VRM specification](https://github.com/vrm-c/vrm-specification) by the VRM Consortium.
