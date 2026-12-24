export function Graphics2D3DIllustration() {
  return (
    <svg viewBox="0 0 280 120" fill="none" className="h-full w-full" aria-hidden="true">
      {/* Perspective floor plane */}
      <path
        d="M36 92L98 66H244L182 92H36Z"
        fill="#ffffff"
        stroke="#cbd5e1"
        strokeWidth="1.25"
      />
      <line x1="68" y1="79" x2="212" y2="79" stroke="#e2e8f0" strokeWidth="1" />
      <line x1="120" y1="66" x2="88" y2="92" stroke="#e2e8f0" strokeWidth="1" />
      <line x1="172" y1="66" x2="140" y2="92" stroke="#e2e8f0" strokeWidth="1" />
      {/* Wireframe 3D cube */}
      <path
        d="M158 34L194 46V78L158 90L122 78V46L158 34Z"
        fill="#ffffff"
        stroke="#111111"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M122 46L158 58L194 46" stroke="#111111" strokeWidth="1.25" />
      <line x1="158" y1="58" x2="158" y2="90" stroke="#111111" strokeWidth="1.25" />
      {/* 2D sprite layer overlay card */}
      <rect
        x="62"
        y="24"
        width="54"
        height="48"
        rx="6"
        fill="#ffffff"
        stroke="#0ea5e9"
        strokeWidth="1.5"
      />
      <circle cx="89" cy="42" r="8" fill="#0ea5e9" fillOpacity="0.18" stroke="#0ea5e9" strokeWidth="1.25" />
      <path d="M74 62C78 55 100 55 104 62" stroke="#111111" strokeWidth="1.4" strokeLinecap="round" />
      {/* Accent light node */}
      <circle cx="218" cy="34" r="5" fill="#f97316" />
      <circle cx="218" cy="34" r="11" stroke="#f97316" strokeWidth="1" strokeDasharray="2 3" />
    </svg>
  );
}

export function DialogueScriptIllustration() {
  return (
    <svg viewBox="0 0 280 120" fill="none" className="h-full w-full" aria-hidden="true">
      {/* Main screenplay sheet */}
      <rect x="40" y="18" width="132" height="84" rx="7" fill="#ffffff" stroke="#d4d4d8" strokeWidth="1.25" />
      {/* Speaker cue */}
      <rect x="54" y="31" width="38" height="6" rx="3" fill="#111111" />
      <rect x="97" y="31" width="22" height="6" rx="3" fill="#f97316" fillOpacity="0.3" />
      {/* Dialogue lines */}
      <rect x="54" y="46" width="102" height="5" rx="2.5" fill="#94a3b8" />
      <rect x="54" y="57" width="84" height="5" rx="2.5" fill="#cbd5e1" />
      {/* Branch choices */}
      <path d="M58 74L63 77L58 80" stroke="#0ea5e9" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="69" y="75" width="62" height="4.5" rx="2.25" fill="#0ea5e9" />
      <path d="M58 87L63 90L58 93" stroke="#94a3b8" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="69" y="88" width="48" height="4.5" rx="2.25" fill="#cbd5e1" />

      {/* Localization CSV table card */}
      <rect x="158" y="36" width="84" height="62" rx="6" fill="#ffffff" stroke="#111111" strokeWidth="1.4" />
      <line x1="158" y1="53" x2="242" y2="53" stroke="#e2e8f0" strokeWidth="1" />
      <line x1="158" y1="70" x2="242" y2="70" stroke="#e2e8f0" strokeWidth="1" />
      <line x1="158" y1="84" x2="242" y2="84" stroke="#e2e8f0" strokeWidth="1" />
      <line x1="196" y1="36" x2="196" y2="98" stroke="#e2e8f0" strokeWidth="1" />
      <rect x="166" y="42" width="20" height="4" rx="2" fill="#111111" />
      <rect x="204" y="42" width="26" height="4" rx="2" fill="#0ea5e9" />
      <rect x="166" y="60" width="22" height="4" rx="2" fill="#94a3b8" />
      <rect x="204" y="60" width="28" height="4" rx="2" fill="#94a3b8" />
      <rect x="166" y="75" width="18" height="4" rx="2" fill="#cbd5e1" />
      <rect x="204" y="75" width="22" height="4" rx="2" fill="#cbd5e1" />
    </svg>
  );
}

export function DeclarativeUiIllustration() {
  return (
    <svg viewBox="0 0 280 120" fill="none" className="h-full w-full" aria-hidden="true">
      {/* HUD viewport frame */}
      <rect x="34" y="18" width="212" height="84" rx="8" fill="#ffffff" stroke="#d4d4d8" strokeWidth="1.25" />
      {/* Top-left health/status bar */}
      <rect x="46" y="30" width="66" height="10" rx="5" fill="#f1f5f9" stroke="#cbd5e1" strokeWidth="1" />
      <rect x="48" y="32" width="44" height="6" rx="3" fill="#0ea5e9" />
      {/* Top-right minimap box */}
      <rect x="204" y="28" width="30" height="22" rx="4" fill="#fafafa" stroke="#cbd5e1" strokeWidth="1" />
      <circle cx="219" cy="39" r="3" fill="#f97316" />
      {/* Bottom 9-slice dialogue box with corner handles */}
      <rect x="52" y="62" width="176" height="30" rx="5" fill="#fafafa" stroke="#111111" strokeWidth="1.5" />
      <rect x="62" y="71" width="42" height="4.5" rx="2.25" fill="#111111" />
      <rect x="62" y="80" width="118" height="4" rx="2" fill="#94a3b8" />
      {/* 9-slice guide hairlines */}
      <line x1="60" y1="62" x2="60" y2="92" stroke="#0ea5e9" strokeWidth="0.9" strokeDasharray="2 2" />
      <line x1="220" y1="62" x2="220" y2="92" stroke="#0ea5e9" strokeWidth="0.9" strokeDasharray="2 2" />
      {/* Focus corner markers */}
      <circle cx="52" cy="62" r="2.5" fill="#0ea5e9" />
      <circle cx="228" cy="62" r="2.5" fill="#0ea5e9" />
      <circle cx="52" cy="92" r="2.5" fill="#0ea5e9" />
      <circle cx="228" cy="92" r="2.5" fill="#0ea5e9" />
    </svg>
  );
}

