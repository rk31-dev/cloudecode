import * as fs from "fs";
import * as path from "path";
import * as yaml from "js-yaml";

export interface DiscordConfig {
  allowedUsers: string[];
  allowedGuilds: string[];
  allowedChannels: string[];
  requireMention: boolean;
  dmPrefix: string;
}

export interface ClaudeConfig {
  cwd: string;
  maxTurns: number;
  sessionTimeoutMinutes: number;
  systemPrompt: string;
  allowedTools: string[];
  deniedTools: string[];
}

export interface LoggingConfig {
  level: "debug" | "info" | "warn" | "error";
}

export interface AppConfig {
  discord: DiscordConfig;
  claude: ClaudeConfig;
  logging: LoggingConfig;
}

const defaults: AppConfig = {
  discord: {
    allowedUsers: [],
    allowedGuilds: [],
    allowedChannels: [],
    requireMention: true,
    dmPrefix: "",
  },
  claude: {
    cwd: ".",
    maxTurns: 10,
    sessionTimeoutMinutes: 30,
    systemPrompt:
      "You are a helpful AI assistant accessible via Discord. Be concise in your responses when appropriate for chat.",
    allowedTools: ["Read", "Glob", "Grep", "Bash"],
    deniedTools: [],
  },
  logging: {
    level: "info",
  },
};

function deepMerge<T>(base: T, override: Partial<T>): T {
  const result = { ...base };
  for (const key of Object.keys(override) as (keyof T)[]) {
    const val = override[key];
    if (
      val !== null &&
      typeof val === "object" &&
      !Array.isArray(val) &&
      typeof base[key] === "object"
    ) {
      result[key] = deepMerge(base[key] as object, val as object) as T[keyof T];
    } else if (val !== undefined) {
      result[key] = val as T[keyof T];
    }
  }
  return result;
}

export function loadConfig(configPath?: string): AppConfig {
  const filePath = configPath ?? process.env.CONFIG_PATH ?? "./config.yaml";
  const resolved = path.resolve(filePath);

  if (!fs.existsSync(resolved)) {
    console.warn(`Config file not found at ${resolved}, using defaults`);
    return defaults;
  }

  const raw = fs.readFileSync(resolved, "utf-8");
  const parsed = yaml.load(raw) as Partial<AppConfig>;
  return deepMerge(defaults, parsed ?? {});
}

export function isUserAllowed(config: AppConfig, userId: string): boolean {
  const { allowedUsers } = config.discord;
  if (allowedUsers.length === 0) return false;
  if (allowedUsers.includes("*")) return true;
  return allowedUsers.includes(userId);
}

export function isChannelAllowed(
  config: AppConfig,
  guildId: string | null,
  channelId: string
): boolean {
  const { allowedGuilds, allowedChannels } = config.discord;

  // DMs (no guild)
  if (guildId === null) return true;

  // Guild message: check guild allowlist
  if (allowedGuilds.length > 0 && !allowedGuilds.includes(guildId)) {
    return false;
  }

  // Channel allowlist (only applied if non-empty)
  if (allowedChannels.length > 0 && !allowedChannels.includes(channelId)) {
    return false;
  }

  return true;
}
