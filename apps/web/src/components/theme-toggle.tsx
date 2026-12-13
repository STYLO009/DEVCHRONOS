"use client";

import { useTheme } from "@/lib/theme-store";

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Toggle color theme"
      className="glass px-3 py-1.5 text-sm transition-opacity hover:opacity-80"
    >
      {theme === "dark" ? "Light" : "Dark"}
    </button>
  );
}
