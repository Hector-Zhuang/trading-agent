export type Side = "buy" | "sell";
export type OrderType = "market" | "limit";
export type OrderStatus = "open" | "filled" | "cancelled" | "rejected";

export interface AccountDto {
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

export interface PositionDto {
  symbol: string;
  quantity: number;
  avgCost: number;
  lastPrice: number;
  marketValue: number;
  unrealizedPnl: number;
  unrealizedPnlPercent: number;
  weight: number;
}

export interface OrderDto {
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

export interface TradeDto {
  id: string;
  orderId: string;
  symbol: string;
  side: Side;
  quantity: number;
  price: number;
  fee: number;
  createdAt: string;
}

/** Raw SQLite row shapes (snake_case). */
export interface AccountRow {
  id: number;
  name: string;
  cash: number;
  initial_cash: number;
  created_at: string;
}

export interface OrderRow {
  id: string;
  symbol: string;
  side: Side;
  type: OrderType;
  quantity: number;
  limit_price: number | null;
  status: OrderStatus;
  filled_quantity: number;
  avg_fill_price: number | null;
  reject_reason: string | null;
  created_at: string;
  updated_at: string;
  filled_at: string | null;
}

export interface TradeRow {
  id: string;
  order_id: string;
  symbol: string;
  side: Side;
  quantity: number;
  price: number;
  fee: number;
  created_at: string;
}

// -------------------------------------------------------- conditional orders

export type ConditionalKind = "stop_loss" | "take_profit" | "trailing_stop";
export type TriggerMode = "below" | "above";
export type ConditionalStatus = "active" | "triggered" | "cancelled" | "failed";

export interface ConditionalOrderDto {
  id: string;
  symbol: string;
  side: Side;
  kind: ConditionalKind;
  triggerMode: TriggerMode;
  /** Fixed trigger; for trailing stops this is the latest derived stop price. */
  triggerPrice: number | null;
  trailingPct: number | null;
  /** Highest observed quote since activation (trailing stops only). */
  peakPrice: number | null;
  quantity: number;
  status: ConditionalStatus;
  orderId: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  triggeredAt: string | null;
}

export interface ConditionalOrderRow {
  id: string;
  symbol: string;
  side: Side;
  kind: ConditionalKind;
  trigger_mode: TriggerMode;
  trigger_price: number | null;
  trailing_pct: number | null;
  peak_price: number | null;
  quantity: number;
  status: ConditionalStatus;
  order_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  triggered_at: string | null;
}

export interface PositionRow {
  symbol: string;
  quantity: number;
  avg_cost: number;
  realized_pnl: number;
  updated_at: string;
}
