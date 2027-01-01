import { useEffect, useRef, useState } from "react";
import {
  createChart,
  ColorType,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { api } from "../api";
import type { CandlePoint, Quote } from "../types";
import { fmtPercent, fmtAssetPrice, pnlClass } from "../format";

const RANGES = ["1D", "5D", "1M", "3M", "6M", "1Y"] as const;
type Range = (typeof RANGES)[number];

interface ChartPanelProps {
  symbol: string;
  quote?: Quote;
}

export function ChartPanel({ symbol, quote }: ChartPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const [range, setRange] = useState<Range>("3M");
  const [points, setPoints] = useState<CandlePoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Create the chart once; tear it down on unmount (StrictMode-safe).
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height: el.clientHeight,
      layout: {
        background: { type: ColorType.Solid, color: "transparent" },
        textColor: "#8b97ab",
        fontSize: 11,
        fontFamily: "'JetBrains Mono', ui-monospace, Menlo, monospace",
      },
      grid: {
        vertLines: { color: "rgba(35, 44, 61, 0.55)" },
        horzLines: { color: "rgba(35, 44, 61, 0.55)" },
      },
      rightPriceScale: { borderColor: "#232c3d" },
      timeScale: { borderColor: "#232c3d", timeVisible: true, secondsVisible: false },
      crosshair: {
        vertLine: { color: "#5d6880", labelBackgroundColor: "#2f3a4f" },
        horzLine: { color: "#5d6880", labelBackgroundColor: "#2f3a4f" },
      },
    });
    const series = chart.addCandlestickSeries({
      upColor: "#16c784",
      downColor: "#ea3943",
      borderVisible: false,
      wickUpColor: "rgba(22, 199, 132, 0.75)",
      wickDownColor: "rgba(234, 57, 67, 0.75)",
    });
    chartRef.current = chart;
    seriesRef.current = series;

    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) chart.applyOptions({ width: rect.width, height: rect.height });
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, []);

  // Load candles whenever symbol or range changes.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .candles(symbol, range)
      .then((res) => {
        if (cancelled) return;
        setPoints(res.points);
        // Crypto pairs can quote at tiny prices (e.g. sub-0.01): widen the price scale precision.
        const lastClose = res.points.at(-1)?.close ?? 0;
        const isCryptoPair = /-(USD|USDT|USDC|EUR|BTC|ETH)$/.test(symbol.toUpperCase());
        const precision = !isCryptoPair ? 2 : lastClose >= 1 ? 2 : lastClose >= 0.01 ? 4 : 8;
        seriesRef.current?.applyOptions({
          priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
        });
        seriesRef.current?.setData(
          res.points.map((p) => ({
            time: p.time as UTCTimestamp,
            open: p.open,
            high: p.high,
            low: p.low,
            close: p.close,
          })),
        );
        chartRef.current?.timeScale().fitContent();
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "Failed to load candles");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [symbol, range]);

  const changeClass = pnlClass(quote?.changePercent ?? 0);

  return (
    <>
      <div className="chart-head">
        <div className="chart-title">
          <span className="chart-symbol">{symbol}</span>
          <span className="chart-name">{quote?.name ?? ""}</span>
        </div>
        <div className="chart-quote">
          <span className="chart-price">{quote ? fmtAssetPrice(quote.price, symbol) : "—"}</span>
          <span className={`chart-change ${changeClass}`}>
            {quote ? `${quote.change >= 0 ? "+" : ""}${fmtAssetPrice(quote.change, symbol)}  ${fmtPercent(quote.changePercent)}` : ""}
          </span>
        </div>
        <div className="range-group" role="tablist" aria-label="Chart range">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              className={`range-btn ${range === r ? "active" : ""}`}
              onClick={() => setRange(r)}
            >
              {r}
            </button>
          ))}
        </div>
      </div>
      <div className="chart-wrap">
        <div className="chart-canvas" ref={containerRef} />
        {loading && <div className="chart-status">Loading candles…</div>}
        {!loading && error && <div className="chart-status">{error}</div>}
        {!loading && !error && points.length === 0 && <div className="chart-status">No candle data</div>}
      </div>
    </>
  );
}
