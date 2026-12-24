interface PeriBerriMarkProps {
  readonly className?: string;
}

/**
 * Emblem of PeriBerri: a geometric bird with a monochrome body and head
 * and an orange bill (#f97316).
 */
export function PeriBerriMark({ className = 'size-6' }: PeriBerriMarkProps) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* Folded wing & lower body */}
      <path d="M3 22.5L11.5 11.5L20 19L11.2 26H5L3 22.5Z" fill="#111111" />
      {/* Secondary wing keel */}
      <path d="M11.2 26L18.5 19.5L21.5 22L17.2 26H11.2Z" fill="#64748b" />
      {/* Neck & head */}
      <path
        d="M11.5 11.5L14 6H18.5L20.2 9.5L17.6 17.2L11.5 11.5Z"
        fill="#ffffff"
        stroke="#111111"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      {/* Bill & pouch */}
      <path d="M19.4 8.2L29.5 10.8L29 12.2L19.2 10.6L19.4 8.2Z" fill="#f97316" />
      <path
        d="M19.2 10.4L29 12L26 16.2C23.8 18 20.8 17.6 18.8 15.8L19.2 10.4Z"
        fill="#ea580c"
      />
      {/* Eye */}
      <circle cx="16.6" cy="8.5" r="1" fill="#111111" />
    </svg>
  );
}
