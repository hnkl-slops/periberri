/**
 * All views take their look from `useNovelSkin(props.skin)` (`NovelSkinResource` and `ui/theme.yaml`)
 * and use `<NineSlice>` frames instead of vector `Box`/`Col` containers when `frameTexture` is configured.
 *
 * Pure projections of `WorldStore` state:
 * - `NovelWindowView`: Full-screen Visual Novel message window supporting both ADV (bottom box)
 *   and NVL (full-frame multi-paragraph accumulation).
 * - `CommsWipeHudView`: Compact top-right portrait wipe + bottom subtitle strip so dialogue runs
 *   alongside live gameplay.
 * - `DialoguePresenterView`: Shows the view that `DialogueConfig.presentation` names.
 * - `ChoiceOverlayView`: Focusable choice buttons supporting both D-pad and mouse selection.
 * - `BacklogModalView`: Scrollable backlog history with per-line Voice Replay and "Jump Here" rewind.
 * - `SaveLoadScreenView`: Save/Load slot grid with chapter title, preview text, and local mode state.
 */

import { codePointLength, parseInlineMarkup } from '@periberri/dialogue';
import {
  Box,
  Button,
  Col,
  Row,
  ScrollView,
  Spacer,
  Sprite,
  Text,
  useMemo,
  useResource,
  useScroll,
  useState,
  useTableRows,
  type GuiStyle,
  type TextProps,
  type VNode,
} from '@periberri/gui';
import {
  BacklogTable,
  DialogueConfig,
  SpeechChannelTable,
  decodeNvlParagraphs,
  parseChannelChoices,
  type DialogueMode,
  type DialoguePresentation,
  type SpeechChannelRow,
} from './schemas.ts';
import { useNovelSkin, type DeepPartial, type NovelSkin } from './skin.ts';

interface SpokenTextProps extends Omit<TextProps, 'children' | 'tags' | 'visibleChars'> {
  readonly channel: Pick<SpeechChannelRow, 'plainText' | 'rawText' | 'visibleChars'>;
  /** Stands before the line, and is there from the start. */
  readonly prefix?: string;
}

/** The line that a channel says, as far as it is typed. Its letters move as the text tags of the game say. */
function SpokenText({ channel, prefix = '', ...props }: SpokenTextProps): VNode<any> {
  const { plainText, rawText, visibleChars } = channel;
  const offset = codePointLength(prefix);
  const tags = useMemo(() => {
    const markup = parseInlineMarkup(rawText);
    // A game may write rows of its own, with nothing but the plain text.
    if (markup.plainText !== plainText) return [];
    return markup.textTags.map((tag) => ({ ...tag, start: tag.start + offset, end: tag.end + offset }));
  }, [plainText, rawText, offset]);
  return (
    <Text {...props} tags={tags} visibleChars={offset + visibleChars}>
      {prefix + plainText}
    </Text>
  );
}

// ---------------------------------------------------------------------------
// 1. NovelWindowView (ADV bottom frame & NVL full-frame overlay)
// ---------------------------------------------------------------------------

export interface NovelWindowViewProps {
  readonly channelId?: string;
  readonly skin?: DeepPartial<NovelSkin>;
  readonly onAdvance?: () => void;
  readonly onToggleAuto?: () => void;
  readonly onToggleSkip?: () => void;
  readonly onOpenBacklog?: () => void;
  readonly onOpenSave?: () => void;
}

interface NvlPageProps {
  /** Those before the line that is said now. */
  readonly paragraphs: readonly string[];
  readonly channel: SpokenTextProps['channel'];
  readonly skin: NovelSkin;
}

/** The page of NVL mode. It follows its last paragraph, and scrolls back when the paragraphs do not fit. */
function NvlPage({ paragraphs, channel, skin }: NvlPageProps): VNode<any> {
  const { scrollY, scrollBy } = useScroll('novel-nvl-paragraphs', 'end');
  const typography = {
    fontFamily: skin.typography.fontFamily,
    fontSize: skin.typography.fontSize,
    lineHeight: skin.typography.lineHeight,
    color: skin.typography.textColor,
  };
  return (
    <ScrollView
      id="novel-nvl-paragraphs"
      scrollY={scrollY}
      onWheel={scrollBy}
      style={{ flexGrow: 1, gap: 14, scrollbarColor: skin.typography.waitIndicatorColor }}
    >
      {paragraphs.map((para, idx) => (
        <Text key={`nvl-p-${idx}`} id={`novel-nvl-para-${idx}`} {...typography}>
          {para}
        </Text>
      ))}
      <SpokenText key={`nvl-p-${paragraphs.length}`} id={`novel-nvl-para-${paragraphs.length}`} channel={channel} {...typography} />
    </ScrollView>
  );
}

