import type { AgentEnvelope } from "../types";

export interface ChatStreamPayload {
  question: string;
  resumeSessionId?: string;
}

export interface ChatStreamHandlers {
  onMeta?: (meta: { sessionId: string }) => void;
  onAgent?: (envelope: AgentEnvelope) => void;
  onLog?: (log: { stream: string; text: string }) => void;
  onError?: (error: { message: string }) => void;
  onDone?: (done: { code: number; signal: string | null }) => void;
}

interface SseFrame {
  event: string;
  data: unknown;
}

/** Parse one SSE block (one or more `event:`/`data:` lines separated by a blank line). */
function parseFrame(raw: string): SseFrame | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of raw.split("\n")) {
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      // SSE strips exactly one leading space after the colon.
      dataLines.push(line.slice(5).startsWith(" ") ? line.slice(6) : line.slice(5));
    }
  }
  if (dataLines.length === 0) return null;
  const joined = dataLines.join("\n");
  try {
    return { event, data: JSON.parse(joined) as unknown };
  } catch {
    return { event, data: joined };
  }
}

function dispatch(frame: SseFrame, handlers: ChatStreamHandlers): void {
  const data = frame.data;
  switch (frame.event) {
    case "meta":
      handlers.onMeta?.(data as { sessionId: string });
      break;
    case "agent":
      handlers.onAgent?.(data as AgentEnvelope);
      break;
    case "log":
      handlers.onLog?.(data as { stream: string; text: string });
      break;
    case "error":
      handlers.onError?.(data as { message: string });
      break;
    case "done":
      handlers.onDone?.(data as { code: number; signal: string | null });
      break;
    default:
      break;
  }
}

/**
 * POSTs to the SSE bridge (EventSource cannot POST), reads the stream with Fetch ReadableStream,
 * and resolves when the server closes the response. Aborting `signal` also makes the server kill
 * the spawned CLI child (res 'close' handler).
 */
export async function streamAgentChat(
  payload: ChatStreamPayload,
  handlers: ChatStreamHandlers,
  signal: AbortSignal,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch("/api/agent/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new Error("Cannot reach the Agent backend (port 3101). Start it with npm run paper:server");
  }

  if (!response.ok || !response.body) {
    let message = `Agent request failed (HTTP ${response.status})`;
    try {
      const body = (await response.json()) as { message?: string | string[] };
      if (body.message) message = Array.isArray(body.message) ? body.message.join("; ") : body.message;
    } catch {
      // keep HTTP status message
    }
    throw new Error(message);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const consume = (chunk: string) => {
    buffer += chunk;
    let separator = buffer.indexOf("\n\n");
    while (separator !== -1) {
      const rawFrame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      const frame = parseFrame(rawFrame);
      if (frame) dispatch(frame, handlers);
      separator = buffer.indexOf("\n\n");
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    consume(decoder.decode(value, { stream: true }));
  }
  consume(decoder.decode());
  if (buffer.trim()) {
    const frame = parseFrame(buffer);
    if (frame) dispatch(frame, handlers);
  }
}
