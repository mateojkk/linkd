"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useLinkdSession } from "@/components/Providers";
import UserAvatar from "@/components/UserAvatar";

interface NavItem {
  href: string;
  label: string;
  icon: ReactNode;
}

const COLLAPSE_KEY = "linkd:sidebar-collapsed";

const PRIMARY_ITEMS: NavItem[] = [
  {
    href: "/app",
    label: "Overview",
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="3" width="7" height="9" rx="1.5" />
        <rect x="14" y="3" width="7" height="5" rx="1.5" />
        <rect x="14" y="12" width="7" height="9" rx="1.5" />
        <rect x="3" y="16" width="7" height="5" rx="1.5" />
      </svg>
    ),
  },
  {
    href: "/app/links",
    label: "Links",
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
    ),
  },
  {
    href: "/app/activity",
    label: "Activity",
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
      </svg>
    ),
  },
];

const ACCOUNT_ITEMS: NavItem[] = [
  {
    href: "/app/profile",
    label: "Profile",
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
        <circle cx="12" cy="7" r="4" />
      </svg>
    ),
  },
  {
    href: "/app/settings",
    label: "Settings",
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
      </svg>
    ),
  },
  {
    href: "/pay-with-agent",
    label: "Pay with agent",
    icon: (
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
        <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
      </svg>
    ),
  },
];

export default function AppSidebar() {
  const pathname = usePathname() || "/app";
  const session = useLinkdSession();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSE_KEY) === "1");
    } catch {
      // ignore
    }
  }, []);

  function toggleCollapsed() {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  }

  const isActive = (href: string) => {
    if (href === "/app") return pathname === "/app";
    return pathname === href || pathname.startsWith(`${href}/`);
  };

  const displayName = session.displayName || session.userLabel || "Linkd user";

  const renderNav = (opts: {
    isCollapsed: boolean;
    showToggle: boolean;
    onNavigate?: () => void;
  }) => {
    const { isCollapsed, showToggle, onNavigate } = opts;
    return (
      <>
        <div className={`sidebar-brand${isCollapsed ? " collapsed" : ""}`}>
          {!isCollapsed && (
            <Link href="/app" className="wordmark" onClick={onNavigate}>
              Linkd.
            </Link>
          )}
          {showToggle && (
            <button
              type="button"
              className="ghost sidebar-toggle-btn"
              onClick={toggleCollapsed}
              aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
              title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2" />
                <line x1="9" y1="3" x2="9" y2="21" />
              </svg>
            </button>
          )}
        </div>

        <nav className="sidebar-nav" aria-label="Workspace navigation">
          <div className="sidebar-group">
            {PRIMARY_ITEMS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                title={isCollapsed ? item.label : undefined}
                aria-label={isCollapsed ? item.label : undefined}
                className={`sidebar-link${isActive(item.href) ? " active" : ""}${isCollapsed ? " collapsed" : ""}`}
                onClick={onNavigate}
              >
                <span className="sidebar-icon">{item.icon}</span>
                {!isCollapsed && <span>{item.label}</span>}
              </Link>
            ))}
          </div>

          <div style={{ height: 14 }} />

          <div className="sidebar-group">
            {ACCOUNT_ITEMS.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                title={isCollapsed ? item.label : undefined}
                aria-label={isCollapsed ? item.label : undefined}
                className={`sidebar-link${isActive(item.href) ? " active" : ""}${isCollapsed ? " collapsed" : ""}`}
                onClick={onNavigate}
              >
                <span className="sidebar-icon">{item.icon}</span>
                {!isCollapsed && <span>{item.label}</span>}
              </Link>
            ))}
          </div>
        </nav>

        <div className="sidebar-bottom">
          <Link
            href="/app/profile"
            title={isCollapsed ? displayName : undefined}
            className={`sidebar-user${isCollapsed ? " collapsed" : ""}`}
            onClick={onNavigate}
          >
            <UserAvatar avatar={session.avatar} label={displayName} size={28} />
            {!isCollapsed && (
              <div className="sidebar-user-meta">
                <div className="sidebar-user-name">{displayName}</div>
              </div>
            )}
          </Link>
        </div>
      </>
    );
  };

  return (
    <>
      <aside className={`app-sidebar${collapsed ? " collapsed" : ""}`}>
        {renderNav({ isCollapsed: collapsed, showToggle: true })}
      </aside>

      <header className="mobile-topbar">
        <Link href="/app" className="wordmark">
          Linkd.
        </Link>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <Link href="/app/profile" aria-label="Open profile" style={{ lineHeight: 0 }}>
            <UserAvatar avatar={session.avatar} label={displayName} size={28} />
          </Link>
          <button
            type="button"
            className="secondary small-btn"
            aria-expanded={drawerOpen}
            aria-label="Open menu"
            onClick={() => setDrawerOpen((v) => !v)}
          >
            {drawerOpen ? "Close" : "Menu"}
          </button>
        </div>
      </header>

      {drawerOpen && (
        <div className="mobile-drawer-overlay" onClick={() => setDrawerOpen(false)}>
          <aside className="mobile-drawer" onClick={(e) => e.stopPropagation()}>
            {renderNav({
              isCollapsed: false,
              showToggle: false,
              onNavigate: () => setDrawerOpen(false),
            })}
          </aside>
        </div>
      )}
    </>
  );
}
