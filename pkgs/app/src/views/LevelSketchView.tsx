import {
  Building2,
  Camera,
  Map as MapIcon,
  Mountain,
  MousePointer2,
  Route,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSnapshot } from 'valtio';
import { Button } from '../components/Button.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { Input } from '../components/Input.tsx';
import { NumberScrubInput } from '../components/NumberScrubInput.tsx';
import { Panel, PanelHeader } from '../components/Panel.tsx';
import { Select } from '../components/Select.tsx';
import { Slider } from '../components/Slider.tsx';
import { SplitViewContainer } from '../components/SplitViewContainer.tsx';
import { Switch } from '../components/Switch.tsx';
import { toast } from '../components/Toast.tsx';
import { isTauriEnvironment } from '../bridge/tauriBridge.ts';
import {
  createLevelSketchDocument,
  createLevelSketchSnapshot,
  markDirty,
  restoreLevelSketchSnapshot,
  studioStore,
} from '../state/studioStore.ts';
import type { LevelSketchDocument, LevelSnapshotEntry, SpatialMemo } from '../types/project.ts';
import { useTranslation } from '../locales/index.ts';

type SketchTool = 'select' | 'terrain' | 'building' | 'road' | 'memo';
type SelectionRef =
  | { kind: 'terrain'; id: string }
  | { kind: 'building'; id: string }
  | { kind: 'road'; id: string; handle?: 'p0' | 'p1' | 'p2' }
  | { kind: 'memo'; id: string }
  | null;

const MEMO_COLORS: Record<SpatialMemo['tag'], string> = {
  dialogue: '#22d3ee',
  gameplay: '#34d399',
  audio: '#fbbf24',
  art: '#f472b6',
};

export function LevelSketchView() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const mutSketch = studioStore.project.levelSketch;

  if (!snap.project.levelSketch || !mutSketch) {
    return (
      <EmptyState
        className="h-full"
        icon={<MapIcon />}
        title={t('sketch.none')}
        description={t('sketch.noneHint')}
        actions={
          <Button onClick={() => createLevelSketchDocument(studioStore)}>{t('sketch.create')}</Button>
        }
      />
    );
  }
  return <LevelSketchEditor key={snap.project.id} mutSketch={mutSketch} />;
}

