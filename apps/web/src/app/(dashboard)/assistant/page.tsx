"use client";

import { AlertTriangle, ChevronDown, ChevronRight, Database, MessageSquarePlus, MessagesSquare, Send, Sparkles, Trash2, User as UserIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { EmptyState, ErrorState, JsonBlock, LoadingBlock, PageHeader, QueryState, SeverityBadge, SourceBadge } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, Textarea } from "@/components/ui/primitives";
import { Sheet } from "@/components/ui/overlays";
import { useProjectMutation, useProjectQuery } from "@/lib/hooks";
import { cn, fmtRelative, titleCase } from "@/lib/utils";

// ---------------------------------------------------------------- types
interface Evidence {
  table: string;
  ids?: Array<number | string>;
  figures?: Record<string, unknown>;
}
interface Rec {
  title: string;
  priority: string;
  action: string;
  expectedImpact: string;
  basis: "verified" | "hypothesis";
  evidence: Evidence[];
}
interface Message {
  id: number;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  mode: string | null;
  intent: string | null;
  recommendations: Rec[];
  dataGaps: string[];
  warnings: string[];
  createdAt: string;
}
interface Suggestions {
  questions: Array<{ intent: string; question: string }>;
  aiAvailable: boolean;
  mode: "ai_grounded" | "rule_based";
  note: string;
}
interface Conversation {
  conversationId: string;
  title: string;
  messages: number;
  startedAt: string;
  lastAt: string;
}
interface ChatRes {
  conversationId: string;
  intent: string;
  answer: string;
  recommendations: Rec[];
  dataGaps: string[];
  mode: string;
  messageId: number;
  warnings: string[];
}

// ---------------------------------------------------------------- pieces
function modeLabel(mode: string | null) {
  if (!mode) return null;
  if (mode.startsWith("ai")) return { source: "ai", text: `AI (${mode.split(":").slice(1).join(" · ") || "provider"}) grounded in platform data` };
  return { source: "rule_based", text: "Rule-based analysis of platform data" };
}

