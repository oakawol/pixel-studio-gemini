"use client";

import { useEffect, useState } from "react";

export type StudioTheme = "light" | "black";
export const THEME_KEY = "pixel-studio-theme";

export function applyTheme(theme: StudioTheme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* private mode */ }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "black" ? "#000000" : "#ffffff");
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<StudioTheme>("light");
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- sync with pre-paint script
    setTheme(document.documentElement.dataset.theme === "black" ? "black" : "light");
  }, []);
  const next: StudioTheme = theme === "black" ? "light" : "black";
  return (
    <button
      type="button"
      className="theme-toggle secondary"
      aria-label={next === "black" ? "Switch to black mode" : "Switch to white mode"}
      aria-pressed={theme === "black"}
      title={next === "black" ? "Black mode" : "White mode"}
      onClick={() => { applyTheme(next); setTheme(next); }}
    >
      <span aria-hidden="true">{theme === "black" ? "☀" : "●"}</span>
      {theme === "black" ? "White" : "Black"}
    </button>
  );
}
