"use client";

import { CheckCircle2, ExternalLink, KeyRound, Lock, PlugZap, Settings2, Trash2, Zap } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { toast } from "sonner";
import { ErrorState, LoadingBlock, PageHeader, StatCard, StatusBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Field, Input, Select, Textarea } from "@/components/ui/primitives";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/overlays";
import { downloadUrl } from "@/lib/api";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { useSession } from "@/lib/session";
import type { IntegrationState } from "@/lib/types";
import { fmtRelative, titleCase } from "@/lib/utils";

const CATEGORY_LABEL: Record<string, string> = {
  google: "Google",
  seo_data: "SEO data",
  ai: "AI providers",
  notifications: "Notifications",
  export: "Exports",
  cms: "CMS (read-only by default)",
};

const STATUS_LABEL: Record<string, string> = {
  not_configured: "Connection pending",
  configured: "Configured (untested)",
  connected: "Connected",
  error: "Error",
  env: "From environment",
};

function ConfigureDialog({ state, onClose }: { state: IntegrationState | null; onClose: () => void }) {
  const def = state?.definition;
  const [values, setValues] = useState<Record<string, unknown>>({});
  useEffect(() => {
    if (!def) return;
    const init: Record<string, unknown> = {};
    for (const f of def.fields) {
      const shown = state?.display[f.key];
      if (f.isPublic && shown !== undefined) init[f.key] = shown;
      else if (f.type === "checkbox") init[f.key] = Boolean(f.default);
      else if (f.default !== undefined && shown === undefined) init[f.key] = f.default;
      else init[f.key] = "";
    }
    setValues(init);
  }, [def, state]);
  const save = useProjectMutation<Record<string, unknown>>("put", `/integrations/${def?.key}`, { success: "Credentials saved (encrypted)", onSuccess: onClose });
  if (!state || !def) return null;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide>
        <DialogHeader>
          <DialogTitle>Configure {def.name}</DialogTitle>
          <DialogDescription>{def.description}</DialogDescription>
        </DialogHeader>
        {def.setupSteps.length ? (
          <ol className="list-decimal space-y-1 rounded-md bg-muted/50 py-3 pl-8 pr-4 text-xs text-muted-foreground">
            {def.setupSteps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        ) : null}
        <form
          className="grid gap-3 md:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            // Empty secret fields mean "keep the stored value".
            const body: Record<string, unknown> = {};
            for (const f of def.fields) {
              const v = values[f.key];
              if (v === "" || v === undefined) continue;
              body[f.key] = f.type === "number" ? Number(v) : v;
            }
            save.mutate(body);
          }}
        >
          {def.fields.map((f) => {
            const stored = state.display[f.key];
            const secret = !f.isPublic && (f.type === "password" || f.type === "textarea");
            const placeholder = secret && stored !== undefined ? `Stored: ${String(stored)} — leave blank to keep` : f.placeholder;
            const common = { id: f.key, value: String(values[f.key] ?? ""), onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setValues((v) => ({ ...v, [f.key]: e.target.value })) };
            return (
              <Field key={f.key} label={`${f.label}${f.required ? " *" : ""}`} help={f.help} className={f.type === "textarea" ? "md:col-span-2" : undefined}>
                {f.type === "textarea" ? (
                  <Textarea {...common} rows={5} placeholder={placeholder} className="font-mono text-xs" autoComplete="off" spellCheck={false} />
                ) : f.type === "select" ? (
                  <Select {...common}>
                    <option value="">—</option>
                    {(f.options ?? []).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                ) : f.type === "checkbox" ? (
                  <label className="flex h-9 items-center gap-2 text-sm">
                    <input type="checkbox" checked={Boolean(values[f.key])} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.checked }))} />
                    Enabled
                  </label>
                ) : (
                  <Input {...common} type={f.type === "password" ? "password" : f.type === "number" ? "number" : f.type === "url" ? "url" : "text"} placeholder={placeholder} autoComplete="off" />
                )}
              </Field>
            );
          })}
          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground md:col-span-2">
            <Lock className="h-3.5 w-3.5" /> Secrets are encrypted with AES-256-GCM on the server and are never sent back to the browser.
          </p>
          <DialogFooter className="md:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" loading={save.isPending}>
              <KeyRound /> Save credentials
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function IntegrationCard({ s, onConfigure }: { s: IntegrationState; onConfigure: () => void }) {
  const { can, p } = useSession();
  const def = s.definition;
  const test = useProjectMutation<undefined, { ok: boolean; message: string }>("post", `/integrations/${def.key}/test`, {
    silent: true,
    onSuccess: (r) => (r.ok ? toast.success(`${def.name}: ${r.message}`) : toast.error(`${def.name}: ${r.message}`)),
  });
  const remove = useProjectMutation<undefined>("del", `/integrations/${def.key}`, { success: `${def.name} credentials removed` });
  const configured = s.status !== "not_configured";
  const isGoogleOAuth = def.key === "google_oauth";

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="leading-snug">{def.name}</CardTitle>
          <StatusBadge status={s.status === "not_configured" ? "pending" : s.status} label={STATUS_LABEL[s.status]} />
        </div>
        <CardDescription className="line-clamp-3">{def.description}</CardDescription>
      </CardHeader>
      <CardContent className="flex-1 space-y-2 text-xs">
        <div className="flex flex-wrap gap-1">
          {def.usedBy.map((u) => (
            <Badge key={u} variant="secondary">
              {u}
            </Badge>
          ))}
        </div>
        {def.maturity !== "full" ? (
          <p className="text-muted-foreground">{def.maturity === "partial" ? "Adapter covers the core features." : "Credentials are stored; the adapter is planned for a later phase."}</p>
        ) : null}
        {Object.entries(s.display).length ? (
          <div className="rounded-md bg-muted/50 p-2 font-mono text-[11px]">
            {Object.entries(s.display).map(([k, v]) => (
              <div key={k} className="truncate">
                {k}: {String(v)}
              </div>
            ))}
          </div>
        ) : null}
        {s.lastTestedAt ? <p className="text-muted-foreground">Last tested {fmtRelative(s.lastTestedAt)}</p> : null}
        {s.lastError ? <p className="text-destructive">{s.lastError}</p> : null}
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2">
        {can("admin") ? (
          <>
            <Button size="sm" variant={configured ? "outline" : "default"} onClick={onConfigure}>
              <Settings2 /> {configured ? "Edit" : "Configure"}
            </Button>
            {isGoogleOAuth && configured ? (
              <Button size="sm" variant="outline" asChild>
                <a href={downloadUrl(`${p}/integrations/google/oauth/start`)}>
                  <CheckCircle2 /> Sign in with Google
                </a>
              </Button>
            ) : null}
            {configured ? (
              <Button size="sm" variant="ghost" loading={test.isPending} onClick={() => test.mutate(undefined)}>
                <Zap /> Test
              </Button>
            ) : null}
            {configured && s.status !== "env" ? (
              <Button size="sm" variant="ghost" className="text-destructive" loading={remove.isPending} onClick={() => remove.mutate(undefined)}>
                <Trash2 />
              </Button>
            ) : null}
          </>
        ) : (
          <span className="text-[11px] text-muted-foreground">Only administrators can manage credentials.</span>
        )}
        <a href={def.docsUrl} target="_blank" rel="noreferrer noopener" className="ml-auto inline-flex items-center gap-1 text-[11px] text-primary hover:underline">
          Docs <ExternalLink className="h-3 w-3" />
        </a>
      </CardFooter>
    </Card>
  );
}

