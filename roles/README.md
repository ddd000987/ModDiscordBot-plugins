# Roles Plugin (`roles`)

Self-assign button role panels, reaction roles, and manual or bulk role management for ModDiscordBot.

## Required Setup

1. Enable **Server Members Intent** (`GuildMembers`) in the Discord Developer Portal for your bot.
2. Ensure the bot has **Manage Roles** (plus **View Channel**, **Send Messages**, **Embed Links**, **Read Message History**, and **Add Reactions**).
3. In **Server Settings → Roles**, drag the bot's own role **above** every role you want it to assign or remove.

## Commands

All commands live under `/roles` and require the **Manage Roles** permission.

### Button Role Panels
- `/roles panel create channel title [description] [mode]` — Post a new role panel embed (`toggle`, `add`, or `unique`, default `toggle`).
- `/roles panel add-button message role [label] [emoji] [style] [channel]` — Add a role button (up to 25 per panel, 5 per row). Pass a message link, or a message ID together with `channel`.
- `/roles panel remove-button message role [channel]` — Remove a role button from a panel.
- `/roles panel mode message mode [channel]` — Change a panel's mode and rewrite its buttons.

### Reaction Roles
- `/roles reaction add message emoji role` — Map a Unicode or custom emoji on a message to a role and react with it.
- `/roles reaction remove message emoji` — Remove a reaction role mapping and the bot's reaction.
- `/roles reaction list` — List all reaction role mappings in the server.

### Manual & Bulk Assignment
- `/roles give user role` / `/roles take user role` — Give or remove a role for a single member.
- `/roles bulk-give has give` / `/roles bulk-take has take` — Give or remove a role for all members who have `has` (use `@everyone` for all members), with a 60-second confirmation prompt and sequential progress updates.

## Safety Checks

- Refuses `@everyone`, bot/integration-managed roles, and roles equal to or above the bot's highest role.
- Command invokers cannot manage roles equal to or above their own highest role (server owner is exempt).
- Self-assign panels and reaction roles refuse roles with elevated moderation or administrative permissions (re-checked at click/reaction time).
