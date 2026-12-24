import { useEffect, useRef, useState } from 'react';
import {
  DEMO_SFX_PRESETS,
  createArenaDemoRuntime,
  createSoundDemoRuntime,
  createStoryDemoRuntime,
  createTextDemoRuntime,
  type ArenaDemoRuntime,
  type SfxPresetId,
  type SoundDemoRuntime,
  type StoryDemoRuntime,
  type StoryDemoState,
  type TextDemoRuntime,
} from '../lib/liveEngineDemo.ts';

type ShowcaseMode = 'arena' | 'story' | 'text' | 'sound';

interface Projected {
  x: number;
  y: number;
  depth: number;
  scale: number;
}

const MODE_TABS: readonly { readonly id: ShowcaseMode; readonly label: string }[] = [
  { id: 'arena', label: 'Pathfinding' },
  { id: 'story', label: 'Dialogue' },
  { id: 'text', label: 'Text Layout' },
  { id: 'sound', label: 'Sound' },
];

const MODE_HINTS: Readonly<Record<ShowcaseMode, string>> = {
  arena: 'Move the pointer to turn the view. Click to send a scout somewhere else.',
  story: 'The scene keeps moving during the conversation.',
  text: 'Japanese line breaking, ruby and emphasis dots.',
  sound: 'Click to play.',
};