function IntegrationsPage() {
  const params = useSearchParams();
  const q = useProjectQuery<{ items: IntegrationState[] }>("/integrations");
  const [editing, setEditing] = useState<IntegrationState | null>(null);

  useEffect(() => {
    const g = params.get("google");
    if (g === "connected") toast.success("Google account connected");
    if (g === "error") toast.error(`Google connection failed: ${params.get("message") ?? "unknown error"}`);
  }, [params]);

  if (q.isLoading) return <LoadingBlock rows={8} />;
  if (q.error || !q.data) return <ErrorState error={q.error} />;
  const items = q.data.items;
  const cats = [...new Set(items.map((i) => i.definition.category))];
  const connected = items.filter((i) => i.status === "connected" || i.status === "env").length;
  const pending = items.filter((i) => i.status === "not_configured").length;

  return (
    <div>
      <PageHeader
        icon={PlugZap}
        title="Integrations"
        description="Connect data sources and services. Credentials are stored encrypted on the server and never exposed to the browser. Modules whose integration is pending show “connection pending” instead of figures."
      />
      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        <StatCard label="Connected" value={connected} />
        <StatCard label="Configured, not yet tested" value={items.filter((i) => i.status === "configured").length} />
        <StatCard label="Connection pending" value={pending} />
        <StatCard label="Errors" value={items.filter((i) => i.status === "error").length} />
      </div>
      {cats.map((c) => (
        <section key={c} className="mb-8">
          <h2 className="mb-3 text-sm font-semibold">{CATEGORY_LABEL[c] ?? titleCase(c)}</h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {items
              .filter((i) => i.definition.category === c)
              .map((s) => (
                <IntegrationCard key={s.provider} s={s} onConfigure={() => setEditing(s)} />
              ))}
          </div>
        </section>
      ))}
      <ConfigureDialog state={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<LoadingBlock rows={8} />}>
      <IntegrationsPage />
    </Suspense>
  );
}
