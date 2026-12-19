# Polls · 投票

## English

Enable this plugin with the Guilds intent. Grant the bot View Channel, Send Messages, Embed Links and Read Message History in each destination. Administrators need Manage Server. Publishing also requires View Channel, Send Messages and Embed Links for the administrator. Only ordinary server text and announcement channels are supported.

1. Run `/poll settings zone:Asia/Taipei` to change the server's display zone. Asia/Taipei is the default. Existing polls retain their zone. Cards use the server locale. Private prompts follow the user's locale.
2. Use `/poll create` to choose a channel and explicitly choose named or anonymous voting. Enter a question, optional description and 2–10 distinct choices, one per line (90 characters each). The maximum number of selections defaults to 1. Use an integer duration such as `5m`, `24h` or `30d` from publication, or an exact timestamp such as `2030-01-01T12:00+08:00`. The deadline must be 5 minutes to 30 days away.
3. Review the private preview. Set up to 10 required roles (any or all) and 10 excluded roles. Exclusions win. Empty lists allow all human viewers. Confirm publication within 15 minutes. Only the newest preview works. Publication locks all rules.
4. Members use **Vote**, select one or more choices privately and confirm. **Rules** explains eligibility and lets named voters withdraw, even after role loss if they can still see the channel. New votes and replacements require eligibility at submission. Leaving or losing a role preserves an accepted vote. Deleting a configured role suspends collection until close. Void and copy the poll to change rules.
5. Use `/poll list` for visible polls and IDs. In `/poll manage`, confirm an early close to publish results, or submit a public reason to void without results. The operator is shown. Copy starts a private draft with the same channel and mode, a fresh 24-hour duration and surviving roles. Review deleted roles carefully. Restore refreshes the existing message or recreates a missing card only in its original channel. If a send outcome is uncertain, check the channel before restoring.

### Privacy and storage

Tallies stay hidden until close. Each percentage uses the number of voters as denominator. Ties show every leader. Named ballots can be replaced. Channel viewers can page through voters by option after closing for 30 days. Anonymous votes are final. Below three voters, even administrators see no results. The plugin briefly processes identities and choices together. It stores only aggregate counts and a sorted membership set for anonymous deduplication. Closing clears this set. Host operators, Discord and inference in small groups remain privacy limits.

One bot process owns `plugin-data/poll`. Each accepted ballot replaces one local JSON snapshot atomically. Preserve the data directory across restarts. Published polls resume, expired polls settle without extension and private creation drafts expire on restart. The server checks deadlines on every action. Cards normally refresh on the next five-second sweep, subject to Discord availability. Missed updates can be repaired through management. No Message Content or Server Members intent is required.

---

## 繁體中文

需要 Guilds 意圖。請給機器人「檢視頻道、傳送訊息、嵌入連結、讀取訊息歷史」權限。管理者須有「管理伺服器」，發布時也須能檢視目標頻道、傳送訊息及嵌入連結。僅支援一般文字及公告頻道。

1. 用 `/poll settings` 指定伺服器顯示時區，預設 Asia/Taipei。已發布的投票保留原時區。卡片使用伺服器語言，私人提示跟隨個人語言。
2. 用 `/poll create` 指定頻道，明確選擇記名或不記名。填入題目、選填說明、每行一項共 2～10 個不重複選項，每項最多 90 字。預設單選。截止可填發布後的整數時長（如 `5m`、`24h`、`30d`），也可填含時差的日期（如 `2030-01-01T12:00+08:00`）。限 5 分鐘至 30 天。
3. 在私人預覽設定資格身分組（任一或全部）與排除身分組，各最多 10 組。排除優先，未設定時所有能看該頻道的真人都能投。請在 15 分鐘內從最新預覽確認發布。發布後規則鎖定。
4. 按「我要投票」私下選擇，再按確認才計票。「查看規則」可查資格及撤回記名票。失去資格後仍能看頻道者可撤回。改票時重新驗證。離服或失去資格不扣已投票。身分組刪除會暫停收票，截止時照常結算。要修改規則請作廢後複製。
5. `/poll list` 列出可見投票和編號。`/poll manage` 可確認提前開票或填公開原因作廢，皆顯示操作人。複製沿用頻道、記名方式與仍存在的身分組，時長重設 24 小時，請重新核對。恢復僅更新原訊息或在原頻道補回遺失的卡片。若無法確認發送結果，請先檢查頻道。

### 隱私與儲存

截止前不顯示得票數。比例以有效投票人數為分母，並列第一全部列出。記名可改票，結束後 30 天內頻道閱覽者可分頁查名。不記名一經確認不可更改，少於 3 人連管理者都看不到結果。驗證時短暫處理身分與選擇，只保存累計數及排序過的防重複名單，結束時清除名單。無法保證對主機控制者或 Discord 完全匿名，小群體仍可能推測選擇。

限單一機器人實例。每次成功投票會原子替換一份本機 JSON 檔案。請持久保存 `plugin-data/poll`。重啟後恢復已發布投票並結算過期投票，不延長期限。私人建立草稿於重啟後失效。每次操作均檢查截止時間，卡片通常在下次每 5 秒的檢查時更新，Discord 服務或權限異常時可由管理員恢復。無須訊息內容或伺服器成員意圖。
