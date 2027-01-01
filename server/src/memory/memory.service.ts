import { Injectable, Logger } from "@nestjs/common";
import { existsSync, mkdirSync, readFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Reads and writes the SAME append-only memory files the CLI engine's Memory class owns
 * (~/.tauric/tradingagents/memory/{notes,decisions}.jsonl), so notes added in the web UI are
 * picked up by the next spawned agent turn through its notesContext() injection.
 *
 * The engine uses file locks for its own multi-process writes; web writes are infrequent and are
 * serialized inside this process by a simple promise chain. Each note is one O_APPEND JSON line.
 */
@Injectable()
export class MemoryService {
  private readonly logger = new Logger(MemoryService.name);
  private readonly dir: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor() {
    const home =
      process.env.TRADINGAGENTS_HOME && path.isAbsolute(process.env.TRADINGAGENTS_HOME)
        ? process.env.TRADINGAGENTS_HOME
        : path.join(homedir(), ".tauric", "tradingagents");
    this.dir = path.join(home, "memory");
  }

  list(): {
    notes: Array<Record<string, unknown>>;
    decisions: Array<Record<string, unknown>>;
    lessons: Array<Record<string, unknown>>;
  } {
    return {
      notes: this.readJsonl("notes.jsonl").filter((e) => e.kind === "note"),
      decisions: this.readJsonl("decisions.jsonl").filter((e) => e.kind === "decision"),
      lessons: this.readJsonl("decisions.jsonl").filter((e) => e.kind === "lesson"),
    };
  }

  async addNote(text: string): Promise<Record<string, unknown>> {
    const note = {
      kind: "note",
      text: text.trim(),
      recorded: new Date().toISOString().slice(0, 10),
      // Marks provenance; the engine only requires kind/text/recorded.
      session: "web-ui",
      turn: "manual",
    };
    // Serialize appends within the server process; ensure the directory exists on first use.
    this.writeChain = this.writeChain.then(
      () =>
        new Promise<void>((resolve, reject) => {
          try {
            mkdirSync(this.dir, { recursive: true });
            appendFileSync(path.join(this.dir, "notes.jsonl"), `${JSON.stringify(note)}\n`, {
              encoding: "utf8",
            });
            resolve();
          } catch (cause) {
            reject(cause instanceof Error ? cause : new Error(String(cause)));
          }
        }),
    );
    // Await the append so the HTTP response only succeeds once the note is durably written.
    await this.writeChain;
    return note;
  }

  /** Parse a JSONL file tolerantly: a torn/partial last line is skipped, never fails the panel. */
  private readJsonl(file: string): Array<Record<string, unknown>> {
    const full = path.join(this.dir, file);
    if (!existsSync(full)) return [];
    let raw: string;
    try {
      raw = readFileSync(full, "utf8");
    } catch (cause) {
      this.logger.warn(`cannot read ${file}: ${String(cause)}`);
      return [];
    }
    const rows: Array<Record<string, unknown>> = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const value = JSON.parse(trimmed) as unknown;
        if (value && typeof value === "object") rows.push(value as Record<string, unknown>);
      } catch {
        // Damaged/torn line: ignore (the CLI has its own repair path for locked files).
      }
    }
    return rows;
  }
}