export function EngineCanvasShowcase() {
  const [mode, setMode] = useState<ShowcaseMode>('arena');
  const [sfxPreset, setSfxPreset] = useState<SfxPresetId>('steel-chime');
  const [storyUi, setStoryUi] = useState<StoryDemoState | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  const runtimesRef = useRef<{
    arena: ArenaDemoRuntime;
    story: StoryDemoRuntime;
    text: TextDemoRuntime;
    sound: SoundDemoRuntime;
  } | null>(null);

  if (!runtimesRef.current) {
    runtimesRef.current = {
      arena: createArenaDemoRuntime(),
      story: createStoryDemoRuntime(),
      text: createTextDemoRuntime(440),
      sound: createSoundDemoRuntime(),
    };
  }

  const interactionRef = useRef({
    mode: 'arena' as ShowcaseMode,
    pointerX: 0,
    pointerY: 0,
    smoothX: 0,
    smoothY: 0,
    hudBlend: 0,
    revealChars: 0,
    audioPulseAge: 10,
  });

  useEffect(() => {
    interactionRef.current.mode = mode;
    if (mode === 'story' && runtimesRef.current) {
      setStoryUi(runtimesRef.current.story.getState());
    }
    if (mode === 'text') {
      interactionRef.current.revealChars = 0;
    }
  }, [mode]);

  const playStereoBuffer = (left: Float32Array, right: Float32Array, sampleRate: number) => {
    try {
      const AudioCtor =
        window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      if (!audioCtxRef.current) {
        audioCtxRef.current = new AudioCtor();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        void ctx.resume();
      }
      const buf = ctx.createBuffer(2, left.length, sampleRate);
      buf.copyToChannel(new Float32Array(left), 0);
      buf.copyToChannel(new Float32Array(right), 1);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start();
    } catch {
      // Ignore autoplay restrictions in headless or muted environments
    }
  };

  const triggerSfxPreset = (presetId: SfxPresetId) => {
    const rt = runtimesRef.current;
    if (!rt) return;
    setSfxPreset(presetId);
    const buffer = rt.sound.synthesizePreset(presetId);
    interactionRef.current.audioPulseAge = 0;
    playStereoBuffer(buffer.left, buffer.right, buffer.sampleRate);
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const rts = runtimesRef.current;
    if (!canvas || !rts) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let lastTime = performance.now();
    let elapsed = 0;
    let lastStorySync = 0;

    const project = (
      px: number,
      py: number,
      pz: number,
      w: number,
      h: number,
      yaw: number,
      pitch: number,
      camDist: number,
      fov: number,
    ): Projected => {
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cp = Math.cos(pitch);
      const sp = Math.sin(pitch);

      const rx = px * cy - pz * sy;
      const rz = px * sy + pz * cy;
      const ry = py * cp - rz * sp;
      const depth = py * sp + rz * cp + camDist;

      const safeDepth = Math.max(1.5, depth);
      const scale = fov / safeDepth;
      return {
        x: w * 0.5 + rx * scale,
        y: h * 0.58 - ry * scale,
        depth: safeDepth,
        scale,
      };
    };

    const drawSolidBox = (
      min: readonly [number, number, number],
      max: readonly [number, number, number],
      yaw: number,
      pitch: number,
      camDist: number,
      fov: number,
      w: number,
      h: number,
      colors: { top: string; left: string; right: string; stroke?: string },
      alpha = 1,
    ) => {
      const [x0, y0, z0] = min;
      const [x1, y1, z1] = max;
      const verts: readonly [number, number, number][] = [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y0, z1],
        [x0, y0, z1],
        [x0, y1, z0],
        [x1, y1, z0],
        [x1, y1, z1],
        [x0, y1, z1],
      ];
      const pts = verts.map(([vx, vy, vz]) =>
        project(vx, vy, vz, w, h, yaw, pitch, camDist, fov),
      );
      const faces: { idx: [number, number, number, number]; color: string }[] = [
        { idx: [4, 5, 6, 7], color: colors.top },
        { idx: [0, 1, 5, 4], color: colors.left },
        { idx: [1, 2, 6, 5], color: colors.right },
        { idx: [2, 3, 7, 6], color: colors.left },
        { idx: [3, 0, 4, 7], color: colors.right },
      ];

      const visible = faces
        .map((f) => {
          const p0 = pts[f.idx[0]]!;
          const p1 = pts[f.idx[1]]!;
          const p2 = pts[f.idx[2]]!;
          const p3 = pts[f.idx[3]]!;
          const cross = (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
          const avgDepth = (p0.depth + p1.depth + p2.depth + p3.depth) * 0.25;
          return { p0, p1, p2, p3, cross, avgDepth, color: f.color };
        })
        .filter((f) => f.cross < 0)
        .sort((a, b) => b.avgDepth - a.avgDepth);

      ctx.save();
      ctx.globalAlpha = alpha;
      for (const f of visible) {
        ctx.beginPath();
        ctx.moveTo(f.p0.x, f.p0.y);
        ctx.lineTo(f.p1.x, f.p1.y);
        ctx.lineTo(f.p2.x, f.p2.y);
        ctx.lineTo(f.p3.x, f.p3.y);
        ctx.closePath();
        ctx.fillStyle = f.color;
        ctx.fill();
        if (colors.stroke) {
          ctx.strokeStyle = colors.stroke;
          ctx.lineWidth = 0.85;
          ctx.stroke();
        }
      }
      ctx.restore();
    };

    const drawArenaWorld = (w: number, h: number, t: number, showStoryOverlay: boolean) => {
      const s = interactionRef.current;
      const arena = rts.arena;

      const sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#f4f8fc');
      sky.addColorStop(0.55, '#fbfcfe');
      sky.addColorStop(1, '#f1f5f9');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      const yaw = (showStoryOverlay ? -0.34 : -0.46) + Math.sin(t * 0.14) * 0.1 + s.smoothX * 0.34;
      const pitch = (showStoryOverlay ? 0.44 : 0.5) + s.smoothY * 0.1;
      const camDist = 24.5;
      const fov = Math.min(w, h) * 1.55;

      // Ground slab & architectural grid
      drawSolidBox([-12, -0.35, -10], [12, 0, 10], yaw, pitch, camDist, fov, w, h, {
        top: '#ffffff',
        left: '#e2e8f0',
        right: '#cbd5e1',
        stroke: '#e2e8f0',
      });

      ctx.save();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
      ctx.lineWidth = 1;
      for (let gx = -10; gx <= 10; gx += 2) {
        const a = project(gx, 0.01, -9, w, h, yaw, pitch, camDist, fov);
        const b = project(gx, 0.01, 9, w, h, yaw, pitch, camDist, fov);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (let gz = -8; gz <= 8; gz += 2) {
        const a = project(-11, 0.01, gz, w, h, yaw, pitch, camDist, fov);
        const b = project(11, 0.01, gz, w, h, yaw, pitch, camDist, fov);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      ctx.restore();

      // Baked tactical cover spots from @periberri/level
      const coverStep = Math.max(1, Math.floor(arena.nav.coverSpots.length / 28));
      ctx.save();
      for (let i = 0; i < arena.nav.coverSpots.length; i += coverStep) {
        const spot = arena.nav.coverSpots[i]!;
        const p = project(spot.p[0], spot.p[1] + 0.03, spot.p[2], w, h, yaw, pitch, camDist, fov);
        ctx.fillStyle = 'rgba(14, 165, 233, 0.25)';
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // Baked A* paths from findPath()
      const agents = arena.getAgents();
      for (const agent of agents) {
        if (agent.path.length < 2) continue;
        ctx.save();
        ctx.strokeStyle = agent.color === '#0ea5e9' ? 'rgba(14, 165, 233, 0.5)' : 'rgba(249, 115, 22, 0.45)';
        ctx.lineWidth = 1.6;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        const startP = project(agent.x, 0.05, agent.z, w, h, yaw, pitch, camDist, fov);
        ctx.moveTo(startP.x, startP.y);
        for (const wp of agent.path) {
          const pp = project(wp[0], wp[1] + 0.05, wp[2], w, h, yaw, pitch, camDist, fov);
          ctx.lineTo(pp.x, pp.y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Level solids, doors and agents, sorted back to front
      const drawables: { depth: number; draw: () => void }[] = [];

      for (const solid of arena.level.solids) {
        // Skip thin ground road tread below y=0.05
        if (solid.max[1] <= 0.05) continue;
        const cx = (solid.min[0] + solid.max[0]) * 0.5;
        const cy = (solid.min[1] + solid.max[1]) * 0.5;
        const cz = (solid.min[2] + solid.max[2]) * 0.5;
        const p = project(cx, cy, cz, w, h, yaw, pitch, camDist, fov);
        const isGlass = solid.finish === 'glass';
        const isMetal = solid.finish === 'metal';
        drawables.push({
          depth: p.depth,
          draw: () => {
            if (isGlass) {
              drawSolidBox(
                solid.min,
                solid.max,
                yaw,
                pitch,
                camDist,
                fov,
                w,
                h,
                {
                  top: 'rgba(14, 165, 233, 0.35)',
                  left: 'rgba(14, 165, 233, 0.22)',
                  right: 'rgba(56, 189, 248, 0.28)',
                  stroke: 'rgba(14, 165, 233, 0.65)',
                },
                0.9,
              );
            } else {
              drawSolidBox(solid.min, solid.max, yaw, pitch, camDist, fov, w, h, {
                top: isMetal ? '#f1f5f9' : '#ffffff',
                left: isMetal ? '#cbd5e1' : '#f1f5f9',
                right: isMetal ? '#94a3b8' : '#e2e8f0',
                stroke: '#cbd5e1',
              });
            }
          },
        });
      }

      // Sliding door panels
      const door = arena.getDoor();
      const doorPanels: readonly [number, number][] = [
        [door.leftX - 0.62, door.leftX + 0.62],
        [door.rightX - 0.62, door.rightX + 0.62],
      ];
      for (const [dx0, dx1] of doorPanels) {
        const midX = (dx0 + dx1) * 0.5;
        const dp = project(midX, 1.1, door.z, w, h, yaw, pitch, camDist, fov);
        drawables.push({
          depth: dp.depth,
          draw: () => {
            drawSolidBox(
              [dx0, 0.02, door.z - 0.08],
              [dx1, 2.15, door.z + 0.08],
              yaw,
              pitch,
              camDist,
              fov,
              w,
              h,
              {
                top: 'rgba(14, 165, 233, 0.42)',
                left: 'rgba(14, 165, 233, 0.26)',
                right: 'rgba(2, 132, 199, 0.32)',
                stroke: 'rgba(14, 165, 233, 0.78)',
              },
              0.94,
            );
          },
        });
      }

      // Agents, with shadow strength from evaluateAnalyticContactAo()
      for (const agent of agents) {
        const ground = project(agent.x, agent.y + 0.02, agent.z, w, h, yaw, pitch, camDist, fov);
        const body = project(agent.x, agent.y + 0.72, agent.z, w, h, yaw, pitch, camDist, fov);
        const head = project(agent.x, agent.y + 1.48, agent.z, w, h, yaw, pitch, camDist, fov);
        const shadowDarkness = Math.max(0.14, Math.min(0.45, (1 - agent.contactAo) * 0.72 + 0.14));

        drawables.push({
          depth: ground.depth,
          draw: () => {
            ctx.save();
            ctx.fillStyle = `rgba(15, 23, 42, ${shadowDarkness.toFixed(3)})`;
            ctx.beginPath();
            ctx.ellipse(
              ground.x,
              ground.y,
              0.46 * ground.scale,
              0.22 * ground.scale,
              0,
              0,
              Math.PI * 2,
            );
            ctx.fill();

            const bw = 0.34 * body.scale;
            const bh = 0.78 * body.scale;
            ctx.fillStyle = agent.color;
            ctx.beginPath();
            ctx.roundRect(body.x - bw, body.y - bh * 0.5, bw * 2, bh, bw);
            ctx.fill();

            const hr = 0.24 * head.scale;
            ctx.fillStyle = '#ffffff';
            ctx.strokeStyle = agent.color;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(head.x, head.y, hr, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
            ctx.restore();
          },
        });
      }

      drawables.sort((a, b) => b.depth - a.depth);
      for (const item of drawables) {
        item.draw();
      }

      const stats = arena.getStats();
      ctx.save();
      ctx.fillStyle = '#64748b';
      ctx.font = '500 11px "Geist Mono", "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(
        `${stats.solidCount} solids · ${stats.navNodeCount} path nodes · ${stats.coverSpotCount} cover spots`,
        16,
        22,
      );
      ctx.restore();
    };

    const drawText = (w: number, h: number) => {
      const s = interactionRef.current;
      const rt = rts.text;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);

      const panelX = 28;
      const panelY = 24;
      const panelW = w - 56;
      const panelH = h - 48;

      ctx.fillStyle = '#fafafa';
      ctx.strokeStyle = '#eaeaea';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(panelX, panelY, panelW, panelH, 10);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#888888';
      ctx.font = '500 11px "Geist Mono", "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(
        `layoutText() · ${rt.layout.lineCount} lines · ${rt.layout.glyphs.length} glyphs`,
        panelX + 16,
        panelY + 22,
      );

      const visibleCount = Math.floor(s.revealChars);
      const glyphs = rt.getVisibleGlyphs(visibleCount);
      const originX = panelX + 22;
      const originY = panelY + 62;

      ctx.save();
      ctx.textBaseline = 'top';
      for (let i = 0; i < glyphs.length; i++) {
        const g = glyphs[i]!;
        const gx = originX + g.x;
        const gy = originY + g.y;
        if (gx > panelX + panelW - 16 || gy > panelY + panelH - 12) continue;

        if (g.kind === 'ruby') {
          ctx.fillStyle = '#0ea5e9';
          ctx.font = `500 ${Math.max(9, g.fontSize)}px Inter, -apple-system, sans-serif`;
        } else if (g.kind === 'emphasis-dot') {
          ctx.fillStyle = '#f97316';
          ctx.font = `600 ${Math.max(9, g.fontSize)}px Inter, -apple-system, sans-serif`;
        } else {
          ctx.fillStyle = '#111111';
          ctx.font = `500 ${g.fontSize}px Inter, -apple-system, sans-serif`;
        }
        ctx.fillText(g.char, gx, gy);
      }
      ctx.restore();
    };

    const drawSound = (w: number, h: number) => {
      const s = interactionRef.current;
      const rt = rts.sound;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);

      const panelX = 28;
      const panelW = w - 56;
      const waveY = 24;
      const waveH = h - 48;

      ctx.fillStyle = '#fafafa';
      ctx.strokeStyle = '#eaeaea';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(panelX, waveY, panelW, waveH, 10);
      ctx.fill();
      ctx.stroke();

      const buf = rt.getLastBuffer();
      ctx.fillStyle = '#888888';
      ctx.font = '500 11px "Geist Mono", "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(
        `synthesizeSfx() · ${rt.getCurrentPreset()} · ${(buf.left.length / buf.sampleRate).toFixed(2)} s`,
        panelX + 16,
        waveY + 22,
      );

      // Center zero-line
      const midY = waveY + waveH * 0.58;
      const plotX = panelX + 18;
      const plotW = panelW - 36;
      const amp = waveH * 0.3;

      ctx.strokeStyle = '#e5e7eb';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotX, midY);
      ctx.lineTo(plotX + plotW, midY);
      ctx.stroke();

      // Left channel waveform (sky cyan)
      const samples = buf.left;
      const step = Math.max(1, Math.floor(samples.length / Math.max(120, plotW)));
      ctx.strokeStyle = '#0ea5e9';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let px = 0; px < plotW; px++) {
        const startIdx = Math.min(samples.length - 1, Math.floor((px / plotW) * samples.length));
        let peak = 0;
        const endIdx = Math.min(samples.length, startIdx + step);
        for (let k = startIdx; k < endIdx; k++) {
          const v = samples[k]!;
          if (Math.abs(v) > Math.abs(peak)) peak = v;
        }
        const y = midY - peak * amp;
        if (px === 0) ctx.moveTo(plotX + px, y);
        else ctx.lineTo(plotX + px, y);
      }
      ctx.stroke();

      // Playhead sweep line when synthesized recently
      const bufDuration = buf.left.length / buf.sampleRate;
      if (s.audioPulseAge < bufDuration) {
        const progress = s.audioPulseAge / Math.max(0.05, bufDuration);
        const headX = plotX + progress * plotW;
        ctx.strokeStyle = '#f97316';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(headX, waveY + 32);
        ctx.lineTo(headX, waveY + waveH - 12);
        ctx.stroke();
      }
    };

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;
      elapsed += dt;

      const s = interactionRef.current;
      s.smoothX += (s.pointerX - s.smoothX) * 0.08;
      s.smoothY += (s.pointerY - s.smoothY) * 0.08;
      s.audioPulseAge += dt;

      if (s.mode === 'arena' || s.mode === 'story') {
        rts.arena.step(dt);
      }

      if (s.mode === 'story') {
        rts.story.step(dt);
        if (now - lastStorySync > 50) {
          lastStorySync = now;
          setStoryUi(rts.story.getState());
        }
      }

      if (s.mode === 'text') {
        const total = rts.text.layout.totalChars;
        s.revealChars += dt * 22;
        if (s.revealChars > total + 32) {
          s.revealChars = 0;
        }
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.round(rect.width * dpr));
      const targetH = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = rect.width;
      const h = rect.height;

      if (s.mode === 'text') {
        drawText(w, h);
      } else if (s.mode === 'sound') {
        drawSound(w, h);
      } else {
        drawArenaWorld(w, h, elapsed, s.mode === 'story');
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    return () => window.cancelAnimationFrame(rafId);
  }, []);

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    interactionRef.current.pointerX = Math.max(-1, Math.min(1, nx));
    interactionRef.current.pointerY = Math.max(-1, Math.min(1, ny));
  };

  const handlePointerLeave = () => {
    interactionRef.current.pointerX = 0;
    interactionRef.current.pointerY = 0;
  };

  const handleCanvasClick = () => {
    const rt = runtimesRef.current;
    if (!rt) return;

    if (mode === 'arena') {
      rt.arena.routeLeadToNextSpot();
    } else if (mode === 'story') {
      rt.story.advance();
      setStoryUi(rt.story.getState());
    } else if (mode === 'sound') {
      triggerSfxPreset(sfxPreset);
    }
  };

  const handleChoiceClick = (idx: number) => {
    const rt = runtimesRef.current;
    if (!rt) return;
    rt.story.selectChoice(idx);
    setStoryUi(rt.story.getState());
  };


  return (
    <div className="mx-auto mt-14 max-w-5xl rounded-xl border border-[#eaeaea] bg-[#fafafa] p-2 shadow-[0_12px_40px_rgba(0,0,0,0.06)]">
      {/* Frame top bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-2 pb-2 pt-1">
        <div className="inline-flex items-center rounded-lg border border-[#eaeaea] bg-white p-0.5">
          {MODE_TABS.map((tab) => {
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={`cursor-pointer whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors sm:px-3 ${
                  active
                    ? 'bg-[#111111] text-white'
                    : 'text-[#666666] hover:bg-[#f4f4f5] hover:text-[#111111]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <span className="text-xs text-[#888888]">{MODE_HINTS[mode]}</span>
      </div>

      <div className="relative overflow-hidden rounded-lg border border-[#eaeaea] bg-white">
        <canvas
          ref={canvasRef}
          onPointerMove={handlePointerMove}
          onPointerLeave={handlePointerLeave}
          onClick={handleCanvasClick}
          className="block h-[360px] w-full cursor-pointer sm:h-[430px]"
          aria-label="Interactive demo"
        />

        {mode === 'story' && storyUi && (
          <div className="pointer-events-none absolute inset-0 flex flex-col justify-end p-5">
            {storyUi.choices && storyUi.choices.length > 0 && (
              <div className="pointer-events-auto mx-auto mb-4 flex w-full max-w-lg flex-col gap-2">
                {storyUi.choices.map((opt) => (
                  <button
                    key={opt.index}
                    type="button"
                    onClick={() => handleChoiceClick(opt.index)}
                    className="cursor-pointer rounded-lg border border-[#d4d4d8] bg-white/95 px-4 py-2.5 text-left text-sm font-medium text-[#111111] shadow-sm transition-colors hover:border-[#0ea5e9] hover:bg-[#f8fafc]"
                  >
                    {opt.text}
                  </button>
                ))}
              </div>
            )}

            {/* Full window at the bottom, or a small one in the top right corner */}
            <div
              onClick={handleCanvasClick}
              className={`pointer-events-auto cursor-pointer rounded-xl border border-[#e2e8f0] bg-white/95 p-4 shadow-[0_8px_28px_rgba(15,23,42,0.08)] transition-all duration-300 ${
                storyUi.hudMode === 'comms'
                  ? 'absolute right-5 top-5 w-[320px] max-w-[calc(100%-2.5rem)]'
                  : 'w-full'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="inline-block h-3.5 w-1 rounded-full"
                    style={{
                      backgroundColor: storyUi.hudMode === 'comms' ? '#f97316' : '#0ea5e9',
                    }}
                  />
                  <span className="text-xs font-semibold text-[#111111]">{storyUi.speaker}</span>
                </div>
                <span className="text-[11px] text-[#888888]">
                  {storyUi.ended
                    ? 'Click to replay'
                    : storyUi.choices
                      ? 'Select a choice'
                      : 'Click to advance'}
                </span>
              </div>
              <p className="mt-1.5 text-[13.5px] leading-relaxed text-[#333333]">
                {storyUi.visibleText || (storyUi.ended ? 'The end.' : '')}
              </p>
            </div>
          </div>
        )}

        {mode === 'sound' && (
          <div className="absolute bottom-7 right-9 flex items-center gap-1.5">
            {DEMO_SFX_PRESETS.map((preset) => {
              const active = sfxPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => triggerSfxPreset(preset.id)}
                  className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? 'border-[#111111] bg-[#111111] text-white'
                      : 'border-[#eaeaea] bg-white text-[#555555] hover:border-[#d4d4d8] hover:text-[#111111]'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <p className="px-2 pb-1 pt-2 text-xs text-[#888888]">
        These demos run engine code in your browser. The pictures are simple canvas drawings, not the
        engine’s 3D renderer.
      </p>
    </div>
  );
}
