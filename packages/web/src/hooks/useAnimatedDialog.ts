import { useEffect, useRef, type RefObject } from "react";

export function useAnimatedDialog(open: boolean): RefObject<HTMLDialogElement | null> {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;

    let frameId: number | null = null;
    let closeTimer: number | null = null;

    if (open) {
      delete dlg.dataset.closing;
      if (!dlg.open) dlg.showModal();
      frameId = requestAnimationFrame(() => {
        frameId = null;
        dlg.classList.add("showing");
      });
    } else if (dlg.open) {
      dlg.dataset.closing = "true";
      dlg.classList.remove("showing");
      closeTimer = window.setTimeout(() => {
        closeTimer = null;
        delete dlg.dataset.closing;
        if (dlg.open) dlg.close();
      }, 180);
    }

    return () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      if (closeTimer !== null) window.clearTimeout(closeTimer);
    };
  }, [open]);

  return ref;
}