/** The buttons of the window, for whatever the game gave a handler. */
function WindowButtons({
  prefix,
  gap,
  onToggleAuto,
  onToggleSkip,
  onOpenBacklog,
  onOpenSave,
}: NovelWindowViewProps & { readonly prefix: 'adv' | 'nvl'; readonly gap: number }): VNode<any> {
  const { autoMode, skipMode } = useResource(DialogueConfig);
  const buttons = [
    ['auto', autoMode ? 'AUTO*' : 'AUTO', onToggleAuto],
    ['skip', skipMode !== 'off' ? 'SKIP*' : 'SKIP', onToggleSkip],
    ['log', 'LOG', onOpenBacklog],
    ['save', 'SAVE', onOpenSave],
  ] as const;
  return (
    <Row style={{ gap }}>
      {buttons.map(([name, label, onClick]) =>
        onClick ? <Button key={name} id={`${prefix}-btn-${name}`} label={label} onClick={onClick} /> : null,
      )}
    </Row>
  );
}

export function NovelWindowView(props: NovelWindowViewProps): VNode<any> | null {
  const channelId = props.channelId ?? 'main';
  const skin = useNovelSkin(props.skin);
  const config = useResource(DialogueConfig);
  const channels = useTableRows(SpeechChannelTable);
  if (config.uiHidden) return null;

  const ch = channels.find((c) => c.channelId === channelId);
  if (!ch || (ch.plainText.length === 0 && ch.nvlBuffer.length === 0)) {
    return null;
  }

  const mode = config.mode as DialogueMode;
  const useNineSliceWindow = skin.window.frameTexture.length > 0;

  if (mode === 'nvl') {
    const paragraphs = decodeNvlParagraphs(ch.nvlBuffer).slice(0, -1);

    const nvlStyle: GuiStyle = {
      position: 'absolute',
      direction: 'column',
      left: Math.max(24, Math.round(skin.window.marginX * 0.75)),
      right: Math.max(24, Math.round(skin.window.marginX * 0.75)),
      top: 40,
      bottom: Math.max(24, skin.window.marginBottom),
      padding: Math.max(20, Math.round(skin.window.padding * 1.5)),
      gap: 16,
      backgroundColor: skin.window.backgroundColor,
      opacity: skin.window.opacity,
      borderColor: skin.window.borderColor,
      borderWidth: skin.window.borderWidth,
      borderRadius: skin.window.borderRadius,
      zIndex: 20,
    };

    const nvlChildren = (
      <>
        <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <Text
            id="novel-chapter-title"
            fontFamily={skin.typography.fontFamily}
            fontSize={Math.max(12, skin.typography.fontSize - 6)}
            color={skin.typography.rubyColor}
          >
            {config.currentChapterTitle}
          </Text>
          <WindowButtons prefix="nvl" gap={8} {...props} />
        </Row>
        {/* The key brings each new paragraph into view after the player scrolled back. */}
        <NvlPage key={paragraphs.length} paragraphs={paragraphs} channel={ch} skin={skin} />
        {ch.waitingForClick ? (
          <Text
            id="novel-wait-indicator"
            fontFamily={skin.typography.fontFamily}
            fontSize={Math.max(12, skin.typography.fontSize - 6)}
            color={skin.typography.waitIndicatorColor}
            align="right"
          >
            {skin.typography.waitIndicator}
          </Text>
        ) : null}
      </>
    );

    if (useNineSliceWindow) {
      return (
        <nineSlice
          id="novel-nvl-overlay"
          texture={skin.window.frameTexture}
          slices={skin.window.frameSlices}
          style={nvlStyle}
          onClick={props.onAdvance}
        >
          {nvlChildren}
        </nineSlice>
      );
    }

    return (
      <Col id="novel-nvl-overlay" style={nvlStyle} onClick={props.onAdvance}>
        {nvlChildren}
      </Col>
    );
  }

  // ADV bottom window layout
  const advStyle: GuiStyle = {
    position: 'absolute',
    direction: 'column',
    left: skin.window.marginX,
    right: skin.window.marginX,
    bottom: skin.window.marginBottom,
    height: skin.window.height,
    padding: skin.window.padding,
    gap: 10,
    backgroundColor: skin.window.backgroundColor,
    opacity: skin.window.opacity,
    borderColor: skin.window.borderColor,
    borderWidth: skin.window.borderWidth,
    borderRadius: skin.window.borderRadius,
    zIndex: 20,
  };

  const advChildren = (
    <>
      <Row style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        {ch.displayName.length > 0 ? (
          <Box
            id="novel-nameplate"
            style={{
              padding: { top: 4, bottom: 4, left: 12, right: 12 },
              backgroundColor: skin.nameplate.backgroundColor,
              borderRadius: skin.nameplate.borderRadius,
            }}
          >
            <Text
              id="novel-speaker-name"
              fontFamily={skin.typography.fontFamily}
              fontSize={skin.nameplate.fontSize}
              color={skin.nameplate.textColor}
            >
              {ch.displayName}
            </Text>
          </Box>
        ) : (
          <Spacer size={1} />
        )}
        <WindowButtons prefix="adv" gap={6} {...props} />
      </Row>
      <SpokenText
        id="novel-adv-text"
        channel={ch}
        fontFamily={skin.typography.fontFamily}
        fontSize={skin.typography.fontSize}
        lineHeight={skin.typography.lineHeight}
        color={skin.typography.textColor}
      />
      {ch.waitingForClick ? (
        <Text
          id="novel-wait-indicator"
          fontFamily={skin.typography.fontFamily}
          fontSize={Math.max(12, skin.typography.fontSize - 6)}
          color={skin.typography.waitIndicatorColor}
          align="right"
        >
          {skin.typography.waitIndicator}
        </Text>
      ) : null}
    </>
  );

  if (useNineSliceWindow) {
    return (
      <nineSlice
        id="novel-adv-window"
        texture={skin.window.frameTexture}
        slices={skin.window.frameSlices}
        style={advStyle}
        onClick={props.onAdvance}
      >
        {advChildren}
      </nineSlice>
    );
  }

  return (
    <Col id="novel-adv-window" style={advStyle} onClick={props.onAdvance}>
      {advChildren}
    </Col>
  );
}

