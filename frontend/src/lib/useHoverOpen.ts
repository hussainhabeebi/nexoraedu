import { useCallback, useEffect, useRef, useState } from 'react';

const isTyping = (el: Element | null) => !!el?.matches('input, select, textarea, [contenteditable="true"]');

/**
 * Opens a fly-out panel while the pointer (or keyboard focus) is on it and closes it shortly after it leaves.
 * It stays open while someone is typing in it, so a half-filled form isn't hidden by a stray mouse move.
 * Attach `ref` and `handlers` to the element that contains both the collapsed rail and the panel.
 */
export function useHoverOpen<T extends HTMLElement>() {
  const [open, setOpen] = useState(false);
  const ref = useRef<T>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const later = useCallback((fn: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Clicking or tapping elsewhere always closes it (covers touch screens, which have no "leave").
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => {
      if (ref.current?.contains(e.target as Node)) return;
      clearTimeout(timer.current);
      setOpen(false);
    };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [open]);

  const handlers = {
    onMouseEnter: () => later(() => setOpen(true), 100),
    onMouseLeave: () => later(() => {
      const el = document.activeElement;
      if (!(ref.current?.contains(el) && isTyping(el))) setOpen(false);
    }, 200),
    onFocus: (e: React.FocusEvent) => { if (e.target.matches(':focus-visible')) later(() => setOpen(true), 0); },
    onBlur: (e: React.FocusEvent) => {
      if (!ref.current?.contains(e.relatedTarget as Node | null) && !ref.current?.matches(':hover')) later(() => setOpen(false), 0);
    },
    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Escape') { clearTimeout(timer.current); setOpen(false); } },
  };
  return { open, ref, handlers };
}
