import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { Providers } from "@/components/providers";
import { ThemeToggle } from "@/components/theme-toggle";

export const metadata: Metadata = {
  title: "DevChronos AI",
  description:
    "Local-first agentic developer intelligence: capture failures, diagnose with evidence, execute approved fixes, remember verified solutions.",
};

const themeInit = `
try {
  var t = localStorage.getItem("devchronos-theme");
  var mode = t ? JSON.parse(t).state.theme : "dark";
  if (mode === "light") document.documentElement.classList.remove("dark");
  else document.documentElement.classList.add("dark");
} catch (e) { document.documentElement.classList.add("dark"); }
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
      </head>
      <body className="min-h-screen">
        <Providers>
          <header className="border-b" style={{ borderColor: "var(--border)" }}>
            <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
              <div className="flex items-center gap-6">
                <Link href="/" className="font-semibold tracking-tight">
                  DevChronos<span style={{ color: "var(--accent)" }}> AI</span>
                </Link>
                <nav className="flex gap-4 text-sm muted">
                  <Link href="/workspaces">Workspaces</Link>
                </nav>
              </div>
              <ThemeToggle />
            </div>
          </header>
          <main className="mx-auto w-full max-w-6xl px-4 py-8">{children}</main>
        </Providers>
      </body>
    </html>
  );
}
