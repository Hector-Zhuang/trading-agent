import { useCallback, useEffect, useState } from "react";
import { Bot, Play, Plus, Trash2, X } from "lucide-react";
import { api } from "../api";
import type {
  AutomationRun,
  AutomationStrategy,
  RebalanceTarget,
  StrategyKind,
} from "../types";
import { fmtTime } from "../format";

type Notify = (kind: "success" | "error", text: string) => void;

const INTERVAL_PRESETS: { label: string; seconds: number }[] = [
  { label: "Every 1 min", seconds: 60 },
  { label: "Every 5 min", seconds: 300 },
  { label: "Hourly", seconds: 3600 },
  { label: "Daily", seconds: 86400 },
  { label: "Weekly", seconds: 604800 },
];

function intervalLabel(seconds: number): string {
  const hit = INTERVAL_PRESETS.find((p) => p.seconds === seconds);
  if (hit) return hit.label;
  if (seconds % 3600 === 0) return `Every ${seconds / 3600}h`;
  if (seconds % 60 === 0) return `Every ${seconds / 60} min`;
  return `Every ${seconds}s`;
}

function strategySummary(s: AutomationStrategy): string {
  if (s.kind === "dca") {
    const p = s.params as { symbol: string; amountUsd: number };
    return `Buy $${p.amountUsd} of ${p.symbol}`;
  }
  const p = s.params as { targets: RebalanceTarget[]; thresholdPct: number };
  return `${p.targets.map((t) => `${t.symbol} ${t.targetWeightPct}%`).join(" · ")} · band ${p.thresholdPct}%`;
}

/**
 * Full-height overlay for L2 strategy bots: create DCA / rebalance schedules,
 * toggle/run/delete strategies and inspect the audited run history.
 */
