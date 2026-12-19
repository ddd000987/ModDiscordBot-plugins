# Changelog

## 1.0.1

- The plugin now requests the Server Messages intent, so deleting a role panel or reaction-role message cleans up its saved data as intended.
- Removing a reaction role for an emoji such as ❤️ now also removes the bot's own reaction from the message.

---

- 插件現在會要求「伺服器訊息」意圖，刪除身分組面板或反應身分組訊息時，會如預期清除對應的資料。
- 移除 ❤️ 這類 emoji 的反應身分組時，也會一併移除機器人在訊息上的反應。

## 1.0.0

First release: self-assign button role panels (toggle, add-only, and unique modes), reaction roles on any message, manual role assignment, and bulk role give/take with confirmation and progress updates. Includes hierarchy and dangerous-permission safety checks, startup and guild-join console warnings for unassignable or missing configured roles and missing Manage Roles permission, and full English and Traditional Chinese localization.

---

首個版本：自助式按鈕身份組面板（支援切換、僅新增與單選模式）、任意訊息的反應身份組、手動給予／收回身份組，以及附帶確認與進度回報的批次身份組操作。內建身份組階層與危險權限安全檢查、啟動與加入伺服器時在主控台警告無法指派或已刪除的身份組與缺少「管理身份組」權限，並支援英文與繁體中文介面。
