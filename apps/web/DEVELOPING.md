# Dashboard development guide (apps/web)

Next.js 15 App Router, React 19, Tailwind 3, TanStack Query 5, Recharts 2, Radix primitives, lucide-react icons, sonner toasts.

## Structure

- `src/app/(dashboard)/<route>/page.tsx` — one client page per sidebar item (`"use client"` at the top). The `(dashboard)` layout handles auth, project selection and the app shell; pages only render content.
- `src/app/login/page.tsx` — sign-in.
- `src/lib/nav.ts` — sidebar items (19). Routes: `/`, `/technical-audit`, `/keywords`, `/rank-tracker`, `/competitors`, `/products`, `/search-console`, `/analytics`, `/content`, `/calendar`, `/backlinks`, `/performance`, `/ai-visibility`, `/assistant`, `/tasks`, `/automation`, `/reports`, `/integrations`, `/settings`.
- `/api/*` is rewritten to the API server (`API_INTERNAL_URL`), so the browser uses same-origin cookie auth.

## Data access (`src/lib/hooks.ts`, `src/lib/api.ts`)

```tsx
const q = useProjectQuery<MyType>("/gsc/summary?days=28");      // GET /api/v1/projects/:id/gsc/summary
const g = useApiQuery<Catalog>("/crawler/catalog");             // global GET
const save = useProjectMutation<Body, Res>("post", "/gsc/sync", { success: "Sync started" });
save.mutate({ days: 28 });
const del = useProjectMutation<number>("del", (id) => `/x/${id}`, { success: "Deleted" });
```

- Mutations invalidate all queries of the current project and toast errors automatically.
- `useSession()` gives `{ user, project, projectId, p, can }` — `p` is `/projects/:id`; `can("write" | "manage" | "admin")` gates buttons (the API enforces roles too).
- Downloads: `<a href={downloadUrl(`${p}/x/export.csv`)} download>` (wrap in `<Button asChild>`).
- `qs({...})` builds query strings and skips empty values.

## Components

- `@/components/common`: `PageHeader` (title, description, actions, icon), `SectionTitle`, `StatCard` (label, value, delta, unavailable, source, href), `SourceBadge` (live, verified, crawler, dataforseo, gsc, ga4, estimated, sampled, ai, hypothesis, rule_based, partial, demo, none, unavailable), `SeverityBadge`, `StatusBadge`, `Delta`, `EmptyState`, `NotConnected` (provider), `ErrorState` (renders NotConnected for `integration_not_configured`), `QueryState` (loading/error wrapper: `<QueryState query={q}>{(data) => …}</QueryState>`), `Pagination`, `LoadingBlock`, `Freshness`, `CheckRow`, `KeyValue`, `JsonBlock`, `DemoBanner`.
- `@/components/ui/primitives`: `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`, `Badge` (variants: default, secondary, outline, success, warning, serious, danger, info, muted, violet), `Input`, `Textarea`, `Select` (native), `Label`, `Field`, `Skeleton`, `Progress`, `Separator`, `Table`, `THead`, `TBody`, `TR`, `TH`, `TD`.
- `@/components/ui/overlays`: `Dialog`, `DialogContent` (`wide`), `DialogHeader`, `DialogTitle`, `DialogDescription`, `DialogFooter`, `Sheet` (right drawer: open, onOpenChange, title, description, footer), `DropdownMenu*`, `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent`, `Switch`, `Popover*`.
- `@/components/ui/button`: `Button` (variants default/outline/secondary/ghost/destructive/link; sizes default/sm/lg/icon/icon-sm; `loading`, `asChild`).
- `@/components/ui/tooltip`: `<Tooltip content="…">child</Tooltip>`.
- `@/components/charts`: `TimeSeriesChart` (data, xKey, series [{key,label,slot}], area, reversed for positions, format), `BarsChart`, `BarList` (horizontal bars in HTML), `SegmentBar`, `ScoreGauge`, `SERIES`, `SEVERITY_COLOR`, `scoreColor`.
- `@/lib/utils`: `cn`, `fmtNum`, `fmtPct` (ratio → %), `fmtDelta`, `fmtDate`, `fmtDateTime`, `fmtRelative`, `fmtDuration`, `titleCase`, `shortUrl`, `qs`.

## Rules

1. **Data honesty.** Never display a number the API did not return. When the API returns `available: false`, show `NotConnected` or an `EmptyState` with the reason. Show `—` for null, never 0. Label every metric's origin with `SourceBadge` (estimated vs verified, sampled for AI visibility, AI-generated or hypothesis for AI output).
2. **Charts.** Use one y-axis only (no dual axes). Assign series colours in fixed slot order. Status colours are only for state, and always appear with a label. Every chart gets a tooltip, and a legend when it has two or more series.
3. **Human approval.** Generated content and outreach is never published or sent automatically. Show approve and reject actions only when `can("manage")` is true, and say "manual publish only" where relevant.
4. **Layout pattern.** Use `PageHeader` with actions, then a KPI row (`grid gap-4 md:grid-cols-4` of `StatCard`), then `Tabs` with tables and charts in `Card`s. Put detail views in a `Sheet`. Tables paginate with `Pagination`.
5. **Theming.** Use the theme tokens (`text-muted-foreground`, `bg-card`, `border`) so dark mode works. Do not hard-code greys.
6. **Typecheck.** Run `npx tsc --noEmit` in `apps/web` and fix errors in your own files.
