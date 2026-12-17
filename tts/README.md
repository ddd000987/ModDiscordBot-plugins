# Text to Speech (`tts`)

A text-to-speech plugin for ModDiscordBot that joins a voice channel and reads messages from that voice channel's text chat aloud.

## Features

- **Voice Channel Reading**: Join your current voice channel with `/tts join` and automatically read aloud messages posted in that voice channel's text chat.
- **On-Demand Speech**: Use `/tts say text:<message>` to speak text directly in the connected voice channel.
- **Auto Language Detection**: Automatically detects Traditional Chinese (`zh-TW`) vs. English (`en`) per message, or lock to a single language in plugin settings.
- **Text Cleaning**: Optional URL stripping, mention/channel/emoji/spoiler/code placeholders, repeated character collapsing, speaker-name prefix, and per-message character limit.
- **Auto-Leave**: Automatically leaves the voice channel after a configurable delay when no human members remain (set to `0` to disable).
- **Per-Guild Queue & Safety**: Queues up to 5 messages per server with a 30-second timeout per spoken message.
- **No External FFmpeg Required**: Ships its own voice, Opus, DAVE encryption, and MP3 decoding runtime.

## Commands

Server administrators can restrict `/tts` access through Discord's Server Settings > Integrations.

- `/tts join` — Join the voice channel you are currently in and start reading its text chat.
- `/tts leave` — Disconnect from the current voice channel.
- `/tts say text:<message>` — Speak the given text in the connected voice channel.

## Requirements

- Enable the **Message Content Intent** for your bot in the Discord Developer Portal so the plugin can read messages in the voice channel's text chat.
- Grant the bot **View Channel**, **Connect**, and **Speak** permissions in the target voice channel.

## Settings

Configure these options in the app's **My plugins** settings page:

- **Auto-leave delay (seconds)** (`0`–`3600`, default `30`; `0` = never)
- **Max characters per message** (`1`–`1000`, default `200`)
- **Speech language** (`auto`, `zh-TW`, `en`, default `auto`)
- **Include speaker name** (default `true`)
- **Ignore bot messages** (default `true`)
- **Ignore messages with attachments or stickers** (default `true`)
- **Strip URLs** (default `true`)
- **Max repeated characters** (`0`–`20`, default `3`; `0` = disabled)
