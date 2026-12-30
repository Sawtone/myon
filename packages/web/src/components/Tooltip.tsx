import { cloneElement, useId, useLayoutEffect, useRef, useState, type JSX } from "react";
import { createPortal } from "react-dom";
import "../styles/tooltip.css";

export interface TooltipProps {
  label: string;
  shortcut?: string;
  side?: "top" | "bottom" | "right" | "left";
  delay?: number;
  disabled?: boolean;
  children: React.ReactElement;
}

const opposite = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;

function placeTooltip(tip: HTMLElement, trigger: HTMLElement, side: keyof typeof opposite) {
  const rect = trigger.getBoundingClientRect();
  const { width, height } = tip.getBoundingClientRect();
  const gap = 8;
  const margin = 8;
  const room = {
    top: rect.top,
    bottom: window.innerHeight - rect.bottom,
    left: rect.left,
    right: window.innerWidth - rect.right,
  };
  const size = side === "top" || side === "bottom" ? height : width;
  const other = opposite[side];
  if (room[side] < size + gap + margin && room[other] > room[side]) side = other;

  let left = rect.left + (rect.width - width) / 2;
  let top = rect.top + (rect.height - height) / 2;
  if (side === "top") top = rect.top - height - gap;
  if (side === "bottom") top = rect.bottom + gap;
  if (side === "left") left = rect.left - width - gap;
  if (side === "right") left = rect.right + gap;

  tip.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin))}px`;
  tip.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
}

export function Tooltip({ label, shortcut, side = "top", delay = 240, disabled, children }: TooltipProps): JSX.Element {
  const id = useId();
  const tipRef = useRef<HTMLDivElement>(null);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const visible = open && !disabled;

  function hide() {
    setTrigger(null);
    setOpen(false);
  }

  useLayoutEffect(() => {
    if (!trigger) return;
    if (disabled) {
      hide();
      return;
    }
    const timer = window.setTimeout(() => setOpen(true), delay);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [trigger, disabled, delay]);

  useLayoutEffect(() => {
    if (trigger && tipRef.current) placeTooltip(tipRef.current, trigger, side);
  }, [trigger, visible, side, label, shortcut]);

  const child = children as React.ReactElement<React.HTMLAttributes<HTMLElement>>;
  const props = child.props;
  const describedBy = props["aria-describedby"];
  return (
    <>
      {cloneElement(child, {
        "aria-describedby": visible ? [describedBy, id].filter(Boolean).join(" ") : describedBy,
        onMouseEnter(event) {
          props.onMouseEnter?.(event);
          if (!disabled) setTrigger(event.currentTarget);
        },
        onMouseLeave(event) {
          props.onMouseLeave?.(event);
          hide();
        },
        onFocus(event) {
          props.onFocus?.(event);
          if (!disabled && event.currentTarget.matches(":focus-visible")) setTrigger(event.currentTarget);
        },
        onBlur(event) {
          props.onBlur?.(event);
          hide();
        },
        onPointerDown(event) {
          hide();
          props.onPointerDown?.(event);
        },
        onClick(event) {
          hide();
          props.onClick?.(event);
        },
      })}
      {visible && createPortal(
        <div ref={tipRef} id={id} className="myon-tooltip" role="tooltip">
          <span>{label}</span>
          {shortcut && <kbd>{shortcut}</kbd>}
        </div>,
        document.body,
      )}
    </>
  );
}
