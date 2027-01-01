import { useEffect, useState } from "react";
import type {
  ConditionalKind,
  ConditionalOrder,
  CreateConditionalOrderPayload,
  Order,
  Position,
  Quote,
  Trade,
} from "../types";
import { fmtMoney, fmtPercent, fmtAssetPrice, fmtQtyFor, fmtTime, pnlClass } from "../format";

type Tab = "positions" | "open" | "conditional" | "orders" | "trades";

export interface ExitPick {
  symbol: string;
  n: number;
}

interface BottomPanelProps {
  positions: Position[];
  orders: Order[];
  trades: Trade[];
  conditionals: ConditionalOrder[];
  quotes: Record<string, Quote>;
  onCancel: (id: string) => void;
  cancellingId: string | null;
  onCreateConditional: (payload: CreateConditionalOrderPayload) => Promise<void>;
  onCancelConditional: (id: string) => void;
  cancellingConditionalId: string | null;
}

const TABS: { key: Tab; label: string }[] = [
  { key: "positions", label: "Positions" },
  { key: "open", label: "Open orders" },
  { key: "conditional", label: "Stops / TP" },
  { key: "orders", label: "All orders" },
  { key: "trades", label: "Fills" },
];

export function BottomPanel({
  positions,
  orders,
  trades,
  conditionals,
  quotes,
  onCancel,
  cancellingId,
  onCreateConditional,
  onCancelConditional,
  cancellingConditionalId,
}: BottomPanelProps) {
  const [tab, setTab] = useState<Tab>("positions");
  const [exitPick, setExitPick] = useState<ExitPick | null>(null);
  const openOrders = orders.filter((o) => o.status === "open");
  const activeConditionals = conditionals.filter((c) => c.status === "active");
  const counts: Record<Tab, number> = {
    positions: positions.length,
    open: openOrders.length,
    conditional: activeConditionals.length,
    orders: orders.length,
    trades: trades.length,
  };

  const pickExit = (symbol: string) => {
    setExitPick({ symbol, n: Date.now() });
    setTab("conditional");
  };

  return (
    <>
      <div className="tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`tab-btn ${tab === t.key ? "active" : ""}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            <span className="tab-count">{counts[t.key]}</span>
          </button>
        ))}
      </div>
      <div className="table-scroll">
        {tab === "positions" && <PositionsTable positions={positions} onPickExit={pickExit} />}
        {tab === "open" && (
          <OrdersTable orders={openOrders} onCancel={onCancel} cancellingId={cancellingId} canCancel />
        )}
        {tab === "conditional" && (
          <ConditionalTab
            positions={positions}
            quotes={quotes}
            conditionals={conditionals}
            pick={exitPick}
            onCreate={onCreateConditional}
            onCancel={onCancelConditional}
            cancellingId={cancellingConditionalId}
          />
        )}
        {tab === "orders" && <OrdersTable orders={orders} onCancel={onCancel} cancellingId={cancellingId} canCancel />}
        {tab === "trades" && <TradesTable trades={trades} />}
      </div>
    </>
  );
}

