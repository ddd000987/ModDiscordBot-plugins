[English](README.md) | 繁體中文

# ModDiscordBot 插件商店

這是 [ModDiscordBot](https://github.com/ddd000987/ModDiscordBot) 的官方插件商店儲存庫。根目錄下每個包含 `plugin.json` 的資料夾各自代表一個插件的原始碼；每次推送至 `main` 分支時，CI 會將每個新插件版本發布為獨立的 GitHub Release（`<id>-v<version>`），並更新儲存庫根目錄的 `index.json`。

## 插件列表

| 名稱 | 說明 |
| --- | --- |
| [客服工單](ticket/README.md) | 可自訂的客服工單系統，支援頻道或討論串模式、表單、工單類型、對話紀錄、認領與自動關閉。 |
| [身份組](roles/README.md) | 使用 `/roles panel create` 建立自助式按鈕身份組面板，也支援反應身份組，以及手動與批次身份組管理。 |
| [成員進出通知](member-log/README.md) | 成員加入或離開伺服器時，在指定頻道發送可自訂的通知訊息。 |
| [文字轉語音](tts/README.md) | 使用 `/tts join` 讓機器人加入語音頻道，以中文或英文朗讀語音頻道文字聊天室的訊息。 |
| [公告與排程](announcement/README.md) | 使用 `/announce` 預覽、發布或排程純文字訊息及造型公告。 |
| [投票](poll/README.md) | 使用 `/poll create` 建立記名或不記名投票，可限制身分組並設定單選或多選。 |
| [活躍成員統計](activity/README.md) | 使用 `/activity setup` 選擇統計頻道，查看成員活躍度與排行，不保存訊息正文。 |

## 安裝方式

從應用程式中安裝插件：**系統匣圖示 → 商店**。

想自行開發或提交插件？請參閱 [CONTRIBUTING.md](CONTRIBUTING.md)。
