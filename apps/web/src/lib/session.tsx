"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import type { Project, Role, User } from "@/lib/types";

interface SessionValue {
  user: User;
  projects: Project[];
  project: Project;
  projectId: number;
  setProjectId: (id: number) => void;
  /** Path prefix for project-scoped endpoints, e.g. `/projects/1`. */
  p: string;
  can: (action: "write" | "manage" | "admin") => boolean;
  logout: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);
const STORAGE_KEY = "ppf.projectId";

const WRITER_ROLES: Role[] = ["admin", "manager", "seo", "content", "developer", "designer"];

export function SessionProvider({ user, projects, children }: { user: User; projects: Project[]; children: React.ReactNode }) {
  const qc = useQueryClient();
  const [projectId, setProjectIdState] = useState<number>(() => {
    if (typeof window === "undefined") return projects[0]?.id ?? 1;
    const saved = Number(window.localStorage.getItem(STORAGE_KEY));
    return projects.some((p) => p.id === saved) ? saved : (projects[0]?.id ?? 1);
  });

  const setProjectId = useCallback(
    (id: number) => {
      window.localStorage.setItem(STORAGE_KEY, String(id));
      setProjectIdState(id);
      qc.invalidateQueries();
    },
    [qc],
  );

  const project = projects.find((p) => p.id === projectId) ?? projects[0];

  const value = useMemo<SessionValue>(
    () => ({
      user,
      projects,
      project,
      projectId: project?.id ?? projectId,
      setProjectId,
      p: `/projects/${project?.id ?? projectId}`,
      can: (action) => {
        if (action === "admin") return user.role === "admin";
        if (action === "manage") return user.role === "admin" || user.role === "manager";
        return WRITER_ROLES.includes(user.role);
      },
      logout: async () => {
        await api.post("/auth/logout");
        qc.clear();
        window.location.href = "/login";
      },
    }),
    [user, projects, project, projectId, setProjectId, qc],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside the dashboard layout");
  return ctx;
}

/** Loads the signed-in user and the project list; redirects to /login on 401 (inside api). */
export function useBootstrap() {
  const me = useQuery({ queryKey: ["auth", "me"], queryFn: () => api.get<{ user: User }>("/auth/me"), retry: false });
  const projects = useQuery({
    queryKey: ["projects"],
    queryFn: () => api.get<{ items: Project[] }>("/projects"),
    enabled: me.isSuccess,
  });
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return { me, projects, mounted };
}
