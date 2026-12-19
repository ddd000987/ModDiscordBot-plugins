# Changelog

## 1.0.4

- Slash command, subcommand and option names now follow the user's Discord language (English or Traditional Chinese), like their descriptions.

---

- 斜線指令、子指令和選項名稱現在會跟說明文字一樣，依使用者的 Discord 語言顯示英文或繁體中文。

## 1.0.3

**Action required:** enable the **Message Content Intent** for your bot in the Discord Developer Portal (**Bot** → **Privileged Gateway Intents**) before updating. Without it, the bot cannot log in.

- Transcripts now include members' messages, attachments and embeds. They used to be blank because the plugin did not request the Message Content intent.
- `/ticket setup` and `/ticket settings` now check for the Manage Server permission themselves, even if a server changed the command's default permissions.
- Settings changes reply right away and refresh the panel afterwards, so they no longer fail with "This interaction failed" on a slow connection.
- Long panel titles, descriptions and welcome messages are shortened to Discord's limits instead of breaking the panel.
- `@everyone` can no longer be chosen as a support role, and the welcome message only pings the ticket opener and support roles.

---

**需要處理**：更新前請先在 Discord Developer Portal 為機器人開啟 **Message Content Intent**（**Bot** → **Privileged Gateway Intents**），否則機器人將無法登入。

- 對話紀錄現在會包含成員的訊息、附件和嵌入內容。之前插件沒有要求 Message Content 意圖，所以這些內容是空白的。
- `/ticket setup` 和 `/ticket settings` 現在會自行檢查「管理伺服器」權限，即使伺服器改過指令的預設權限也一樣。
- 變更設定會先立即回應再更新面板，連線較慢時不會再出現「此互動失敗」。
- 過長的面板標題、說明和歡迎訊息會截短到 Discord 的上限，不會再讓面板發布失敗。
- 不能再把 `@everyone` 設為客服身分組，歡迎訊息也只會提及開單者和客服身分組。

## 1.0.2

- The plugin now has a **Settings** button in the app's **My plugins** page. It explains that ticket settings are managed in Discord with `/ticket settings`.

---

- 應用程式的**我的插件**頁面現在會顯示此插件的**設定**按鈕，說明工單設定要在 Discord 中用 `/ticket settings` 調整。

## 1.0.1

Bug fixes that protect ticket data when something goes wrong.

- A damaged ticket data file is backed up and left alone instead of being replaced with empty data, which used to reset ticket numbers. Commands reply with an error until the file is fixed.
- A temporary Discord error (timeout, missing permission) during auto-close no longer deletes the ticket record. Only a channel that really no longer exists is cleaned up.
- Deleting a ticket keeps its record and tells you why if the channel can't be deleted, instead of reporting success.
- A ticket that gets a new message just as auto-close runs is no longer closed.

---

修正問題，避免出錯時遺失工單資料。

- 工單資料檔損壞時會先備份並保留原檔，不會被空白資料覆蓋（以前會讓工單編號重新從 1 開始）。檔案修好前，指令會回覆錯誤訊息。
- 自動關閉時遇到 Discord 暫時性錯誤（逾時、權限不足），不會再刪除工單紀錄；只有確定已不存在的頻道才會被清除。
- 刪除工單時如果頻道刪不掉，會保留紀錄並告訴你原因，不會再顯示成功。
- 自動關閉執行的同時有人回覆，該工單不會被關閉。

## 1.0.0

First release: support tickets in a category of your choice. Closed tickets are hidden from the opener but kept, and staff can reopen or delete them with buttons. Optional features, all configurable with `/ticket settings`: private thread mode, ticket types, intake forms, open-ticket limit, staff roles, panel customization, HTML transcripts (to a channel and/or DM), event log channel, claiming and auto-close.

---

首個版本：在你指定的類別中建立工單頻道。關單後開單者看不到，但頻道保留，管理員可用按鈕重新開啟或刪除。可選功能都能用 `/ticket settings` 設定：私人討論串模式、工單類型、開單表單、開單上限、客服身分組、面板外觀、HTML 對話紀錄（傳到頻道及／或私訊）、事件紀錄頻道、認領與自動關閉。
