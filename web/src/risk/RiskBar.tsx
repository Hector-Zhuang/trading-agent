import { useCallback, useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { api } from "../api";
import type { RiskStatus } from "../types";
import { fmtMoney, fmtPercent } from "../format";

type Notify = (kind: "success" | "error", text: string) => void;

const STATE_LABEL: Record<RiskStatus["state"], string> = {
  ok: "Guarded",
  automation_paused: "Automation paused",
  circuit: "Circuit tripped",
  killed: "Kill switch ON",
};

/**
 * Compact global risk strip: live state, UTC-day P&L vs the circuit baseline,
 * the automation master switch, the all-trading kill switch and threshold
 * editing. Self-polls /risk/status so every open tab reflects changes.
 */
export function RiskBar({ notify }: { notify: Notify }) {
  const [risk, setRisk] = useState<RiskStatus | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [notionalText, setNotionalText] = useState("");
  const [lossText, setLossText] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setRisk(await api.riskStatus());
    } catch {
      /* the 3s book poll surfaces backend outage elsewhere */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  const patch = useCallback(
    async (payload: Parameters<typeof api.updateRiskSettings>[0], okText: string) => {
      setBusy(true);
      try {
        const next = await api.updateRiskSettings(payload);
        setRisk(next);
        notify("success", okText);
      } catch (cause) {
        notify("error", cause instanceof Error ? cause.message : "Risk update failed");
      } finally {
        setBusy(false);
      }
    },
    [notify],
  );

  const toggleKill = () => {
    if (!risk) return;
    if (!risk.killSwitch) {
      const ok = window.confirm(
        "Enable the KILL SWITCH?\n\nThis immediately blocks ALL orders — manual trades, conditional stops and strategy bots — until you resume.",
      );
      if (!ok) return;
      void patch({ killSwitch: true }, "Kill switch engaged — all trading halted");
    } else {
      void patch({ killSwitch: false }, "Trading resumed");
    }
  };

  const toggleAutomation = () => {
    if (!risk) return;
    void patch(
      { automationEnabled: !risk.automationEnabled },
      risk.automationEnabled ? "Automated trading paused" : "Automated trading resumed",
    );
  };

  const openPanel = () => {
    if (!panelOpen && risk) {
      setNotionalText(String(risk.maxOrderNotional));
      setLossText(String(risk.maxDailyLossPct));
    }
    setPanelOpen((v) => !v);
  };

  const saveThresholds = () => {
    const notional = Number(notionalText);
    const lossPct = Number(lossText);
    if (!Number.isFinite(notional) || notional < 1) {
      notify("error", "Per-order limit must be a number ≥ 1");
      return;
    }
    if (!Number.isFinite(lossPct) || lossPct < 0 || lossPct > 100) {
      notify("error", "Daily loss limit must be between 0 and 100 (0 disables it)");
      return;
    }
    void patch({ maxOrderNotional: notional, maxDailyLossPct: lossPct }, "Risk limits saved");
    setPanelOpen(false);
  };

  const resetCircuit = async () => {
    setBusy(true);
    try {
      const next = await api.resetRiskCircuit();
      setRisk(next);
      notify("success", "Circuit breaker reset — trading allowed again");
    } catch (cause) {
      notify("error", cause instanceof Error ? cause.message : "Reset failed");
    } finally {
      setBusy(false);
    }
  };

  const state = risk?.state ?? "ok";
  const danger = state === "killed" || state === "circuit";

  return (
    <div className={`risk-strip state-${state}`}>
      <span className="risk-state-icon">
        {danger ? <ShieldAlert size={14} /> : <ShieldCheck size={14} />}
      </span>
      <span className="risk-label">Risk · {risk ? STATE_LABEL[state] : "Loading…"}</span>

      {risk && risk.dailyPnl !== null && (
        <span className={`risk-daily ${risk.dailyPnl < 0 ? "neg" : "pos"}`} title="Equity change vs today's UTC baseline">
          Day P&amp;L {fmtMoney(risk.dailyPnl)} ({fmtPercent(risk.dailyPnlPct)})
        </span>
      )}

      {risk?.circuitTripped && (
        <button type="button" className="risk-chip circuit" title={risk.tripReason ?? ""} disabled={busy} onClick={() => void resetCircuit()}>
          Circuit tripped — reset
        </button>
      )}
      {risk?.killSwitch && <span className="risk-chip killed">All orders blocked</span>}

      <div className="risk-spacer" />

      <button
        type="button"
        className={`risk-auto-btn ${risk && !risk.automationEnabled ? "off" : "on"}`}
        disabled={!risk || busy}
        onClick={toggleAutomation}
        title="Master switch for conditional rules and strategy bots (manual orders stay available)"
      >
        Automation {risk?.automationEnabled ? "ON" : "OFF"}
      </button>

      <button
        type="button"
        className={`risk-kill-btn ${risk?.killSwitch ? "armed" : ""}`}
        disabled={!risk || busy}
        onClick={toggleKill}
      >
        {risk?.killSwitch ? "Resume trading" : "Kill switch"}
      </button>

      <button type="button" className={`risk-gear-btn ${panelOpen ? "active" : ""}`} onClick={openPanel} title="Risk limits">
        <SlidersHorizontal size={14} />
        Limits
      </button>

      {panelOpen && (
        <div className="risk-popover">
          <div className="risk-pop-title">Risk limits</div>
          <label className="risk-field">
            <span>Max order notional (USD)</span>
            <input className="input" inputMode="decimal" value={notionalText} onChange={(e) => setNotionalText(e.target.value)} />
          </label>
          <label className="risk-field">
            <span>Daily loss circuit (%) · 0 = off</span>
            <input className="input" inputMode="decimal" value={lossText} onChange={(e) => setLossText(e.target.value)} />
          </label>
          <div className="risk-pop-hint">
            Breaker trips when total equity falls this far below the UTC-day baseline. Kill switch blocks every order; the
            Automation switch gates conditional rules and bots only.
          </div>
          <div className="risk-pop-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setPanelOpen(false)}>
              Cancel
            </button>
            <button type="button" className="btn submit-btn buy" disabled={busy} onClick={saveThresholds}>
              Save limits
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
