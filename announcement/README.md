# Announcements · 公告與排程

## English

Use `/announce create` in a server. Choose a text or announcement channel and plain text (default) or card. A style alone selects a card. A template ID loads the saved format and style in preference to those options. Drafts autosave privately. Reopen with `/announce list` or `/announce manage id`. All commands and editing controls require Manage Server.

1. Set **Content**. Cards require a title or description. Include useful text even if an image fails. **Appearance** accepts a color preset or #RRGGBB, HTTPS title link, thumbnail, banner, and a yes/no timestamp.
2. In **Fields & links**, put one entry on each line. Use `Name | Value | inline` for a card field (omit the last part for its own row, six maximum). Use `Join | https://example.org | 🎮` for a button (emoji optional, three maximum). Use literal ASCII pipes as separators. Images and links require HTTPS, up to 512 characters per URL.
3. Use `{server}`, `{count}`, `{channel}`, `{date}` and `{time}`. Variables expand at delivery. Text outside the card including role mentions must fit 2,000 characters. A card can contain 6,000 characters in total. Each modal input accepts up to 4,000 characters. Select up to three notification roles. No other mentions trigger notifications.
4. Choose **When to send**. **Preview** checks permissions and displays a private sample and destination. Only **Confirm publication** sends the message or enables the schedule. Anyone with access to the channel can see the posted message. No crossposting.
5. **Save shared template** shares the content and styling with other managers. Use `/announce templates` to modify, remove or start a draft from a template. The channel, notifications and schedule stay separate. Existing jobs retain their own content.

### Scheduling and operations

Use `/announce timezone zone:Asia/Taipei` to change the default for new drafts. Existing jobs keep their zone. Supply local YYYY-MM-DD and HH:mm (24-hour clock). Choose once, daily, weekly (Monday = 1, e.g. 1,3,5), or monthly (1–31 or `last`). Nonexistent dates and daylight-saving gaps are skipped. Repeated minutes use the first occurrence. End with an inclusive date or a total number of scheduled occurrences. Leave blank to continue until stopped.

Both publisher and bot must have View Channel, Send Messages and, for cards, Embed Links. For restricted roles both need permission to mention them. If access or a role disappears the job stops. Restore access or edit the targets, preview and confirm. A new manager can take over. Editing a schedule creates a private draft. The original runs until replacement is confirmed. Paused and missed slots consume the count. Replace an expired one-time schedule with a future time.

A single bot instance checks due jobs every ten seconds. After downtime only the newest occurrence within 15 minutes is eligible. Confirmed temporary failures retry up to twice within that window. For uncertain delivery check the original channel and scheduled time in **30-day history** before manually sending again. The bot never automatically repeats that occurrence. Use the message selector in history to replace an existing post without notifications. This starts with the job's current content. Check older messages before overwriting them. Cancellation retains public posts.

Data lives in `plugin-data/announcement/jobs.sqlite` under the host data folder. Requires a host with Node 24 and built-in SQLite. Keep a backup while the bot is stopped. Delivery history contains identifiers, times and outcomes. Jobs and templates retain their current content.

---

## 繁體中文

在伺服器內使用 `/announce create`，選擇文字或公告頻道，再選純文字（預設）或卡片。只選樣式會建立卡片。若填入範本編號，優先採用範本格式和外觀。草稿會自動私下儲存，可用 `/announce list` 或 `/announce manage id` 重新開啟。所有管理操作都需要「管理伺服器」。

1. 設定「內容」。卡片標題與正文至少填一項，避免圖片失效後缺少重要資訊。「外觀」可填預設色或 #RRGGBB、標題連結、縮圖、橫幅和時間戳（yes/no）。
2. 「資訊欄與連結」每行填一筆，使用半形直線分隔。資訊欄最多六筆，例如 `地點 | 大廳 | inline`，省略最後一段可獨立成行。連結按鈕最多三個，例如 `報名 | https://example.org | 🎮`，表情可省略。圖片和連結僅支援 HTTPS，每個網址最多 512 字。
3. 可用 `{server}`、`{count}`、`{channel}`、`{date}`、`{time}` 代入發送時的資料。卡片外文字含通知限 2,000 字，卡片合計限 6,000 字，單個表單輸入框最多 4,000 字。只有選定的身分組會收到通知，最多三組。
4. 選擇發送時間，再按「預覽」私下檢查權限、內容及目標。只有按「確認發布」才會送出或啟用排程。發出後所有可查看頻道的人都能看到公告，機器人不會自動跨服發布。
5. 「另存共用範本」會與其他管理員分享內容及造型。使用 `/announce templates` 修改、移除或從範本建立草稿。範本不含發送頻道、通知及排程，已建立的任務保留原有版本。

### 排程與管理

用 `/announce timezone zone:Asia/Taipei` 更改新草稿預設時區。既有任務保留建立時區。日期用 YYYY-MM-DD，時間用當地 24 小時制 HH:mm。可選一次、每日、每週（週一為 1，例如 1,3,5）、每月（1 至 31 或月底 last）。不存在的日期與夏令時間跳過，重複時間只發第一次。結束欄可填日期（含當日）或排定總場次，留白則持續至手動停用。

發布者及機器人都需有查看頻道、發送訊息權限，卡片另需嵌入連結。受限制身分組須雙方皆可提及。失權或身分組失效時會停止發送。修復權限或修改目標後，重新預覽並確認，也可由其他管理員接手。修改排程會建立私人草稿，確認取代前原任務繼續執行。暫停、漏發均計入場次。過期的一次性任務請重新指定未來時間。

單一機器人實例每十秒檢查排程。離線後只考慮最近一次，遲到不超過 15 分鐘才補發。確認未送出的暫時性錯誤於期限內最多重試兩次。遇到待確認，請先在「30 天紀錄」核對預定時間及原頻道，機器人不會自動重送該場。從紀錄選擇訊息可無通知修正舊文，以任務目前內容開始編輯，覆蓋前請先核對原文。取消任務會保留舊文。

資料位於主程式資料目錄下的 `plugin-data/announcement/jobs.sqlite`，需 Node 24 內建 SQLite。請在機器人停止時備份。發送紀錄只存識別碼、時間與結果，任務與範本各自保有當前內容。
