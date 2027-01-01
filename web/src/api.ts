import type {
  Account,
  AgentProposal,
  ApproveProposalResult,
  AutomationRun,
  AutomationStrategy,
  CandlesResponse,
  CompactResult,
  ConditionalOrder,
  CreateAutomationStrategyPayload,
  CreateConditionalOrderPayload,
  CreateOrderPayload,
  MemoryResponse,
  Order,
  Position,
  ProposalStatus,
  Quote,
  QuotesResponse,
  RiskStatus,
  SymbolSearchResponse,
  Trade,
  UpdateRiskSettingsPayload,
  WatchlistItem,
  WatchlistRemoveResult,
} from "./types";

const BASE = "/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
  } catch {
    throw new Error("Cannot reach the backend service — make sure the server is running on port 3101");
  }

  if (!response.ok) {
    let message = `Request failed (HTTP ${response.status})`;
    try {
      const body = (await response.json()) as { message?: string | string[] };
      if (body.message) {
        message = Array.isArray(body.message) ? body.message.join("; ") : body.message;
      }
    } catch {
      // keep the HTTP status message
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export const api = {
  health: () => request<{ ok: boolean }>("/health"),

  quote: (symbol: string) => request<Quote>(`/market/quote/${encodeURIComponent(symbol)}`),

  quotes: (symbols: string[]) =>
    request<QuotesResponse>(`/market/quotes?symbols=${encodeURIComponent(symbols.join(","))}`),

  candles: (symbol: string, range: string) =>
    request<CandlesResponse>(`/market/candles/${encodeURIComponent(symbol)}?range=${range}`),

  searchSymbols: (query: string, limit = 8) =>
    request<SymbolSearchResponse>(
      `/market/search?q=${encodeURIComponent(query)}&limit=${limit}`,
    ),

  watchlist: () => request<WatchlistItem[]>("/watchlist"),

  addWatchlist: (symbol: string, source: "manual" | "agent" | "migration" = "manual") =>
    request<WatchlistItem>("/watchlist", {
      method: "POST",
      body: JSON.stringify({ symbol, source }),
    }),

  addWatchlistBulk: (symbols: string[], source: "migration" | "manual" = "migration") =>
    request<WatchlistItem[]>("/watchlist/bulk", {
      method: "POST",
      body: JSON.stringify({ symbols, source }),
    }),

  removeWatchlist: (symbol: string) =>
    request<WatchlistRemoveResult>(`/watchlist/${encodeURIComponent(symbol)}`, {
      method: "DELETE",
    }),

  account: () => request<Account>("/account"),
  positions: () => request<Position[]>("/positions"),
  orders: (status?: string) => request<Order[]>(`/orders${status ? `?status=${status}` : ""}`),
  trades: () => request<Trade[]>("/trades"),

  placeOrder: (payload: CreateOrderPayload) =>
    request<Order>("/orders", { method: "POST", body: JSON.stringify(payload) }),

  cancelOrder: (id: string) => request<Order>(`/orders/${encodeURIComponent(id)}/cancel`, { method: "POST" }),

  conditionalOrders: (status?: string) =>
    request<ConditionalOrder[]>(`/conditional-orders${status ? `?status=${status}` : ""}`),

  createConditionalOrder: (payload: CreateConditionalOrderPayload) =>
    request<ConditionalOrder>("/conditional-orders", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  cancelConditionalOrder: (id: string) =>
    request<ConditionalOrder>(`/conditional-orders/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
    }),

  resetAccount: () => request<Account>("/account/reset", { method: "POST" }),

  listProposals: (filter?: {
    sessionId?: string;
    status?: ProposalStatus;
    toolCallId?: string;
  }) => {
    const params = new URLSearchParams();
    if (filter?.sessionId) params.set("sessionId", filter.sessionId);
    if (filter?.status) params.set("status", filter.status);
    if (filter?.toolCallId) params.set("toolCallId", filter.toolCallId);
    const qs = params.toString();
    return request<AgentProposal[]>(`/agent/proposals${qs ? `?${qs}` : ""}`);
  },

  approveProposal: (id: string) =>
    request<ApproveProposalResult>(`/agent/proposals/${encodeURIComponent(id)}/approve`, {
      method: "POST",
    }),

  dismissProposal: (id: string) =>
    request<AgentProposal>(`/agent/proposals/${encodeURIComponent(id)}/dismiss`, {
      method: "POST",
    }),

  getMemory: () => request<MemoryResponse>("/agent/memory"),

  addMemoryNote: (text: string) =>
    request<{ kind: string; text: string; recorded: string }>("/agent/memory/notes", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),

  compactSession: (sessionId: string) =>
    request<CompactResult>(`/agent/sessions/${encodeURIComponent(sessionId)}/compact`, {
      method: "POST",
    }),

  // ---------------------------------------------------------------- risk
  riskStatus: () => request<RiskStatus>("/risk/status"),

  updateRiskSettings: (payload: UpdateRiskSettingsPayload) =>
    request<RiskStatus>("/risk/settings", { method: "PATCH", body: JSON.stringify(payload) }),

  resetRiskCircuit: () => request<RiskStatus>("/risk/circuit/reset", { method: "POST" }),

  // ---------------------------------------------------------- automation
  automationStrategies: () => request<AutomationStrategy[]>("/automation/strategies"),

  createAutomationStrategy: (payload: CreateAutomationStrategyPayload) =>
    request<AutomationStrategy>("/automation/strategies", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateAutomationStrategy: (id: string, payload: Partial<CreateAutomationStrategyPayload>) =>
    request<AutomationStrategy>(`/automation/strategies/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteAutomationStrategy: (id: string) =>
    request<{ ok: true; id: string }>(`/automation/strategies/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  runAutomationStrategy: (id: string) =>
    request<AutomationRun>(`/automation/strategies/${encodeURIComponent(id)}/run`, { method: "POST" }),

  automationRuns: (strategyId?: string) =>
    request<AutomationRun[]>(
      `/automation/runs${strategyId ? `?strategyId=${encodeURIComponent(strategyId)}` : ""}`,
    ),
};
