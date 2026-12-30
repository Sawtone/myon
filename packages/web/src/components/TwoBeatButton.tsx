import { useEffect, useRef, useState } from "react";

interface Props {
  label: string;
  armedLabel: string;
  className?: string;
  onConfirm: () => void | Promise<void>;
}

/**
 * Apple-style inline two-beat destructive confirmation.
 * First click smoothly arms the button; second click executes; auto-reverts after 3.2s.
 */
export function TwoBeatButton({ label, armedLabel, className = "btn sm danger-soft", onConfirm }: Props) {
  const [armed, setArmed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (armed) {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      setArmed(false);
      void onConfirm();
      return;
    }
    setArmed(true);
    timerRef.current = window.setTimeout(() => setArmed(false), 3200);
  };

  return (
    <button
      type="button"
      className={`${className} ${armed ? "confirm-armed" : ""}`.trim()}
      onClick={handleClick}
    >
      {armed ? armedLabel : label}
    </button>
  );
}
