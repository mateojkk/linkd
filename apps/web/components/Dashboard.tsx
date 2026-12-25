"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useLinkdSession } from "@/components/Providers";
import { applyTheme, loadTheme, saveTheme } from "@/lib/theme";

const NAV = [
  { href: "/app", label: "Overview", d: "M4 11l8-7 8 7v9H4z" },
  { href: "/app/links", label: "Links", d: "M10 14a4 4 0 006 0l3-3a4 4 0 00-6-6l-1 1M14 10a4 4 0 00-6 0l-3 3a4 4 0 006 6l1-1" },
  { href: "/app/agents", label: "Agents", d: "M5 8h14v11H5zM12 4v4M9 13h.01M15 13h.01" },
  { href: "/app/activity", label: "Activity", d: "M3 12h4l3-7 4 14 3-7h4" },
  { href: "/app/profile", label: "Profile", d: "M12 12a4 4 0 100-8 4 4 0 000 8zM4 21a8 8 0 0116 0" },
  { href: "/app/settings", label: "Settings", d: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4" },
];

function LogoMark() {
  return (
    <svg viewBox="0 0 100 100" fill="none" stroke="currentColor" strokeWidth="11" strokeLinecap="round" aria-hidden="true">
      <rect x="8" y="34" width="54" height="32" rx="16" transform="rotate(-45 35 50)" />
      <rect x="38" y="34" width="54" height="32" rx="16" transform="rotate(-45 65 50)" />
    </svg>
  );
}

/** Shay's app shell: sidebar, header, theme and sign out, wired to real routes. */
export default function Dashboard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const session = useLinkdSession();
  const [mini, setMini] = useState(false);
  const current = NAV.find((n) => n.href === pathname) || NAV[0];

  useEffect(() => {
    applyTheme(loadTheme());
  }, []);

  function toggleTheme() {
    const dark =
      document.documentElement.dataset.theme === "dark" ||
      (!document.documentElement.dataset.theme &&
        matchMedia("(prefers-color-scheme: dark)").matches);
    saveTheme(dark ? "light" : "dark");
  }

  async function signOut() {
    await session.logout();
    router.push("/login");
  }

  return (
    <div id="app" className={`on${mini ? " mini" : ""}`}>
      <aside>
        <Link className="logo home" href="/" aria-label="Linkd home">
          <LogoMark />
          <span>linkd</span>
        </Link>
        {NAV.map((item) => (
          <Link
            key={item.href}
            className="ni"
            href={item.href}
            aria-label={item.label}
            aria-current={pathname === item.href ? "page" : undefined}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={item.d} />
            </svg>
            <span>{item.label}</span>
          </Link>
        ))}
        <button
          className="ni"
          id="fold"
          type="button"
          aria-label={mini ? "Expand sidebar" : "Collapse sidebar"}
          onClick={() => setMini((v) => !v)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 6l-6 6 6 6" />
          </svg>
          <span>Collapse</span>
        </button>
      </aside>
      <main>
        <Link className="logo home mhome" href="/" aria-label="Linkd home">
          <LogoMark />
          <span>linkd</span>
        </Link>
        <header>
          <div>
            <h1>{current.label}</h1>
            <p>
              {session.mode === "preview"
                ? "Preview mode: sample account, no real funds."
                : "Stellar testnet. Test funds only."}
            </p>
          </div>
          <div className="acts">
            <button className="ib" id="theme3" type="button" aria-label="Switch light or dark" onClick={toggleTheme}>
              ◐
            </button>
            <button className="ib" id="out" type="button" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </header>
        {children}
      </main>
    </div>
  );
}
