# 日語階梯

N3 → N2 年度離線學習 PWA。資料先保存在 IndexedDB；使用者可自行授權 Google 雲端硬碟，在手機與電腦間同步。

## Google 雲端硬碟同步

1. 在 Google Cloud 建立專案並啟用 Google Drive API。
2. 設定 OAuth 同意畫面；若維持測試模式，將使用者加入 Test users。
3. 建立「Web application」OAuth Client ID，Authorized JavaScript origins 加入 `http://localhost:5173` 與 `https://sam9128.github.io`。
4. 複製 `.env.example` 為 `.env.local` 並填入 Client ID；GitHub Pages 則建立 Repository variable `VITE_GOOGLE_CLIENT_ID`。

網站採 Google Identity Services token model，只要求 `drive.appdata` 權限。備份位於使用者 Drive 的隱藏 `appDataFolder`；access token 只存在該分頁的 sessionStorage，關閉分頁就清除，不寫入 IndexedDB、localStorage 或備份。OAuth Client ID 可公開，請勿加入 Client Secret。

## 本機執行

```bash
pnpm install
pnpm run validate:all
pnpm run dev
```

正式建置使用 `pnpm run build`。推送到 `main` 後，根目錄的 GitHub Actions 工作流程會先跑同一套 `validate:all`，全部通過才建置並部署 GitHub Pages。

## 教材更新

年度教材已生成於 `public/content/periods/`。若要從開放詞彙來源重新產生：

```bash
pnpm run generate:content
pnpm run validate:content
```

生成器讀取專案上層 `tmp/` 底下兩份只在重新產生時才需要的外部資料，兩者都不進版控
（見上層 `.gitignore`），網站正式執行也不依賴它們——只讀已生成的月份分包：

| 路徑 | 內容 | 取得方式 |
|---|---|---|
| `tmp/jmdict/jmdict-index.json` | JMdict 的詞形、假名讀音、詞性與英文語義 | 自 <https://www.edrdg.org/jmdict/j_jmdict.html> 下載 `JMdict_e.gz`，以 `tmp/jmdict/build-index.mjs` 建索引 |
| `tmp/jmdict/apkg-readings.json` | 詞形 → 讀音，來自 N3／N2 総まとめ 牌組 | 由上層的兩個 `.apkg` 匯出 |
| `tmp/language-learning-decks/japanese/` | CEFR 分級與例句 | clone <https://github.com/vbvss199/Language-Learning-decks> |

重建整個單字骨幹（詞形、讀音、詞性、英文語義）是另一支腳本，只在來源換版時才需要執行；
它會重寫 `scripts/source/vocab-authority.json`，並把換過字的 id 記進 `vocab-reissued-ids.json`，
App 會據此清除那些卡片的學習紀錄：

```bash
node scripts/rebuild-vocab-authority.mjs
```

手動審定過的讀音（詞表與 JMdict 不一致的那幾條）放在 `scripts/source/vocab-reading-review.json`，
重建時會自動套回，`validate-content.mjs` 也會重算把關。

每日小測驗中，漢字和中文意思相同的單字（例如 企業）改考讀音，否則不用學日文也答得出來；其他漢字單字先考意思，
答對後第二次改考讀音，複習時兩種各半。錯誤讀音由下面這支腳本依 JMdict
產生，存成 `scripts/source/vocab-wrong-readings.json`；單字的詞形或讀音改過之後要先重跑它，再重新產生教材：

```bash
node scripts/build-wrong-readings.mjs
```

例句繁體中文直譯保存在 `scripts/source/example-translations-zh.json`，網站執行時不會連線翻譯服務。新增例句後可執行 `pnpm run translate:examples` 補齊缺漏，再重新產生與驗證教材；此命令只傳送公開教材例句，不傳送使用者資料。

N3／N2 單字與文法會以時雨之町的公開分類頁交叉校對，但不轉載其受著作權保護的講解、例句與測驗。「分科練習」依日檢 N3／N2 的大問出題：每月文字・語彙與文法各是一份正式考卷的題數（N3 58 題、N2 54 題），另有閱讀 70 篇、聽力 162 組，級別、篇幅、每篇題數與選項數都照正式考試，題目全部自編。

首頁與進度成果頁會依每月新增教材量及當月天數，自動計算截至今天的累積應達量；單字／文法需達「記得」以上，閱讀／聽力完成作答，才會計入實際完成量，並顯示超前、符合或落後指標。

月檢核、模考與分科練習答錯的題目都會進入「錯題複習」：答對後隔 3 天、7 天再考，連續答對三次才移除，到期的題目會出現在「今日學習」。達標的單字與文法隔 7、14、30、60、120 天回來複習：到期後答對，間隔就拉長一級；答錯隔天再考，從 7 天重新算。到期只看日期，不看幾點。每輪練習會帶兩張到期的卡，也可以按題目上方的「先複習到期的」一次複習；當月新教材學完後直接進入複習模式。到期的清完會顯示完成，想多練再抽其他背過的卡。按過「很熟，別再問我」的不再出現。全題型模考交卷後會照正式考試的三個計分科目粗估分數，任何一科低於 19 分就不算合格；「進度成果」列出最弱的大問。

模考一次顯示一個大問，長文與題目左右並排；聽力可「連續播放」，每題播完留 10 秒作答。分科練習的閱讀與聽力只記第一次作答，「再做一次」不計成績。四科都是左側題目清單、右側一題接一題往下捲，計時只算目前正在看的那一題。右上角可切換暗黑模式，預設跟隨裝置設定，選擇只存在這台裝置。

## 資料與著作權

完整署名請見 `public/content/ATTRIBUTION.md`。JLPT 官方試題與音檔只提供來源連結，未收錄或轉載。
