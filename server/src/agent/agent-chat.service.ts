import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from "@nestjs/common";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import type { Response } from "express";
import { ProposalsService } from "./proposals.service";
import type { ChatDto } from "./dto";

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMPACT_TIMEOUT_MS = 240_000;

export interface CompactOutcome {
  status: "completed" | "skipped" | "failed";
  turns?: number;
  kept?: number;
  reason?: string;
  error?: { kind?: string; message: string };
  /** Compaction lifecycle envelopes (compaction.started/completed) for the UI timeline. */
  events: unknown[];
}

/**
 * Bridges the web UI to the real TradingAgents CLI/engine without importing its ESM bundle:
 * each chat request spawns `node dist/cli/main.js -p <q> --json [--resume <id>]` and re-emits
 * every JSONL event envelope as an SSE `agent` event. The child inherits this server's auth/config
 * (~/.tauric), and gets PAPER_TRADING_URL/PAPER_AGENT_TOKEN for paper-account and automation tools.
 */
@Injectable()
export class AgentChatService {
  private readonly logger = new Logger(AgentChatService.name);
  private readonly cliPath: string;
  private readonly cwd: string;
  private readonly paperUrl: string;

  constructor(private readonly proposals: ProposalsService) {
    const here = __dirname; // server/dist/agent
    const repoRoot = path.resolve(here, "..", "..", "..");
    this.cwd = process.env.TRADINGAGENTS_CWD && existsSync(process.env.TRADINGAGENTS_CWD)
      ? process.env.TRADINGAGENTS_CWD
      : repoRoot;

    const candidates = [
      process.env.TRADINGAGENTS_CLI,
      path.join(this.cwd, "dist", "cli", "main.js"),
      path.resolve(here, "..", "..", "..", "dist", "cli", "main.js"),
    ].filter((p): p is string => Boolean(p));
    this.cliPath = candidates.find((p) => existsSync(p)) ?? candidates[candidates.length - 1];

    const port = process.env.PORT ?? "3101";
    this.paperUrl = process.env.PAPER_TRADING_URL ?? `http://127.0.0.1:${port}`;
  }

  stream(dto: ChatDto, res: Response): void {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    if (!existsSync(this.cliPath)) {
      this.send(res, "error", {
        message: `TradingAgents CLI build not found: ${this.cliPath}. Run npm run build in the repository root first.`,
      });
      this.send(res, "done", { code: 1 });
      res.end();
      return;
    }

    const args = [this.cliPath, "-p", dto.question, "--json"];
    if (dto.resumeSessionId?.trim()) args.push("--resume", dto.resumeSessionId.trim());

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(process.execPath, args, {
        cwd: this.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          PAPER_TRADING_URL: this.paperUrl,
          PAPER_AGENT_TOKEN: this.proposals.agentToken,
        },
      });
    } catch (cause) {
      this.send(res, "error", { message: cause instanceof Error ? cause.message : String(cause) });
      this.send(res, "done", { code: 1 });
      res.end();
      return;
    }

    let metaSent = false;
    let finished = false;

    const stdout = child.stdout;
    const stderr = child.stderr;
    if (!stdout || !stderr) {
      this.send(res, "error", { message: "Could not read the CLI subprocess stdout" });
      this.send(res, "done", { code: 1 });
      res.end();
      child.kill("SIGTERM");
      return;
    }

    const sendMeta = (sessionId: unknown) => {
      if (metaSent || typeof sessionId !== "string" || !sessionId) return;
      metaSent = true;
      this.send(res, "meta", { sessionId });
    };

    const rl = createInterface({ input: stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.startsWith("{")) {
        try {
          const envelope = JSON.parse(trimmed) as { session?: string };
          sendMeta(envelope.session);
          this.send(res, "agent", envelope);
          return;
        } catch {
          // fall through: forward malformed/non-JSON stdout as a log line
        }
      }
      this.send(res, "log", { stream: "stdout", text: trimmed.slice(0, 2_000) });
    });

    const errRl = createInterface({ input: stderr });
    errRl.on("line", (line) => {
      const text = line.trim();
      if (!text) return;
      // Keep server logs useful without forwarding potentially noisy full output to the browser.
      this.logger.warn(`cli stderr: ${text.slice(0, 500)}`);
      this.send(res, "log", { stream: "stderr", text: text.slice(0, 2_000) });
    });

    child.on("error", (cause) => {
      this.send(res, "error", { message: cause.message });
    });

    child.on("close", (code, signal) => {
      if (finished) return;
      finished = true;
      rl.close();
      errRl.close();
      this.send(res, "done", { code: code ?? (signal ? 1 : 0), signal: signal ?? null });
      res.end();
    });

    // Browser navigates away / AbortController aborts the fetch: stop the agent run.
    res.on("close", () => {
      if (finished || res.writableEnded) return;
      finished = true;
      this.logger.log("SSE client disconnected; killing CLI child");
      child.kill("SIGTERM");
    });
  }

  /**
   * Manual context compaction for one session (web "Compact now"): spawns the CLI's one-shot
   * `--compact <id>` mode and collects its JSONL compaction events plus the final compactResult.
   * The CLI commits the summarized history itself; the next chat turn resumes the compacted session.
   */
  compact(sessionId: string): Promise<CompactOutcome> {
    const id = sessionId.trim();
    if (!SESSION_ID_PATTERN.test(id)) {
      throw new BadRequestException("A valid session id is required to compact");
    }
    if (!existsSync(this.cliPath)) {
      throw new ServiceUnavailableException(
        `TradingAgents CLI build not found: ${this.cliPath}. Run npm run build in the repository root first.`,
      );
    }

    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [this.cliPath, "--compact", id, "--json"], {
        cwd: this.cwd,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          PAPER_TRADING_URL: this.paperUrl,
          PAPER_AGENT_TOKEN: this.proposals.agentToken,
        },
      });

      let stdout = "";
      let stderr = "";
      const events: unknown[] = [];
      let settled = false;
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        finish(new Error(`Compaction timed out after ${COMPACT_TIMEOUT_MS / 1000}s`));
      }, COMPACT_TIMEOUT_MS);

      const finish = (error?: Error, outcome?: CompactOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(outcome as CompactOutcome);
      };

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        let newline: number;
        while ((newline = stdout.indexOf("\n")) >= 0) {
          const line = stdout.slice(0, newline).trim();
          stdout = stdout.slice(newline + 1);
          if (!line.startsWith("{")) continue;
          try {
            const envelope = JSON.parse(line) as {
              event?: { type?: string };
              compactResult?: Omit<CompactOutcome, "events">;
            };
            if (envelope.event?.type?.startsWith("compaction.")) events.push(envelope);
            if (envelope.compactResult) {
              const { compactResult } = envelope;
              finish(undefined, { ...compactResult, events });
            }
          } catch {
            // Ignore partial/non-JSON output; the close handler validates the outcome.
          }
        }
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8").slice(-4_000);
      });
      child.on("error", (cause) => finish(cause));
      child.on("close", (code, signal) => {
        if (settled) return;
        // No compactResult line (crash / killed): surface the CLI failure instead of hanging.
        finish(
          new Error(
            `Compaction CLI exited with code ${code ?? "null"}${signal ? ` (${signal})` : ""}${
              stderr.trim() ? `: ${stderr.trim().slice(-600)}` : ""
            }`,
          ),
        );
      });
    });
  }

  private send(res: Response, event: string, data: unknown): void {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }
}
