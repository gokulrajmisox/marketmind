"use client";

import React, { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Building2,
  Clock,
  Inbox,
  LayoutDashboard,
  Layers,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  UserCheck,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { isEditableKeyboardTarget } from "@/lib/formatters";
import { useTheme } from "./ThemeProvider";
import { useWorkspace } from "./WorkspaceProvider";
import { TransitionLink } from "./MotionSystem";
import { MarketMindMark } from "./MarketMindMark";
import { CommandPalette } from "./CommandPalette";
import { TextEffect } from "./motion/TextEffect";

const NAV_ITEMS = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard },
  { href: "/campaigns", label: "Campaigns", icon: Layers },
  { href: "/recommendations", label: "Recommendations", icon: Inbox },
  { href: "/history", label: "History", icon: Clock },
];

function ThemeIcon({ theme }: { theme: "light" | "dark" }) {
  const prefersReduced = useReducedMotion();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={theme}
        initial={
          prefersReduced
            ? { opacity: 0 }
            : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
        }
        animate={
          prefersReduced
            ? { opacity: 1 }
            : { opacity: 1, scale: 1, filter: "blur(0px)" }
        }
        exit={
          prefersReduced
            ? { opacity: 0 }
            : { opacity: 0, scale: 0.25, filter: "blur(4px)" }
        }
        transition={{ type: "spring", duration: prefersReduced ? 0.04 : 0.3, bounce: 0 }}
        className="inline-flex items-center justify-center"
      >
        {theme === "light" ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
      </motion.span>
    </AnimatePresence>
  );
}

