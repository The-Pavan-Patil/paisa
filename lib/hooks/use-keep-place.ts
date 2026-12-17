"use client";

import { useEffect, useRef } from "react";

/**
 * Keeps the keyboard's place when a row leaves a list after something was done to it. Call `keepPlace` with the
 * row's position first. Once new `rows` have arrived and the focus is gone with the row, it moves to the
 * `data-place` control of the row that is there now, or else to the list itself.
 */
export function useKeepPlace<T extends HTMLElement>(rows: unknown) {
  const listRef = useRef<T>(null);
  const place = useRef<number | null>(null);

  useEffect(() => {
    const index = place.current;
    place.current = null;
    // Anywhere else is where the owner went in the meantime.
    if (index === null || document.activeElement !== document.body) return;
    const controls = listRef.current?.querySelectorAll<HTMLElement>("[data-place]") ?? [];
    (controls[Math.min(index, controls.length - 1)] ?? listRef.current)?.focus();
  }, [rows]);

  const keepPlace = (index: number) => {
    place.current = index;
  };
  return { listRef, keepPlace };
}
