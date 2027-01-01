// Copyright 2026 Tauric Research
// SPDX-License-Identifier: Apache-2.0
/**
 * Shared HTTP client for agent tools that bridge to the local NestJS paper-trading
 * web terminal. Only configured when the web integration spawns the CLI with
 * PAPER_TRADING_URL (+ optional PAPER_AGENT_TOKEN); normal TUI/CLI runs never set it.
 */
import { ToolRefusalError, type ToolContext } from "./tool.js";

export const PAPER_BASE = (process.env.PAPER_TRADING_URL ?? "").replace(/\/+$/, "");
const PAPER_TOKEN = process.env.PAPER_AGENT_TOKEN ?? "";
const REQUEST_TIMEOUT_MS = 10_000;

export async function paperRequest<T>(
  path: string,
  init: RequestInit | undefined,
  context: ToolContext,
): Promise<T> {
  if (!PAPER_BASE) {
    throw new ToolRefusalError(
      "This paper-terminal tool is disabled: PAPER_TRADING_URL is not set. It only runs inside the web integration's agent.",
    );
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  context.signal.addEventListener("abort", () => controller.abort(), { once: true });

  let response: Response;
  try {
    response = await fetch(`${PAPER_BASE}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        ...(PAPER_TOKEN ? { "x-agent-token": PAPER_TOKEN } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch (cause) {
    throw new ToolRefusalError(
      `Cannot reach the local paper-trading service (${PAPER_BASE}): ${cause instanceof Error ? cause.message : String(cause)}. Make sure the web backend is running.`,
    );
  } finally {
    clearTimeout(timer);
  }

  const raw = await response.text();
  let body: unknown = null;
  if (raw) {
    try {
      body = JSON.parse(raw) as unknown;
    } catch {
      body = raw;
    }
  }
  if (!response.ok) {
    const message =
      body && typeof body === "object" && "message" in body
        ? Array.isArray((body as { message: unknown }).message)
          ? ((body as { message: string[] }).message ?? []).join("; ")
          : String((body as { message: unknown }).message)
        : typeof body === "string"
          ? body.slice(0, 400)
          : `HTTP ${response.status}`;
    throw new ToolRefusalError(`The paper-trading service rejected the request (${response.status}): ${message}`);
  }
  return body as T;
}

export function paperMoney(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("en-US", { maximumFractionDigits: 2 })
    : "n/a";
}
