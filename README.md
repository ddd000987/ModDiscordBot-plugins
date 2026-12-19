English | [繁體中文](README.zh-TW.md)

# ModDiscordBot Plugins

Official plugin store repository for [ModDiscordBot](https://github.com/ddd000987/ModDiscordBot). Each top-level plugin folder (containing `plugin.json`) holds the source of one plugin. On every push to `main`, CI publishes each new plugin version as its own GitHub Release (`<id>-v<version>`) and updates `index.json` at the repository root.

## Plugins

| Name | Description |
| --- | --- |
| [Tickets](ticket/README.md) | Configurable support ticket system with channel or thread modes, forms, types, transcripts, claiming, and auto-close. |
| [Announcements](announcement/README.md) | Preview, send and schedule plain messages or styled announcements with `/announce`. |
| [Polls](poll/README.md) | Named or anonymous voting with single or multiple choices and role restrictions. Start with `/poll create`. |
| [Activity](activity/README.md) | Opt in to channel statistics and member rankings without storing message content. Start with `/activity setup`. |

## Installation

Install plugins from the app: **tray icon -> Store**.

Want to build or submit a plugin? See [CONTRIBUTING.md](CONTRIBUTING.md).
