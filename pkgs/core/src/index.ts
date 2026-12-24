export { Rng, mulberry32 } from './rng.ts';

export {
  DEG_TO_RAD,
  MathScratch,
  RAD_TO_DEG,
  clamp,
  lerp,
  mat4,
  mat4Copy,
  mat4FromTrs,
  mat4Identity,
  mat4LookAt,
  copyDoubles,
  copyFloats,
  mat4Multiply,
  mat4Ortho,
  mat4Perspective,
  smoothstep,
  vec2,
  vec2Add,
  vec2Copy,
  vec2Dot,
  vec2Length,
  vec2LengthSq,
  vec2Lerp,
  vec2Normalize,
  vec2Scale,
  vec2Set,
  vec2Sub,
  vec3,
  vec3Add,
  vec3AddScaled,
  vec3Copy,
  vec3Cross,
  vec3Dot,
  vec3Length,
  vec3LengthSq,
  vec3Lerp,
  vec3Normalize,
  vec3Scale,
  vec3Set,
  vec3Sub,
  vec3TransformMat4,
  type Mat4,
  type Vec2,
  type Vec3,
  type VecLike,
} from './math.ts';

export { BoxIndex, rayBox, rayBoxRaw, type Box } from './spatial.ts';

export { SceneArena, type SceneArenaOptions } from './arena.ts';

export {
  ResourceStorage,
  TableStorage,
  WorldStore,
  defineResource,
  defineTable,
  isFieldSpec,
  normalizeSchema,
  t,
  type ColumnArray,
  type ColumnForEntry,
  type ColumnsForSchema,
  type EntityId,
  type FieldKind,
  type FieldSpec,
  type ForkOptions,
  type InferFieldValue,
  type InferRow,
  type Lifetime,
  type NormalizedField,
  type ResourceDef,
  type SchemaEntry,
  type SchemaInput,
  type SchemaOptions,
  type SyncPolicy,
  type TableDef,
  type WorldStoreOptions,
} from './store.ts';

export {
  Hierarchy,
  Transform,
  getWorldMatrix,
  propagateTransforms,
  recomputeHierarchyDepths,
  setParent,
} from './hierarchy.ts';

export { bindResource, bindRow, rowClass, type BoundRow, type RowClass } from './row.ts';

export {
  ProcedureRegistry,
  defineBehavior,
  defineProcedure,
  type AttachOptions,
  type BehaviorConfig,
  type BehaviorContext,
  type BehaviorDef,
  type BehaviorSelf,
  type BoundUseCursors,
  type ProcId,
  type ProcedureConfig,
  type ProcedureContext,
  type ProcedureDef,
  type SavePolicy,
  type UseMap,
} from './behavior.ts';

export {
  defineTextTag,
  type LetterOffset,
  type TaggedText,
  type TextLetter,
  type TextTagArgs,
  type TextTagConfig,
  type TextTagDef,
} from './textTag.ts';

export {
  ActionMapStack,
  type ActionBinding,
  type InputContext,
} from './input.ts';
export type { BindingSource } from './bindingSource.ts';
export {
  TouchControls,
  type TouchButton,
  type TouchControl,
  type TouchControlPlace,
  type TouchControlState,
  type TouchStick,
} from './touchControls.ts';

export {
  PrefabRegistry,
  mountScene,
  unmountScene,
  updateMountedScene,
  validateSceneConstraints,
  type MountSceneOptions,
  type MountedScene,
  type PrefabDef,
  type SceneBundle,
  type SceneDefinition,
  type SceneEntityDef,
  type SceneOnEnter,
  type SceneUiLayerDef,
  type SceneValidationError,
  type SceneValidationResult,
  type SceneVocabulary,
  type TransformOverride,
} from './scene.ts';

export {
  FixedLoop,
  defineGame,
  type FixedLoopOptions,
  type FixedLoopStepResult,
  type GameApp,
  type GameConfig,
  type GamePlatformHooks,
} from './loop.ts';

export { decodeScene, TRANSFORM_KEYS, type DecodedScene, type SceneDiagnostic } from './decodeScene.ts';

export { beginSpan, endSpan, registerSpan, type SpanId } from '@periberri/hal';
export { getAssetStorage, setAssetStorage } from './assetStorage.ts';
export { enableInspection, getInspector, isInspectionOn, registerInspector } from './inspection.ts';