export function AppShell({
  title,
  subtitle,
  actions,
  children,
}: {
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { theme, toggleTheme } = useTheme();
  const {
    selectedCampaignId,
    setSelectedCampaignId,
    clients,
    selectedClientLabel,
    health,
    refreshHealth,
    sidebarCollapsed,
    setSidebarCollapsed,
  } = useWorkspace();
  const prefersReduced = useReducedMotion();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isQuickJump =
        (e.metaKey || e.ctrlKey) &&
        !e.altKey &&
        e.key.toLowerCase() === "k";

      if (isQuickJump) {
        if (!paletteOpen && isEditableKeyboardTarget(e.target)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setPaletteOpen((prev) => !prev);
      } else if (e.key === "Escape" && mobileOpen) {
        setMobileOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [mobileOpen, paletteOpen]);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const renderNavLinks = (isMobileDrawer = false, compact = false) => (
    <nav
      aria-label={isMobileDrawer ? "Mobile workspace navigation" : "Workspace navigation"}
      className="mt-4 space-y-1"
    >
      {NAV_ITEMS.map((item) => {
        const active =
          pathname === item.href ||
          (item.href !== "/overview" && pathname.startsWith(`${item.href}/`)) ||
          (item.href === "/recommendations" &&
            (pathname === "/inbox" || pathname.startsWith("/inbox/")));
        const Icon = item.icon;
        return (
          <TransitionLink
            key={item.href}
            href={item.href}
            title={compact ? item.label : undefined}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group relative flex min-h-[42px] items-center rounded-md text-sm transition-[color,background-color,transform] duration-150 active:scale-[0.98]",
              compact ? "justify-center px-2 py-2" : "gap-2.5 px-3 py-2",
              active
                ? "text-[var(--text-primary)] font-medium"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-secondary)]/70",
            )}
          >
            {active && (
              <motion.span
                layoutId={isMobileDrawer ? "drawer-nav-pill" : "sidebar-nav-pill"}
                aria-hidden="true"
                transition={
                  prefersReduced
                    ? { duration: 0.01 }
                    : { type: "spring", stiffness: 420, damping: 34, mass: 0.85 }
                }
                className="absolute inset-0 rounded-md bg-[var(--bg-surface)] border shadow-xs"
              />
            )}
            {active && !compact && (
              <span
                aria-hidden="true"
                className="relative z-10 -ml-1.5 h-5 w-0.5 rounded-r bg-[var(--accent-dark)]"
              />
            )}
            <Icon className="relative z-10 h-4 w-4 shrink-0 transition-transform duration-150 group-hover:translate-x-0.5" />
            {!compact && <span className="relative z-10 truncate">{item.label}</span>}
          </TransitionLink>
        );
      })}
    </nav>
  );

  const renderApiStatus = (compact = false) => {
    const dotClass =
      health.state === "connected"
        ? "bg-[var(--status-success)]"
        : health.state === "checking"
          ? "bg-[var(--status-warning)] animate-pulse"
          : health.state === "degraded"
            ? "bg-[var(--status-warning)]"
            : "bg-[var(--status-danger)]";

    const statusLabel =
      health.state === "connected"
        ? `API Connected${health.latencyMs ? ` · ${health.latencyMs}ms` : ""}`
        : health.state === "checking"
          ? "Checking API..."
          : health.state === "degraded"
            ? "API Degraded"
            : "API Unreachable";

    if (compact) {
      return (
        <button
          type="button"
          onClick={() => void refreshHealth()}
          title={`${statusLabel} — click to verify`}
          aria-label={statusLabel}
          className="flex h-9 w-full items-center justify-center rounded-md border bg-[var(--bg-surface)] hover:border-[var(--border-strong)] transition-colors"
        >
          <span className={cn("h-2 w-2 rounded-full", dotClass)} />
        </button>
      );
    }

    return (
      <div
        data-testid="api-connection-status"
        className="flex items-center justify-between gap-2 rounded-md border bg-[var(--bg-surface)] px-2.5 py-2 text-[11px]"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className={cn("h-2 w-2 shrink-0 rounded-full", dotClass)} aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-medium text-[var(--text-primary)] truncate">{statusLabel}</p>
            {health.state === "connected" && (
              <p className="font-mono text-[10px] text-[var(--text-muted)] truncate">
                {health.supabaseConnected
                  ? `Supabase · ${health.supabaseProjectRef ?? "live"}`
                  : `${health.totalRequests} cases · SQLite local`}
              </p>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refreshHealth()}
          aria-label="Refresh API connection status"
          className="shrink-0 rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition-colors"
        >
          <RefreshCw className="h-3 w-3" />
        </button>
      </div>
    );
  };

  const renderNavShell = (isMobileDrawer = false) => {
    const compact = !isMobileDrawer && sidebarCollapsed;
    return (
      <div className={cn("flex h-full flex-col justify-between", compact ? "p-2.5" : "p-4")}>
        <div>
          <div className={cn("flex items-center", compact ? "flex-col gap-2" : "justify-between gap-2")}>
            <TransitionLink
              href="/"
              className={cn(
                "flex min-h-[42px] items-center rounded-md text-[var(--text-primary)] hover:opacity-85 transition-opacity active:scale-[0.98]",
                compact ? "justify-center px-1.5 py-1.5" : "gap-2.5 px-1.5 py-1.5",
              )}
              title="MarketMind — Every dollar needs evidence."
            >
              <MarketMindMark className="h-6 w-6 shrink-0" />
              {!compact && (
                <div className="leading-none">
                  <span className="block text-sm font-semibold tracking-tight">MarketMind</span>
                  <span className="block text-[10px] tracking-[0.03em] text-[var(--text-muted)] mt-1">
                    Every dollar needs evidence.
                  </span>
                </div>
              )}
            </TransitionLink>

            {!isMobileDrawer && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
                aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
                data-testid="sidebar-collapse-toggle"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:border-[var(--border-strong)] transition-colors"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="h-3.5 w-3.5" />
                ) : (
                  <PanelLeftClose className="h-3.5 w-3.5" />
                )}
              </button>
            )}
          </div>

          {/* Client / Workspace Context Switcher */}
          {!compact ? (
            <div className="mt-4">
              <label
                htmlFor={isMobileDrawer ? "mobile-client-context" : "desktop-client-context"}
                className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--text-muted)] mb-1.5 px-0.5"
              >
                <Building2 className="h-3 w-3" />
                Client Context
              </label>
              <select
                id={isMobileDrawer ? "mobile-client-context" : "desktop-client-context"}
                data-testid={isMobileDrawer ? "mobile-client-selector" : "desktop-client-selector"}
                value={selectedCampaignId}
                onChange={(e) => setSelectedCampaignId(e.target.value)}
                className="w-full min-h-[38px] rounded-md border bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-dark)]"
              >
                <option value="all">
                  All Clients {clients.length > 0 ? `(${clients.length})` : ""}
                </option>
                {clients.map((client) => (
                  <option key={client.campaignId} value={client.campaignId}>
                    {client.brand}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title={`Client scope: ${selectedClientLabel}`}
              aria-label={`Expand sidebar to change client context (${selectedClientLabel})`}
              className="mt-3 flex h-9 w-full items-center justify-center rounded-md border bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <Building2 className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            title="Quick jump (Ctrl+K / Cmd+K)"
            data-testid={isMobileDrawer ? "mobile-quick-jump-trigger" : "desktop-quick-jump-trigger"}
            className={cn(
              "mt-3 flex min-h-[38px] w-full items-center rounded-md border bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] transition-[border-color,transform] duration-150 active:scale-[0.98]",
              compact ? "justify-center px-2 py-2" : "justify-between gap-2 px-3 py-2",
            )}
          >
            <span className="inline-flex items-center gap-2">
              <Search className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              {!compact && "Quick jump..."}
            </span>
            {!compact && <kbd className="font-mono text-[10px] text-[var(--text-muted)]">Ctrl+K</kbd>}
          </button>

          {renderNavLinks(isMobileDrawer, compact)}
        </div>

        <div className="space-y-2 border-t pt-3">
          {renderApiStatus(compact)}

          {!compact ? (
            <div className="flex items-center gap-2.5 rounded-md bg-[var(--bg-surface)]/70 border px-2.5 py-2">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent)]/25 text-[var(--accent-dark)]">
                <UserCheck className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0 leading-tight">
                <p className="text-xs font-medium text-[var(--text-primary)] truncate">
                  Marketing Lead
                </p>
                <p className="text-[10px] text-[var(--text-muted)] truncate">
                  Evidence Reviewer
                </p>
              </div>
            </div>
          ) : (
            <div
              title="Marketing Lead — Evidence Reviewer"
              className="flex h-9 w-full items-center justify-center rounded-md border bg-[var(--bg-surface)] text-[var(--accent-dark)]"
            >
              <UserCheck className="h-3.5 w-3.5" />
            </div>
          )}

          <div className={cn("flex gap-1", compact ? "flex-col" : "items-center")}>
            <TransitionLink
              href="/"
              title="Product Story"
              className={cn(
                "flex min-h-[36px] flex-1 items-center rounded-md text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition-colors active:scale-[0.98]",
                compact ? "justify-center px-2" : "gap-1.5 px-2.5",
              )}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              {!compact && <span>Story</span>}
            </TransitionLink>
            <button
              type="button"
              onClick={toggleTheme}
              title={theme === "light" ? "Dark executive mode" : "Light editorial mode"}
              aria-label={theme === "light" ? "Switch to dark executive mode" : "Switch to light editorial mode"}
              className={cn(
                "flex min-h-[36px] items-center rounded-md text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)] hover:text-[var(--text-primary)] transition-colors active:scale-[0.98]",
                compact ? "justify-center px-2 w-full" : "gap-1.5 px-2.5",
              )}
            >
              <ThemeIcon theme={theme} />
              {!compact && <span>{theme === "light" ? "Dark" : "Light"}</span>}
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[var(--bg-primary)] text-[var(--text-primary)] flex flex-col lg:flex-row">
      {/* Collapsible Desktop Sidebar */}
      <aside
        data-collapsed={sidebarCollapsed ? "true" : "false"}
        className={cn(
          "hidden lg:block shrink-0 border-r bg-[var(--bg-secondary)]/55 sticky top-0 h-screen transition-[width] duration-200 ease-out",
          sidebarCollapsed ? "w-[76px]" : "w-64",
        )}
      >
        {renderNavShell(false)}
      </aside>

      {/* Mobile Header */}
      <header className="lg:hidden sticky top-0 z-30 flex items-center justify-between border-b bg-[var(--bg-primary)]/95 backdrop-blur-sm px-4 py-2.5">
        <TransitionLink
          href="/"
          className="flex min-h-[40px] items-center gap-2 text-[var(--text-primary)] active:scale-[0.96] transition-transform duration-150"
        >
          <MarketMindMark className="h-5 w-5" />
          <span className="text-sm font-semibold tracking-tight">MarketMind</span>
        </TransitionLink>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Open quick jump search"
            className="flex h-10 w-10 items-center justify-center rounded-md border bg-[var(--bg-surface)] active:scale-[0.96] transition-transform duration-150"
          >
            <Search className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Toggle color theme"
            className="flex h-10 w-10 items-center justify-center rounded-md border bg-[var(--bg-surface)] active:scale-[0.96] transition-transform duration-150"
          >
            <ThemeIcon theme={theme} />
          </button>
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open navigation menu"
            aria-expanded={mobileOpen}
            className="flex h-10 w-10 items-center justify-center rounded-md border bg-[var(--bg-surface)] active:scale-[0.96] transition-transform duration-150"
          >
            <Menu className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Mobile Drawer with smooth spring enter & interruptible exit */}
      <AnimatePresence>
        {mobileOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: prefersReduced ? 0.04 : 0.18 }}
            className="fixed inset-0 z-50 lg:hidden bg-black/55 dark:bg-black/78"
            onClick={() => setMobileOpen(false)}
          >
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Navigation menu"
              initial={prefersReduced ? { opacity: 0 } : { x: "-100%" }}
              animate={prefersReduced ? { opacity: 1 } : { x: 0 }}
              exit={prefersReduced ? { opacity: 0 } : { x: "-100%" }}
              transition={
                prefersReduced
                  ? { duration: 0.04 }
                  : { type: "spring", stiffness: 380, damping: 36 }
              }
              className="h-full w-72 bg-[var(--bg-primary)] border-r relative shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation menu"
                className="absolute right-3 top-3 flex h-10 w-10 items-center justify-center rounded-md border bg-[var(--bg-surface)] active:scale-[0.96] transition-transform duration-150"
              >
                <X className="h-4 w-4" />
              </button>
              {renderNavShell(true)}
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content */}
      <main id="main-content" className="flex-1 min-w-0">
        <div className="mx-auto max-w-[1360px] px-4 sm:px-6 lg:px-10 py-6 lg:py-8">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between border-b pb-5 mb-6">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <TextEffect
                  as="h1"
                  per="word"
                  preset="slide"
                  stagger={0.025}
                  className="text-balance text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]"
                >
                  {title}
                </TextEffect>
                {selectedCampaignId !== "all" && (
                  <div
                    data-testid="active-client-scope-banner"
                    className="inline-flex items-center gap-1.5 rounded-md border border-[var(--accent-dark)]/40 bg-[var(--accent)]/15 px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                  >
                    <Building2 className="h-3.5 w-3.5 text-[var(--accent-dark)] shrink-0" />
                    <span>Client: {selectedClientLabel}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedCampaignId("all")}
                      aria-label={`Clear ${selectedClientLabel} client filter`}
                      className="ml-0.5 rounded p-0.5 text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)] transition-colors"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
              {subtitle && (
                <p className="text-pretty mt-1 text-sm text-[var(--text-secondary)] max-w-2xl">
                  {subtitle}
                </p>
              )}
            </div>
            {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
          </div>
          {children}
        </div>
      </main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}
