import { useState } from "react";
import type { AgentProposal, ApproveProposalResult } from "../types";
import { fmtPrice, fmtQty } from "../format";

interface ProposalCardProps {
  proposal: AgentProposal;
  onApprove: (proposal: AgentProposal) => Promise<ApproveProposalResult>;
  onDismiss: (proposal: AgentProposal) => Promise<AgentProposal>;
}

const STATUS_TEXT: Record<AgentProposal["status"], string> = {
  pending: "Pending your review",
  approved: "Approved · order placed",
  dismissed: "Dismissed",
  expired: "Expired",
};

export function ProposalCard({ proposal, onApprove, onDismiss }: ProposalCardProps) {
  const [busy, setBusy] = useState<"approve" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pending = proposal.status === "pending";
  const isBuy = proposal.side === "buy";

  const handleApprove = async () => {
    setBusy("approve");
    setError(null);
    try {
      await onApprove(proposal);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const handleDismiss = async () => {
    setBusy("dismiss");
    setError(null);
    try {
      await onDismiss(proposal);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={`proposal-card proposal-${proposal.status}`}>
      <div className="proposal-head">
        <span className={`proposal-badge badge-${proposal.status}`}>{STATUS_TEXT[proposal.status]}</span>
        <span className={`proposal-side ${isBuy ? "side-buy" : "side-sell"}`}>{isBuy ? "BUY" : "SELL"}</span>
        <span className="proposal-symbol">{proposal.symbol}</span>
        <span className="proposal-qty">{fmtQty(proposal.quantity)} sh</span>
        <span className="proposal-type">
          {proposal.type === "market" ? "Market order" : `Limit ${fmtPrice(proposal.limitPrice ?? 0)}`}
        </span>
      </div>

      {proposal.rationale ? <p className="proposal-rationale">{proposal.rationale}</p> : null}

      {proposal.status === "approved" && proposal.orderId ? (
        <p className="proposal-result result-ok">
          Passed the paper-trading risk checks and was submitted · Order ID{" "}
          <code>{proposal.orderId}</code>. You can review the fill and position in the trading panels.
        </p>
      ) : null}
      {proposal.status === "dismissed" ? (
        <p className="proposal-result result-muted">
          Proposal dismissed — no order was placed; cash and positions are unchanged.
        </p>
      ) : null}

      {error ? <p className="proposal-result result-error">{error}</p> : null}

      {pending ? (
        <div className="proposal-actions">
          <button
            type="button"
            className="btn-approve"
            onClick={handleApprove}
            disabled={busy !== null}
          >
            {busy === "approve" ? "Placing order…" : "Approve & place order (paper)"}
          </button>
          <button
            type="button"
            className="btn-dismiss"
            onClick={handleDismiss}
            disabled={busy !== null}
          >
            {busy === "dismiss" ? "Working…" : "Dismiss"}
          </button>
          <span className="proposal-note">The agent never fills orders automatically</span>
        </div>
      ) : null}
    </div>
  );
}
