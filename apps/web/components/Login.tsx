"use client";
import type { ReactNode } from "react";
import Link from "next/link";
import { applyTheme, loadTheme, saveTheme } from "@/lib/theme";

/** Shay's sign in shell. The form inside is wired to Privy or preview mode. */
export default function Login({ children }: { children: ReactNode }) {
  function toggleTheme() {
    applyTheme(loadTheme());
    const dark =
      document.documentElement.dataset.theme === "dark" ||
      (!document.documentElement.dataset.theme &&
        matchMedia("(prefers-color-scheme: dark)").matches);
    saveTheme(dark ? "light" : "dark");
  }
  return (
    <div id="login" className="on" role="dialog" aria-modal="true" aria-label="Sign in to Linkd">
      <div className="side2">
        <div className="pane">
          <h2>
            Payments, <span>one link away.</span>
          </h2>
          <p>Sign in to create links and follow them as they settle.</p>
        </div>
        <div className="top">
          <Link id="back" href="/" aria-label="Close sign in">
            <svg width="16" height="16" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M3 3l10 10M13 3L3 13" />
            </svg>
          </Link>
          <button id="theme2" type="button" aria-label="Switch light or dark" onClick={toggleTheme}>
            ◐
          </button>
        </div>
        <div className="form">{children}</div>
      </div>
    </div>
  );
}
