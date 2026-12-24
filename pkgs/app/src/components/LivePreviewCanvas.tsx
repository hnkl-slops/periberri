import { FastForward, RotateCcw } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSnapshot } from 'valtio';
import {
  DialogueRunner,
  compilePbtalk,
  parsePbtalk,
  type ChannelSnapshot,
  type ParsedMarkup,
} from '@periberri/dialogue';
import { Button } from './Button.tsx';
import { Select } from './Select.tsx';
import { appendLog, studioStore, readTranslations } from '../state/studioStore.ts';
import { KeptPane } from './KeptPane.tsx';
import { ProjectRuntimeViewport } from './ProjectRuntimeViewport.tsx';
import { ToggleGroup } from './ToggleGroup.tsx';
import { useTranslation } from '../locales/index.ts';

/**
 * Renders parsed `.pbtalk` inline markup (`[ruby=...]`, `[em]`, `[color=...]`) with
 * typewriter reveal up to `visibleChars`.
 */
function renderRichDialogueMarkup(
  markup: ParsedMarkup,
  visibleChars: number,
): ReactNode[] {
  const chars = Array.from(markup.plainText);
  const limit = Math.min(chars.length, Math.floor(visibleChars));

  const rubyByStart = new Map(markup.rubies.map((r) => [r.start, r]));
  const nodes: ReactNode[] = [];

  let i = 0;
  while (i < limit) {
    const ruby = rubyByStart.get(i);
    if (ruby) {
      const end = Math.min(ruby.end, limit);
      const base = chars.slice(i, end).join('');
      const hasEm = markup.emphases.some((e) => i >= e.start && i < e.end);
      nodes.push(
        <ruby key={`r_${i}`} className={hasEm ? 'text-studio-accent-ink' : undefined}>
          {base}
          <rt className="text-[11px] font-normal tracking-wide text-studio-secondary">{ruby.reading}</rt>
        </ruby>,
      );
      i = Math.max(end, i + 1);
      continue;
    }

    const inEm = markup.emphases.some((e) => i >= e.start && i < e.end);
    const colorSpan = markup.colors.find((c) => i >= c.start && i < c.end);
    const ch = chars[i] ?? '';

    if (inEm) {
      nodes.push(
        <span
          key={`e_${i}`}
          className="relative inline-block font-semibold text-studio-accent-ink"
          style={colorSpan && { color: colorSpan.color }}
        >
          <span
            className="absolute -top-2.5 left-1/2 -translate-x-1/2 text-[9px] select-none"
          >
            ・
          </span>
          {ch}
        </span>,
      );
    } else if (colorSpan) {
      nodes.push(
        <span key={`c_${i}`} style={{ color: colorSpan.color }}>
          {ch}
        </span>,
      );
    } else {
      nodes.push(<span key={`t_${i}`}>{ch}</span>);
    }
    i++;
  }

  return nodes;
}

/** Reveal speed used by the preview. Projects set their own speed in script code. */
const PREVIEW_CHARS_PER_SECOND = 38;

export function LivePreviewCanvas() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const hasPbtalkFiles = useMemo(
    () => Object.values(snap.project.files).some((f) => f.kind === 'pbtalk'),
    [snap.project.files],
  );
  const hasGame = snap.project.manifest.entryScript !== undefined;

  // A project with neither goes to the runtime, which reports the missing entry script.
  const showsRuntime = !hasPbtalkFiles || (hasGame && !snap.previewShowsDialogue);
  const onScreen = snap.activeMode === 'workspace';

  const viewSwitch = hasPbtalkFiles && hasGame && (
    <ToggleGroup
      aria-label={t('dialogue.previewView')}
      className="shrink-0"
      options={[
        { value: 'game', label: t('dialogue.game') },
        { value: 'dialogue', label: t('dialogue.text') },
      ]}
      value={showsRuntime ? 'game' : 'dialogue'}
      onValueChange={(view) => {
        studioStore.previewShowsDialogue = view === 'dialogue';
      }}
    />
  );

  return (
    <div className="relative h-full w-full">
      <KeptPane active={showsRuntime}>
        <ProjectRuntimeViewport
          active={showsRuntime && onScreen}
          leadingSlot={viewSwitch}
        />
      </KeptPane>
      <KeptPane active={!showsRuntime}>
        <DialoguePreview
          active={!showsRuntime && onScreen}
          leadingSlot={viewSwitch}
        />
      </KeptPane>
    </div>
  );
}

