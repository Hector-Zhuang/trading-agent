export type AssetClass = "crypto" | "stock" | "etf" | "index" | "other";

export interface Quote {
  symbol: string;
  name: string;
  currency: string | null;
  price: number;
  previousClose: number | null;
  open: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  volume: number | null;
  change: number;
  changePercent: number;
  marketState: string | null;
  assetClass?: AssetClass;
  source: "yahoo";
  quotedAt: string | null;
}

export interface QuotesResponse {
  quotes: Quote[];
  errors: { symbol: string; message: string }[];
}

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number | null;
}

export interface CandlesResponse {
  symbol: string;
  interval: string;
  points: CandlePoint[];
}

export type Side = "buy" | "sell";
export type OrderType = "market" | "limit";
export type OrderStatus = "open" | "filled" | "cancelled" | "rejected";

export interface Account {
  id: number;
  name: string;
  cash: number;
  initialCash: number;
  marketValue: number;
  equity: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  realizedPnl: number;
  missingQuotes: string[];
  createdAt: string;
}

export interface Position {
  symbol: string;
  quantity: number;
  avgCost: number;
  lastPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  weight: number;
}

export interface Order {
  id: string;
  symbol: string;
  side: Side;
  type: OrderType;
  quantity: number;
  limitPrice: number | null;
  status: OrderStatus;
  filledQuantity: number;
  avgFillPrice: number | null;
  rejectReason: string | null;
  createdAt: string;
  updatedAt: string;
  filledAt: string | null;
}

export interface Trade {
  id: string;
  orderId: string;
  symbol: string;
  side: Side;
  quantity: number;
  price: number;
  fee: number;
  createdAt: string;
}

export interface CreateOrderPayload {
  symbol: string;
  side: Side;
  type: OrderType;
  quantity: number;
  limitPrice?: number;
}

// ------------------------------------------------------------ conditional rules

export type ConditionalKind = "stop_loss" | "take_profit" | "trailing_stop";
export type ConditionalStatus = "active" | "triggered" | "cancelled" | "failed";

export interface ConditionalOrder {
  id: string;
  symbol: string;
  side: Side;
  kind: ConditionalKind;
  triggerMode: "below" | "above";
  triggerPrice: number | null;
  trailingPct: number | null;
  peakPrice: number | null;
  quantity: number;
  status: ConditionalStatus;
  orderId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  triggeredAt: string | null;
}

export interface CreateConditionalOrderPayload {
  symbol: string;
  kind: ConditionalKind;
  quantity: number;
  triggerPrice?: number;
  trailingPct?: number;
}

// --------------------------------------------------------------- Agent bridge

export type ProposalStatus = "pending" | "approved" | "dismissed" | "expired";

export interface AgentProposal {
  id: string;
  sessionId: string | null;
  toolCallId: string | null;
  symbol: string;
  side: Side;
  type: OrderType;
  quantity: number;
  limitPrice: number | null;
  rationale: string | null;
  status: ProposalStatus;
  orderId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface AgentSource {
  n: number;
  id: string;
  tool: string;
  label: string;
  subject?: string;
  source: string;
  asOf?: string;
}

export interface AgentUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** Loose view of `EventEnvelope.event`; only fields the timeline renders are typed. */
export interface AgentEvent {
  type: string;
  text?: string;
  agent?: string;
  label?: string;
  tier?: string;
  model?: string;
  call?: string;
  report?: string;
  name?: string;
  args?: unknown;
  kind?: string;
  summary?: string;
  chars?: number;
  source?: string;
  evidence?: string;
  asOf?: string;
  error?: { kind: string; message: string; hint?: string; code?: string };
  steps?: { text: string; status: string }[];
  level?: string;
  code?: string;
  answer?: string;
  sources?: AgentSource[];
  usage?: AgentUsage;
  durationMs?: number;
  question?: string;
  mode?: string;
  // session.started
  contextWindow?: number;
  // compaction.started / completed / failed
  turns?: number;
  kept?: number;
  tokensBefore?: number;
  // memory.recalled / memory.written
  entries?: number;
}

// --------------------------------------------------------------- Memory

export interface MemoryNote {
  kind?: string;
  text?: string;
  recorded?: string;
  session?: string;
  turn?: string;
  [key: string]: unknown;
}

export interface MemoryDecision {
  kind?: string;
  [key: string]: unknown;
}

export interface MemoryResponse {
  notes: MemoryNote[];
  decisions: MemoryDecision[];
  lessons: MemoryDecision[];
}

export interface CompactResult {
  status: "completed" | "skipped" | "failed";
  turns?: number;
  kept?: number;
  reason?: string;
  error?: { kind?: string; message: string };
  events?: unknown[];
}

export interface AgentEnvelope {
  v: number;
  seq: number;
  ts: string;
  session: string;
  turn?: string;
  run?: string;
  parent?: string;
  event: AgentEvent;
}

export interface ApproveProposalResult {
  proposal: AgentProposal;
  orderId: string;
  status: string;
}

// --------------------------------------------------------------- Watchlist

export type WatchlistSource = "seed" | "migration" | "manual" | "agent";

export interface WatchlistItem {
  symbol: string;
  source: WatchlistSource | string;
  createdAt: string;
}

export interface WatchlistRemoveResult {
  symbol: string;
  removed: boolean;
}

export interface SymbolSearchResult {
  symbol: string;
  name: string;
  exchange: string | null;
  quoteType: string | null;
  sector: string | null;
  industry: string | null;
}

export interface SymbolSearchResponse {
  query: string;
  count: number;
  results: SymbolSearchResult[];
}

// ------------------------------------------------------------ phase 10: risk

export type RiskState = "ok" | "automation_paused" | "circuit" | "killed";

export interface RiskStatus {
  killSwitch: boolean;
  automationEnabled: boolean;
  maxOrderNotional: number;
  maxDailyLossPct: number;
  circuitTripped: boolean;
  tripReason: string | null;
  trippedAt: string | null;
  dayKey: string | null;
  dayStartEquity: number | null;
  lastEquity: number | null;
  lastEquityAt: string | null;
  dailyPnl: number | null;
  dailyPnlPct: number | null;
  state: RiskState;
}

export interface UpdateRiskSettingsPayload {
  killSwitch?: boolean;
  automationEnabled?: boolean;
  maxOrderNotional?: number;
  maxDailyLossPct?: number;
}

// ------------------------------------------------------ phase 10: automation

export type StrategyKind = "dca" | "rebalance";

export interface DcaParams {
  symbol: string;
  amountUsd: number;
}

export interface RebalanceTarget {
  symbol: string;
  targetWeightPct: number;
}

export interface RebalanceParams {
  targets: RebalanceTarget[];
  thresholdPct: number;
}

export type StrategyParams = DcaParams | RebalanceParams;

export interface AutomationStrategy {
  id: string;
  kind: StrategyKind;
  name: string;
  enabled: boolean;
  runEverySeconds: number;
  params: StrategyParams;
  nextRunAt: string;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAutomationStrategyPayload {
  kind: StrategyKind;
  name?: string;
  enabled?: boolean;
  runEverySeconds: number;
  params: Record<string, unknown>;
}

export interface StrategyAction {
  kind: "order" | "skip";
  side?: "buy" | "sell";
  symbol?: string;
  quantity?: number;
  price?: number;
  notionalUsd?: number;
  orderId?: string;
  reason?: string;
  error?: string;
}

export interface AutomationRun {
  id: string;
  strategyId: string;
  strategyName?: string;
  trigger: "schedule" | "manual";
  status: "success" | "failed" | "skipped";
  actions: StrategyAction[];
  summary: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}