function RecCard({ rec }: { rec: Rec }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-start gap-2">
        <SeverityBadge severity={rec.priority} />
        <span className="flex-1 font-medium">{rec.title}</span>
        <SourceBadge source={rec.basis === "verified" ? "verified" : "hypothesis"} />
      </div>
      <dl className="mt-2 grid gap-1 text-xs sm:grid-cols-[110px_1fr]">
        <dt className="text-muted-foreground">Action</dt>
        <dd>{rec.action}</dd>
        <dt className="text-muted-foreground">Expected impact</dt>
        <dd>{rec.expectedImpact || "—"}</dd>
      </dl>
      {rec.evidence?.length ? (
        <div className="mt-2">
          <button type="button" className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)}>
            {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />} Evidence ({rec.evidence.length})
          </button>
          {open ? (
            <div className="mt-1 space-y-1">
              {rec.evidence.map((e, i) => (
                <div key={i} className="rounded bg-muted/50 p-2 text-[11px]">
                  <span className="font-mono font-medium">{e.table}</span>
                  {e.ids?.length ? <span className="text-muted-foreground"> · ids {e.ids.slice(0, 12).join(", ")}{e.ids.length > 12 ? "…" : ""}</span> : null}
                  {e.figures && Object.keys(e.figures).length ? <JsonBlock value={e.figures} className="mt-1 max-h-40 bg-background" /> : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="mt-2 text-[11px] text-muted-foreground">No supporting records — treat as a hypothesis to validate.</p>
      )}
    </div>
  );
}

function AssistantMessage({ m }: { m: Pick<Message, "content" | "mode" | "intent" | "recommendations" | "dataGaps" | "warnings"> }) {
  const ml = modeLabel(m.mode);
  return (
    <div className="flex gap-3">
      <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
        <Sparkles className="size-4" />
      </div>
      <div className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          {ml ? <SourceBadge source={ml.source} /> : null}
          {ml ? <span>{ml.text}</span> : null}
          {m.intent ? <Badge variant="outline">{titleCase(m.intent)}</Badge> : null}
        </div>
        <p className="whitespace-pre-wrap text-sm leading-relaxed">{m.content}</p>
        {m.warnings?.length ? (
          <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs">
            {m.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        ) : null}
        {m.recommendations?.length ? (
          <div className="space-y-2">
            {m.recommendations.map((r, i) => (
              <RecCard key={`${r.title}-${i}`} rec={r} />
            ))}
          </div>
        ) : null}
        {m.dataGaps?.length ? (
          <div className="rounded-md border border-dashed p-2 text-xs">
            <p className="mb-1 flex items-center gap-1 font-medium">
              <AlertTriangle className="size-3.5 text-amber-600" /> Data gaps
            </p>
            <ul className="list-inside list-disc space-y-0.5 text-muted-foreground">
              {m.dataGaps.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function UserMessage({ content }: { content: string }) {
  return (
    <div className="flex justify-end gap-3">
      <div className="max-w-[80%] rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground">{content}</div>
      <div className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted">
        <UserIcon className="size-4" />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- page
export default function AssistantPage() {
  const suggestions = useProjectQuery<Suggestions>("/assistant/suggestions");
  const conversations = useProjectQuery<{ items: Conversation[] }>("/assistant/conversations");
  const [activeId, setActiveId] = useState<string | null>(null);
  const conversation = useProjectQuery<{ conversationId: string; messages: Message[] }>(activeId ? `/assistant/conversations/${activeId}` : null);
  const [mode, setMode] = useState<"auto" | "rule_based">("auto");
  const [input, setInput] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [contextOpen, setContextOpen] = useState(false);
  const context = useProjectQuery<Record<string, unknown>>(contextOpen ? "/assistant/context" : null);
  const bottom = useRef<HTMLDivElement>(null);

  const send = useProjectMutation<{ message: string }, ChatRes>("post", "/assistant/chat", {
    body: (v) => ({ message: v.message, conversationId: activeId, mode: mode === "auto" && suggestions.data?.aiAvailable ? "ai" : "rule_based" }),
    onSuccess: (r) => {
      setActiveId(r.conversationId);
      setPending(null);
    },
  });
  const del = useProjectMutation<{ id: string }>("del", (v) => `/assistant/conversations/${v.id}`, {
    success: "Conversation deleted",
    onSuccess: (_r, v) => {
      if (v.id === activeId) setActiveId(null);
    },
  });

  const ask = (text: string) => {
    const msg = text.trim();
    if (msg.length < 2 || send.isPending) return;
    setPending(msg);
    setInput("");
    send.mutate({ message: msg }, { onError: () => setPending(null) });
  };

  const messages = activeId ? (conversation.data?.messages ?? []) : [];
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending]);

  const aiAvailable = suggestions.data?.aiAvailable ?? false;

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI SEO Assistant"
        icon={MessagesSquare}
        description="Ask about rankings, technical issues, content gaps and priorities. Answers use only the data in this platform; every recommendation is marked Verified (from data) or Hypothesis."
        actions={
          <>
            <Button variant="outline" onClick={() => setContextOpen(true)}>
              <Database /> View context
            </Button>
            <Button
              variant="outline"
              onClick={() => {
                setActiveId(null);
                setPending(null);
              }}
            >
              <MessageSquarePlus /> New conversation
            </Button>
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <Card className="h-fit">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Conversations</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1 p-2">
            <QueryState query={conversations} rows={3}>
              {(data) =>
                data.items.length ? (
                  data.items.map((c) => (
                    <div key={c.conversationId} className={cn("group flex items-start gap-1 rounded-md px-2 py-1.5 text-xs hover:bg-muted", c.conversationId === activeId && "bg-muted")}>
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setActiveId(c.conversationId)}>
                        <span className="line-clamp-2 font-medium">{c.title}</span>
                        <span className="text-[11px] text-muted-foreground">
                          {c.messages} messages · {fmtRelative(c.lastAt)}
                        </span>
                      </button>
                      <button type="button" className="invisible text-muted-foreground hover:text-destructive group-hover:visible" onClick={() => del.mutate({ id: c.conversationId })} aria-label="Delete conversation">
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))
                ) : (
                  <p className="p-2 text-xs text-muted-foreground">No conversations yet.</p>
                )
              }
            </QueryState>
          </CardContent>
        </Card>

        <Card className="flex min-h-[60vh] flex-col">
          <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b pb-3">
            <div>
              <CardTitle className="text-sm">Ask the assistant</CardTitle>
              <CardDescription className="text-xs">{suggestions.data?.note}</CardDescription>
            </div>
            <div className="flex items-center rounded-md border p-0.5 text-xs" role="radiogroup" aria-label="Answer mode">
              <button type="button" role="radio" aria-checked={mode === "rule_based"} onClick={() => setMode("rule_based")} className={cn("rounded px-2 py-1", mode === "rule_based" && "bg-muted font-medium")}>
                Rule-based
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={mode === "auto"}
                disabled={!aiAvailable}
                onClick={() => setMode("auto")}
                title={aiAvailable ? undefined : "No AI provider configured"}
                className={cn("rounded px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50", mode === "auto" && aiAvailable && "bg-muted font-medium")}
              >
                AI {aiAvailable ? "" : "(not configured)"}
              </button>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-4 overflow-hidden pt-4">
            <div className="flex-1 space-y-5 overflow-auto pr-1">
              {activeId && conversation.isLoading ? <LoadingBlock /> : null}
              {activeId && conversation.error ? <ErrorState error={conversation.error} /> : null}
              {!activeId && !pending ? (
                <EmptyState
                  icon={Sparkles}
                  title="What would you like to know?"
                  description="Pick a suggested question or type your own. The assistant cannot see the live website, payment systems or anything outside this platform's data."
                />
              ) : null}
              {messages.map((m) => (m.role === "user" ? <UserMessage key={m.id} content={m.content} /> : <AssistantMessage key={m.id} m={m} />))}
              {pending ? (
                <>
                  <UserMessage content={pending} />
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    <Sparkles className="size-4 animate-pulse" /> Analysing platform data…
                  </div>
                </>
              ) : null}
              <div ref={bottom} />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {suggestions.data?.questions.map((q) => (
                <button key={q.question} type="button" onClick={() => ask(q.question)} disabled={send.isPending} className="rounded-full border px-2.5 py-1 text-xs hover:bg-muted disabled:opacity-50">
                  {q.question}
                </button>
              ))}
            </div>
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                ask(input);
              }}
            >
              <Textarea
                rows={2}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                maxLength={2000}
                placeholder="e.g. Which technical issues should we fix first?"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    ask(input);
                  }
                }}
                className="flex-1 resize-none"
              />
              <Button type="submit" loading={send.isPending} disabled={input.trim().length < 2}>
                <Send /> Ask
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Sheet open={contextOpen} onOpenChange={setContextOpen} title="Assistant context" description="Exactly what the assistant can see: aggregated platform data. No credentials, payment or customer data is included." width="max-w-3xl">
        {context.isLoading ? <LoadingBlock /> : context.error ? <ErrorState error={context.error} /> : context.data ? <JsonBlock value={context.data} className="max-h-[75vh]" /> : null}
      </Sheet>
    </div>
  );
}