function DialoguePreview({
  active,
  leadingSlot,
}: {
  /** Whether it is on the screen. The dialogue waits behind another tab. */
  active: boolean;
  /** Controls at the left end of the bottom bar. */
  leadingSlot?: ReactNode;
}) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const runnerRef = useRef<DialogueRunner | null>(null);
  const [channelState, setChannelState] = useState<ChannelSnapshot | null>(null);
  const [autoMode, setAutoMode] = useState(false);
  const [unansweredProcs, setUnansweredProcs] = useState<readonly string[]>([]);

  const { speakerAliases } = snap.project.manifest;

  const activePbtalkFile = useMemo(() => {
    const active = snap.project.files[snap.activeScriptPath];
    if (active?.kind === 'pbtalk') return active;
    return Object.values(snap.project.files).find((f) => f.kind === 'pbtalk') ?? null;
  }, [snap.project.files, snap.activeScriptPath]);

  const pbtalkPath = activePbtalkFile?.path ?? '';
  const pbtalkSource = activePbtalkFile?.content ?? '';
  const activeLocale = snap.activePreviewLocale;
  const translations = useMemo(
    () => readTranslations(snap.project.files, activeLocale),
    [snap.project.files, activeLocale],
  );

  const buildRunner = useCallback(
    (startSceneOverride?: string, targetLine?: number) => {
      const compiled = compilePbtalk(pbtalkSource, {
        file: pbtalkPath,
        speakerAliases: { ...speakerAliases },
      });

      const fallbackStrings = new Map<number, string>();
      for (const line of compiled.lines) {
        const localized = translations.get(line.id);
        fallbackStrings.set(line.stringId, localized ?? line.text);
      }

      const runner = new DialogueRunner({
        pbc: compiled.bytecode,
        fallbackStrings,
        charsPerSecond: PREVIEW_CHARS_PER_SECOND,
      });

      let sceneToStart = startSceneOverride ?? compiled.scenes[0] ?? '';
      if (targetLine !== undefined) {
        const ast = parsePbtalk(pbtalkSource);
        for (const sc of ast.scenes) {
          if (sc.span.line <= targetLine && targetLine <= sc.span.endLine + 40) {
            sceneToStart = sc.name;
          }
        }
      }

      if (compiled.scenes.includes(sceneToStart)) {
        runner.startScene('main', sceneToStart);
        runner.step(0.05);
        // If user requested jumping to a specific line inside the scene, fast-step to approximate utterance
        if (targetLine !== undefined) {
          const ast = parsePbtalk(pbtalkSource);
          const sc = ast.scenes.find((s) => s.name === sceneToStart);
          if (sc) {
            let uttBefore = 0;
            for (const stmt of sc.body) {
              if (stmt.kind === 'Utterance' && stmt.span.line < targetLine) {
                uttBefore++;
              }
            }
            for (let k = 0; k < uttBefore; k++) {
              runner.step(0.016, { advanceAll: true });
              runner.step(0.016, { advanceAll: true });
              runner.step(0.016, { advanceAll: true });
            }
          }
        }
      }

      runnerRef.current = runner;
      setUnansweredProcs([]);
      setChannelState(runner.getChannelState('main') ?? null);
    },
    [pbtalkPath, pbtalkSource, translations, speakerAliases],
  );

  // Rebuild runner on script/locale/hot-reload change
  useEffect(() => {
    buildRunner();
  }, [buildRunner, snap.hotReloadNonce]);

  // Handle "Play Preview from Cursor Line"
  useEffect(() => {
    if (!snap.playFromLineRequest) return;
    buildRunner(undefined, snap.playFromLineRequest.line);
  }, [snap.playFromLineRequest, buildRunner]);

  const stepSimulation = useCallback(
    (dt: number, advance = false) => {
      const runner = runnerRef.current;
      if (!runner) return;

      const stepRes = runner.step(dt, {
        advanceAll: advance,
        autoMode,
      });

      for (const ev of stepRes.events) {
        if (ev.type === 'cue_fired') {
          appendLog(
            studioStore,
            'VM',
            'info',
            `Inline cue [!${ev.cueName}] fired at char ${ev.charIndex}.`,
          );
        } else if (ev.type === 'scene_started') {
          appendLog(studioStore, 'VM', 'info', `Entered @scene ${ev.scene}.`);
        } else if (ev.type === 'host_proc') {
          const { name } = ev;
          setUnansweredProcs((prev) => (prev.includes(name) ? prev : [...prev, name]));
        }
      }

      studioStore.previewTick += 1;
      setChannelState(runner.getChannelState('main') ?? null);
    },
    [autoMode],
  );

  // Step-frame button trigger
  useEffect(() => {
    if (!active || snap.stepFrameNonce === 0) return;
    stepSimulation(1 / 60, false);
  }, [snap.stepFrameNonce, stepSimulation]);

  // Advance the dialogue while the transport is playing
  useEffect(() => {
    if (!active) return;
    let rafId = 0;
    let lastTime = performance.now();

    const renderFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (studioStore.isPlaying) {
        stepSimulation(dt, false);
      }

      rafId = requestAnimationFrame(renderFrame);
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [active, stepSimulation]);

  const handleAdvanceDialogue = () => {
    stepSimulation(0.016, true);
  };

  const handleSelectChoice = (idx: number) => {
    const runner = runnerRef.current;
    if (!runner) return;
    try {
      runner.selectChoice('main', idx);
      stepSimulation(0.05, false);
    } catch {
      // Ignore if choice already resolved
    }
  };

  const localeOptions = useMemo(
    () =>
      snap.project.manifest.locales.map((loc) => ({
        value: loc,
        label: loc.toUpperCase(),
      })),
    [snap.project.manifest.locales],
  );

  const utt = channelState?.utterance ?? null;
  const choices = channelState?.choices ?? null;
  const speakerLabel = utt?.displayName ?? utt?.speaker;
  const stage = channelState?.stage;
  const visibleActors = Object.values(stage?.actors ?? {}).filter((a) => a.visible);
  const stageRows = [
    [t('dialogue.scene'), channelState?.sceneName],
    [t('dialogue.background'), stage?.background],
    ['BGM', stage?.bgm],
    ['BGS', stage?.bgs],
  ].filter((row): row is [string, string] => Boolean(row[1]));

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-studio-canvas">
      <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs">
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5">
          {stageRows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-studio-muted">{label}</dt>
              <dd className="text-studio-fg [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
          {visibleActors.map((actor) => (
            <div key={actor.id} className="contents">
              <dt className="text-studio-muted">{t('dialogue.actor')}</dt>
              <dd className="text-studio-fg">
                {[actor.id, actor.pose, actor.face, actor.at].filter(Boolean).join(', ')}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 max-w-prose leading-relaxed text-studio-muted">
          {t('dialogue.textOnly')}
        </p>
        {unansweredProcs.length > 0 && (
          <p className="mt-2 max-w-prose leading-relaxed text-studio-warm [overflow-wrap:anywhere]">
            {t('dialogue.callsReturnedNothing')} {unansweredProcs.join(', ')}
          </p>
        )}
      </div>

      {choices && choices.length > 0 && (
        <div
          className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-3"
        >
          {choices.map((opt) => (
            <Button key={opt.index} variant="outline" onClick={() => handleSelectChoice(opt.index)}>
              {opt.text}
            </Button>
          ))}
        </div>
      )}

      <div className="shrink-0 px-4 pb-4">
        <div
          role="button"
          tabIndex={0}
          onClick={handleAdvanceDialogue}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleAdvanceDialogue();
            }
          }}
          className="mx-auto min-h-28 w-full max-w-3xl cursor-pointer select-none rounded-lg border border-studio-border bg-studio-elevated p-4"
        >
          <div className="mb-2 flex min-h-6 items-center justify-between gap-2">
            <span className="text-xs font-semibold text-studio-fg">{speakerLabel}</span>
            <span className="text-xs text-studio-muted">
              {channelState?.waitMode === 'ended'
                ? t('dialogue.endOfScene')
                : utt?.waitingForMidClick || utt?.fullyRevealed
                  ? '▼'
                  : null}
            </span>
          </div>

          <div className="min-h-[3.2rem] pt-1 text-sm leading-7 text-studio-fg">
            {utt &&
              renderRichDialogueMarkup(utt.markup, utt.visibleChars)}
          </div>
        </div>
      </div>

      <div className="flex h-9 shrink-0 select-none items-center justify-between gap-3 border-t border-studio-border bg-studio-sidebar px-3">
        <div className="flex min-w-0 items-center gap-3">
          {leadingSlot}
          <span className="truncate text-xs font-medium text-studio-fg">{pbtalkPath}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {localeOptions.length > 0 && (
            <Select
              size="xs"
              aria-label={t('dialogue.previewLocale')}
              value={activeLocale}
              options={localeOptions}
              onChange={(loc) => {
                studioStore.activePreviewLocale = loc;
              }}
              className="w-16"
            />
          )}
          <Button
            size="xs"
            variant="ghost"
            active={autoMode}
            leftIcon={<FastForward className="size-3" />}
            onClick={() => setAutoMode((v) => !v)}
          >
            {t('dialogue.auto')}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            leftIcon={<RotateCcw className="size-3" />}
            onClick={() => buildRunner()}
          >
            {t('dialogue.restart')}
          </Button>
        </div>
      </div>
    </div>
  );
}
