"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { adjacentWrittenQtDate } from "@/lib/written-qt-dates";

const AXIS_LOCK_PX = 10;
const SWIPE_COMMIT_PX = 56;
const RESIST_FACTOR = 0.22;
const RESIST_MAX_PX = 28;

type Axis = "none" | "h" | "v";

type DragState = {
  pointerId: number;
  startX: number;
  startY: number;
  axis: Axis;
  lastX: number;
  lastT: number;
  velocityX: number;
};

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const el = target.closest(
    "input, textarea, select, [contenteditable='true'], [contenteditable=''], [role='textbox']",
  );
  return Boolean(el);
}

/**
 * Horizontal swipe between written 큐티 dates on the history sheet.
 * Locks axis after a short move so vertical drawer scroll still works.
 * At first/last written entry, applies a tiny rubber-band and does not wrap.
 */
export function useWrittenQtSwipe({
  dates,
  selected,
  onSelect,
  enabled = true,
}: {
  dates: readonly string[];
  selected: string;
  onSelect: (date: string) => void;
  enabled?: boolean;
}) {
  const [offsetX, setOffsetX] = useState(0);
  const [draggingH, setDraggingH] = useState(false);

  const datesRef = useRef(dates);
  const selectedRef = useRef(selected);
  const onSelectRef = useRef(onSelect);
  const enabledRef = useRef(enabled);
  const offsetRef = useRef(0);
  const dragRef = useRef<DragState | null>(null);
  const trackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    datesRef.current = dates;
    selectedRef.current = selected;
    onSelectRef.current = onSelect;
    enabledRef.current = enabled;
  }, [dates, selected, onSelect, enabled]);

  const setOffsetLive = useCallback((next: number) => {
    offsetRef.current = next;
    setOffsetX(next);
  }, []);

  const resetOffset = useCallback(() => {
    offsetRef.current = 0;
    setOffsetX(0);
    setDraggingH(false);
  }, []);

  // Calendar / month picker can change `selected` while a stale translate remains.
  // Defer clear — sync setState in an effect body trips react-hooks/set-state-in-effect.
  const prevSelectedRef = useRef(selected);
  useEffect(() => {
    if (prevSelectedRef.current === selected) return;
    prevSelectedRef.current = selected;
    queueMicrotask(() => {
      offsetRef.current = 0;
      setOffsetX(0);
      setDraggingH(false);
    });
  }, [selected]);

  const resist = useCallback((dx: number, hasNeighbor: boolean) => {
    if (hasNeighbor) {
      // Soft follow while deciding; cap so it never feels like a carousel.
      const capped = Math.max(-72, Math.min(72, dx));
      return capped * 0.55;
    }
    const signed = Math.sign(dx) * Math.min(RESIST_MAX_PX, Math.abs(dx) * RESIST_FACTOR);
    return signed;
  }, []);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabledRef.current) return;
    if (e.button !== 0) return;
    if (isEditableTarget(e.target)) return;
    // Leave grabber / vertical sheet resize alone.
    if (
      e.target instanceof Element &&
      e.target.closest(".premium-history-sheet-drag")
    ) {
      return;
    }
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      axis: "none",
      lastX: e.clientX,
      lastT: e.timeStamp,
      velocityX: 0,
    };
  }, []);

  const onPointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;

      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      const dt = Math.max(1, e.timeStamp - drag.lastT);
      drag.velocityX = (e.clientX - drag.lastX) / dt;
      drag.lastX = e.clientX;
      drag.lastT = e.timeStamp;

      if (drag.axis === "none") {
        if (Math.abs(dx) < AXIS_LOCK_PX && Math.abs(dy) < AXIS_LOCK_PX) return;
        if (Math.abs(dy) >= Math.abs(dx)) {
          // Vertical wins — abandon horizontal gesture; let scroll run.
          drag.axis = "v";
          return;
        }
        drag.axis = "h";
        setDraggingH(true);
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* capture is best-effort */
        }
      }

      if (drag.axis !== "h") return;

      e.preventDefault();
      const direction: -1 | 1 = dx < 0 ? 1 : -1;
      const neighbor = adjacentWrittenQtDate(
        datesRef.current,
        selectedRef.current,
        direction,
      );
      setOffsetLive(resist(dx, Boolean(neighbor)));
    },
    [resist, setOffsetLive],
  );

  const endPointer = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;

      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* already released */
      }

      if (drag.axis !== "h") {
        resetOffset();
        return;
      }

      const dx = e.clientX - drag.startX;
      const direction: -1 | 1 = dx < 0 ? 1 : -1;
      const neighbor = adjacentWrittenQtDate(
        datesRef.current,
        selectedRef.current,
        direction,
      );
      const flicked =
        Math.abs(drag.velocityX) > 0.55 &&
        Math.sign(drag.velocityX) === Math.sign(dx);
      const farEnough = Math.abs(dx) >= SWIPE_COMMIT_PX || flicked;

      if (neighbor && farEnough) {
        onSelectRef.current(neighbor);
        // selected effect clears offset; keep draggingH false via reset.
        resetOffset();
        return;
      }

      // Snap back (including end resistance).
      setDraggingH(false);
      setOffsetLive(0);
    },
    [resetOffset, setOffsetLive],
  );

  return {
    trackRef,
    offsetX,
    draggingH,
    swipeHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endPointer,
      onPointerCancel: endPointer,
    },
  };
}
