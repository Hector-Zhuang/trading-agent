import { useState, type FormEvent } from "react";
import { Bitcoin } from "lucide-react";
import type { Quote } from "../types";
import { fmtAssetPrice, fmtPercent, pnlClass } from "../format";

interface WatchlistProps {
  symbols: string[];
  active: string;
  quotes: Record<string, Quote>;
  onSelect: (symbol: string) => void;
  onAdd: (symbol: string) => void;
  onRemove: (symbol: string) => void;
}

// One-tap crypto pairs available through the same Yahoo market pipeline.
const POPULAR_CRYPTOS = ["BTC-USD", "ETH-USD", "SOL-USD", "BNB-USD", "XRP-USD", "DOGE-USD"];

export function Watchlist({ symbols, active, quotes, onSelect, onAdd, onRemove }: WatchlistProps) {
  const [draft, setDraft] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const symbol = draft.trim().toUpperCase();
    if (!symbol) return;
    onAdd(symbol);
    setDraft("");
  };

  return (
    <>
      <div className="panel-header">
        <span className="panel-title">Watchlist</span>
        <span className="panel-hint">{symbols.length} symbols · 4s refresh</span>
      </div>
      <form className="add-row" onSubmit={submit}>
        <input
          className="input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Add symbol, e.g. AAPL / BTC / BTC-USD"
          aria-label="Add watchlist symbol"
        />
        <button className="btn btn-primary" type="submit">
          Add
        </button>
      </form>
      <div className="crypto-chips" aria-label="Popular crypto">
        {POPULAR_CRYPTOS.map((symbol) => {
          const present = symbols.includes(symbol);
          return (
            <button
              key={symbol}
              type="button"
              className={`crypto-chip ${present ? "present" : ""} ${active === symbol ? "active" : ""}`}
              onClick={() => (present ? onSelect(symbol) : onAdd(symbol))}
              title={present ? `Select ${symbol}` : `Add ${symbol} to watchlist`}
            >
              <Bitcoin size={11} strokeWidth={2.4} />
              {symbol.replace("-USD", "")}
            </button>
          );
        })}
      </div>
      <div className="watch-list">
        {symbols.length === 0 && <div className="empty-state">No symbols yet — add one to get started</div>}
        {symbols.map((symbol) => {
          const quote = quotes[symbol];
          const changeClass = pnlClass(quote?.changePercent ?? 0);
          const isCrypto = quote?.assetClass === "crypto" || /-(USD|USDT|USDC)$/.test(symbol);
          return (
            <div
              key={symbol}
              className={`watch-item ${active === symbol ? "active" : ""}`}
              role="button"
              tabIndex={0}
              onClick={() => onSelect(symbol)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") onSelect(symbol);
              }}
            >
              <div style={{ minWidth: 0 }}>
                <span className="watch-symbol">
                  {isCrypto ? (
                    <Bitcoin className="watch-crypto-icon" size={11} strokeWidth={2.4} aria-label="Crypto" />
                  ) : null}
                  {symbol}
                </span>
                <span className="watch-name">{quote?.name ?? "Loading…"}</span>
              </div>
              <span className="watch-price">{quote ? fmtAssetPrice(quote.price, symbol) : "—"}</span>
              <span className={`watch-chg ${changeClass}`}>
                {quote ? fmtPercent(quote.changePercent) : ""}
              </span>
              <span className="watch-remove">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemove(symbol);
                  }}
                >
                  Remove {symbol}
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </>
  );
}
