/**
 * Discord bot module.
 *
 * Handles message routing, access control, and live response streaming.
 * Architecture inspired by OpenClaw's channel adapter pattern:
 * each platform (Discord, Telegram, etc.) normalizes messages to a
 * common format; agent logic stays independent.
 */

import {
  Client,
  GatewayIntentBits,
  Message,
  Partials,
  TextChannel,
  DMChannel,
  type OmitPartialGroupDMChannel,
} from "discord.js";
import {
  ClaudeSessionManager,
  splitIntoChunks,
  type QueryResult,
} from "./claude.js";
import { AppConfig, isUserAllowed, isChannelAllowed } from "./config.js";

// How often to update the Discord message while streaming (ms)
const EDIT_INTERVAL_MS = 1500;
// Placeholder shown while Claude is thinking
const THINKING_PLACEHOLDER = "_Thinking..._";

export class DiscordBot {
  private client: Client;
  private claude: ClaudeSessionManager;
  private config: AppConfig;

  constructor(config: AppConfig, claude: ClaudeSessionManager) {
    this.config = config;
    this.claude = claude;

    this.client = new Client({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
      ],
      partials: [Partials.Channel, Partials.Message],
    });

    this.client.once("ready", () => {
      console.log(`[bot] Logged in as ${this.client.user?.tag}`);
      console.log(`[bot] Invite URL: ${this.buildInviteUrl()}`);
    });

    this.client.on("messageCreate", (msg) =>
      this.handleMessage(msg as OmitPartialGroupDMChannel<Message>)
    );

