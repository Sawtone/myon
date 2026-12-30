import { useEffect, useLayoutEffect, useRef, useState } from "react";

export interface SegOption<T extends string> {
  value: T;
  label: string;
}

interface Props<T extends string> {
  options: SegOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className = "",
}: Props<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [thumb, setThumb] = useState({ left: 0, width: 0, ready: false });

  const measure = () => {
    const active = btnRefs.current.get(value);
    if (!active) return;
    setThumb({ left: active.offsetLeft, width: active.offsetWidth, ready: true });
  };

  useLayoutEffect(measure, [value, options.length]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);

  return (
    <div ref={containerRef} className={`seg ${className}`.trim()} role="group" aria-label={ariaLabel}>
      <div
        className="seg-thumb"
        aria-hidden="true"
        style={{
          width: thumb.width,
          transform: `translateX(${thumb.left}px)`,
          opacity: thumb.ready ? 1 : 0,
        }}
      />
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          ref={(node) => {
            if (node) btnRefs.current.set(opt.value, node);
            else btnRefs.current.delete(opt.value);
          }}
          className={opt.value === value ? "active" : ""}
          onClick={() => onChange(opt.value)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
