# Changelog

## 1.0.1

- Join and leave messages are shortened to Discord's length limits, so a long custom template with many placeholders no longer makes the message fail to send.

---

- 加入與離開訊息會截短到 Discord 的字數上限，使用大量變數的長自訂範本不會再導致訊息送不出去。

## 1.0.0

First release: customizable member join and leave notifications per server.

- Enable join and leave notifications in any text channel with `/member-log join` and `/member-log leave`, with optional custom message templates (`{mention}`, `{user}`, `{tag}`, `{server}`, `{count}`).
- Switch between rich embeds (showing user ID, account creation date, new-account warning for accounts under 7 days old, join time, and roles on leave) and plain text with `/member-log style`.
- Preview notifications privately with `/member-log test`, inspect current settings with `/member-log status`, and disable notifications with `/member-log off`.
- Bilingual English and Traditional Chinese localization.

---

首個版本：可依伺服器自訂的成員加入與離開通知插件。

- 使用 `/member-log join` 與 `/member-log leave` 在指定文字頻道啟用加入與離開通知，並可自訂訊息範本（支援 `{mention}`、`{user}`、`{tag}`、`{server}`、`{count}`）。
- 使用 `/member-log style` 切換嵌入訊息（顯示使用者 ID、帳號建立時間、未滿 7 天的新帳號警示、加入時間與離開時的身分組）或純文字樣式。
- 使用 `/member-log test` 私密預覽通知、`/member-log status` 查看目前設定、`/member-log off` 關閉通知。
- 完整支援英文與繁體中文介面。
