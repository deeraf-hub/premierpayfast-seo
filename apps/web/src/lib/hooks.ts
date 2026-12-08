"use client";

import { useMutation, useQuery, useQueryClient, type QueryKey, type UseQueryOptions } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, errorMessage } from "@/lib/api";
import { useSession } from "@/lib/session";

/**
 * Project-scoped GET. `path` is relative to /projects/:id, e.g. useProjectQuery("/overview").
 * The query key includes the project id so switching projects refetches everything.
 */
export function useProjectQuery<T>(path: string | null, opts?: Omit<UseQueryOptions<T, Error, T, QueryKey>, "queryKey" | "queryFn">) {
  const { p, projectId } = useSession();
  return useQuery<T, Error, T, QueryKey>({
    queryKey: ["project", projectId, path],
    queryFn: () => api.get<T>(`${p}${path}`),
    enabled: path !== null && (opts?.enabled ?? true),
    ...opts,
  });
}

/** Global (non project-scoped) GET. */
export function useApiQuery<T>(path: string | null, opts?: Omit<UseQueryOptions<T, Error, T, QueryKey>, "queryKey" | "queryFn">) {
  return useQuery<T, Error, T, QueryKey>({
    queryKey: ["global", path],
    queryFn: () => api.get<T>(path as string),
    enabled: path !== null && (opts?.enabled ?? true),
    ...opts,
  });
}

type Method = "post" | "put" | "patch" | "del";

/** Global (non project-scoped) mutation, e.g. users or auth. Invalidates everything on success. */
export function useApiMutation<TVars = Record<string, unknown> | undefined, TRes = unknown>(
  method: Method,
  path: string | ((vars: TVars) => string),
  opts?: { success?: string | ((res: TRes) => string); onSuccess?: (res: TRes, vars: TVars) => void; silent?: boolean; body?: (vars: TVars) => Record<string, unknown> | undefined },
) {
  const qc = useQueryClient();
  return useMutation<TRes, Error, TVars>({
    mutationFn: (vars) => {
      const full = typeof path === "function" ? path(vars) : path;
      const body = opts?.body ? opts.body(vars) : (vars as Record<string, unknown> | undefined);
      if (method === "del") return api.del<TRes>(full);
      return api[method]<TRes>(full, body);
    },
    onSuccess: (res, vars) => {
      qc.invalidateQueries();
      const msg = typeof opts?.success === "function" ? opts.success(res) : opts?.success;
      if (msg) toast.success(msg);
      opts?.onSuccess?.(res, vars);
    },
    onError: (err) => {
      if (!opts?.silent) toast.error(errorMessage(err));
    },
  });
}

/**
 * Project-scoped mutation that toasts success/failure and invalidates all queries
 * of the current project (cheap at this scale and keeps every widget consistent).
 */
export function useProjectMutation<TVars = Record<string, unknown> | undefined, TRes = unknown>(
  method: Method,
  path: string | ((vars: TVars) => string),
  opts?: { success?: string | ((res: TRes) => string); onSuccess?: (res: TRes, vars: TVars) => void; silent?: boolean; body?: (vars: TVars) => Record<string, unknown> | undefined },
) {
  const { p, projectId } = useSession();
  const qc = useQueryClient();
  return useMutation<TRes, Error, TVars>({
    mutationFn: (vars) => {
      const rel = typeof path === "function" ? path(vars) : path;
      const body = opts?.body ? opts.body(vars) : (vars as Record<string, unknown> | undefined);
      const full = `${p}${rel}`;
      if (method === "del") return api.del<TRes>(full);
      return api[method]<TRes>(full, body);
    },
    onSuccess: (res, vars) => {
      qc.invalidateQueries({ queryKey: ["project", projectId] });
      const msg = typeof opts?.success === "function" ? opts.success(res) : opts?.success;
      if (msg) toast.success(msg);
      opts?.onSuccess?.(res, vars);
    },
    onError: (err) => {
      if (!opts?.silent) toast.error(errorMessage(err));
    },
  });
}
