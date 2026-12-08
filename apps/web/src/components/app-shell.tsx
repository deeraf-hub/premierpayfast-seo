"use client";

import { Building2, ChevronsUpDown, LogOut, Menu, Moon, ShieldCheck, Sun, UserRound, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/primitives";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/overlays";
import { Tooltip } from "@/components/ui/tooltip";
import { useProjectQuery } from "@/lib/hooks";
import { NAV, NAV_FLAT } from "@/lib/nav";
import { useSession } from "@/lib/session";
import type { DataSourceState } from "@/lib/types";
import { cn, titleCase } from "@/lib/utils";

function SourceDot({ source }: { source?: string }) {
  if (!source) return null;
  const color = source === "live" ? "bg-emerald-500" : source === "partial" ? "bg-amber-500" : source === "demo" ? "bg-red-500" : "bg-slate-500/60";
  return <span className={cn("ml-auto h-1.5 w-1.5 shrink-0 rounded-full", color)} aria-label={`Data: ${source}`} />;
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const sources = useProjectQuery<{ items: DataSourceState[] }>("/data-sources", { staleTime: 60_000 });
  const byModule = new Map((sources.data?.items ?? []).map((s) => [s.module, s.source]));

  return (
    <nav className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div className="flex h-14 items-center gap-2.5 border-b border-white/5 px-4">
        {/* Brand wordmark on a white plate: the navy logo needs a light background on the dark sidebar. */}
        <Link href="/" onClick={onNavigate} className="flex shrink-0 items-center rounded-md bg-white px-2 py-1.5 shadow-sm">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/premier-payfast-logo.png" alt="Premier PayFast" width={473} height={107} className="h-6 w-auto" />
        </Link>
        <div className="min-w-0 text-[11px] font-medium leading-tight text-sidebar-muted">
          SEO
          <br />
          Intelligence
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-2 py-3 scrollbar-thin">
        {NAV.map((group) => (
          <div key={group.label} className="mb-4">
            <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-sidebar-muted">{group.label}</div>
            {group.items.map((item) => {
              const active = item.href === "/" ? pathname === "/" : pathname === item.href || pathname.startsWith(`${item.href}/`);
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={onNavigate}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-3 py-1.5 text-[13px] transition-colors",
                    active ? "bg-sidebar-active font-medium text-white" : "text-sidebar-foreground/80 hover:bg-white/5 hover:text-white",
                  )}
                >
                  <Icon className={cn("h-4 w-4 shrink-0", active ? "text-sky-300" : "text-sidebar-muted")} />
                  <span className="truncate">{item.label}</span>
                  {item.module ? <SourceDot source={byModule.get(item.module)} /> : null}
                </Link>
              );
            })}
          </div>
        ))}
      </div>
      <div className="border-t border-white/5 px-4 py-3 text-[11px] text-sidebar-muted">
        <div className="flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          Read-only mode — no live site changes
        </div>
      </div>
    </nav>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const dark = mounted && resolvedTheme === "dark";
  return (
    <Tooltip content={dark ? "Switch to light mode" : "Switch to dark mode"}>
      <Button variant="ghost" size="icon" onClick={() => setTheme(dark ? "light" : "dark")} aria-label="Toggle theme">
        {dark ? <Sun /> : <Moon />}
      </Button>
    </Tooltip>
  );
}

function ProjectSwitcher() {
  const { projects, project, setProjectId } = useSession();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="max-w-[260px] justify-between gap-2">
          <Building2 className="text-muted-foreground" />
          <span className="truncate">{project?.name ?? "Select project"}</span>
          <span className="hidden truncate text-xs text-muted-foreground lg:inline">{project?.domain}</span>
          <ChevronsUpDown className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>Projects (clients)</DropdownMenuLabel>
        {projects.map((p) => (
          <DropdownMenuItem key={p.id} onSelect={() => setProjectId(p.id)}>
            <div className="min-w-0">
              <div className={cn("truncate", p.id === project?.id && "font-semibold")}>{p.name}</div>
              <div className="truncate text-xs text-muted-foreground">{p.domain}</div>
            </div>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/settings?tab=projects">Manage projects</Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function UserMenu() {
  const { user, logout } = useSession();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary">
            {user.name
              .split(" ")
              .map((s) => s[0])
              .slice(0, 2)
              .join("")
              .toUpperCase()}
          </span>
          <span className="hidden text-left leading-tight md:block">
            <span className="block text-xs font-medium">{user.name}</span>
            <span className="block text-[10px] text-muted-foreground">{titleCase(user.role)}</span>
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56">
        <DropdownMenuLabel>{user.email}</DropdownMenuLabel>
        <DropdownMenuItem asChild>
          <Link href="/settings?tab=account">
            <UserRound /> Account & password
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void logout()}>
          <LogOut /> Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const { user } = useSession();
  const current = NAV_FLAT.find((i) => (i.href === "/" ? pathname === "/" : pathname.startsWith(i.href)));

  useEffect(() => {
    document.title = `${current?.label ?? "Dashboard"} · Premier PayFast SEO Intelligence`;
  }, [current]);

  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 lg:block">
        <Sidebar />
      </aside>
      {open ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setOpen(false)} />
          <div className="absolute inset-y-0 left-0 w-64">
            <Sidebar onNavigate={() => setOpen(false)} />
            <button className="absolute right-2 top-4 text-white/70" onClick={() => setOpen(false)} aria-label="Close menu">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-60">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-background/85 px-4 backdrop-blur md:px-6">
          <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu />
          </Button>
          <Link href="/" className="hidden shrink-0 items-center rounded-md bg-white px-1.5 py-1 ring-1 ring-black/5 sm:flex lg:hidden">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/premier-payfast-logo.png" alt="Premier PayFast" width={473} height={107} className="h-5 w-auto" />
          </Link>
          <ProjectSwitcher />
          <div className="ml-auto flex items-center gap-1">
            {user.mustChangePassword ? (
              <Link href="/settings?tab=account">
                <Badge variant="warning">Change your initial password</Badge>
              </Link>
            ) : null}
            <ThemeToggle />
            <UserMenu />
          </div>
        </header>
        <main className="flex-1 px-4 py-6 md:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}
