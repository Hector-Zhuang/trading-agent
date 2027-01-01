import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { Order, OrderType, Quote, Side } from "../types";
import { fmtMoney, fmtAssetPrice, fmtQtyFor } from "../format";

interface OrderTicketProps {
  symbol: string;
  quote?: Quote;
  cash: number;
  positionQuantity: number;
  onSubmitted: (order: Order) => void;
  notify: (kind: "success" | "error", message: string) => void;
}

export function OrderTicket({ symbol, quote, cash, positionQuantity, onSubmitted, notify }: OrderTicketProps) {
  const [side, setSide] = useState<Side>("buy");
  const [type, setType] = useState<OrderType>("market");
  const [quantityText, setQuantityText] = useState("1");
  const [limitText, setLimitText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const isCrypto = quote?.assetClass === "crypto" || /-(USD|USDT|USDC|EUR|BTC|ETH)$/.test(symbol.toUpperCase());

  // Pre-fill the limit price with the latest quote when switching to a limit order or symbol.
  useEffect(() => {
    if (type === "limit" && quote) setLimitText(String(quote.price));
  }, [type, symbol, quote?.price]);

  // Equities default to 1 share; crypto quantities are typically fractional.
  useEffect(() => {
    setQuantityText(isCrypto ? "" : "1");
    // Only react to the selected symbol, not quote streaming updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  const quantity = Number(quantityText);
  const limitPrice = Number(limitText);
  const validQty = Number.isFinite(quantity) && quantity > 0;
  const referencePrice = type === "limit" ? limitPrice : quote?.price;
  const estimatedCost = useMemo(() => {
    if (!validQty || !referencePrice || !Number.isFinite(referencePrice)) return null;
    return quantity * referencePrice;
  }, [validQty, quantity, referencePrice]);

  const insufficientCash = side === "buy" && estimatedCost !== null && estimatedCost > cash + 1e-6;
  const insufficientPosition = side === "sell" && validQty && quantity > positionQuantity + 1e-8;

  /** Floor a crypto/unit quantity to 8 decimals so quick buttons never exceed available funds. */
  const setQtyFromNotional = (notional: number) => {
    if (!quote?.price || quote.price <= 0) return;
    const qty = Math.floor((notional / quote.price) * 1e8) / 1e8;
    setQuantityText(qty > 0 ? String(qty) : "");
  };
  const setQtyFraction = (fraction: number) => {
    const qty = Math.floor(positionQuantity * fraction * 1e8) / 1e8;
    setQuantityText(qty > 0 ? String(qty) : "");
  };

  const submit = async () => {
    setMessage(null);
    if (!validQty) {
      setMessage({ kind: "error", text: "Enter a quantity greater than 0" });
      return;
    }
    if (type === "limit" && (!Number.isFinite(limitPrice) || limitPrice <= 0)) {
      setMessage({ kind: "error", text: "Enter a valid limit price" });
      return;
    }
    if (insufficientCash) {
      setMessage({ kind: "error", text: "Insufficient available cash" });
      return;
    }
    if (insufficientPosition) {
      setMessage({ kind: "error", text: `Insufficient position — ${fmtQtyFor(positionQuantity, symbol)} units available to sell` });
      return;
    }

    setSubmitting(true);
    try {
      const order = await api.placeOrder({
        symbol,
        side,
        type,
        quantity,
        ...(type === "limit" ? { limitPrice } : {}),
      });
      const text =
        order.status === "filled"
          ? `Filled: ${order.side === "buy" ? "BUY" : "SELL"} ${fmtQtyFor(order.quantity, order.symbol)} ${order.symbol} @ ${fmtAssetPrice(order.avgFillPrice, order.symbol)}`
          : `Limit order submitted (…${order.id.slice(-6)}), waiting to match`;
      setMessage({ kind: "success", text });
      notify("success", text);
      onSubmitted(order);
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : "Order failed";
      setMessage({ kind: "error", text });
      notify("error", text);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="ticket-body">
      <div className="panel-header" style={{ padding: 0 }}>
        <span className="panel-title">Order ticket</span>
        <span className="panel-hint">{symbol}</span>
      </div>

      <div className="side-switch">
        <button type="button" className={side === "buy" ? "active buy" : ""} onClick={() => setSide("buy")}>
          Buy
        </button>
        <button type="button" className={side === "sell" ? "active sell" : ""} onClick={() => setSide("sell")}>
          Sell
        </button>
      </div>

      <div className="seg-switch">
        <button type="button" className={type === "market" ? "active" : ""} onClick={() => setType("market")}>
          Market
        </button>
        <button type="button" className={type === "limit" ? "active" : ""} onClick={() => setType("limit")}>
          Limit
        </button>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="qty">
          Quantity ({isCrypto ? "units · fractional allowed" : "shares / units"})
        </label>
        <div className="field-with-suffix">
          <input
            id="qty"
            className="input"
            inputMode="decimal"
            value={quantityText}
            onChange={(e) => setQuantityText(e.target.value)}
            placeholder={isCrypto ? "e.g. 0.0025" : "0"}
          />
          <span className="field-suffix">{isCrypto ? symbol.replace("-USD", "") : "QTY"}</span>
        </div>
        <div className="qty-quick-row">
          {side === "buy" ? (
            <>
              <button type="button" className="qty-quick-btn" onClick={() => setQtyFromNotional(100)}>
                $100
              </button>
              <button type="button" className="qty-quick-btn" onClick={() => setQtyFromNotional(500)}>
                $500
              </button>
              <button type="button" className="qty-quick-btn" onClick={() => setQtyFromNotional(cash * 0.25)}>
                25% cash
              </button>
              <button type="button" className="qty-quick-btn" onClick={() => setQtyFromNotional(cash)}>
                Max
              </button>
            </>
          ) : (
            <>
              <button type="button" className="qty-quick-btn" onClick={() => setQtyFraction(0.25)}>
                25%
              </button>
              <button type="button" className="qty-quick-btn" onClick={() => setQtyFraction(0.5)}>
                50%
              </button>
              <button type="button" className="qty-quick-btn" onClick={() => setQtyFraction(1)}>
                Max
              </button>
            </>
          )}
        </div>
      </div>

      {type === "limit" && (
        <div className="field">
          <label className="field-label" htmlFor="limit">
            Limit price (USD)
          </label>
          <div className="field-with-suffix">
            <input
              id="limit"
              className="input"
              inputMode="decimal"
              value={limitText}
              onChange={(e) => setLimitText(e.target.value)}
              placeholder="0.00"
            />
            <span className="field-suffix">USD</span>
          </div>
        </div>
      )}

      <div className="ticket-summary">
        <div className="summary-row">
          <span>Last price</span>
          <span className="v">{quote ? fmtAssetPrice(quote.price, symbol) : "—"}</span>
        </div>
        <div className="summary-row">
          <span>{side === "buy" ? "Estimated buy cost" : "Estimated sale proceeds"}</span>
          <span className="v">{estimatedCost !== null ? fmtMoney(estimatedCost) : "—"}</span>
        </div>
        <div className="summary-row">
          <span>Available {side === "buy" ? "cash" : "position"}</span>
          <span className="v">
            {side === "buy"
              ? `${fmtMoney(cash)} USD`
              : `${fmtQtyFor(positionQuantity, symbol)} ${symbol}`}
          </span>
        </div>
        {isCrypto ? (
          <div className="summary-row crypto-247">
            <span>Market hours</span>
            <span className="v">24 / 7 · paper fills at live quote</span>
          </div>
        ) : null}
      </div>

      {message && <div className={`form-msg ${message.kind}`}>{message.text}</div>}

      <button
        type="button"
        className={`btn submit-btn ${side}`}
        disabled={submitting || !symbol}
        onClick={() => void submit()}
      >
        {submitting
          ? "Submitting…"
          : `${side === "buy" ? "Buy" : "Sell"} ${type === "market" ? "· Market order" : "· Limit order"}`}
      </button>
    </div>
  );
}
