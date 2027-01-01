export type StrategyKind = "dca" | "rebalance";
export type StrategyRunTrigger = "schedule" | "manual";
export type StrategyRunStatus = "success" | "failed" | "skipped";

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

export interface AutomationStrategyDto {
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

export interface AutomationRunDto {
  id: string;
  strategyId: string;
  strategyName?: string;
  trigger: StrategyRunTrigger;
  status: StrategyRunStatus;
  actions: StrategyAction[];
  summary: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string;
}

export interface StrategyRow {
  id: string;
  kind: StrategyKind;
  name: string;
  enabled: number;
  run_every_seconds: number;
  params_json: string;
  next_run_at: string;
  last_run_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RunRow {
  id: string;
  strategy_id: string;
  trigger: StrategyRunTrigger;
  status: StrategyRunStatus;
  actions_json: string | null;
  summary: string | null;
  error: string | null;
  started_at: string;
  finished_at: string;
}
