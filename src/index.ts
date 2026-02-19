/**
 * Entry point for Discord Claude Code Control.
 *
 * Wires together:
 *   1. Configuration loading (config.yaml + .env)
 *   2. Claude Code session manager
 *   3. Discord bot
 */

import "dotenv/config";
import { loadConfig } from "./config.js";
import { ClaudeSessionManager } from "./claude.js";
import { DiscordBot } from "./bot.js";

async function main(): Promise<void> {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) {
    console.error(
      "[startup] DISCORD_BOT_TOKEN is not set.\n" +
        "  Copy .env.example to .env and fill in your token."
    );
    process.exit(1);
  }

  const config = loadConfig();
  console.log("[startup] Config loaded");
  console.log(`[startup] Allowed users: ${config.discord.allowedUsers.join(", ") || "(none)"}`);
  console.log(`[startup] Claude tools: ${config.claude.allowedTools.join(", ")}`);

  const claude = new ClaudeSessionManager(config.claude);
  const bot = new DiscordBot(config, claude);

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.log(`\n[shutdown] ${signal} received, shutting down…`);
    claude.destroy();
    bot.destroy();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("uncaughtException", (err) => {
    console.error("[fatal] Uncaught exception:", err);
    shutdown("uncaughtException");
  });

  console.log("[startup] Starting Discord bot…");
  await bot.start(token);
}

main().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
