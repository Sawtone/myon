import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";

interface Props {
  text: string;
  label?: string;
  className?: string;
}

export function CopyButton({ text, label, className = "btn sm ghost" }: Props) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const displayLabel = label ?? t("common.copy");

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const onClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button type="button" className={`${className} ${copied ? "copied" : ""}`.trim()} onClick={onClick}>
      {copied ? t("common.copiedCheck") : displayLabel}
    </button>
  );
}
