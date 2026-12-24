import type { TextTag } from '@periberri/builder/projectIndex';
import type { PeriBerriLanguageService } from '@periberri/dialogue/lsp';
import { getProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { computeDiagnosticsMap, type StudioState } from './studioStore.ts';

const knownTags = new WeakMap<PeriBerriLanguageService, readonly TextTag[]>();

/** Checks the dialogue scripts again when the code of the project declares other text tags than before. */
export function refreshTextTags(state: StudioState): void {
  const { textTags } = getProjectMetadata(state);
  const { lspService: lsp } = state;
  if (knownTags.get(lsp) === textTags) return;
  knownTags.set(lsp, textTags);
  lsp.setManifest({ textTags });
  state.lspDiagnostics = computeDiagnosticsMap(state.project, lsp);
}
