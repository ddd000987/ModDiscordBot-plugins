# Changelog

## 1.0.1

- Running `/tts join` twice at the same time no longer leaves a stray voice connection.
- If the bot is disconnected from a voice channel (for example, kicked by a moderator), it cleans up so `/tts join` and `/tts leave` work again.
- A playback timeout is now reported as an error instead of being treated as success.
- `/tts join` replies sooner, so it no longer fails with "This interaction failed" on a slow server.

---

- 同時執行兩次 `/tts join` 不會再留下多餘的語音連線。
- 機器人被中斷語音連線（例如被管理員踢出）後會自動清理，`/tts join` 和 `/tts leave` 可以再次正常使用。
- 播放逾時現在會回報錯誤，不會再被當成成功。
- `/tts join` 會更快回應，伺服器較慢時不會再出現「此互動失敗」。

## 1.0.0

First release: join a voice channel with `/tts join`, read messages from that voice channel's text chat aloud, or speak on demand with `/tts say`. Includes automatic Traditional Chinese / English language detection, text cleaning, speaker-name prefixes, per-guild queuing (up to 5 messages with a 30-second timeout), auto-leave when no humans remain, and self-contained voice/Opus/DAVE/MP3 dependencies without needing FFmpeg.

---

首個版本：使用 `/tts join` 加入語音頻道並自動朗讀該語音頻道文字聊天室的訊息，或用 `/tts say` 直接朗讀指定文字。內建繁體中文／英文自動偵測、文字清理、發言者名稱前綴、每伺服器排隊上限 5 筆與 30 秒逾時、頻道無真人時自動離開，並內建語音、Opus、DAVE 加密與 MP3 解碼執行期，無需額外安裝 FFmpeg。
