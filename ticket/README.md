# Ticket Plugin (`ticket`)

A per-guild configurable support ticket system for ModDiscordBot.

## Requirements

- Enable the **Message Content Intent** for your bot in the Discord Developer Portal (**Bot** → **Privileged Gateway Intents**). Transcripts need it to include members' messages, and the bot cannot log in without it once this plugin is installed.

## Features

- **Channel & Thread Modes**: Create private text channels (`ticket-0001`, with automatic category creation and overflow to `Tickets 2`, `Tickets 3`, ...) or private threads inside the panel channel.
- **Ticket Lifecycle**: Open, close (with confirmation), reopen (staff only), and delete (staff only) with persistent records that survive bot restarts.
- **Per-User Open Limit**: Configurable limit of 1–10 simultaneously open tickets per member (default: 1).
- **Ticket Types**: Configure up to 25 ticket types with optional emoji, description, per-type support roles, and per-type category overrides. Display as buttons or a select menu.
- **Opening Form**: Optional modal form (up to 5 questions) shown before opening a ticket; answers are included in the welcome embed.
- **Staff Claiming**: Optional Claim / Unclaim button for support staff.
- **HTML Transcripts & DM**: Generate self-contained HTML transcripts on close, post them to a transcript channel with a summary embed, and/or DM them to the opener.
- **Event Logging**: Optional one-line log entries in a dedicated log channel for open, close, auto-close, reopen, delete, claim, and unclaim events.
- **Auto-Close**: Optional inactivity timer (1–720 hours) with a configurable warning period before automatic closure.
- **Panel Customization**: Customize panel title, description, embed colour, button label/emoji, and welcome message (`{user}`, `{number}`, `{type}`).
- **Bilingual**: Full English (`en`) and Traditional Chinese (`zh-TW`) localization.

## Commands

Requires **Manage Server** (`ManageGuild`) permission.

- `/ticket setup [channel] [category] [support_role] [mode] [form] [style]` — Post (or replace) the ticket panel in the chosen channel and save settings.
- `/ticket settings` — Open the ephemeral interactive settings menu for all sections (General, Panel, Types, Form, Support Roles, Transcript & DM, Log Channel, Claim, Auto-close).
