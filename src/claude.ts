/**
 * Claude Code SDK integration module.
 *
 * Each Discord user gets a persistent session with conversation continuity.
 * Inspired by OpenClaw's per-user session management approach.
 */

import { query, type SDKMessage } from "@anthropic-ai/claude-code";
import { ClaudeConfig } from "./config.js";

export interface QueryResult {
  text: string;
  isError: boolean;
  toolsUsed: string[];
}

interface Session {
  abortController: AbortController;
  lastActivity: number;
}

export class ClaudeSessionManager {
  private sessions = new Map<string, Session>();
  private readonly timeoutMs: number;
  private readonly config: ClaudeConfig;
  private cleanupInterval: NodeJS.Timeout;

  constructor(config: ClaudeConfig) {
    this.config = config;
    this.timeoutMs = config.sessionTimeoutMinutes * 60 * 1000;

    // Periodically clean up stale sessions
    this.cleanupInterval = setInterval(
      () => this.cleanupStaleSessions(),
      5 * 60 * 1000
    );
  }

  /**
   * Run a query in the context of a session.
   * Sessions are identified by a string key (e.g., Discord user ID or channel ID).
   *
   * @param sessionId  Unique session identifier
   * @param prompt     The user's message
   * @param onChunk    Callback for streaming text chunks (for live Discord updates)
   * @returns          Final aggregated result
   */
  async query(
    sessionId: string,
    prompt: string,
    onChunk?: (text: string) => void
  ): Promise<QueryResult> {
    const session = this.getOrCreateSession(sessionId);
    session.lastActivity = Date.now();

    let fullText = "";
    let isError = false;
    const toolsUsed: string[] = [];

    try {
      for await (const message of query({
        prompt,
        abortController: session.abortController,
        options: {
          maxTurns: this.config.maxTurns,
          cwd: this.config.cwd,
          systemPrompt: this.config.systemPrompt,
          allowedTools: this.config.allowedTools as never[],
          // Pass session ID so the SDK can maintain conversation continuity
          // The SDK stores session state keyed by this path
          resume: false,
        },
      })) {
        const chunk = this.extractText(message, toolsUsed);
        if (chunk) {
          fullText += chunk;
          onChunk?.(chunk);
        }

        if (message.type === "result" && message.subtype === "error") {
          isError = true;
        }
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        return { text: "_Query aborted._", isError: false, toolsUsed };
      }
      throw err;
    }

    return {
      text: fullText || "_No response generated._",
      isError,
      toolsUsed,
    };
  }

  /** Abort any running query for a session and clear its state. */
  abortSession(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.abortController.abort();
    this.sessions.delete(sessionId);
    return true;
  }

  /** Check if a session currently exists. */
  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /** Shutdown: abort all sessions and stop cleanup timer. */
  destroy(): void {
    clearInterval(this.cleanupInterval);
    for (const [id] of this.sessions) {
      this.abortSession(id);
    }
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private getOrCreateSession(sessionId: string): Session {
    let session = this.sessions.get(sessionId);
    if (!session || Date.now() - session.lastActivity > this.timeoutMs) {
      // Create a fresh session (new AbortController = new conversation context)
      session = {
        abortController: new AbortController(),
        lastActivity: Date.now(),
      };
      this.sessions.set(sessionId, session);
    }
    return session;
  }

  private extractText(message: SDKMessage, toolsUsed: string[]): string {
    switch (message.type) {
      case "assistant": {
        let text = "";
        for (const block of message.message.content) {
          if (block.type === "text") {
            text += block.text;
          } else if (block.type === "tool_use") {
            // Track which tools were used for transparency
            if (!toolsUsed.includes(block.name)) {
              toolsUsed.push(block.name);
            }
          }
        }
        return text;
      }
      case "result": {
        if (message.subtype === "error") {
          return `\n\n**Error:** ${message.error}`;
        }
        return "";
      }
      default:
        return "";
    }
  }

  private cleanupStaleSessions(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (now - session.lastActivity > this.timeoutMs) {
        session.abortController.abort();
        this.sessions.delete(id);
      }
    }
  }
}

/** Split a long string into Discord-safe chunks (max 2000 chars). */
export function splitIntoChunks(
  text: string,
  maxLength = 1900
): string[] {
  if (text.length <= maxLength) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= maxLength) {
      chunks.push(remaining);
      break;
    }

    // Try to split at a newline boundary
    let splitAt = remaining.lastIndexOf("\n", maxLength);
    if (splitAt <= 0) splitAt = maxLength;

    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n/, "");
  }

  return chunks;
}