export function AutomationPanel({ open, onClose, notify }: { open: boolean; onClose: () => void; notify: Notify }) {
  const [kind, setKind] = useState<StrategyKind>("dca");
  const [name, setName] = useState("");
  const [dcaSymbol, setDcaSymbol] = useState("BTC-USD");
  const [dcaAmount, setDcaAmount] = useState("100");
  const [targets, setTargets] = useState<RebalanceTarget[]>([
    { symbol: "BTC-USD", targetWeightPct: 50 },
    { symbol: "ETH-USD", targetWeightPct: 50 },
  ]);
  const [threshold, setThreshold] = useState("2");
  const [intervalSeconds, setIntervalSeconds] = useState(86400);
  const [submitting, setSubmitting] = useState(false);

  const [strategies, setStrategies] = useState<AutomationStrategy[]>([]);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [ss, rs] = await Promise.all([api.automationStrategies(), api.automationRuns()]);
      setStrategies(ss);
      setRuns(rs.slice(0, 60));
    } catch {
      /* surfaced via notify on actions; poll retries */
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [open, refresh]);

  if (!open) return null;

  const updateTarget = (i: number, patch: Partial<RebalanceTarget>) =>
    setTargets((list) => list.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));
  const addTarget = () => setTargets((list) => [...list, { symbol: "", targetWeightPct: 0 }]);
  const removeTarget = (i: number) => setTargets((list) => list.filter((_, idx) => idx !== i));

  const submit = async () => {
    setSubmitting(true);
    try {
      if (kind === "dca") {
        const amount = Number(dcaAmount);
        const symbol = dcaSymbol.trim().toUpperCase();
        if (!symbol) throw new Error("Enter a symbol, e.g. BTC-USD");
        if (!Number.isFinite(amount) || amount <= 0) throw new Error("DCA amount must be greater than 0");
        await api.createAutomationStrategy({
          kind: "dca",
          name: name.trim() || undefined,
          runEverySeconds: intervalSeconds,
          params: { symbol, amountUsd: amount },
        });
        notify("success", `DCA strategy created — ${intervalLabel(intervalSeconds)}`);
      } else {
        const cleanTargets = targets
          .map((t) => ({ symbol: t.symbol.trim().toUpperCase(), targetWeightPct: Number(t.targetWeightPct) }))
          .filter((t) => t.symbol);
        if (cleanTargets.length < 1) throw new Error("Add at least one target symbol");
        const sum = cleanTargets.reduce((a, t) => a + (Number.isFinite(t.targetWeightPct) ? t.targetWeightPct : 0), 0);
        if (Math.abs(sum - 100) > 0.5) throw new Error(`Target weights must sum to 100% (currently ${Math.round(sum * 100) / 100}%)`);
        const thresholdPct = Number(threshold) || 1;
        await api.createAutomationStrategy({
          kind: "rebalance",
          name: name.trim() || undefined,
          runEverySeconds: intervalSeconds,
          params: { targets: cleanTargets, thresholdPct },
        });
        notify("success", "Rebalance strategy created");
      }
      setName("");
      await refresh();
    } catch (cause) {
      notify("error", cause instanceof Error ? cause.message : "Failed to create strategy");
    } finally {
      setSubmitting(false);
    }
  };

  const toggle = async (s: AutomationStrategy) => {
    setBusyId(s.id);
    try {
      await api.updateAutomationStrategy(s.id, { enabled: !s.enabled });
      await refresh();
    } catch (cause) {
      notify("error", cause instanceof Error ? cause.message : "Toggle failed");
    } finally {
      setBusyId(null);
    }
  };

  const runNow = async (s: AutomationStrategy) => {
    setRunningId(s.id);
    try {
      const run = await api.runAutomationStrategy(s.id);
      if (run.status === "failed") notify("error", run.error ?? "Run failed");
      else notify("success", run.summary ?? "Run completed");
      await refresh();
    } catch (cause) {
      notify("error", cause instanceof Error ? cause.message : "Run failed");
    } finally {
      setRunningId(null);
    }
  };

  const remove = async (s: AutomationStrategy) => {
    if (!window.confirm(`Delete strategy "${s.name}" and its run history?`)) return;
    setBusyId(s.id);
    try {
      await api.deleteAutomationStrategy(s.id);
      notify("success", "Strategy deleted");
      await refresh();
    } catch (cause) {
      notify("error", cause instanceof Error ? cause.message : "Delete failed");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="auto-overlay" role="dialog" aria-modal="true" aria-label="Automation strategies">
      <div className="auto-modal">
        <div className="auto-header">
          <div className="auto-title">
            <Bot size={17} />
            <span>Automation</span>
            <span className="auto-sub">Paper bots · gated by Risk switches</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close automation">
            <X size={17} />
          </button>
        </div>

        <div className="auto-body">
          {/* ------------------------------------------------ create form */}
          <section className="auto-create card-like">
            <div className="auto-kind-row">
              <button type="button" className={`auto-kind-btn ${kind === "dca" ? "active" : ""}`} onClick={() => setKind("dca")}>
                DCA recurring buy
              </button>
              <button
                type="button"
                className={`auto-kind-btn ${kind === "rebalance" ? "active" : ""}`}
                onClick={() => setKind("rebalance")}
              >
                Portfolio rebalance
              </button>
            </div>

            <div className="auto-grid">
              <label className="field">
                <span className="field-label">Name (optional)</span>
                <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={kind === "dca" ? "Weekly BTC stack" : "Crypto mix"} />
              </label>

              {kind === "dca" ? (
                <>
                  <label className="field">
                    <span className="field-label">Symbol</span>
                    <input className="input" value={dcaSymbol} onChange={(e) => setDcaSymbol(e.target.value)} placeholder="BTC-USD" />
                  </label>
                  <label className="field">
                    <span className="field-label">Amount per run (USD)</span>
                    <input className="input" inputMode="decimal" value={dcaAmount} onChange={(e) => setDcaAmount(e.target.value)} />
                  </label>
                </>
              ) : (
                <label className="field">
                  <span className="field-label">Drift band (%)</span>
                  <input className="input" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} />
                </label>
              )}

              <label className="field">
                <span className="field-label">Schedule</span>
                <select className="input" value={intervalSeconds} onChange={(e) => setIntervalSeconds(Number(e.target.value))}>
                  {INTERVAL_PRESETS.map((p) => (
                    <option key={p.seconds} value={p.seconds}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {kind === "rebalance" && (
              <div className="targets-editor">
                {targets.map((t, i) => (
                  <div className="target-row" key={i}>
                    <input
                      className="input target-symbol"
                      value={t.symbol}
                      placeholder="Symbol"
                      onChange={(e) => updateTarget(i, { symbol: e.target.value.toUpperCase() })}
                    />
                    <input
                      className="input target-weight"
                      inputMode="decimal"
                      value={t.targetWeightPct || ""}
                      placeholder="Weight %"
                      onChange={(e) => updateTarget(i, { targetWeightPct: Number(e.target.value) })}
                    />
                    <span className="target-pct">%</span>
                    <button type="button" className="icon-btn target-remove" onClick={() => removeTarget(i)} aria-label="Remove target">
                      <X size={14} />
                    </button>
                  </div>
                ))}
                <button type="button" className="btn btn-ghost target-add" onClick={addTarget}>
                  <Plus size={14} /> Add target
                </button>
                <span className="target-sum">
                  Sum: {Math.round(targets.reduce((a, t) => a + (Number(t.targetWeightPct) || 0), 0) * 100) / 100}%
                </span>
              </div>
            )}

            <div className="auto-create-foot">
              <span className="auto-hint">
                {kind === "dca"
                  ? "Each run buys the fixed USD amount at the live quote through the guarded order path."
                  : "Buys/sells each target back to its weight when drift exceeds the band. Weights must total 100%."}
              </span>
              <button type="button" className="btn submit-btn buy auto-submit" disabled={submitting} onClick={() => void submit()}>
                {submitting ? "Creating…" : "Create strategy"}
              </button>
            </div>
          </section>

          {/* ------------------------------------------------ strategies */}
          <section className="auto-section">
            <div className="auto-section-title">Strategies ({strategies.length})</div>
            {strategies.length === 0 && <div className="empty-state">No strategies yet — create your first DCA or rebalance schedule above.</div>}
            <div className="strategy-list">
              {strategies.map((s) => (
                <div key={s.id} className={`strategy-card ${s.enabled ? "enabled" : "disabled"}`}>
                  <div className="strategy-main">
                    <div className="strategy-name-row">
                      <span className="strategy-kind">{s.kind === "dca" ? "DCA" : "Rebal"}</span>
                      <span className="strategy-name">{s.name}</span>
                    </div>
                    <div className="strategy-params">{strategySummary(s)}</div>
                    <div className="strategy-meta">
                      <span>{intervalLabel(s.runEverySeconds)}</span>
                      <span>·</span>
                      <span>next {fmtTime(s.nextRunAt)}</span>
                      {s.lastRunAt && (
                        <>
                          <span>·</span>
                          <span>last {fmtTime(s.lastRunAt)}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="strategy-actions">
                    <button
                      type="button"
                      className={`strategy-toggle ${s.enabled ? "on" : "off"}`}
                      disabled={busyId === s.id}
                      onClick={() => void toggle(s)}
                      title={s.enabled ? "Pause schedule" : "Resume schedule"}
                    >
                      {s.enabled ? "Enabled" : "Paused"}
                    </button>
                    <button type="button" className="btn btn-ghost strategy-run" disabled={runningId === s.id} onClick={() => void runNow(s)}>
                      <Play size={13} />
                      {runningId === s.id ? "Running…" : "Run now"}
                    </button>
                    <button type="button" className="icon-btn strategy-delete" disabled={busyId === s.id} onClick={() => void remove(s)} aria-label="Delete strategy">
                      <Trash2 size={15} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* ------------------------------------------------ run history */}
          <section className="auto-section">
            <div className="auto-section-title">Run history</div>
            {runs.length === 0 && <div className="empty-state">No runs yet — scheduled executions and “Run now” results appear here.</div>}
            <div className="run-list">
              {runs.map((r) => (
                <div key={r.id} className={`run-row status-${r.status}`}>
                  <div className="run-head">
                    <span className="run-time">{fmtTime(r.startedAt)}</span>
                    <span className="run-strategy">{r.strategyName ?? r.strategyId}</span>
                    <span className="run-trigger">{r.trigger === "manual" ? "manual" : "scheduled"}</span>
                    <span className={`run-badge ${r.status}`}>{r.status}</span>
                  </div>
                  {r.summary && <div className="run-summary">{r.summary}</div>}
                  {r.error && <div className="run-error">{r.error}</div>}
                  {r.actions.length > 0 && (
                    <div className="run-actions">
                      {r.actions.slice(0, 6).map((a, i) =>
                        a.kind === "order" ? (
                          <span key={i} className={`run-action-chip ${a.side}`}>
                            {a.side === "buy" ? "BUY" : "SELL"} {a.quantity} {a.symbol}
                            {a.price ? ` @ ${a.price}` : ""}
                          </span>
                        ) : (
                          <span key={i} className="run-action-chip skip" title={a.error ?? a.reason}>
                            SKIP {a.symbol}
                            {a.error ? `: ${a.error}` : a.reason ? `: ${a.reason}` : ""}
                          </span>
                        ),
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
