# Discord Claude Code Control

DiscordからClaude Codeを操作できるボット。[OpenClaw](https://github.com/openclaw/openclaw)のアーキテクチャを参考に、シンプルに実装したもの。

## アーキテクチャ

```
Discord Message
      ↓
Discord Bot (discord.js)  ← アクセス制御 (ユーザー/チャンネル allowlist)
      ↓
Session Manager            ← ユーザーごとに会話履歴を維持
      ↓
Claude Code SDK (query)    ← ストリーミングで応答を受信
      ↓
Discord Message            ← リアルタイムで編集しながら表示
```

OpenClawと同様の「チャンネルアダプター」パターンを採用。Discord固有のロジックは `bot.ts` に閉じており、Claude連携ロジック (`claude.ts`) は他のプラットフォームにも再利用できる。

## セットアップ

### 1. Discord Botの作成

1. [Discord Developer Portal](https://discord.com/developers/applications) でアプリを作成
2. Bot → 「Reset Token」でトークンを取得
3. Bot → Privileged Gateway Intents で **Message Content Intent** を有効化
4. OAuth2 → URL Generator で `bot` スコープ + 必要なパーミッションを選択してサーバーに追加

### 2. インストール

```bash
git clone <this-repo>
cd discord-claude-code-control
npm install

# 設定ファイルを作成
cp .env.example .env
# .env に DISCORD_BOT_TOKEN を記入

# config.yaml の allowedUsers に自分のDiscord IDを追加
```

Discord IDの確認方法: Discordの設定 → 詳細 → 開発者モードをON → 自分のアイコンを右クリック → 「IDをコピー」

### 3. 起動

```bash
# 開発時
npm run dev

# ビルドして本番起動
npm run build
npm start
```

## 使い方

### DM

ボットにDMを送ると直接Claude Codeが応答する。

```
あなた: src/index.tsを読んで要約して
Bot: [Claude Codeの応答]
```

### サーバーチャンネル

`config.yaml` で `requireMention: true` の場合、メンションが必要。

```
あなた: @ClaudeBot このプロジェクトのテストを実行して
Bot: [Claude Codeの応答]
```

### 特殊コマンド

| コマンド | 動作 |
|---------|------|
| `/abort` | 実行中のクエリを中止 |
| `/reset` | セッション履歴をリセット |
| `/status` | セッションの状態確認 |
| `/help` | ヘルプを表示 |

## 設定 (config.yaml)

```yaml
discord:
  allowedUsers:         # 許可するDiscordユーザーID
    - "123456789"
  allowedGuilds: []    # 許可するサーバーID (空=DMのみ)
  allowedChannels: []  # 許可するチャンネルID (空=全チャンネル)
  requireMention: true # サーバーでメンション必須にするか

claude:
  cwd: "."             # Claude Codeの作業ディレクトリ
  maxTurns: 10         # 1クエリあたりの最大ターン数
  sessionTimeoutMinutes: 30  # セッションタイムアウト
  allowedTools:        # 使用を許可するツール
    - "Read"
    - "Glob"
    - "Grep"
    - "Bash"
```

## セキュリティ上の注意

- `allowedUsers` は必ず設定すること。空のままだと誰も使えない（安全側のデフォルト）
- `Bash` ツールを許可するとシェルコマンドが実行可能になる。信頼できるユーザーのみに使わせること
- OpenClawと同様、ボットはローカルで動作するため、マシンへのアクセス権に注意

## OpenClawとの違い

| 機能 | OpenClaw | このボット |
|------|---------|-----------|
| 対応プラットフォーム | 12+ (Discord/Telegram/WhatsApp等) | Discord のみ |
| 永続メモリ | あり (SQLite + vector search) | なし (セッション内のみ) |
| スキルシステム | あり (ClawHub) | なし |
| マルチエージェント | あり | なし |
| セットアップの複雑さ | 高 | 低 |

シンプルにDiscordからClaude Codeを動かしたいだけなら、このボットで十分。