// ---------------------------------------------------------------------------
// 2. CommsWipeHudView (Top-right portrait wipe + bottom subtitle for FPS-while-talking)
// ---------------------------------------------------------------------------

export interface CommsWipeHudViewProps {
  readonly channelId?: string;
  readonly skin?: DeepPartial<NovelSkin>;
}

export function CommsWipeHudView(props: CommsWipeHudViewProps): VNode<any> | null {
  const channelId = props.channelId ?? 'main';
  const skin = useNovelSkin(props.skin);
  const config = useResource(DialogueConfig);
  const channels = useTableRows(SpeechChannelTable);
  if (config.uiHidden) return null;

  const ch = channels.find((c) => c.channelId === channelId);
  if (!ch || ch.plainText.length === 0) return null;

  const portraitTex =
    ch.speakerId.length > 0
      ? `comms_${ch.speakerId}_${ch.face || 'default'}`
      : 'comms_unknown';

  return (
    <Box
      id="comms-hud-root"
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        zIndex: 15,
      }}
    >
      {/* Top-right compact comms portrait wipe */}
      <Row
        id="comms-portrait-wipe"
        style={{
          position: 'absolute',
          top: 24,
          right: 24,
          width: 240,
          height: 92,
          padding: 10,
          gap: 10,
          alignItems: 'center',
          backgroundColor: skin.comms.backgroundColor,
          borderColor: skin.comms.portraitBorderColor,
          borderWidth: 2,
          borderRadius: skin.window.borderRadius,
        }}
      >
        <Sprite
          id="comms-portrait-sprite"
          texture={portraitTex}
          style={{ width: 68, height: 68 }}
        />
        <Col style={{ flexGrow: 1, gap: 4 }}>
          <Text
            id="comms-channel-badge"
            fontFamily={skin.typography.fontFamily}
            fontSize={11}
            color={skin.comms.accentColor}
          >
            COMMS LINK
          </Text>
          <Text
            id="comms-speaker-name"
            fontFamily={skin.typography.fontFamily}
            fontSize={Math.max(14, skin.nameplate.fontSize - 2)}
            color={skin.typography.textColor}
          >
            {ch.displayName || ch.speakerId || 'RADIO'}
          </Text>
        </Col>
      </Row>

      {/* Compact bottom subtitle bar leaving center FPS crosshair unobstructed */}
      <Box
        id="comms-subtitle-bar"
        style={{
          position: 'absolute',
          left: 180,
          right: 180,
          bottom: 24,
          padding: { top: 10, bottom: 10, left: 20, right: 20 },
          backgroundColor: skin.comms.backgroundColor,
          borderColor: skin.comms.accentColor,
          borderWidth: 1,
          borderRadius: skin.nameplate.borderRadius,
          alignItems: 'center',
        }}
      >
        <SpokenText
          id="comms-subtitle-text"
          channel={ch}
          prefix={ch.displayName ? `${ch.displayName}: ` : ''}
          fontFamily={skin.typography.fontFamily}
          fontSize={skin.comms.subtitleFontSize}
          color={skin.typography.textColor}
          align="center"
        />
      </Box>
    </Box>
  );
}