function PositionsTable({
  positions,
  onPickExit,
}: {
  positions: Position[];
  onPickExit: (symbol: string) => void;
}) {
  if (positions.length === 0)
    return <div className="empty-state">No positions yet — place your first order from the ticket</div>;
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Symbol</th>
          <th>Qty</th>
          <th>Avg cost</th>
          <th>Last</th>
          <th>Market value</th>
          <th>Unrealized P&amp;L</th>
          <th>P&amp;L %</th>
          <th>Weight</th>
          <th>Exit rule</th>
        </tr>
      </thead>
      <tbody>
        {positions.map((p) => (
          <tr key={p.symbol}>
            <td>
              <span className="cell-symbol">{p.symbol}</span>
            </td>
            <td>{fmtQtyFor(p.quantity, p.symbol)}</td>
            <td>{fmtAssetPrice(p.avgCost, p.symbol)}</td>
            <td>{fmtAssetPrice(p.lastPrice, p.symbol)}</td>
            <td>{fmtMoney(p.marketValue)}</td>
            <td className={pnlClass(p.unrealizedPnl)}>{fmtMoney(p.unrealizedPnl)}</td>
            <td className={pnlClass(p.unrealizedPnlPercent)}>{fmtPercent(p.unrealizedPnlPercent)}</td>
            <td>{p.weight.toFixed(1)}%</td>
            <td>
              <button type="button" className="btn btn-exit-rule" onClick={() => onPickExit(p.symbol)}>
                SL / TP
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ------------------------------------------------------- conditional orders tab

const KIND_OPTIONS: { value: ConditionalKind; label: string; hint: string }[] = [
  { value: "stop_loss", label: "Stop loss", hint: "Sell when price falls to the trigger" },
  { value: "take_profit", label: "Take profit", hint: "Sell when price rises to the trigger" },
  { value: "trailing_stop", label: "Trailing stop", hint: "Stop follows the peak by a percentage" },
];

function priceDecimals(symbol: string): number {
  return /-(USD|USDT|USDC|EUR|BTC|ETH)$/.test(symbol.toUpperCase()) ? 8 : 4;
}

function roundToPrecision(value: number, symbol: string): number {
  return Number(value.toFixed(priceDecimals(symbol)));
}

function ConditionalTab({
  positions,
  quotes,
  conditionals,
  pick,
  onCreate,
  onCancel,
  cancellingId,
}: {
  positions: Position[];
  quotes: Record<string, Quote>;
  conditionals: ConditionalOrder[];
  pick: ExitPick | null;
  onCreate: (payload: CreateConditionalOrderPayload) => Promise<void>;
  onCancel: (id: string) => void;
  cancellingId: string | null;
}) {
  const [symbolText, setSymbolText] = useState("");
  const [kind, setKind] = useState<ConditionalKind>("stop_loss");
  const [qtyText, setQtyText] = useState("");
  const [triggerText, setTriggerText] = useState("");
  const [pctText, setPctText] = useState("5");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const symbol = symbolText.trim().toUpperCase();
  const position = positions.find((p) => p.symbol === symbol);
  const quote = quotes[symbol];
  const lastPrice = quote?.price ?? position?.lastPrice;
  const isTrailing = kind === "trailing_stop";

  // A position-row "SL / TP" click prefills symbol, full position qty and a
  // sensible default trigger around the latest price.
  useEffect(() => {
    if (!pick) return;
    const sym = pick.symbol.toUpperCase();
    setSymbolText(sym);
    setKind("stop_loss");
    const pos = positions.find((p) => p.symbol === sym);
    if (pos) setQtyText(String(pos.quantity));
    const last = quotes[sym]?.price ?? pos?.lastPrice;
    if (typeof last === "number" && last > 0) {
      setTriggerText(String(roundToPrecision(last * 0.95, sym)));
    }
    setPctText("5");
    setMessage(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pick?.n]);

  // Switching rule kind resets the trigger default based on the latest quote.
  useEffect(() => {
    if (isTrailing) return;
    if (typeof lastPrice === "number" && lastPrice > 0) {
      const factor = kind === "take_profit" ? 1.05 : 0.95;
      setTriggerText(String(roundToPrecision(lastPrice * factor, symbol)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const submit = async () => {
    setMessage(null);
    if (!symbol) {
      setMessage({ kind: "error", text: "Enter a symbol" });
      return;
    }
    const qty = Number(qtyText);
    if (!Number.isFinite(qty) || qty <= 0) {
      setMessage({ kind: "error", text: "Enter a quantity greater than 0" });
      return;
    }
    const pct = Number(pctText);
    const trigger = Number(triggerText);
    if (!isTrailing && (!Number.isFinite(trigger) || trigger <= 0)) {
      setMessage({ kind: "error", text: "Enter a valid trigger price" });
      return;
    }
    if (isTrailing && (!Number.isFinite(pct) || pct <= 0 || pct >= 100)) {
      setMessage({ kind: "error", text: "Trailing distance must be between 0 and 100%" });
      return;
    }
    if (position && qty > position.quantity + 1e-8) {
      setMessage({
        kind: "error",
        text: `Quantity exceeds the ${fmtQtyFor(position.quantity, symbol)} ${symbol} position`,
      });
      return;
    }

    setSubmitting(true);
    try {
      await onCreate({
        symbol,
        kind,
        quantity: qty,
        ...(isTrailing ? { trailingPct: pct } : { triggerPrice: trigger }),
      });
      setMessage({ kind: "success", text: `${KIND_OPTIONS.find((k) => k.value === kind)?.label} rule created for ${symbol}` });
    } catch (cause) {
      setMessage({ kind: "error", text: cause instanceof Error ? cause.message : "Failed to create rule" });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="cond-tab">
      <div className="cond-form">
        <div className="cond-form-head">
          <span className="cond-form-title">New exit rule</span>
          <div className="cond-kind-row">
            {KIND_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={`cond-kind-btn ${kind === opt.value ? "active" : ""}`}
                title={opt.hint}
                onClick={() => setKind(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
        <div className="cond-form-grid">
          <div className="field">
            <label className="field-label" htmlFor="cond-symbol">Symbol</label>
            <input
              id="cond-symbol"
              className="input"
              value={symbolText}
              onChange={(e) => setSymbolText(e.target.value)}
              placeholder="BTC-USD / AAPL"
            />
          </div>
          <div className="field">
            <label className="field-label" htmlFor="cond-qty">Quantity to sell</label>
            <input
              id="cond-qty"
              className="input"
              inputMode="decimal"
              value={qtyText}
              onChange={(e) => setQtyText(e.target.value)}
              placeholder="0"
            />
          </div>
          {isTrailing ? (
            <div className="field">
              <label className="field-label" htmlFor="cond-pct">Trailing distance (%)</label>
              <input
                id="cond-pct"
                className="input"
                inputMode="decimal"
                value={pctText}
                onChange={(e) => setPctText(e.target.value)}
                placeholder="5"
              />
            </div>
          ) : (
            <div className="field">
              <label className="field-label" htmlFor="cond-trigger">Trigger price (USD)</label>
              <input
                id="cond-trigger"
                className="input"
                inputMode="decimal"
                value={triggerText}
                onChange={(e) => setTriggerText(e.target.value)}
                placeholder="0.00"
              />
            </div>
          )}
          <button type="button" className="btn submit-btn sell cond-submit" disabled={submitting} onClick={() => void submit()}>
            {submitting ? "…" : "Create rule"}
          </button>
        </div>
        <div className="cond-form-meta">
          <span>{KIND_OPTIONS.find((k) => k.value === kind)?.hint}</span>
          <span>
            Last {symbol || "—"}: {typeof lastPrice === "number" ? fmtAssetPrice(lastPrice, symbol || "USD") : "—"}
            {position ? ` · position ${fmtQtyFor(position.quantity, symbol)}` : " · no open position"}
          </span>
        </div>
        {message && <div className={`form-msg ${message.kind} cond-msg`}>{message.text}</div>}
      </div>

      <ConditionalTable rules={conditionals} onCancel={onCancel} cancellingId={cancellingId} />
    </div>
  );
}

function ConditionalTable({
  rules,
  onCancel,
  cancellingId,
}: {
  rules: ConditionalOrder[];
  onCancel: (id: string) => void;
  cancellingId: string | null;
}) {
  if (rules.length === 0)
    return <div className="empty-state">No conditional rules yet — add a stop-loss or take-profit above</div>;
  return (
    <table className="data-table cond-table">
      <thead>
        <tr>
          <th>Created</th>
          <th>Symbol</th>
          <th>Type</th>
          <th>Qty</th>
          <th>Trigger</th>
          <th>Peak</th>
          <th>Status</th>
          <th>Order</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        {rules.map((c) => (
          <tr key={c.id}>
            <td>{fmtTime(c.createdAt)}</td>
            <td className="cell-symbol">{c.symbol}</td>
            <td>{kindLabel(c.kind)}</td>
            <td>{fmtQtyFor(c.quantity, c.symbol)}</td>
            <td>{describeTrigger(c)}</td>
            <td>{c.peakPrice !== null ? fmtAssetPrice(c.peakPrice, c.symbol) : "—"}</td>
            <td>
              <span className={`cond-badge ${c.status}`} title={c.lastError ?? undefined}>
                {condStatusLabel(c.status)}
              </span>
            </td>
            <td title={c.orderId ?? c.lastError ?? ""}>
              {c.orderId ? c.orderId.slice(-10) : c.status === "failed" ? "error" : "—"}
            </td>
            <td>
              {c.status === "active" ? (
                <button
                  type="button"
                  className="btn btn-danger-ghost"
                  disabled={cancellingId === c.id}
                  onClick={() => onCancel(c.id)}
                >
                  {cancellingId === c.id ? "Cancelling…" : "Cancel"}
                </button>
              ) : (
                "—"
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function describeTrigger(c: ConditionalOrder): string {
  if (c.triggerPrice === null) return "—";
  const price = fmtAssetPrice(c.triggerPrice, c.symbol);
  if (c.kind === "trailing_stop") return `≤ ${price} (${c.trailingPct}% trail)`;
  return `${c.triggerMode === "below" ? "≤" : "≥"} ${price}`;
}

function kindLabel(kind: ConditionalKind): string {
  switch (kind) {
    case "stop_loss":
      return "Stop loss";
    case "take_profit":
      return "Take profit";
    case "trailing_stop":
      return "Trailing stop";
  }
}

function condStatusLabel(status: ConditionalOrder["status"]): string {
  switch (status) {
    case "active":
      return "Active";
    case "triggered":
      return "Triggered";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return "Failed";
  }
}

function OrdersTable({
  orders,
  onCancel,
  cancellingId,
  canCancel,
}: {
  orders: Order[];
  onCancel: (id: string) => void;
  cancellingId: string | null;
  canCancel: boolean;
}) {
  if (orders.length === 0) return <div className="empty-state">No orders yet</div>;
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Time</th>
          <th>Symbol</th>
          <th>Side</th>
          <th>Type</th>
          <th>Qty</th>
          <th>Limit</th>
          <th>Avg fill</th>
          <th>Status</th>
          <th>Action</th>
        </tr>
      </thead>
      <tbody>
        {orders.map((o) => (
          <tr key={o.id}>
            <td>{fmtTime(o.createdAt)}</td>
            <td className="cell-symbol">{o.symbol}</td>
            <td>
              <span className={`side-tag ${o.side}`}>{o.side === "buy" ? "BUY" : "SELL"}</span>
            </td>
            <td>{o.type === "market" ? "Market" : "Limit"}</td>
            <td>{fmtQtyFor(o.quantity, o.symbol)}</td>
            <td>{o.limitPrice !== null ? fmtAssetPrice(o.limitPrice, o.symbol) : "—"}</td>
            <td>{o.avgFillPrice !== null ? fmtAssetPrice(o.avgFillPrice, o.symbol) : "—"}</td>
            <td>
              <span className={`badge ${o.status}`}>{statusLabel(o.status)}</span>
            </td>
            <td>
              {canCancel && o.status === "open" ? (
                <button
                  type="button"
                  className="btn btn-danger-ghost"
                  disabled={cancellingId === o.id}
                  onClick={() => onCancel(o.id)}
                >
                  {cancellingId === o.id ? "Cancelling…" : "Cancel"}
                </button>
              ) : (
                "—"
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function TradesTable({ trades }: { trades: Trade[] }) {
  if (trades.length === 0) return <div className="empty-state">No fills yet</div>;
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>Fill time</th>
          <th>Symbol</th>
          <th>Side</th>
          <th>Qty</th>
          <th>Price</th>
          <th>Notional</th>
          <th>Fee</th>
          <th>Order ID</th>
        </tr>
      </thead>
      <tbody>
        {trades.map((t) => (
          <tr key={t.id}>
            <td>{fmtTime(t.createdAt)}</td>
            <td className="cell-symbol">{t.symbol}</td>
            <td>
              <span className={`side-tag ${t.side}`}>{t.side === "buy" ? "BUY" : "SELL"}</span>
            </td>
            <td>{fmtQtyFor(t.quantity, t.symbol)}</td>
            <td>{fmtAssetPrice(t.price, t.symbol)}</td>
            <td>{fmtMoney(t.quantity * t.price)}</td>
            <td>{fmtMoney(t.fee)}</td>
            <td title={t.orderId}>{t.orderId.slice(-10)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function statusLabel(status: Order["status"]): string {
  switch (status) {
    case "open":
      return "Open";
    case "filled":
      return "Filled";
    case "cancelled":
      return "Cancelled";
    case "rejected":
      return "Rejected";
  }
}
