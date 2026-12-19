# Member Activity · 活躍成員統計

## English

Enable this standalone plugin on a Node 24 ModDiscordBot host with Guilds and GuildMessages. No privileged intents, message history or external services are needed. Use a single bot instance. Give the bot View Channel in tracked channels and allow users to invoke application commands. All replies are private.

1. With Manage Server, run `/activity setup`. Tracking starts off. Select up to 25 public text channels, up to 25 excluded roles, and optionally one public channel where members may request rankings. A channel must allow everyone to view and send messages. A View Channel denial or a standard numbered ticket name prevents tracking. Clear the leaderboard channel to close member access.
2. Choose Enable, preview the scope and save. Publish the notice below yourself. Each edit replaces your previous private draft, which expires after 15 minutes. Reopen setup after another admin saves. Use Disable and save to stop collecting while retaining earlier data until expiry.
3. The default calendar is Asia/Taipei. Set the optional `timezone` parameter to an IANA zone and confirm twice. At midnight in the old zone the new calendar begins, possibly with a short first day. Existing totals stay on their original dates.

| Command | Result |
| --- | --- |
| `/activity me` | Today, last 7 and last 30 local days including today, plus regular status. |
| `/activity privacy` | Toggle member leaderboard visibility. Personal and administrator reports and totals are unaffected. |
| `/activity overview` | Admin totals, daily speakers and messages, leading channels, and the last 7 or 30 complete days compared with the preceding period. The one-day view uses the 7-day comparison. |
| `/activity top` | Admin ranking or member-safe ranking in the configured channel. Top 10 ranks, including ties. Use page for additional rows. |
| `/activity regulars` | Admin list of members with at least 3 active days in the latest 7 days. |

Two distinct fixed five-minute intervals in a local day make it active. 20:04 and 20:05 count separately. One interval per member across channels. Rankings require an active day, sort by active days then intervals capped at 24 per day, and share ties (1, 1, 3). Message counts never break ties. Member rankings omit hidden, departed and unverifiable users before ranking. To limit Discord requests, each lookup checks at most 50 candidates including previous pages. A limit warning appears if that is insufficient.

Only ordinary messages and replies count, including attachment-only posts. Bots, webhooks, edits, commands, threads and uncertain role eligibility are excluded. Deleting messages does not subtract counts. No history is fetched. Restricted channels stop counting and disappear from channel details. Check setup or overview for warnings. An asterisk marks daily rows with changes or incomplete data. Reports show up to five recent changes and suppress comparisons across gaps or changes. Connectivity checks run every 30 seconds. Unobserved losses may go undetected.

Local storage under `plugin-data/activity` keeps day, channel and member aggregates and interval markers for today and 60 prior local days. Message IDs deduplicate events for 24 hours. Settings and privacy preferences persist separately. No message bodies, links or media are saved.

> Suggested notice — We count messages and five-minute participation intervals in [channels] starting [date]. We keep today and 60 previous days without message content. Use /activity me for your totals and /activity privacy to hide from member rankings. Admin reports still include you. Participation frequency does not measure quality.

## 繁體中文

可獨立安裝於 Node 24 的 ModDiscordBot。使用 Guilds、GuildMessages，無須特權意圖、讀取歷史或外部服務。請使用單一機器人實例，讓機器人能查看統計頻道，並允許使用者執行應用程式指令。所有回覆僅操作者可見。

1. 預設關閉。具管理伺服器權限者執行 `/activity setup`，選擇最多 25 個公開文字頻道、25 個排除身分組及一個可選的成員查榜頻道。所有人須能查看和發言。有明確拒絕查看權限或符合標準工單編號名稱的頻道不計。清空查榜頻道即可關閉成員查榜。
2. 選擇開啟統計，預覽後儲存，再自行發布下方公告。每次編輯會取代舊草稿，15 分鐘後到期。其他管理員儲存後須重新開啟設定。停用並儲存後停止新增，資料仍會自動到期。
3. 預設時區 Asia/Taipei。選填 `timezone` 指定 IANA 時區，經兩次確認後於原時區下個午夜開始新週期。新週期首日可能較短，歷史資料不重新切分。

| 指令 | 用途 |
| --- | --- |
| `/activity me` | 今日、含今天近 7 天及近 30 天個人統計與常態活躍狀態。 |
| `/activity privacy` | 隱藏或恢復成員榜單名次。個人與管理報表、全服彙總不變。 |
| `/activity overview` | 管理員查看總計、每日發言人數與訊息量、熱門頻道及最近 7 或 30 個完整日與上期的比較。今日檢視採 7 日比較。 |
| `/activity top` | 管理員查完整榜，在指定頻道一般成員只看可公開名單。前 10 名含並列，可指定頁碼。 |
| `/activity regulars` | 管理員查近 7 天至少 3 個活躍日的成員。 |

當地日內有兩個不同的固定五分鐘時段即為活躍日。例如 20:04 與 20:05 分屬兩段，同一人同一段跨頻道只算一次。至少一個活躍日才上榜，先比活躍日，再比每天上限 24 段的採計段數，同分並列（1、1、3），訊息量不影響名次。成員榜排除隱藏、離服與無法確認者後重排。為限制 Discord 請求，每次最多驗證 50 名候選人（含前頁），不足時會提示。

一般訊息及回覆含純附件均計入。忽略機器人、Webhook、編輯、指令互動、討論串及無法確認排除資格的事件。刪除不回扣，不補抓歷史。頻道受限後停止計算並隱藏明細，請從設定或總覽查看警示。每日列的星號代表資料缺漏或變更。報表顯示最近五項紀錄，跨缺漏或範圍變動時停用比較。每 30 秒檢查連線，無法偵測所有漏失事件。

本機 `plugin-data/activity` 保存今天及前 60 個當地日的成員、頻道、日期彙總及時段標記。訊息編號保留 24 小時供去重。設定與隱私偏好另存，不保存正文、連結或媒體。

> 公告範例 — 本社群從［日期］起在［頻道］統計訊息數與五分鐘參與時段，保留今天及前 60 天資料，不保存正文。請用 /activity me 查詢自己的統計，或用 /activity privacy 隱藏成員榜單名次。管理報表仍包含你的資料。參與頻率不代表發言品質。