// ---------------------------------------------------------------------------
// 3. DialoguePresenterView (shows the view that DialogueConfig.presentation names)
// ---------------------------------------------------------------------------

export interface DialoguePresenterViewProps extends NovelWindowViewProps {}

export function DialoguePresenterView(props: DialoguePresenterViewProps): VNode<any> | null {
  const skin = useNovelSkin(props.skin);
  const config = useResource(DialogueConfig);
  const presentation = config.presentation as DialoguePresentation;

  if (presentation === 'comms_hud') {
    return <CommsWipeHudView channelId={props.channelId} skin={props.skin} />;
  }

  if (presentation === 'overhead') {
    const channelId = props.channelId ?? 'main';
    const channels = useTableRows(SpeechChannelTable);
    const ch = channels.find((c) => c.channelId === channelId);
    if (!ch || ch.plainText.length === 0) return null;
    return (
      <Box
        id="overhead-bubble"
        style={{
          position: 'absolute',
          left: 440,
          top: 120,
          width: 400,
          padding: 12,
          backgroundColor: skin.window.backgroundColor,
          borderColor: skin.window.borderColor,
          borderWidth: skin.window.borderWidth,
          borderRadius: skin.window.borderRadius,
          zIndex: 18,
        }}
      >
        <SpokenText
          id="overhead-text"
          channel={ch}
          fontFamily={skin.typography.fontFamily}
          fontSize={Math.max(14, skin.typography.fontSize - 4)}
          color={skin.typography.textColor}
          align="center"
        />
      </Box>
    );
  }

  return (
    <NovelWindowView
      channelId={props.channelId}
      skin={props.skin}
      onAdvance={props.onAdvance}
      onToggleAuto={props.onToggleAuto}
      onToggleSkip={props.onToggleSkip}
      onOpenBacklog={props.onOpenBacklog}
      onOpenSave={props.onOpenSave}
    />
  );
}

// ---------------------------------------------------------------------------
// 4. ChoiceOverlayView
// ---------------------------------------------------------------------------

export interface ChoiceOverlayViewProps {
  readonly channelId?: string;
  readonly skin?: DeepPartial<NovelSkin>;
  readonly onSelectChoice: (index: number) => void;
}

export function ChoiceOverlayView(props: ChoiceOverlayViewProps): VNode<any> | null {
  const channelId = props.channelId ?? 'main';
  const skin = useNovelSkin(props.skin);
  const channels = useTableRows(SpeechChannelTable);
  const ch = channels.find((c) => c.channelId === channelId);
  if (!ch || !ch.hasChoices) return null;

  const options = parseChannelChoices(ch.choicesJson);
  if (options.length === 0) return null;

  return (
    <Col
      id="choice-overlay"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: 160,
        gap: skin.choice.gap,
        alignItems: 'center',
        zIndex: 30,
      }}
    >
      {options.map((opt) => (
        <Button
          key={`choice-${opt.index}`}
          id={`choice-btn-${opt.index}`}
          label={opt.text}
          frameTexture={skin.choice.frameTexture}
          frameSlices={skin.choice.frameSlices}
          style={{
            width: skin.choice.width,
            height: 52,
            backgroundColor: skin.choice.backgroundColor,
            borderColor: skin.choice.borderColor,
            borderWidth: 2,
            borderRadius: skin.choice.borderRadius,
          }}
          hoveredStyle={{ backgroundColor: skin.choice.hoverBackgroundColor }}
          focusedStyle={{
            backgroundColor: skin.choice.hoverBackgroundColor,
            borderColor: skin.choice.focusBorderColor,
          }}
          textStyle={{
            fontFamily: skin.typography.fontFamily,
            fontSize: skin.choice.fontSize,
            color: skin.choice.textColor,
          }}
          onClick={() => props.onSelectChoice(opt.index)}
        />
      ))}
    </Col>
  );
}

