import type { CodeLanguage } from '../lib/tokenizer.ts';

export interface CodePreviewTab {
  readonly id: string;
  readonly filename: string;
  readonly language: CodeLanguage;
  readonly code: string;
}

export const LANDING_CODE_TABS: readonly CodePreviewTab[] = [
  {
    id: 'behavior',
    filename: 'lantern.ts',
    language: 'ts',
    code: `import { defineBehavior, t } from '@periberri/core';

export const FloatingLantern = defineBehavior({
  name: 'FloatingLantern',
  lifetime: 'scene',
  state: {
    amplitude: t.f32(0.25),
    speed: t.f32(1.4),
  },
  scratch: { phase: t.f32(0) },
  onEach(self, dt) {
    self.scratch.phase += dt * self.speed;
    self.transform.y += Math.sin(self.scratch.phase) * self.amplitude * dt;
  },
});`,
  },
  {
    id: 'story',
    filename: 'story.pbtalk',
    language: 'pbtalk',
    code: `@scene courtyard_arrival, title="Harbor Courtyard"

@transition rule="fade", duration=0.4
  @background courtyard_pier
  @show maya, pose=stand, face=smile, at=left

maya(smile):
The ferry just cleared the pier. Ready to head inside? #id:p01_001

> Open the north gate now. #id:p01_002
  @gate.openNorth()
  maya(cheer):
  Unlocked. I'll meet you past the glass doors. #id:p01_003
> I'll explore the courtyard first. #id:p01_004
  maya(calm):
  Take your time — call me over whenever you're ready. #id:p01_005`,
  },
  {
    id: 'hud',
    filename: 'Hud.tsx',
    language: 'tsx',
    code: `import { Box, Col, Text, useTableRows } from '@periberri/gui';
import { DialoguePresenterView, SpeechChannelTable } from '@periberri/novel';

export function Hud({ onAdvance }: { onAdvance?: () => void }) {
  const channels = useTableRows(SpeechChannelTable);
  const radio = channels.find((c) => c.channelId === 'comms');

  return (
    <Box style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}>
      <DialoguePresenterView channelId="main" onAdvance={onAdvance} />
      {radio && radio.plainText.length > 0 ? (
        <Col style={{ position: 'absolute', top: 24, right: 24, padding: 12 }}>
          <Text fontSize={13} color="#0ea5e9">{radio.plainText}</Text>
        </Col>
      ) : null}
    </Box>
  );
}`,
  },
];