function LevelSketchEditor({ mutSketch }: { mutSketch: LevelSketchDocument }) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const sketch = useSnapshot(mutSketch);
  const svgRef = useRef<SVGSVGElement>(null);

  const [tool, setTool] = useState<SketchTool>('select');
  const [selection, setSelection] = useState<SelectionRef>(null);
  const [snapshotLabel, setSnapshotLabel] = useState('');
  const dragRef = useRef<{
    target: NonNullable<SelectionRef>;
    offsetX: number;
    offsetZ: number;
  } | null>(null);

  const isDark = snap.theme === 'dark';
  const svgBg = isDark ? '#1e1f24' : '#ffffff';
  const svgGridStroke = isDark ? '#31343d' : '#e2e4ea';
  const svgLabelFill = isDark ? '#e4e4e7' : '#18181b';
  const svgSubLabelFill = isDark ? '#bae6fd' : '#0369a1';
  const svgMemoBg = isDark ? 'rgba(30,31,36,0.92)' : 'rgba(255,255,255,0.94)';
  const svgHandleStroke = isDark ? '#1e1f24' : '#ffffff';

  const showSnapshotToast = useCallback(
    (saved: LevelSnapshotEntry) => {
      toast({
        variant: isTauriEnvironment() ? 'success' : 'info',
        title: t('sketch.snapshotSaved', { label: saved.label }),
        description: isTauriEnvironment()
          ? saved.summary
          : t('sketch.memoryOnly'),
      });
    },
    [t],
  );

  // Cmd/Ctrl+S creates a timestamped snapshot while in Level Sketch view
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (studioStore.activeMode === 'level' && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void createLevelSketchSnapshot(
          studioStore,
          snapshotLabel || t('sketch.shortcutSnapshot'),
        ).then((saved) => {
          setSnapshotLabel('');
          showSnapshotToast(saved);
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [snapshotLabel, showSnapshotToast, t]);

  const toWorldCoords = (clientX: number, clientY: number) => {
    // The drawing is letterboxed inside the element, so only the CTM maps the pointer correctly.
    const matrix = svgRef.current?.getScreenCTM();
    if (!matrix) return { x: 0, z: 0 };
    const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
    const x = Math.round(point.x);
    const z = Math.round(point.y);
    return {
      x: Math.max(16, Math.min(744, x)),
      z: Math.max(16, Math.min(444, z)),
    };
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.target !== svgRef.current && tool === 'select') return;
    if (tool === 'select') return;

    const pt = toWorldCoords(e.clientX, e.clientY);
    const uid = Date.now().toString(36);

    if (tool === 'terrain') {
      const id = `tp_${uid}`;
      mutSketch.terrainPoints.push({
        id,
        label: t('sketch.newTerrain', { number: mutSketch.terrainPoints.length + 1 }),
        x: pt.x,
        z: pt.z,
        radiusX: 70,
        radiusZ: 55,
        height: 3.0,
        flat: true,
      });
      setSelection({ kind: 'terrain', id });
    } else if (tool === 'building') {
      const id = `bld_${uid}`;
      mutSketch.buildings.push({
        id,
        label: t('sketch.newBuilding', { number: mutSketch.buildings.length + 1 }),
        x: pt.x,
        z: pt.z,
        width: 84,
        depth: 44,
        floors: 2,
        rotationDeg: 0,
        color: '#38bdf8',
      });
      setSelection({ kind: 'building', id });
    } else if (tool === 'road') {
      const id = `road_${uid}`;
      mutSketch.roads.push({
        id,
        label: t('sketch.newRoad', { number: mutSketch.roads.length + 1 }),
        width: 18,
        p0: { x: Math.max(20, pt.x - 70), z: pt.z + 25 },
        p1: { x: pt.x, z: Math.max(20, pt.z - 30) },
        p2: { x: Math.min(740, pt.x + 70), z: pt.z + 20 },
      });
      setSelection({ kind: 'road', id });
    } else if (tool === 'memo') {
      const id = `memo_${uid}`;
      mutSketch.memos.push({
        id,
        x: pt.x,
        z: pt.z,
        tag: 'gameplay',
        text: t('sketch.newMemo'),
      });
      setSelection({ kind: 'memo', id });
    }

    markDirty(studioStore, mutSketch.path);
    setTool('select');
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const pt = toWorldCoords(e.clientX, e.clientY);
    const nx = pt.x - drag.offsetX;
    const nz = pt.z - drag.offsetZ;

    if (drag.target.kind === 'terrain') {
      const tp = mutSketch.terrainPoints.find((t) => t.id === drag.target.id);
      if (tp) {
        tp.x = nx;
        tp.z = nz;
      }
    } else if (drag.target.kind === 'building') {
      const b = mutSketch.buildings.find((it) => it.id === drag.target.id);
      if (b) {
        b.x = nx;
        b.z = nz;
      }
    } else if (drag.target.kind === 'memo') {
      const m = mutSketch.memos.find((it) => it.id === drag.target.id);
      if (m) {
        m.x = nx;
        m.z = nz;
      }
    } else if (drag.target.kind === 'road' && drag.target.handle) {
      const r = mutSketch.roads.find((it) => it.id === drag.target.id);
      if (r) {
        r[drag.target.handle].x = pt.x;
        r[drag.target.handle].z = pt.z;
      }
    }
    markDirty(studioStore, mutSketch.path);
  };

  const handleSvgPointerUp = () => {
    dragRef.current = null;
  };

  const startDrag = (
    e: React.PointerEvent,
    target: NonNullable<SelectionRef>,
    originX: number,
    originZ: number,
  ) => {
    e.stopPropagation();
    setSelection(target);
    const pt = toWorldCoords(e.clientX, e.clientY);
    dragRef.current = {
      target,
      offsetX: pt.x - originX,
      offsetZ: pt.z - originZ,
    };
  };

  const selectedTerrain =
    selection?.kind === 'terrain'
      ? sketch.terrainPoints.find((t) => t.id === selection.id)
      : undefined;
  const mutTerrain =
    selection?.kind === 'terrain'
      ? mutSketch.terrainPoints.find((t) => t.id === selection.id)
      : undefined;

  const selectedBuilding =
    selection?.kind === 'building'
      ? sketch.buildings.find((b) => b.id === selection.id)
      : undefined;
  const mutBuilding =
    selection?.kind === 'building'
      ? mutSketch.buildings.find((b) => b.id === selection.id)
      : undefined;

  const selectedRoad =
    selection?.kind === 'road'
      ? sketch.roads.find((r) => r.id === selection.id)
      : undefined;
  const mutRoad =
    selection?.kind === 'road'
      ? mutSketch.roads.find((r) => r.id === selection.id)
      : undefined;

  const selectedMemo =
    selection?.kind === 'memo'
      ? sketch.memos.find((m) => m.id === selection.id)
      : undefined;
  const mutMemo =
    selection?.kind === 'memo'
      ? mutSketch.memos.find((m) => m.id === selection.id)
      : undefined;

  const deleteSelection = () => {
    if (!selection) return;
    if (selection.kind === 'terrain') {
      const idx = mutSketch.terrainPoints.findIndex((t) => t.id === selection.id);
      if (idx >= 0) mutSketch.terrainPoints.splice(idx, 1);
    } else if (selection.kind === 'building') {
      const idx = mutSketch.buildings.findIndex((b) => b.id === selection.id);
      if (idx >= 0) mutSketch.buildings.splice(idx, 1);
    } else if (selection.kind === 'road') {
      const idx = mutSketch.roads.findIndex((r) => r.id === selection.id);
      if (idx >= 0) mutSketch.roads.splice(idx, 1);
    } else if (selection.kind === 'memo') {
      const idx = mutSketch.memos.findIndex((m) => m.id === selection.id);
      if (idx >= 0) mutSketch.memos.splice(idx, 1);
    }
    setSelection(null);
    markDirty(studioStore, mutSketch.path);
  };

  return (
    <SplitViewContainer
      direction="horizontal"
      defaultRatio={0.73}
      minRatio={0.55}
      maxRatio={0.85}
      first={
        <Panel className="bg-studio-canvas">
          <PanelHeader
            title={t('sketch.title')}
            subtitle={sketch.path}
            actions={
              <div className="flex items-center gap-1">
                {(
                  [
                    ['select', t('sketch.select'), MousePointer2],
                    ['terrain', t('sketch.terrain'), Mountain],
                    ['building', t('sketch.building'), Building2],
                    ['road', t('sketch.road'), Route],
                    ['memo', t('sketch.memo'), StickyNote],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <Button
                    key={id}
                    size="xs"
                    variant="ghost"
                    active={tool === id}
                    leftIcon={<Icon className="size-3" />}
                    onClick={() => setTool(id)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            }
          />

          <div className="relative flex-1 min-h-0 overflow-hidden bg-studio-canvas flex items-center justify-center">
            <svg
              ref={svgRef}
              viewBox="0 0 760 460"
              onPointerDown={handleSvgPointerDown}
              onPointerMove={handleSvgPointerMove}
              onPointerUp={handleSvgPointerUp}
              onPointerLeave={handleSvgPointerUp}
              style={{ backgroundColor: svgBg }}
              className="h-full w-full max-h-full max-w-full select-none cursor-crosshair"
            >
              <defs>
                <pattern
                  id="periberri-sketch-grid"
                  width="40"
                  height="40"
                  patternUnits="userSpaceOnUse"
                >
                  <path
                    d="M 40 0 L 0 0 0 40"
                    fill="none"
                    stroke={svgGridStroke}
                    strokeOpacity={isDark ? 0.65 : 0.75}
                    strokeWidth="1"
                  />
                </pattern>
              </defs>
              <rect width="760" height="460" fill="url(#periberri-sketch-grid)" />

              {sketch.terrainPoints.map((tp) => {
                const isSel =
                  selection?.kind === 'terrain' && selection.id === tp.id;
                const positive = tp.height >= 0;
                const stroke = positive ? '#34d399' : '#38bdf8';
                const fill = positive
                  ? 'rgba(16, 185, 129, 0.14)'
                  : 'rgba(56, 189, 248, 0.14)';
                return (
                  <g
                    key={tp.id}
                    onPointerDown={(e) =>
                      startDrag(e, { kind: 'terrain', id: tp.id }, tp.x, tp.z)
                    }
                    className="cursor-grab active:cursor-grabbing"
                  >
                    <ellipse
                      cx={tp.x}
                      cy={tp.z}
                      rx={tp.radiusX}
                      ry={tp.radiusZ}
                      fill={fill}
                      stroke={isSel ? '#22d3ee' : stroke}
                      strokeWidth={isSel ? 2 : 1.2}
                      strokeDasharray={tp.flat ? undefined : '5 4'}
                    />
                    <ellipse
                      cx={tp.x}
                      cy={tp.z}
                      rx={tp.radiusX * 0.55}
                      ry={tp.radiusZ * 0.55}
                      fill="none"
                      stroke={stroke}
                      strokeOpacity={0.45}
                      strokeWidth={1}
                    />
                    <circle cx={tp.x} cy={tp.z} r={4} fill={stroke} />
                    <text
                      x={tp.x}
                      y={tp.z - 8}
                      textAnchor="middle"
                      fontSize="10"
                      fill={svgLabelFill}
                      fontFamily="ui-monospace, monospace"
                    >
                      {tp.label} ({tp.height >= 0 ? `+${tp.height}m` : `${tp.height}m`}
                      {tp.flat ? ` · ${t('sketch.flat')}` : ''})
                    </text>
                  </g>
                );
              })}

              {sketch.roads.map((road) => {
                const isSel =
                  selection?.kind === 'road' && selection.id === road.id;
                const d = `M ${road.p0.x} ${road.p0.z} Q ${road.p1.x} ${road.p1.z} ${road.p2.x} ${road.p2.z}`;
                return (
                  <g key={road.id}>
                    <path
                      d={d}
                      fill="none"
                      stroke="rgba(161, 161, 170, 0.32)"
                      strokeWidth={road.width}
                      strokeLinecap="round"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelection({ kind: 'road', id: road.id });
                      }}
                      className="cursor-pointer"
                    />
                    <path
                      d={d}
                      fill="none"
                      stroke={isSel ? '#22d3ee' : '#fbbf24'}
                      strokeWidth={1.5}
                      strokeDasharray="6 5"
                      pointerEvents="none"
                    />
                    {(['p0', 'p1', 'p2'] as const).map((hk) => (
                      <circle
                        key={hk}
                        cx={road[hk].x}
                        cy={road[hk].z}
                        r={isSel ? 6 : 4}
                        fill={hk === 'p1' ? '#f59e0b' : '#0ea5e9'}
                        stroke={svgHandleStroke}
                        strokeWidth={1.5}
                        onPointerDown={(e) =>
                          startDrag(
                            e,
                            { kind: 'road', id: road.id, handle: hk },
                            road[hk].x,
                            road[hk].z,
                          )
                        }
                        className="cursor-move"
                      />
                    ))}
                  </g>
                );
              })}

              {sketch.buildings.map((bld) => {
                const isSel =
                  selection?.kind === 'building' && selection.id === bld.id;
                return (
                  <g
                    key={bld.id}
                    transform={`translate(${bld.x}, ${bld.z}) rotate(${bld.rotationDeg})`}
                    onPointerDown={(e) =>
                      startDrag(e, { kind: 'building', id: bld.id }, bld.x, bld.z)
                    }
                    className="cursor-grab active:cursor-grabbing"
                  >
                    <rect
                      x={-bld.width / 2}
                      y={-bld.depth / 2}
                      width={bld.width}
                      height={bld.depth}
                      rx={3}
                      fill={bld.color}
                      fillOpacity={isDark ? 0.28 : 0.22}
                      stroke={isSel ? svgLabelFill : bld.color}
                      strokeWidth={isSel ? 2.2 : 1.4}
                    />
                    <text
                      x={0}
                      y={-2}
                      textAnchor="middle"
                      fontSize="10"
                      fontWeight="600"
                      fill={svgLabelFill}
                    >
                      {bld.label}
                    </text>
                    <text
                      x={0}
                      y={11}
                      textAnchor="middle"
                      fontSize="9"
                      fill={svgSubLabelFill}
                      fontFamily="ui-monospace, monospace"
                    >
                      {bld.floors}F · {bld.rotationDeg}°
                    </text>
                  </g>
                );
              })}

              {sketch.memos.map((memo) => {
                const isSel =
                  selection?.kind === 'memo' && selection.id === memo.id;
                const col = MEMO_COLORS[memo.tag];
                return (
                  <g
                    key={memo.id}
                    transform={`translate(${memo.x}, ${memo.z})`}
                    onPointerDown={(e) =>
                      startDrag(e, { kind: 'memo', id: memo.id }, memo.x, memo.z)
                    }
                    className="cursor-grab active:cursor-grabbing"
                  >
                    <circle
                      r={isSel ? 8 : 6}
                      fill={col}
                      stroke={svgHandleStroke}
                      strokeWidth={2}
                    />
                    <rect
                      x={10}
                      y={-12}
                      width={Math.min(200, Math.max(96, memo.text.length * 6.5))}
                      height={22}
                      rx={4}
                      fill={svgMemoBg}
                      stroke={isSel ? '#0ea5e9' : col}
                      strokeWidth={1}
                    />
                    <text
                      x={16}
                      y={3}
                      fontSize="10"
                      fill={svgLabelFill}
                    >
                      {memo.text.slice(0, 28)}
                    </text>
                  </g>
                );
              })}
            </svg>

          </div>
        </Panel>
      }
      second={
        <Panel className="bg-studio-sidebar">
          <PanelHeader
            title={t('sketch.properties')}
            actions={
              selection && (
                <Button
                  size="xs"
                  variant="ghost"
                  leftIcon={<Trash2 className="size-3 text-studio-danger" />}
                  onClick={deleteSelection}
                >
                  {t('common.delete')}
                </Button>
              )
            }
          />

          <div className="border-b border-studio-border p-3 flex flex-col gap-2.5">
            {selectedTerrain && mutTerrain && (
              <>
                <div className="text-xs font-medium text-studio-secondary">{t('sketch.terrainPoint')}</div>
                <Input
                  size="xs"
                  value={selectedTerrain.label}
                  onChange={(e) => {
                    mutTerrain.label = e.target.value;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <NumberScrubInput
                    label="Rx"
                    labelColor="x"
                    min={20}
                    max={250}
                    step={2}
                    value={selectedTerrain.radiusX}
                    onChange={(v) => {
                      mutTerrain.radiusX = v;
                      markDirty(studioStore, mutSketch.path);
                    }}
                  />
                  <NumberScrubInput
                    label="Rz"
                    labelColor="z"
                    min={20}
                    max={250}
                    step={2}
                    value={selectedTerrain.radiusZ}
                    onChange={(v) => {
                      mutTerrain.radiusZ = v;
                      markDirty(studioStore, mutSketch.path);
                    }}
                  />
                </div>
                <Slider
                  label={t('sketch.elevation')}
                  min={-8}
                  max={16}
                  step={0.5}
                  unit="m"
                  value={selectedTerrain.height}
                  onChange={(v) => {
                    mutTerrain.height = v;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
                <Switch
                  label={t('sketch.flatTop')}
                  checked={selectedTerrain.flat}
                  onCheckedChange={(checked) => {
                    mutTerrain.flat = checked;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
              </>
            )}

            {selectedBuilding && mutBuilding && (
              <>
                <div className="text-xs font-medium text-studio-secondary">{t('sketch.building')}</div>
                <Input
                  size="xs"
                  value={selectedBuilding.label}
                  onChange={(e) => {
                    mutBuilding.label = e.target.value;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
                <div className="grid grid-cols-2 gap-1.5">
                  <NumberScrubInput
                    label="W"
                    min={20}
                    max={260}
                    step={2}
                    value={selectedBuilding.width}
                    onChange={(v) => {
                      mutBuilding.width = v;
                      markDirty(studioStore, mutSketch.path);
                    }}
                  />
                  <NumberScrubInput
                    label="D"
                    min={20}
                    max={260}
                    step={2}
                    value={selectedBuilding.depth}
                    onChange={(v) => {
                      mutBuilding.depth = v;
                      markDirty(studioStore, mutSketch.path);
                    }}
                  />
                </div>
                <Slider
                  label={t('sketch.floors')}
                  min={1}
                  max={12}
                  step={1}
                  unit="F"
                  value={selectedBuilding.floors}
                  onChange={(v) => {
                    mutBuilding.floors = v;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
                <Slider
                  label={t('sketch.rotation')}
                  min={-180}
                  max={180}
                  step={1}
                  unit="°"
                  value={selectedBuilding.rotationDeg}
                  onChange={(v) => {
                    mutBuilding.rotationDeg = v;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
              </>
            )}

            {selectedRoad && mutRoad && (
              <>
                <div className="text-xs font-medium text-studio-secondary">{t('sketch.road')}</div>
                <Input
                  size="xs"
                  value={selectedRoad.label}
                  onChange={(e) => {
                    mutRoad.label = e.target.value;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
                <Slider
                  label={t('sketch.roadWidth')}
                  min={6}
                  max={48}
                  step={1}
                  unit="px"
                  value={selectedRoad.width}
                  onChange={(v) => {
                    mutRoad.width = v;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
                <p className="text-xs text-studio-muted">
                  {t('sketch.roadHint')}
                </p>
              </>
            )}

            {selectedMemo && mutMemo && (
              <>
                <div className="text-xs font-medium text-studio-secondary">{t('sketch.memo')}</div>
                <Select
                  size="xs"
                  value={selectedMemo.tag}
                  options={[
                    { value: 'dialogue', label: t('sketch.dialogueCue') },
                    { value: 'gameplay', label: t('sketch.gameplayNote') },
                    { value: 'audio', label: t('sketch.audioZone') },
                    { value: 'art', label: t('sketch.artNote') },
                  ]}
                  onChange={(tag) => {
                    mutMemo.tag = tag as SpatialMemo['tag'];
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
                <Input
                  size="xs"
                  value={selectedMemo.text}
                  onChange={(e) => {
                    mutMemo.text = e.target.value;
                    markDirty(studioStore, mutSketch.path);
                  }}
                />
              </>
            )}

            {!selection && (
              <div className="text-xs text-studio-muted">
                {t('sketch.hint')}
              </div>
            )}
          </div>

          {/* ⌘S Timestamped Snapshot History */}
          <PanelHeader
            title={t('sketch.snapshots')}
            subtitle={String(sketch.snapshots.length)}
          />
          <div className="border-b border-studio-border p-2 flex items-center gap-1.5">
            <Input
              size="xs"
              value={snapshotLabel}
              onChange={(e) => setSnapshotLabel(e.target.value)}
              placeholder={t('sketch.label')}
            />
            <Button
              size="xs"
              variant="secondary"
              leftIcon={<Camera className="size-3" />}
              onClick={() => {
                void createLevelSketchSnapshot(
                  studioStore,
                  snapshotLabel || undefined,
                ).then((saved) => {
                  setSnapshotLabel('');
                  showSnapshotToast(saved);
                });
              }}
            >
              {t('sketch.snapshot')}
            </Button>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-1.5">
            {sketch.snapshots.map((item) => (
              <div
                key={item.id}
                className="flex flex-col gap-1 rounded-md px-2 py-1.5 hover:bg-studio-subtle"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium text-studio-fg">
                    {item.label}
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => {
                      restoreLevelSketchSnapshot(studioStore, item.id);
                      toast({
                        variant: 'info',
                        title: t('sketch.restored', { label: item.label }),
                      });
                    }}
                  >
                    {t('sketch.restore')}
                  </Button>
                </div>
                <div className="font-mono text-[11px] text-studio-muted">
                  {item.timestamp}
                </div>
                <div className="text-[11px] text-studio-secondary">{item.summary}</div>
              </div>
            ))}
          </div>
        </Panel>
      }
    />
  );
}
