export function fmtMoney(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return value.toLocaleString("zh-CN", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function fmtPrice(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const digits = Math.abs(value) >= 1000 ? 2 : Math.abs(value) >= 1 ? 2 : 4;
  return fmtMoney(value, digits);
}

export function fmtQty(value: number): string {
  if (Number.isInteger(value)) return value.toLocaleString("zh-CN");
  return value.toLocaleString("zh-CN", { maximumFractionDigits: 4 });
}

/** Crypto quantities carry up to 8 fractional units (e.g. 0.00213 BTC). */
export function fmtCryptoQty(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", { maximumFractionDigits: 8 });
}

/**
 * Quantity formatting aware of the asset symbol: crypto pairs allow 8 dp,
 * everything else keeps the share-style 4 dp presentation.
 */
export function fmtQtyFor(value: number, symbol?: string): string {
  return symbol && /-(USD|USDT|USDC|EUR|BTC|ETH)$/.test(symbol.toUpperCase())
    ? fmtCryptoQty(value)
    : fmtQty(value);
}

/** Crypto price formatting that keeps meaningful precision for sub-cent coins. */
export function fmtAssetPrice(value: number | null | undefined, symbol?: string): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const crypto = symbol ? /-(USD|USDT|USDC|EUR|BTC|ETH)$/.test(symbol.toUpperCase()) : false;
  if (!crypto) return fmtPrice(value);
  if (Math.abs(value) >= 1) return fmtMoney(value, 2);
  if (Math.abs(value) >= 0.01) return fmtMoney(value, 4);
  return fmtMoney(value, 8);
}

export function fmtPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

export function fmtSignedMoney(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${fmtMoney(value)}`;
}

export function fmtTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function pnlClass(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value) || value === 0) return "flat";
  return value > 0 ? "up" : "down";
}
