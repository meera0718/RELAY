export type RelayLogoSize = "sm" | "md" | "lg";

export interface RelayLogoProps {
  size?: RelayLogoSize;
  showWordmark?: boolean;
  showTagline?: boolean;
  compact?: boolean;
  className?: string;
}

const SIZE_MAP: Record<
  RelayLogoSize,
  { markPx: number; boxClass: string; titleClass: string; taglineClass: string }
> = {
  sm: {
    markPx: 26,
    boxClass: "h-7 w-7 rounded-lg",
    titleClass: "text-sm font-semibold tracking-tight",
    taglineClass: "text-[11px]",
  },
  md: {
    markPx: 32,
    boxClass: "h-8 w-8 rounded-lg",
    titleClass: "text-base font-semibold tracking-tight",
    taglineClass: "text-[11px]",
  },
  lg: {
    markPx: 40,
    boxClass: "h-10 w-10 rounded-xl",
    titleClass: "text-lg font-semibold tracking-tight",
    taglineClass: "text-xs",
  },
};

export function RelayLogo({
  size = "md",
  showWordmark = true,
  showTagline = false,
  compact = false,
  className = "",
}: RelayLogoProps) {
  const effectiveSize: RelayLogoSize = compact && size === "lg" ? "md" : size;
  const spec = SIZE_MAP[effectiveSize];
  const wordmarkVisible = showWordmark && !compact;

  return (
    <div
      className={`inline-flex items-center gap-2.5 select-none ${className}`.trim()}
      role={wordmarkVisible ? undefined : "img"}
      aria-label={wordmarkVisible ? undefined : "RELAY"}
    >
      <span
        className={`inline-flex shrink-0 items-center justify-center border border-border bg-surface shadow-card ${spec.boxClass}`}
      >
        <svg
          width={spec.markPx - 8}
          height={spec.markPx - 8}
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <path
            d="M5.5 8.5C5.5 6.84315 6.84315 5.5 8.5 5.5H14.5C16.7091 5.5 18.5 7.29086 18.5 9.5C18.5 11.7091 16.7091 13.5 14.5 13.5H9.5"
            stroke="var(--accent)"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M18.5 15.5C18.5 17.1569 17.1569 18.5 15.5 18.5H9.5C7.29086 18.5 5.5 16.7091 5.5 14.5C5.5 12.2909 7.29086 10.5 9.5 10.5H14.5"
            stroke="var(--accent-secondary)"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="5.5" cy="8.5" r="2" fill="var(--accent)" />
          <circle cx="18.5" cy="15.5" r="2" fill="var(--accent-secondary)" />
        </svg>
      </span>

      {wordmarkVisible ? (
        <span className="flex min-w-0 flex-col leading-none">
          <span className={`text-foreground ${spec.titleClass}`}>
            RELAY<span className="text-accent-secondary">.</span>
          </span>
          {showTagline ? (
            <span className={`mt-1 truncate text-muted ${spec.taglineClass}`}>
              Your workflow. Never lost.
            </span>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