// ---------------------------------------------------------------------------
// 5. BacklogModalView (with Voice Replay & "Jump Here" Time-Travel Rewind)
// ---------------------------------------------------------------------------

/** How far the Up and Down buttons scroll. */
const BACKLOG_STEP = 160;

export interface BacklogModalViewProps {
  readonly open?: boolean;
  readonly skin?: DeepPartial<NovelSkin>;
  readonly onClose?: () => void;
  readonly onReplayVoice?: (seq: number) => void;
  readonly onJumpToEntry?: (seq: number) => void;
}

export function BacklogModalView(props: BacklogModalViewProps): VNode<any> | null {
  const skin = useNovelSkin(props.skin);
  const config = useResource(DialogueConfig);
  const isOpen = props.open ?? config.backlogOpen;
  const entries = useTableRows(BacklogTable);
  const { scrollY, scrollBy } = useScroll('backlog-scroll', 'end');

  if (!isOpen) return null;

  const sorted = [...entries].sort((a, b) => a.seq - b.seq);

  return (
    <Col
      id="backlog-modal"
      style={{
        position: 'absolute',
        left: 100,
        right: 100,
        top: 50,
        bottom: 50,
        padding: skin.window.padding + 4,
        gap: 14,
        backgroundColor: skin.window.backgroundColor,
        borderColor: skin.window.borderColor,
        borderWidth: skin.window.borderWidth,
        borderRadius: skin.window.borderRadius,
        zIndex: 40,
      }}
    >
      <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Text
          id="backlog-title"
          fontFamily={skin.typography.fontFamily}
          fontSize={skin.typography.fontSize + 2}
          color={skin.typography.textColor}
        >
          Backlog
        </Text>
        <Row style={{ gap: 8 }}>
          <Button
            id="backlog-scroll-up"
            label="Up"
            onClick={() => scrollBy(-BACKLOG_STEP)}
          />
          <Button
            id="backlog-scroll-down"
            label="Down"
            onClick={() => scrollBy(BACKLOG_STEP)}
          />
          <Button id="backlog-close" label="Close" onClick={props.onClose} />
        </Row>
      </Row>

      <ScrollView
        id="backlog-scroll"
        scrollY={scrollY}
        onWheel={scrollBy}
        style={{ flexGrow: 1, gap: 10, padding: 8, scrollbarColor: skin.typography.waitIndicatorColor }}
      >
        {sorted.map((entry) => (
          <Row
            key={`log-${entry.seq}`}
            id={`backlog-entry-${entry.seq}`}
            style={{
              padding: 12,
              gap: 12,
              alignItems: 'center',
              backgroundColor: skin.choice.backgroundColor,
              borderColor: skin.choice.borderColor,
              borderWidth: 1,
              borderRadius: skin.choice.borderRadius,
            }}
          >
            <Col style={{ flexGrow: 1, gap: 4 }}>
              {entry.displayName.length > 0 ? (
                <Text
                  fontFamily={skin.typography.fontFamily}
                  fontSize={Math.max(13, skin.nameplate.fontSize - 4)}
                  color={skin.typography.rubyColor}
                >
                  {entry.displayName}
                </Text>
              ) : null}
              <Text
                id={`backlog-text-${entry.seq}`}
                fontFamily={skin.typography.fontFamily}
                fontSize={Math.max(14, skin.typography.fontSize - 4)}
                color={skin.typography.textColor}
              >
                {entry.text}
              </Text>
            </Col>
            <Row style={{ gap: 6 }}>
              {entry.voiceAsset.length > 0 ? (
                <Button
                  id={`backlog-voice-${entry.seq}`}
                  label="Voice"
                  onClick={() => props.onReplayVoice?.(entry.seq)}
                />
              ) : null}
              {entry.snapshotSlot >= 0 ? (
                <Button
                  id={`backlog-jump-${entry.seq}`}
                  label="Jump Here"
                  onClick={() => props.onJumpToEntry?.(entry.seq)}
                />
              ) : null}
            </Row>
          </Row>
        ))}
      </ScrollView>
    </Col>
  );
}

