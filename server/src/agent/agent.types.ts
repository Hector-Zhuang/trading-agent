export type ProposalStatus = "pending" | "approved" | "dismissed" | "expired";

export interface ProposalDto {
  id: string;
  sessionId: string | null;
  toolCallId: string | null;
  symbol: string;
  side: "buy" | "sell";
  type: "market" | "limit";
  quantity: number;
  limitPrice: number | null;
  rationale: string | null;
  status: ProposalStatus;
  orderId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface ProposalRow {
  id: string;
  session_id: string | null;
  tool_call_id: string | null;
  symbol: string;
  side: "buy" | "sell";
  type: "market" | "limit";
  quantity: number;
  limit_price: number | null;
  rationale: string | null;
  status: ProposalStatus;
  order_id: string | null;
  created_at: string;
  decided_at: string | null;
}
