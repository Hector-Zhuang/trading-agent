import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { streamAgentChat } from "./streamChat";
import { ProposalCard } from "./ProposalCard";
import { Markdown } from "@/components/ai/Markdown";
import { Message, MessageContent } from "@/components/ui/message";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@/components/ui/trace";
import {
  Brain,
  CircleX,
  Database,
  ListChecks,
  LoaderCircle,
  Trash2,
  Wrench,
} from "lucide-react";
import type {
  AgentEnvelope,
  AgentProposal,
  AgentSource,
  AgentUsage,
  ApproveProposalResult,
  MemoryResponse,
} from "../types";

type TurnStatus = "running" | "completed" | "failed" | "aborted";

interface AgentItem {
  key: string;
  label: string;
  agent: string;
  tier?: string;
  model?: string;
  status: "running" | "done" | "failed";
  report?: string;
}

interface TextItem {
  run: string;
  text: string;
}

interface ToolItem {
  call: string;
  name: string;
  label: string;
  toolKind?: string;
  argsText: string;
  status: "running" | "done" | "failed";
  summary?: string;
  evidence?: string;
  errorMessage?: string;
  proposalIds: string[];
}

interface PlanItem {
  steps: { text: string; status: string }[];
}

interface NoticeItem {
  level: string;
  code?: string;
  text: string;
}

interface SystemItem {
  tone: "running" | "done" | "error" | "info";
  title: string;
  detail?: string;
  icon: "compact" | "memory";
}

type TimelineItem =
  | { id: string; kind: "agent"; data: AgentItem }
  | { id: string; kind: "text"; data: TextItem }
  | { id: string; kind: "tool"; data: ToolItem }
  | { id: string; kind: "plan"; data: PlanItem }
  | { id: string; kind: "notice"; data: NoticeItem }
  | { id: string; kind: "system"; data: SystemItem };

interface Turn {
  id: string;
  question: string;
  status: TurnStatus;
  sessionId?: string;
  items: TimelineItem[];
  answer?: string;
  sources?: AgentSource[];
  usage?: AgentUsage;
  durationMs?: number;
  error?: string;
  logs: string[];
}

const SUGGESTIONS = [
  "Analyze whether AAPL is a good buy now, with rationale and a paper-trading plan",
  "Review my paper account and positions, and suggest rebalancing",
  "Compare the recent performance and valuation of NVDA, MSFT and GOOGL",
];

const STATUS_LABEL: Record<TurnStatus, string> = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  aborted: "Stopped",
};

function argsPreview(args: unknown): string {
  if (args === undefined || args === null) return "";
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args);
  } catch {
    return String(args);
  }
}

/** The CLI answer cites raw result ids ([e7]); re-number them to the sources' human ordinal. */
function numberAnswer(answer: string, sources?: AgentSource[]): string {
  if (!sources || sources.length === 0) return answer;
  const numbers = new Map(sources.map((s) => [s.id, s.n]));
  return answer.replace(/\[[^\]]*e\d[^\]]*\]/g, (group) =>
    group.replace(/e\d+/g, (id) => (numbers.has(id) ? String(numbers.get(id)) : "?")),
  );
}