// ---------------------------------------------------------------------------
// 6. SaveLoadScreenView
// ---------------------------------------------------------------------------

export interface SaveSlotViewItem {
  readonly slotId: string;
  readonly label: string;
  readonly empty: boolean;
  readonly chapterTitle?: string;
  readonly previewText?: string;
  readonly savedAtMs?: number;
}

export interface SaveLoadScreenViewProps {
  readonly open?: boolean;
  readonly initialMode?: 'save' | 'load';
  readonly skin?: DeepPartial<NovelSkin>;
  readonly slots: readonly SaveSlotViewItem[];
  readonly onSaveSlot?: (slotId: string) => void;
  readonly onLoadSlot?: (slotId: string) => void;
  readonly onClose?: () => void;
}

export function SaveLoadScreenView(props: SaveLoadScreenViewProps): VNode<any> | null {
  const skin = useNovelSkin(props.skin);
  const config = useResource(DialogueConfig);
  const isOpen = props.open ?? config.saveMenuOpen;
  const [mode, setMode] = useState<'save' | 'load'>(props.initialMode ?? 'save');

  if (!isOpen) return null;

  return (
    <Col
      id="saveload-modal"
      style={{
        position: 'absolute',
        left: 120,
        right: 120,
        top: 60,
        bottom: 60,
        padding: skin.window.padding + 4,
        gap: 16,
        backgroundColor: skin.window.backgroundColor,
        borderColor: skin.window.borderColor,
        borderWidth: skin.window.borderWidth,
        borderRadius: skin.window.borderRadius,
        zIndex: 45,
      }}
    >
      <Row style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Text
          id="saveload-title"
          fontFamily={skin.typography.fontFamily}
          fontSize={skin.typography.fontSize + 2}
          color={skin.typography.textColor}
        >
          {mode === 'save' ? 'Save Data' : 'Load Data'}
        </Text>
        <Row style={{ gap: 8 }}>
          <Button
            id="saveload-mode-save"
            label="Save Mode"
            onClick={() => setMode('save')}
          />
          <Button
            id="saveload-mode-load"
            label="Load Mode"
            onClick={() => setMode('load')}
          />
          <Button id="saveload-close" label="Close" onClick={props.onClose} />
        </Row>
      </Row>

      <ScrollView
        id="saveload-list"
        style={{ flexGrow: 1, gap: 10, scrollbarColor: skin.typography.waitIndicatorColor }}
      >
        {props.slots.map((slot) => (
          <Row
            key={slot.slotId}
            id={`slot-row-${slot.slotId}`}
            style={{
              padding: 14,
              gap: 12,
              alignItems: 'center',
              backgroundColor: skin.choice.backgroundColor,
              borderColor: skin.choice.borderColor,
              borderWidth: 1,
              borderRadius: skin.choice.borderRadius,
            }}
          >
            <Col style={{ flexGrow: 1, gap: 4 }}>
              <Text
                fontFamily={skin.typography.fontFamily}
                fontSize={Math.max(14, skin.nameplate.fontSize - 2)}
                color={skin.typography.rubyColor}
              >
                {slot.empty
                  ? `${slot.label} — Empty`
                  : `${slot.label} — ${slot.chapterTitle || 'Untitled'}`}
              </Text>
              <Text
                fontFamily={skin.typography.fontFamily}
                fontSize={Math.max(13, skin.typography.fontSize - 6)}
                color={skin.typography.textColor}
              >
                {slot.empty ? 'No save data' : slot.previewText ?? ''}
              </Text>
            </Col>
            <Button
              id={`slot-action-${slot.slotId}`}
              label={mode === 'save' ? 'Save' : 'Load'}
              disabled={mode === 'load' && slot.empty}
              onClick={() => {
                if (mode === 'save') {
                  props.onSaveSlot?.(slot.slotId);
                } else if (!slot.empty) {
                  props.onLoadSlot?.(slot.slotId);
                }
              }}
            />
          </Row>
        ))}
      </ScrollView>
    </Col>
  );
}
