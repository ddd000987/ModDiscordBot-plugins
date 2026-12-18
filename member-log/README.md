# Member Log Plugin (`member-log`)

Send customizable join and leave notifications whenever members enter or leave your server.

## Required Setup

1. Enable the **Server Members Intent** in the [Discord Developer Portal](https://discord.com/developers/applications) under your application's **Bot** page.
2. Ensure the bot has **View Channel**, **Send Messages**, and **Embed Links** permissions in the target notification channel(s).

## Commands

Requires the **Manage Server** (`ManageGuild`) permission. All command replies are ephemeral.

- `/member-log join channel:<channel> [message]` — Enable join notifications in the selected text channel. Omit `message` to keep the current template, or pass `default` to restore the default localized template.
- `/member-log leave channel:<channel> [message]` — Enable leave notifications in the selected text channel.
- `/member-log style value:<embed|text>` — Switch between rich embed and plain text notifications.
- `/member-log off type:<join|leave|both>` — Disable join, leave, or both notifications.
- `/member-log test type:<join|leave>` — Preview the join or leave notification ephemerally using your own profile without posting to the channel.
- `/member-log status` — View the current notification settings for this server.

## Template Placeholders

Custom messages (up to 1000 characters) support the following placeholders:

- `{mention}` — Mentions the member (`<@id>`).
- `{user}` — Member's display name (or username).
- `{tag}` — Member's username.
- `{server}` — Server name.
- `{count}` — Current server member count.

Unknown placeholders are left unchanged.