    this.client.on("error", (err) => {
      console.error("[bot] Discord client error:", err);
    });
  }

  async start(token: string): Promise<void> {
    await this.client.login(token);
  }

  destroy(): void {
    this.client.destroy();
  }

  // ── Message handling ────────────────────────────────────────────────────

  private async handleMessage(
    msg: OmitPartialGroupDMChannel<Message>
  ): Promise<void> {
    // Ignore bots (including ourselves)
    if (msg.author.bot) return;

    const isDM = msg.channel.type === 1; // DMChannel
    const guildId = msg.guild?.id ?? null;
    const channelId = msg.channel.id;
    const userId = msg.author.id;

    // Access control
    if (!isUserAllowed(this.config, userId)) {
      this.log("debug", `Denied user ${userId} (not in allowlist)`);
      return;
    }

    if (!isChannelAllowed(this.config, guildId, channelId)) {
      this.log("debug", `Denied channel ${channelId} in guild ${guildId}`);
      return;
    }

    // In guild channels, require a mention unless disabled
    if (!isDM && this.config.discord.requireMention) {
      const mentioned = msg.mentions.users.has(this.client.user!.id);
      if (!mentioned) return;
    }

    // Extract the prompt text (strip bot mention and prefix)
    const prompt = this.extractPrompt(msg, isDM);
    if (!prompt) return;

    // Handle special commands
    if (await this.handleCommand(prompt, msg, userId)) return;

    // Session key: per-user for DMs, per-channel for guild channels
    const sessionId = isDM ? `dm:${userId}` : `ch:${channelId}:${userId}`;

    this.log("info", `Query from ${msg.author.tag} [${sessionId}]: ${prompt.slice(0, 80)}`);

    await this.runQuery(msg, sessionId, prompt);
  }

  private extractPrompt(msg: Message, isDM: boolean): string {
    let content = msg.content;

    // Remove bot mention from guild messages
    if (!isDM && this.client.user) {
      content = content
        .replace(new RegExp(`<@!?${this.client.user.id}>`, "g"), "")
        .trim();
    }

    // Remove DM prefix if configured
    const prefix = this.config.discord.dmPrefix;
    if (isDM && prefix && content.startsWith(prefix)) {
      content = content.slice(prefix.length).trim();
    }

    return content.trim();
  }

  // ── Special commands ────────────────────────────────────────────────────

  private async handleCommand(
    prompt: string,
    msg: Message,
    userId: string
  ): Promise<boolean> {
    const cmd = prompt.trim().toLowerCase();

    if (cmd === "/abort") {
      const sessionId = this.resolveSessionId(msg, userId);
      const aborted = this.claude.abortSession(sessionId);
      await msg.reply(aborted ? "Session aborted." : "No active session to abort.");
      return true;
    }

    if (cmd === "/reset") {
      const sessionId = this.resolveSessionId(msg, userId);
      this.claude.abortSession(sessionId);
      await msg.reply("Session reset. Starting fresh.");
      return true;
    }

    if (cmd === "/status") {
      const sessionId = this.resolveSessionId(msg, userId);
      const active = this.claude.hasSession(sessionId);
      await msg.reply(
        active
          ? `Session \`${sessionId}\` is active.`
          : `No active session.`
      );
      return true;
    }

    if (cmd === "/help") {
      await msg.reply(
        [
          "**Discord Claude Code Control**",
          "",
          "Just send a message (or @mention me in a server) to talk to Claude Code.",
          "",
          "**Commands:**",
          "`/abort` — abort the current running query",
          "`/reset` — clear session history and start fresh",
          "`/status` — check if a session is active",
          "`/help` — show this message",
        ].join("\n")
      );
      return true;
    }

    return false;
  }

  // ── Query execution with live streaming ─────────────────────────────────

  private async runQuery(
    msg: Message,
    sessionId: string,
    prompt: string
  ): Promise<void> {
    // Send placeholder while Claude thinks
    let replyMsg: Message;
    try {
      replyMsg = await msg.reply(THINKING_PLACEHOLDER);
    } catch {
      this.log("warn", "Failed to send initial reply");
      return;
    }

    // Buffer for streaming chunks; periodically edit the Discord message
    let buffer = "";
    let lastEdit = Date.now();
    let editPending = false;

    const flushEdit = async () => {
      if (!editPending) return;
      editPending = false;
      const preview = buffer || THINKING_PLACEHOLDER;
      try {
        await replyMsg.edit(preview.slice(0, 1900));
      } catch {
        // Message may have been deleted; continue silently
      }
    };

    const editTimer = setInterval(flushEdit, EDIT_INTERVAL_MS);

    const onChunk = (chunk: string) => {
      buffer += chunk;
      editPending = true;
    };

    let result: QueryResult;
    try {
      result = await this.claude.query(sessionId, prompt, onChunk);
    } catch (err) {
      clearInterval(editTimer);
      const errorMsg =
        err instanceof Error ? err.message : String(err);
      await replyMsg
        .edit(`**Error:** ${errorMsg}`)
        .catch(() => undefined);
      return;
    }

    clearInterval(editTimer);

    // Final response
    const finalText = result.text;
    const toolInfo =
      result.toolsUsed.length > 0
        ? `\n-# Tools used: ${result.toolsUsed.join(", ")}`
        : "";

    const fullResponse = finalText + toolInfo;
    const chunks = splitIntoChunks(fullResponse);

    // Edit the placeholder with the first chunk
    try {
      await replyMsg.edit(chunks[0]);
    } catch {
      // Ignore
    }

    // Send additional chunks as follow-up messages
    for (let i = 1; i < chunks.length; i++) {
      try {
        await (msg.channel as TextChannel | DMChannel).send(chunks[i]);
      } catch {
        break;
      }
    }
  }

  // ── Helpers ─────────────────────────────────────────────────────────────

  private resolveSessionId(msg: Message, userId: string): string {
    const isDM = msg.channel.type === 1;
    return isDM ? `dm:${userId}` : `ch:${msg.channel.id}:${userId}`;
  }

  private buildInviteUrl(): string {
    if (!this.client.user) return "(not ready)";
    const perms = "274877908992"; // Read messages + Send messages + Message content
    return `https://discord.com/api/oauth2/authorize?client_id=${this.client.user.id}&permissions=${perms}&scope=bot`;
  }

  private log(level: string, message: string): void {
    const levels = ["debug", "info", "warn", "error"];
    const configLevel = this.config.logging.level;
    if (levels.indexOf(level) >= levels.indexOf(configLevel)) {
      const ts = new Date().toISOString();
      console.log(`[${ts}] [${level.toUpperCase()}] ${message}`);
    }
  }
}
