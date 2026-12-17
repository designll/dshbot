# Telegram Source

The Telegram Source adds a private-chat entry to the upstream Superagent. It uses long polling, so it needs no public port or webhook. It accepts messages only from chat IDs listed in **Sources → Telegram**, and the Policy's Telegram `allowed` user list must separately authorize who can originate work. Both lists default to empty. Text messages are supported; media, groups and channel posts are ignored.

## Configure

1. Create a Telegram bot with BotFather. Put its token in the DSH process environment as `DBOT_TELEGRAM_TOKEN`; do not put it in a repository, `cordis.patch.yml`, or a chat message. Restrict the environment file to the dedicated service account.
   A personal Telegram account is only needed to create and message the bot. The bot token is a separate secret issued by BotFather.
2. Configure and start the upstream Superagent as described in [006 Deployment](006-deployment.md). Its GitHub repository and a **dedicated agent GitHub account** remain required by upstream setup even if Telegram is the only request channel. Keep the GitHub Source disabled if you do not want GitHub requests.
   Also configure a DSH model provider. For the DeepSeek API-key provider, set `DEEPSEEK_API_KEY=...` in the same private environment file, or configure the provider in DSH **Settings → Models**. This credential authorizes model calls and is separate from both the Telegram bot token and GitHub login. Do not commit or paste it into chat.
3. In **Sources → Telegram**, add the numeric private `chat_id`. In **Eval → On each Source**, add the numeric Telegram `user_id` to `allowed`. Start with only your own IDs. Keep the Policy in `observe` mode until you have verified routing, then enable accepted work deliberately.
4. Send a text request to the bot. `/status` lists up to five open Telegram Tickets in that chat. Replies to a bot message carrying `[dbot:<ticket-id>]` are routed to that Ticket's original thread; replies to an incoming user message use its persisted thread mapping.

The Source persists `update_id + 1` after each processed update. Replayed updates have stable Trigger IDs, so one update cannot create duplicate Tickets. Worker `progress` reports are projected to the original chat once per report version only after the Router or a person passes that exact version in Review Desk. Router decisions and final answers still use the upstream path. The DSH web panel remains bound to `127.0.0.1:3082`; use an authenticated tunnel for remote access.

## Current limits

- The upstream runtime still requires a model provider and a GitHub agent account with write access to the configured repository. Telegram-only setup is future work.
- Telegram `sendMessage` has no idempotency key. If an HTTP request succeeds remotely but the response times out, an Outbox retry can duplicate a reply. Progress notices are deduplicated before enqueueing but share this delivery limit.
- `/status` is the only deterministic command. Stop, retry and approval still follow the Router and management panel.
- A reply to a bot message without a Ticket marker starts a new task; Telegram does not expose arbitrary past chat history through the Bot API.
- Single outgoing messages are limited to 4096 characters and upstream IM replies to 100 words.
