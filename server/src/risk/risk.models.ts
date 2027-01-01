/**
 * Origin of an order request. The controller-facing API always uses "manual";
 * internal automated call sites pass their trusted origin so the automation
 * switch can gate strategy/conditional activity independently of the UI.
 */
export type OrderOrigin = "manual" | "conditional" | "strategy" | "agent";

export type RiskState = "ok" | "automation_paused" | "circuit" | "killed";

export interface RiskSettingsRow {
  id: number;
  kill_switch: number;
  automation_enabled: number;
  max_order_notional: number;
  max_daily_loss_pct: number;
  circuit_tripped: number;
  trip_reason: string | null;
  tripped_at: string | null;
  day_key: string | null;
  day_start_equity: number | null;
  last_equity: number | null;
  last_equity_at: string | null;
  updated_at: string;
}

export interface RiskStatusDto {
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
