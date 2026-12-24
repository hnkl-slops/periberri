export {
  BacklogTable,
  CgGalleryTable,
  DialogueConfig,
  NovelProfileResource,
  NovelStageTable,
  READ_BITSET_BITS,
  ReadLinesTable,
  SpeechChannelTable,
  decodeNvlParagraphs,
  encodeNvlParagraphs,
  findSpeechChannel,
  getCgGalleryGroups,
  getStageProjection,
  isProfileLineRead,
  markProfileLineRead,
  parseChannelChoices,
  registerCgGroup,
  syncReadLinesToRunner,
  unlockCgDiff,
  type CgDiffEntry,
  type CgGalleryGroup,
  type DialogueMode,
  type DialoguePresentation,
  type NovelSkipMode,
  type SerializedChoiceOption,
  type SpeechChannelRow,
  type StageProjection,
} from './schemas.ts';

export {
  CheckpointRingBuffer,
  decodeCleanSave,
  encodeCleanSave,
  jumpToBacklogEntry,
  loadCleanSlot,
  saveCleanSlot,
  type CaptureCheckpointParams,
  type CleanSaveRecord,
  type DecodedCleanSave,
  type SaveSlotMeta,
  type UtteranceCheckpoint,
} from './checkpoints.ts';

export {
  NOVEL_ACTIONS,
  createCommsOverlayActionMap,
  createNovelModalActionMap,
  type ActionMapOptions,
} from './actionMaps.ts';

export {
  NovelController,
  extractNovelMetadata,
  type NovelAudioSink,
  type NovelControllerConfig,
  type NovelStepInput,
} from './controller.ts';

export {
  startSceneReplay,
  type SceneReplayOptions,
  type SceneReplaySession,
} from './replay.ts';

export {
  DEFAULT_NOVEL_SKIN,
  NOVEL_SKIN_PRESETS,
  NovelSkinResource,
  applyNovelSkinPreset,
  getNovelSkin,
  isNovelSkinPresetId,
  mergeNovelSkin,
  parseNovelSkinJson,
  serializeNovelSkinJson,
  setNovelSkin,
  useNovelSkin,
  type DeepPartial,
  type NovelSkin,
  type NovelSkinPresetId,
  type SkinSlices,
} from './skin.ts';

export {
  BacklogModalView,
  ChoiceOverlayView,
  CommsWipeHudView,
  DialoguePresenterView,
  NovelWindowView,
  SaveLoadScreenView,
  type BacklogModalViewProps,
  type ChoiceOverlayViewProps,
  type CommsWipeHudViewProps,
  type DialoguePresenterViewProps,
  type NovelWindowViewProps,
  type SaveLoadScreenViewProps,
  type SaveSlotViewItem,
} from './views.tsx';