export function LevelIllustration() {
  return (
    <svg viewBox="0 0 280 120" fill="none" className="h-full w-full" aria-hidden="true">
      {/* Room floorplan blockout */}
      <rect x="44" y="20" width="192" height="80" rx="6" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.25" />
      {/* Interior walls / cover blocks */}
      <rect x="86" y="40" width="36" height="18" rx="2" fill="#f1f5f9" stroke="#111111" strokeWidth="1.35" />
      <rect x="158" y="60" width="42" height="16" rx="2" fill="#f1f5f9" stroke="#111111" strokeWidth="1.35" />
      <line x1="140" y1="20" x2="140" y2="48" stroke="#111111" strokeWidth="1.5" />
      {/* Baked navigation path */}
      <path
        d="M62 82C76 82 74 72 96 72C122 72 132 62 144 50C156 38 188 34 214 38"
        stroke="#0ea5e9"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray="4 4"
      />
      {/* Agent start & waypoint nodes */}
      <circle cx="62" cy="82" r="5" fill="#111111" />
      <circle cx="144" cy="50" r="3.5" fill="#ffffff" stroke="#0ea5e9" strokeWidth="1.5" />
      <circle cx="214" cy="38" r="5.5" fill="#f97316" />
      {/* Cover spot markers */}
      <circle cx="126" cy="49" r="2.5" fill="#94a3b8" />
      <circle cx="154" cy="68" r="2.5" fill="#94a3b8" />
    </svg>
  );
}

export function AudioIllustration() {
  return (
    <svg viewBox="0 0 280 120" fill="none" className="h-full w-full" aria-hidden="true">
      {/* Mixer track lanes */}
      <rect x="34" y="22" width="124" height="76" rx="7" fill="#ffffff" stroke="#d4d4d8" strokeWidth="1.25" />
      {/* Waveform bars */}
      {[12, 22, 32, 18, 38, 28, 16, 30, 24, 14, 20, 12].map((barH, idx) => (
        <rect
          key={idx}
          x={46 + idx * 8.5}
          y={60 - barH * 0.5}
          width="4"
          height={barH}
          rx="2"
          fill={idx >= 4 && idx <= 7 ? '#0ea5e9' : '#111111'}
          fillOpacity={idx >= 4 && idx <= 7 ? 0.9 : 0.24}
        />
      ))}
      {/* Character rig + lip-sync envelope */}
      <rect x="174" y="22" width="72" height="76" rx="7" fill="#ffffff" stroke="#111111" strokeWidth="1.4" />
      <circle cx="210" cy="48" r="13" fill="#fafafa" stroke="#111111" strokeWidth="1.4" />
      {/* Rig bones */}
      <line x1="210" y1="61" x2="210" y2="80" stroke="#94a3b8" strokeWidth="1.5" />
      <line x1="194" y1="70" x2="226" y2="70" stroke="#94a3b8" strokeWidth="1.5" />
      <circle cx="210" cy="61" r="2.5" fill="#0ea5e9" />
      <circle cx="194" cy="70" r="2.5" fill="#0ea5e9" />
      <circle cx="226" cy="70" r="2.5" fill="#0ea5e9" />
      {/* Lip-sync mouth indicator */}
      <ellipse cx="210" cy="52" rx="4.5" ry="2.2" fill="#f97316" />
    </svg>
  );
}

export function BuildsIllustration() {
  return (
    <svg viewBox="0 0 280 120" fill="none" className="h-full w-full" aria-hidden="true">
      {/* Game project */}
      <rect x="40" y="34" width="66" height="52" rx="7" fill="#ffffff" stroke="#111111" strokeWidth="1.5" />
      <path d="M56 54H90" stroke="#0ea5e9" strokeWidth="2" strokeLinecap="round" />
      <path d="M56 64H80" stroke="#94a3b8" strokeWidth="2" strokeLinecap="round" />
      <circle cx="91" cy="46" r="3" fill="#f97316" />

      {/* Fan-out lines to targets */}
      <path d="M106 60H138L160 37H176" stroke="#cbd5e1" strokeWidth="1.35" />
      <path d="M106 60H138L160 83H176" stroke="#0ea5e9" strokeWidth="1.5" />

      {/* Desktop target */}
      <rect x="176" y="20" width="64" height="30" rx="4" fill="#ffffff" stroke="#111111" strokeWidth="1.35" />
      <line x1="197" y1="54" x2="219" y2="54" stroke="#111111" strokeWidth="1.35" strokeLinecap="round" />
      {/* Web browser target */}
      <rect x="176" y="68" width="64" height="32" rx="4" fill="#ffffff" stroke="#0ea5e9" strokeWidth="1.4" />
      <line x1="176" y1="78" x2="240" y2="78" stroke="#0ea5e9" strokeWidth="1" />
      <circle cx="184" cy="73" r="1.5" fill="#0ea5e9" />
      <circle cx="190" cy="73" r="1.5" fill="#cbd5e1" />
    </svg>
  );
}