function formatDuration(ms: number | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

function upsertItem(items: TimelineItem[], item: TimelineItem): TimelineItem[] {
  const index = items.findIndex((i) => i.id === item.id);
  if (index === -1) return [...items, item];
  const next = items.slice();
  next[index] = item;
  return next;
}

// ------------------------------------------------------- context meter

interface MeterState {
  window?: number;
  tokens?: number;
  model?: string;
  cacheRead?: number;
  updatedAt?: number;
}

const METER_KEY = "paper-trading.context-meter.v1";
const CHAT_STORE_KEY = "paper-trading.agent-chat.v1";

interface ChatStore {
  version: 1;
  turns: Turn[];
  sessionId: string | null;
  proposalMap: Record<string, AgentProposal>;
}

function loadChatStore(): ChatStore {
  const empty: ChatStore = { version: 1, turns: [], sessionId: null, proposalMap: {} };
  try {
    const raw = localStorage.getItem(CHAT_STORE_KEY);
    if (!raw) return empty;
    const value = JSON.parse(raw) as Partial<ChatStore>;
    if (value.version !== 1 || !Array.isArray(value.turns)) return empty;
    const turns = value.turns.filter(
      (turn): turn is Turn =>
        typeof turn === "object" &&
        turn !== null &&
        typeof (turn as Turn).id === "string" &&
        typeof (turn as Turn).question === "string" &&
        Array.isArray((turn as Turn).items),
    );
    return {
      version: 1,
      turns: turns.map((turn) =>
        turn.status === "running"
          ? { ...turn, status: "aborted", error: "The page reloaded while this response was running." }
          : turn,
      ),
      sessionId: typeof value.sessionId === "string" ? value.sessionId : null,
      proposalMap:
        value.proposalMap && typeof value.proposalMap === "object" && !Array.isArray(value.proposalMap)
          ? value.proposalMap
          : {},
    };
  } catch {
    return empty;
  }
}

function loadMeterStore(): Record<string, MeterState> {
  try {
    return JSON.parse(localStorage.getItem(METER_KEY) ?? "{}") as Record<string, MeterState>;
  } catch {
    return {};
  }
}

function formatTokens(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 100_000 ? 0 : 1)}k`;
  return String(value);
}

/** Color thresholds shared by the bar and the numeric label. */
function meterTone(ratio: number): "ok" | "warn" | "danger" {
  if (ratio >= 0.9) return "danger";
  if (ratio >= 0.7) return "warn";
  return "ok";
}

interface AgentPanelProps {
  /** Called when the user clicks the close button (drawer / narrow screens). */
  onClose?: () => void;
}

export default function AgentPanel({ onClose }: AgentPanelProps) {
  const [initialChat] = useState(loadChatStore);
  const [draft, setDraft] = useState("");
  const [turns, setTurns] = useState<Turn[]>(initialChat.turns);
  const [running, setRunning] = useState(false);
  const [sessionId, setSessionId] = useState<string | null>(initialChat.sessionId);
  const [proposalMap, setProposalMap] = useState<Record<string, AgentProposal>>(initialChat.proposalMap);
  const [orphanProposals, setOrphanProposals] = useState<AgentProposal[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);

  // Context window meter (latest model-step prompt tokens vs the model window).
  const [meter, setMeter] = useState<MeterState>({});
  // Manual compaction + memory panel state.
  const [compacting, setCompacting] = useState(false);
  const [compactBanner, setCompactBanner] = useState<{ tone: "ok" | "warn" | "error"; text: string } | null>(
    null,
  );
  const [meterOpen, setMeterOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const sessionRef = useRef<string | undefined>(initialChat.sessionId ?? undefined);
  const turnCounterRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Keep chat messages and the resumable engine session in this browser until the user clears them.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(CHAT_STORE_KEY, JSON.stringify({ version: 1, turns, sessionId, proposalMap }));
      } catch {
        // Keep the live transcript usable if browser storage is blocked or full.
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [turns, sessionId, proposalMap]);

  // Proposals created before a page reload have no timeline/tool row here; surface them in a queue.
  useEffect(() => {
    let cancelled = false;
    api
      .listProposals({ status: "pending" })
      .then((list) => {
        if (cancelled) return;
        setOrphanProposals(list);
        setProposalMap((prev) => {
          const next = { ...prev };
          for (const p of list) next[p.id] = p;
          return next;
        });
      })
      .catch((cause: unknown) => {
        if (!cancelled) setBootError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep the transcript pinned to the bottom while streaming, unless the user scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [turns, orphanProposals]);

  // Restore the last meter reading for this session after a page reload, and persist updates.
  useEffect(() => {
    if (!sessionId) return;
    const stored = loadMeterStore()[sessionId];
    if (stored) setMeter(stored);
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId || meter.updatedAt === undefined) return;
    try {
      const store = loadMeterStore();
      store[sessionId] = meter;
      localStorage.setItem(METER_KEY, JSON.stringify(store));
    } catch {
      // localStorage may be full/blocked; the in-memory meter still works.
    }
  }, [sessionId, meter]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  };

  const mergeProposals = (list: AgentProposal[]) => {
    setProposalMap((prev) => {
      const next = { ...prev };
      for (const p of list) next[p.id] = p;
      return next;
    });
  };

  const patchTurn = (turnId: string, fn: (turn: Turn) => Turn) => {
    setTurns((prev) => prev.map((t) => (t.id === turnId ? fn(t) : t)));
  };

  const handleApprove = async (proposal: AgentProposal): Promise<ApproveProposalResult> => {
    const result = await api.approveProposal(proposal.id);
    const updated = result.proposal;
    setProposalMap((prev) => ({ ...prev, [updated.id]: updated }));
    setOrphanProposals((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    return result;
  };

  const handleDismiss = async (proposal: AgentProposal): Promise<AgentProposal> => {
    const updated = await api.dismissProposal(proposal.id);
    setProposalMap((prev) => ({ ...prev, [updated.id]: updated }));
    setOrphanProposals((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    return updated;
  };

  const handleEnvelope = (turnId: string, envelope: AgentEnvelope) => {
    const event = envelope.event;

    switch (event.type) {
      case "agent.started": {
        const key = envelope.run ?? event.call ?? event.agent ?? "main";
        const id = `agent:${key}`;
        patchTurn(turnId, (turn) => {
          const existing = turn.items.find((i) => i.id === id);
          const data: AgentItem =
            existing && existing.kind === "agent"
              ? {
                  ...existing.data,
                  status: "running",
                  label: event.label ?? existing.data.label,
                  tier: event.tier ?? existing.data.tier,
                  model: event.model ?? existing.data.model,
                }
              : {
                  key,
                  label: event.label ?? event.agent ?? "Agent",
                  agent: event.agent ?? key,
                  tier: event.tier,
                  model: event.model,
                  status: "running",
                };
          return { ...turn, items: upsertItem(turn.items, { id, kind: "agent", data }) };
        });
        break;
      }

      case "agent.completed": {
        const key = envelope.run ?? event.agent ?? "main";
        const id = `agent:${key}`;
        patchTurn(turnId, (turn) => {
          const existing = turn.items.find((i) => i.id === id);
          const data: AgentItem =
            existing && existing.kind === "agent"
              ? { ...existing.data, status: "done", report: event.report ?? existing.data.report }
              : {
                  key,
                  label: event.agent ?? "Agent",
                  agent: event.agent ?? key,
                  status: "done",
                  report: event.report,
                };
          return { ...turn, items: upsertItem(turn.items, { id, kind: "agent", data }) };
        });
        break;
      }

      case "agent.failed": {
        const key = envelope.run ?? event.agent ?? "main";
        const id = `agent:${key}`;
        patchTurn(turnId, (turn) => {
          const existing = turn.items.find((i) => i.id === id);
          const data: AgentItem =
            existing && existing.kind === "agent"
              ? { ...existing.data, status: "failed" }
              : { key, label: event.agent ?? "Agent", agent: event.agent ?? key, status: "failed" };
          return { ...turn, items: upsertItem(turn.items, { id, kind: "agent", data }) };
        });
        break;
      }

      case "plan.updated": {
        if (!event.steps) break;
        const id = `plan:${envelope.run ?? "main"}`;
        const data: PlanItem = { steps: event.steps };
        patchTurn(turnId, (turn) => ({
          ...turn,
          items: upsertItem(turn.items, { id, kind: "plan", data }),
        }));
        break;
      }

      case "model.text.delta": {
        const text = event.text;
        if (!text) break;
        const run = envelope.run ?? "main";
        const id = `text:${run}`;
        patchTurn(turnId, (turn) => {
          const existing = turn.items.find((i) => i.id === id);
          const data: TextItem =
            existing && existing.kind === "text"
              ? { ...existing.data, text: existing.data.text + text }
              : { run, text };
          return { ...turn, items: upsertItem(turn.items, { id, kind: "text", data }) };
        });
        break;
      }

      case "tool.called": {
        if (!event.call) break;
        const id = `tool:${event.call}`;
        const data: ToolItem = {
          call: event.call,
          name: event.name ?? "tool",
          label: event.label ?? event.name ?? "tool",
          toolKind: event.kind,
          argsText: argsPreview(event.args),
          status: "running",
          proposalIds: [],
        };
        patchTurn(turnId, (turn) => ({
          ...turn,
          items: upsertItem(turn.items, { id, kind: "tool", data }),
        }));
        break;
      }

      case "tool.completed": {
        const call = event.call;
        if (!call) break;
        const id = `tool:${call}`;
        patchTurn(turnId, (turn) => {
          const existing = turn.items.find((i) => i.id === id);
          const data: ToolItem =
            existing && existing.kind === "tool"
              ? {
                  ...existing.data,
                  status: "done",
                  summary: event.summary ?? existing.data.summary,
                  evidence: event.evidence ?? existing.data.evidence,
                }
              : {
                  call,
                  name: "tool",
                  label: event.summary ?? "tool",
                  argsText: "",
                  status: "done",
                  summary: event.summary,
                  evidence: event.evidence,
                  proposalIds: [],
                };
          return { ...turn, items: upsertItem(turn.items, { id, kind: "tool", data }) };
        });

        // Proposals are linked by the engine call id; query for them after every tool completion.
        api
          .listProposals({ toolCallId: call })
          .then((list) => {
            if (list.length === 0) return;
            mergeProposals(list);
            const ids = list.map((p) => p.id);
            patchTurn(turnId, (turn) => ({
              ...turn,
              items: turn.items.map((item) =>
                item.id === id && item.kind === "tool"
                  ? {
                      ...item,
                      data: {
                        ...item.data,
                        proposalIds: Array.from(new Set([...item.data.proposalIds, ...ids])),
                      },
                    }
                  : item,
              ),
            }));
          })
          .catch(() => {
            // Proposal lookup is best-effort; the pending queue / next turn still lists them.
          });
        break;
      }

      case "tool.failed": {
        const call = event.call;
        if (!call) break;
        const id = `tool:${call}`;
        patchTurn(turnId, (turn) => {
          const existing = turn.items.find((i) => i.id === id);
          const data: ToolItem =
            existing && existing.kind === "tool"
              ? {
                  ...existing.data,
                  status: "failed",
                  errorMessage: event.error?.message ?? existing.data.errorMessage,
                }
              : {
                  call,
                  name: "tool",
                  label: "tool",
                  argsText: "",
                  status: "failed",
                  errorMessage: event.error?.message,
                  proposalIds: [],
                };
          return { ...turn, items: upsertItem(turn.items, { id, kind: "tool", data }) };
        });
        break;
      }

      case "notice": {
        const id = `notice:${envelope.seq}`;
        const data: NoticeItem = {
          level: event.level ?? "info",
          code: event.code,
          text: event.text ?? "",
        };
        patchTurn(turnId, (turn) => ({
          ...turn,
          items: upsertItem(turn.items, { id, kind: "notice", data }),
        }));
        break;
      }

      case "session.started": {
        if (typeof event.contextWindow === "number") {
          setMeter((prev) => ({
            ...prev,
            window: event.contextWindow,
            ...(event.model ? { model: event.model } : {}),
            updatedAt: Date.now(),
          }));
        } else if (event.model) {
          setMeter((prev) => ({ ...prev, model: event.model, updatedAt: Date.now() }));
        }
        break;
      }

      case "model.step.completed": {
        // Each model call resends the whole prompt; its input tokens are the most truthful current
        // context occupancy (turn.completed.usage is the sum across all steps of the turn).
        const usage = event.usage;
        if (usage && typeof usage.inputTokens === "number") {
          setMeter((prev) => ({
            ...prev,
            tokens: usage.inputTokens,
            ...(typeof usage.cacheReadTokens === "number" ? { cacheRead: usage.cacheReadTokens } : {}),
            ...(event.model ? { model: event.model } : {}),
            updatedAt: Date.now(),
          }));
        }
        break;
      }

      case "compaction.started": {
        const id = "system:compaction";
        const data: SystemItem = {
          tone: "running",
          icon: "compact",
          title: "Compacting context…",
          detail: `Summarizing ${event.turns ?? 0} earlier turn(s) to free window space`,
        };
        patchTurn(turnId, (turn) => ({
          ...turn,
          items: upsertItem(turn.items, { id, kind: "system", data }),
        }));
        break;
      }

      case "compaction.completed": {
        const id = "system:compaction";
        const data: SystemItem = {
          tone: "done",
          icon: "compact",
          title: "Context compacted",
          detail: `${event.turns ?? 0} turn(s) summarized · ${event.kept ?? 0} latest kept${
            typeof event.tokensBefore === "number" ? ` · was ~${formatTokens(event.tokensBefore)} tokens` : ""
          }`,
        };
        patchTurn(turnId, (turn) => ({
          ...turn,
          items: upsertItem(turn.items, { id, kind: "system", data }),
        }));
        // The replacement history is unmeasured until the next model step; show that honestly.
        setMeter((prev) => ({ ...prev, tokens: undefined, updatedAt: Date.now() }));
        break;
      }

      case "compaction.failed": {
        const id = "system:compaction";
        const data: SystemItem = {
          tone: "error",
          icon: "compact",
          title: "Context compaction failed",
          detail: event.error?.message,
        };
        patchTurn(turnId, (turn) => ({
          ...turn,
          items: upsertItem(turn.items, { id, kind: "system", data }),
        }));
        break;
      }

      case "memory.recalled": {
        const id = `system:memory-recall:${envelope.seq}`;
        const data: SystemItem = {
          tone: "info",
          icon: "memory",
          title: "Memory consulted",
          detail: `${event.entries ?? 0} saved note(s) injected into context`,
        };
        patchTurn(turnId, (turn) => ({
          ...turn,
          items: upsertItem(turn.items, { id, kind: "system", data }),
        }));
        break;
      }

      case "memory.written": {
        const id = `system:memory-write:${envelope.seq}`;
        const kindLabel =
          event.kind === "decision" ? "investment decision" : event.kind === "lesson" ? "lesson" : "note";
        const data: SystemItem = {
          tone: "done",
          icon: "memory",
          title: `Memory saved (${kindLabel})`,
          detail: "Stored in the cross-session memory folder for future conversations",
        };
        patchTurn(turnId, (turn) => ({
          ...turn,
          items: upsertItem(turn.items, { id, kind: "system", data }),
        }));
        break;
      }

      case "turn.completed": {
        patchTurn(turnId, (turn) => ({
          ...turn,
          status: "completed",
          answer: event.answer ?? turn.answer,
          sources: event.sources ?? turn.sources,
          usage: event.usage ?? turn.usage,
          durationMs: typeof event.durationMs === "number" ? event.durationMs : turn.durationMs,
        }));
        break;
      }

      case "turn.failed": {
        patchTurn(turnId, (turn) => ({
          ...turn,
          status: "failed",
          error: event.error?.message ?? "Agent run failed",
        }));
        break;
      }

      case "turn.cancelled": {
        patchTurn(turnId, (turn) =>
          turn.status === "running" ? { ...turn, status: "aborted" } : turn,
        );
        break;
      }

      default:
        break;
    }
  };

  const send = async () => {
    const question = draft.trim();
    if (!question || running) return;

    turnCounterRef.current += 1;
    const turnId = `turn_${Date.now().toString(36)}_${turnCounterRef.current.toString(36)}`;
    const turn: Turn = { id: turnId, question, status: "running", items: [], logs: [] };

    setTurns((prev) => [...prev, turn]);
    setDraft("");
    setRunning(true);
    stickRef.current = true;

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamAgentChat(
        {
          question,
          ...(sessionRef.current ? { resumeSessionId: sessionRef.current } : {}),
        },
        {
          onMeta: (meta) => {
            sessionRef.current = meta.sessionId;
            setSessionId(meta.sessionId);
            patchTurn(turnId, (t) => ({ ...t, sessionId: meta.sessionId }));
          },
          onAgent: (envelope) => handleEnvelope(turnId, envelope),
          onLog: (log) =>
            patchTurn(turnId, (t) => ({
              ...t,
              logs: [...t.logs.slice(-199), `[${log.stream}] ${log.text}`],
            })),
          onError: (error) =>
            patchTurn(turnId, (t) =>
              t.status === "running" ? { ...t, status: "failed", error: error.message } : t,
            ),
          onDone: (done) =>
            patchTurn(turnId, (t) => {
              if (t.status !== "running") return t;
              if (done.code === 0) return { ...t, status: "completed" };
              return {
                ...t,
                status: "failed",
                error:
                  t.error ??
                  `Agent process exited (code ${done.code}${done.signal ? `, signal ${done.signal}` : ""})`,
              };
            }),
        },
        controller.signal,
      );
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") {
        patchTurn(turnId, (t) => (t.status === "running" ? { ...t, status: "aborted" } : t));
      } else {
        patchTurn(turnId, (t) => ({
          ...t,
          status: "failed",
          error: cause instanceof Error ? cause.message : String(cause),
        }));
      }
    } finally {
      setRunning(false);
      abortRef.current = null;
      // Refresh the proposal map (not the orphan queue) when the run settles.
      api
        .listProposals({ status: "pending" })
        .then(mergeProposals)
        .catch(() => undefined);
    }
  };

  const stop = () => {
    abortRef.current?.abort();
  };

  const clearChat = () => {
    if (running) return;
    try {
      localStorage.removeItem(CHAT_STORE_KEY);
    } catch {
      // State still clears for this page if browser storage is unavailable.
    }
    sessionRef.current = undefined;
    turnCounterRef.current = 0;
    setTurns([]);
    setSessionId(null);
    setProposalMap(
      Object.fromEntries(Object.values(proposalMap).filter((proposal) => proposal.status === "pending").map((proposal) => [proposal.id, proposal])),
    );
    setDraft("");
    setMeter({});
    setCompactBanner(null);
    setMeterOpen(false);
  };

  const compactNow = async () => {
    const id = sessionRef.current ?? sessionId;
    if (!id || compacting || running) return;
    setCompacting(true);
    setCompactBanner(null);
    setMeterOpen(false);
    try {
      const result = await api.compactSession(id);
      if (result.status === "completed") {
        setCompactBanner({
          tone: "ok",
          text: `Context compacted — ${result.turns ?? 0} turn(s) summarized, ${result.kept ?? 0} latest kept. The next message runs on the compacted session.`,
        });
        // Occupancy is unknown until the next model step re-measures the replacement history.
        setMeter((prev) => ({ ...prev, tokens: undefined, updatedAt: Date.now() }));
      } else if (result.status === "skipped") {
        setCompactBanner({
          tone: "warn",
          text: `Nothing to compact yet: ${result.reason ?? "this session has too little history"}.`,
        });
      } else {
        setCompactBanner({ tone: "error", text: result.error?.message ?? "Compaction failed" });
      }
    } catch (cause) {
      setCompactBanner({ tone: "error", text: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setCompacting(false);
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  return (
    <aside className="agent-sidebar ai-surface" aria-label="AI research agent">
      <header className="agent-header">
        <div className="agent-title-row">
          <div className="agent-header-side">
            <button
              type="button"
              className={`agent-memory-btn ${memoryOpen ? "is-active" : ""}`}
              aria-pressed={memoryOpen}
              onClick={() => setMemoryOpen((open) => !open)}
              title="View and add cross-session memory notes"
            >
              <Database size={13} strokeWidth={2.2} />
              Memory
            </button>
            <span className={`conn-pill ${bootError ? "conn-bad" : "conn-ok"}`}>
              {sessionId ? `Session ${sessionId.slice(0, 12)}` : "New session"}
            </span>
            <button
              type="button"
              className="agent-clear"
              aria-label="Clear chat history"
              title="Clear chat history"
              onClick={clearChat}
              disabled={running || turns.length === 0}
            >
              <Trash2 size={13} />
            </button>
            {onClose ? (
              <button
                type="button"
                className="agent-close"
                aria-label="Close agent panel"
                onClick={onClose}
              >
                ✕
              </button>
            ) : null}
          </div>
        </div>
        {bootError ? <div className="notice notice-error">Failed to load pending proposals: {bootError}</div> : null}
      </header>

      <div className="agent-scroll" ref={scrollRef} onScroll={handleScroll}>
        <div className="agent-inner">
          {compactBanner ? (
            <div className={`compact-banner compact-${compactBanner.tone}`} role="status">
              <span>{compactBanner.text}</span>
              <button
                type="button"
                className="compact-banner-close"
                aria-label="Dismiss message"
                onClick={() => setCompactBanner(null)}
              >
                ✕
              </button>
            </div>
          ) : null}

          {orphanProposals.length > 0 ? (
            <section className="orphan-queue">
              <h3>Pending proposals (created before this panel loaded)</h3>
              {orphanProposals.map((p) => (
                <ProposalCard
                  key={p.id}
                  proposal={proposalMap[p.id] ?? p}
                  onApprove={handleApprove}
                  onDismiss={handleDismiss}
                />
              ))}
            </section>
          ) : null}

          {turns.length === 0 ? <EmptyState onPick={setDraft} /> : null}

          {turns.map((turn) => (
            <TurnView
              key={turn.id}
              turn={turn}
              proposalMap={proposalMap}
              onApprove={handleApprove}
              onDismiss={handleDismiss}
            />
          ))}
        </div>
      </div>

      <ContextMeter
        meter={meter}
        running={running}
        compacting={compacting}
        canCompact={Boolean(sessionId)}
        open={meterOpen}
        onToggle={() => setMeterOpen((v) => !v)}
        onCompact={() => void compactNow()}
      />

      {memoryOpen ? <MemoryPanel onClose={() => setMemoryOpen(false)} /> : null}

      <footer className="composer">
        <div className="composer-inner">
          <div className="composer-box">
            <textarea
              ref={textareaRef}
              rows={2}
              placeholder="Ask the agent…  Enter to send · Shift+Enter for a new line"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={handleKeyDown}
            />
            {running ? (
              <button type="button" className="stop-btn" onClick={stop}>
                Stop
              </button>
            ) : (
              <button type="button" className="send-btn" onClick={() => void send()} disabled={!draft.trim()}>
                Send
              </button>
            )}
          </div>
        </div>
      </footer>
    </aside>
  );
}

function EmptyState({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="agent-empty">
      <div className="agent-empty-logo">
        Trading<span>Agents</span>
      </div>
      <h3>Chat with the AI Research Agent</h3>
      <p>
        It researches with Yahoo market data and your local paper account.
        <br />
        For trades it only creates proposals — you review the side, size and rationale, then
        approve. Zero real money, always a simulated account.
      </p>
      <div className="agent-empty-chips">
        {SUGGESTIONS.map((suggestion) => (
          <button key={suggestion} type="button" className="chip chip-lg" onClick={() => onPick(suggestion)}>
            {suggestion}
          </button>
        ))}
      </div>
    </div>
  );
}

interface TurnViewProps {
  turn: Turn;
  proposalMap: Record<string, AgentProposal>;
  onApprove: (proposal: AgentProposal) => Promise<ApproveProposalResult>;
  onDismiss: (proposal: AgentProposal) => Promise<AgentProposal>;
}

function TurnView({ turn, proposalMap, onApprove, onDismiss }: TurnViewProps) {
  // Non-text timeline entries become Trace rows; streamed text is rendered as
  // Markdown while the turn runs, then replaced by the authoritative answer.
  const processItems = turn.items.filter((item) => item.kind !== "text");
  const liveText = turn.items
    .filter((item): item is Extract<TimelineItem, { kind: "text" }> => item.kind === "text")
    .map((item) => item.data.text)
    .join("\n\n");
  const showThinking = turn.status === "running" && processItems.length === 0 && !liveText;

  return (
    <section className="turn ai-turn">
      <Message align="end">
        <MessageContent>
          <Bubble align="end" variant="muted">
            <BubbleContent>{turn.question}</BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>

      <Message>
        <MessageContent className="gap-3">
          {processItems.length > 0 ? (
            <Trace className="agent-trace">
              {processItems.map((item) => {
                if (item.kind === "agent") {
                  return <AgentTraceRow key={item.id} item={item} />;
                }
                if (item.kind === "plan") {
                  return <PlanTraceRow key={item.id} item={item} />;
                }
                if (item.kind === "system") {
                  return <SystemTraceRow key={item.id} item={item} />;
                }
                if (item.kind === "notice") {
                  return (
                    <div className={`notice notice-${item.data.level}`} key={item.id}>
                      {item.data.text}
                      {item.data.code ? <span className="notice-code">{item.data.code}</span> : null}
                    </div>
                  );
                }
                return (
                  <ToolTraceRow
                    key={item.id}
                    item={item}
                    proposalMap={proposalMap}
                    onApprove={onApprove}
                    onDismiss={onDismiss}
                  />
                );
              })}
            </Trace>
          ) : null}

          {showThinking ? (
            <Trace className="agent-trace">
              <TraceLine status="running">
                <TraceIcon>
                  <LoaderCircle className="animate-spin" />
                </TraceIcon>
                <TraceTitle>Thinking, gathering evidence, or delegating to specialists…</TraceTitle>
              </TraceLine>
            </Trace>
          ) : null}

          {liveText && turn.status !== "completed" ? (
            <Markdown text={liveText} streaming={turn.status === "running"} />
          ) : null}

          {turn.answer ? (
            <div className="ai-answer">
              <Markdown text={numberAnswer(turn.answer, turn.sources)} />
            </div>
          ) : null}

          {turn.sources && turn.sources.length > 0 ? (
            <div className="sources">
              <div className="sources-title">Sources ({turn.sources.length})</div>
              {turn.sources.map((source) => (
                <div className="source-line" key={source.id}>
                  <span className="source-n">[{source.n}]</span>
                  <span className="source-text">
                    {source.tool}
                    {source.label ? ` · ${source.label}` : ""} — {source.source}
                    {source.asOf ? ` (as of ${source.asOf})` : ""}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          {turn.status === "failed" && turn.error ? (
            <div className="notice notice-error">Run failed: {turn.error}</div>
          ) : null}
          {turn.status === "aborted" ? (
            <div className="notice notice-warn">
              Run stopped and the CLI subprocess was terminated. Created proposals can still be
              approved.
            </div>
          ) : null}

          <div className="turn-meta">
            <span className={`turn-status status-${turn.status}`}>{STATUS_LABEL[turn.status]}</span>
            {turn.usage ? (
              <span>
                In {turn.usage.inputTokens} · Out {turn.usage.outputTokens} tokens
                {typeof turn.usage.reasoningTokens === "number"
                  ? ` · reasoning ${turn.usage.reasoningTokens}`
                  : ""}
              </span>
            ) : null}
            {typeof turn.durationMs === "number" ? <span>Duration {formatDuration(turn.durationMs)}</span> : null}
            {turn.sessionId ? <span title={turn.sessionId}>session {turn.sessionId.slice(0, 14)}</span> : null}
          </div>

          {turn.logs.length > 0 ? (
            <details className="logs-box">
              <summary>Engine / subprocess logs ({turn.logs.length})</summary>
              {turn.logs.map((line, index) => (
                <div className="log-line" key={index}>
                  {line}
                </div>
              ))}
            </details>
          ) : null}
        </MessageContent>
      </Message>
    </section>
  );
}

/** Agent / specialist delegation row. Expands to the full report when present. */
function AgentTraceRow({ item }: { item: Extract<TimelineItem, { kind: "agent" }> }) {
  const d = item.data;
  const running = d.status === "running";
  const [open, setOpen] = useState<boolean | undefined>(undefined);

  const line = (
    <TraceLine status={d.status === "failed" ? "error" : running ? "running" : undefined}>
      <TraceIcon>
        {running ? (
          <LoaderCircle className="animate-spin" />
        ) : d.status === "failed" ? (
          <CircleX />
        ) : (
          <Brain />
        )}
      </TraceIcon>
      <TraceTitle>
        {d.label}
        {d.tier ? ` · ${d.tier === "deep" ? "Deep" : "Quick"}` : ""}
      </TraceTitle>
      {d.model ? <TraceDescription>{d.model}</TraceDescription> : null}
      <TraceDescription>{running ? "Running" : d.status === "done" ? "Done" : "Failed"}</TraceDescription>
    </TraceLine>
  );

  if (!d.report) return line;

  return (
    <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <div className="ai-trace-text">{d.report}</div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** Research plan row with per-step status; open by default while running. */
function PlanTraceRow({ item }: { item: Extract<TimelineItem, { kind: "plan" }> }) {
  const steps = item.data.steps;
  const doneCount = steps.filter((step) => step.status === "done").length;
  const [open, setOpen] = useState(true);

  return (
    <TraceCollapsible open={open} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>
        <TraceLine>
          <TraceIcon>
            <ListChecks />
          </TraceIcon>
          <TraceTitle>Research plan</TraceTitle>
          <TraceDescription>
            {doneCount}/{steps.length} done
          </TraceDescription>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <div className="plan-card plan-card-flat">
          {steps.map((step, index) => (
            <div key={`${step.text}-${index}`} className={`plan-step step-${step.status}`}>
              <span className="plan-icon">
                {step.status === "done" ? (
                  "✓"
                ) : step.status === "active" ? (
                  <span className="spinner spinner-xs" />
                ) : step.status === "skipped" ? (
                  "–"
                ) : (
                  "○"
                )}
              </span>
              <span>{step.text}</span>
            </div>
          ))}
        </div>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

interface ToolTraceRowProps {
  item: Extract<TimelineItem, { kind: "tool" }>;
  proposalMap: Record<string, AgentProposal>;
  onApprove: (proposal: AgentProposal) => Promise<ApproveProposalResult>;
  onDismiss: (proposal: AgentProposal) => Promise<AgentProposal>;
}

/** Tool call row: args / result / error / approval proposals live in the drawer. */
function ToolTraceRow({ item, proposalMap, onApprove, onDismiss }: ToolTraceRowProps) {
  const d = item.data;
  const running = d.status === "running";
  const failed = d.status === "failed";
  const [open, setOpen] = useState<boolean | undefined>(undefined);
  // Keep the drawer open while the tool runs and whenever it produced an
  // approval proposal, so the Approve / Dismiss actions stay discoverable.
  const keepOpen = running || d.proposalIds.length > 0;

  const line = (
    <TraceLine status={failed ? "error" : running ? "running" : undefined}>
      <TraceIcon>
        {running ? (
          <LoaderCircle className="animate-spin" />
        ) : failed ? (
          <CircleX />
        ) : (
          <Wrench />
        )}
      </TraceIcon>
      <TraceTitle>
        {d.name}
        {d.label && d.label !== d.name ? ` · ${d.label}` : ""}
      </TraceTitle>
      <TraceDescription>{running ? "Running" : failed ? "Failed" : "Done"}</TraceDescription>
    </TraceLine>
  );

  const hasDetails = Boolean(
    d.argsText || d.summary || d.errorMessage || d.proposalIds.length > 0
  );
  if (!hasDetails) return line;

  return (
    <TraceCollapsible open={open ?? keepOpen} onOpenChange={setOpen}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        {d.argsText ? <pre className="ai-trace-code">{d.argsText}</pre> : null}
        {d.summary ? <div className="ai-trace-text">{d.summary}</div> : null}
        {failed && d.errorMessage ? <div className="tool-error">{d.errorMessage}</div> : null}
        {d.proposalIds.map((id) => {
          const proposal = proposalMap[id];
          return proposal ? (
            <ProposalCard
              key={id}
              proposal={proposal}
              onApprove={onApprove}
              onDismiss={onDismiss}
            />
          ) : null;
        })}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
}

/** Non-interactive system row: context compaction lifecycle and memory read/write events. */
function SystemTraceRow({ item }: { item: Extract<TimelineItem, { kind: "system" }> }) {
  const d = item.data;
  const running = d.tone === "running";
  return (
    <TraceLine status={d.tone === "error" ? "error" : running ? "running" : undefined}>
      <TraceIcon>
        {running ? (
          <LoaderCircle className="animate-spin" />
        ) : d.icon === "memory" ? (
          <Brain />
        ) : (
          <Database />
        )}
      </TraceIcon>
      <TraceTitle>{d.title}</TraceTitle>
      {d.detail ? <TraceDescription>{d.detail}</TraceDescription> : null}
    </TraceLine>
  );
}

interface ContextMeterProps {
  meter: MeterState;
  running: boolean;
  compacting: boolean;
  canCompact: boolean;
  open: boolean;
  onToggle: () => void;
  onCompact: () => void;
}

/** Thin context-window occupancy bar pinned above the composer, with a details popover. */
function ContextMeter({
  meter,
  running,
  compacting,
  canCompact,
  open,
  onToggle,
  onCompact,
}: ContextMeterProps) {
  const ratio =
    typeof meter.window === "number" && typeof meter.tokens === "number" && meter.window > 0
      ? Math.min(1, meter.tokens / meter.window)
      : null;
  const percent = ratio === null ? null : ratio * 100;
  const tone = ratio === null ? "ok" : meterTone(ratio);
  const compactDisabled = !canCompact || compacting || running;

  return (
    <div className="context-meter-dock">
      <div className="context-meter-row">
        <button
          type="button"
          className="context-meter-summary"
          onClick={onToggle}
          aria-expanded={open}
          title="Context window usage and compaction"
        >
          <span className={`context-meter-dot dot-${tone}`} />
          <span className="context-meter-label">Context</span>
          <span className="context-meter-track">
            <span
              className={`context-meter-fill fill-${tone}`}
              style={{ width: percent === null ? "0%" : `${Math.max(3, percent)}%` }}
            />
          </span>
          <span className="context-meter-value">
            {formatTokens(meter.tokens)}
            {meter.window ? ` / ${formatTokens(meter.window)}` : ""}
          </span>
        </button>
        <button
          type="button"
          className="compact-now-btn"
          onClick={onCompact}
          disabled={compactDisabled}
          title={
            canCompact
              ? "Summarize this session now to free context space"
              : "Send one message first to create a session"
          }
        >
          {compacting ? <LoaderCircle className="animate-spin" size={12} /> : <Database size={12} />}
          {compacting ? "Compacting…" : "Compact now"}
        </button>
      </div>

      {open ? (
        <div className="context-meter-pop">
          <div className="meter-pop-grid">
            <div>
              <span className="meter-pop-k">Model</span>
              <span className="meter-pop-v">{meter.model ?? "—"}</span>
            </div>
            <div>
              <span className="meter-pop-k">Window</span>
              <span className="meter-pop-v">{meter.window ? `${meter.window.toLocaleString()} tokens` : "Unknown"}</span>
            </div>
            <div>
              <span className="meter-pop-k">Last prompt</span>
              <span className="meter-pop-v">
                {typeof meter.tokens === "number" ? `${meter.tokens.toLocaleString()} tokens` : "Pending next step"}
              </span>
            </div>
            <div>
              <span className="meter-pop-k">Prompt cache read</span>
              <span className="meter-pop-v">
                {typeof meter.cacheRead === "number" ? `${meter.cacheRead.toLocaleString()} tokens` : "—"}
              </span>
            </div>
          </div>
          <p className="meter-pop-hint">
            The engine automatically summarizes older turns once history passes half the window. Use{" "}
            <strong>Compact now</strong> to do it immediately; the full conversation stays in the session
            file and only the model context is summarized.
          </p>
          <button type="button" className="compact-now-btn compact-now-block" onClick={onCompact} disabled={compactDisabled}>
            {compacting ? <LoaderCircle className="animate-spin" size={13} /> : <Database size={13} />}
            {compacting ? "Compacting session…" : "Compact this session now"}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Slide-over panel listing cross-session memory notes / decisions / lessons and adding notes. */
function MemoryPanel({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<MemoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.getMemory());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const save = async () => {
    const text = note.trim();
    if (text.length < 3 || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.addMemoryNote(text);
      setNote("");
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2500);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  };

  const notes = [...(data?.notes ?? [])].reverse();
  const decisions = [...(data?.decisions ?? [])].reverse();
  const lessons = [...(data?.lessons ?? [])].reverse();

  return (
    <div className="memory-panel" role="dialog" aria-label="Long-term memory">
      <div className="memory-panel-head">
        <div>
          <h3>Long-term memory</h3>
          <p>
            Append-only notes shared across every session. New notes are injected into the next agent
            turn; the agent also writes its own decisions and lessons here.
          </p>
        </div>
        <button type="button" className="agent-close" aria-label="Close memory panel" onClick={onClose}>
          ✕
        </button>
      </div>

      <div className="memory-add">
        <textarea
          rows={3}
          maxLength={300}
          placeholder="Remember a durable preference or fact, e.g. “I prefer concise bullet answers and avoid pharma stocks.”"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <div className="memory-add-row">
          <span className="memory-count">{note.length}/300</span>
          <button
            type="button"
            className="memory-save-btn"
            onClick={() => void save()}
            disabled={note.trim().length < 3 || saving}
          >
            {saving ? "Saving…" : justSaved ? "Saved ✓" : "Save note"}
          </button>
        </div>
      </div>

      <div className="memory-list">
        {loading ? <div className="memory-state">Loading memory…</div> : null}
        {error ? <div className="notice notice-error">{error}</div> : null}
        {!loading && !error && notes.length === 0 && decisions.length === 0 && lessons.length === 0 ? (
          <div className="memory-state">No memories yet. Save a note above or let the agent record decisions.</div>
        ) : null}

        {notes.length > 0 ? (
          <section className="memory-section">
            <h4>Notes ({notes.length})</h4>
            {notes.map((entry, index) => (
              <article className="memory-note-card" key={`note-${index}`}>
                <p>{String(entry.text ?? "")}</p>
                <span className="memory-meta">{String(entry.recorded ?? "")}</span>
              </article>
            ))}
          </section>
        ) : null}

        {decisions.length > 0 ? (
          <section className="memory-section">
            <h4>Investment decisions ({decisions.length})</h4>
            {decisions.map((entry, index) => (
              <DecisionCard key={`decision-${index}`} entry={entry} />
            ))}
          </section>
        ) : null}

        {lessons.length > 0 ? (
          <section className="memory-section">
            <h4>Lessons ({lessons.length})</h4>
            {lessons.map((entry, index) => (
              <article className="memory-lesson-card" key={`lesson-${index}`}>
                <p>{String(entry.text ?? "")}</p>
                <span className="memory-meta">{String(entry.recorded ?? "")}</span>
              </article>
            ))}
          </section>
        ) : null}
      </div>
    </div>
  );
}

function DecisionCard({ entry }: { entry: Record<string, unknown> }) {
  const rating = typeof entry.rating === "string" ? entry.rating : null;
  return (
    <article className="memory-decision-card">
      <div className="memory-decision-head">
        <strong>{String(entry.instrument ?? "Unknown")}</strong>
        {rating ? <span className={`memory-rating rating-${rating.toLowerCase()}`}>{rating}</span> : null}
        {entry.horizon ? <span className="memory-meta">{String(entry.horizon)}</span> : null}
      </div>
      {entry.thesis ? <p>{String(entry.thesis)}</p> : null}
      <span className="memory-meta">
        {entry.effective ? `Effective ${String(entry.effective)}` : ""}
        {entry.model ? ` · ${String(entry.model)}` : ""}
      </span>
    </article>
  );
}
