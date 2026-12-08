"use client";

import { Loader2 } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { ErrorState } from "@/components/common";
import { SessionProvider, useBootstrap } from "@/lib/session";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { me, projects, mounted } = useBootstrap();

  if (!mounted || me.isLoading || (me.isSuccess && projects.isLoading)) {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground">
        <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading dashboard…
      </div>
    );
  }
  if (me.error) {
    if (typeof window !== "undefined") window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
    return null;
  }
  if (projects.error || !me.data || !projects.data) {
    return (
      <div className="mx-auto mt-24 max-w-lg">
        <ErrorState error={projects.error ?? new Error("Could not load projects")} onRetry={() => void projects.refetch()} />
      </div>
    );
  }
  if (projects.data.items.length === 0) {
    return (
      <div className="mx-auto mt-24 max-w-lg text-center text-sm text-muted-foreground">No projects exist yet. Ask an administrator to create one.</div>
    );
  }
  return (
    <SessionProvider user={me.data.user} projects={projects.data.items}>
      <AppShell>{children}</AppShell>
    </SessionProvider>
  );
}
