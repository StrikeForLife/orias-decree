# v1.1 CURRENT 匯入預檢

以交接套件的工作簿及同目錄的 `SOURCE_MANIFEST.sha256` 為輸入。以 Python 和開發用的 `openpyxl` 執行。工作簿仍由原套件提供。

```powershell
python tools/plan-current.py $oriaCurrentWorkbook
python tools/plan-current.py $oriaCurrentWorkbook --snapshot $oriaCatalogSnapshot
python -B tools/test_plan_current.py
```

第一條命令檢查來源完整性、表數量、穩定鍵、關聯、成本及規則引用。第二條同時比對以 [唯讀查詢](../tools/current-baseline.sql) 取得的 Wrangler JSON 結果。第三條測試新法術 ID 的新增、碰撞與來源驗證。使用經核對的正式 Wrangler 設定和經授權的唯讀方式進行正式比對。九條查詢的順序是輸入格式的一部分，請完整執行。

```powershell
$oriaBaselineSql = Get-Content -Raw -Encoding utf8 tools/current-baseline.sql
wrangler d1 execute oria-decree --config $oriaProductionConfig --remote --command $oriaBaselineSql --json
```

快照與差異包含可能尚未公開的典籍內容和無角色識別的容量候選，輸出放在 Git 忽略的 `.runtime/`。唯讀預檢輸出 JSON，欄位差異全部待人工覆核。空白來源值保留既有值。待審查的新列、匹配候選和 CURRENT 缺席項都保留在報告中。

## 隔離 SQLite 匯入演練

```powershell
python -B tools/import-current.py $oriaCurrentWorkbook --output .runtime/oria-v1-1/rehearsal.sqlite
python -B tools/import-current.py $oriaCurrentWorkbook --from-sqlite $oriaSyntheticBaseline --output .runtime/oria-v1-1/rehearsal-copy.sqlite --rehearse-deletions
python -B tools/test_import_current.py $oriaCurrentWorkbook
```

請先建立輸出目錄。工具獨立建立新 SQLite 檔案，來源副本以唯讀模式開啟。同一工作簿可再次匯入前一次的演練副本，核對來源摘要及每筆暫存資料完全一致。若輸出路徑已存在、同一規則版本的工作簿摘要不同、暫存資料已更動、或已核准刪除的法術仍有引用，演練會停止。

`0005_ruleset_catalog.sql` 新增可按規則版本查閱的來源資料、定義關聯、規則行動及職業／學派各自的開放旗標。資料包含 518 筆正式內容與網站資訊、413 筆關聯和 275 筆操作。48 個共通職業能力有行動列，另 16 個學派入口以導覽項保存。信念使用獨立的雙語名稱及稱號。術語與實測清單只在來源預檢核對數量和識別碼。

既有 Worker 繼續讀取現行典籍。新內容先登錄在版本化資料表，使用者或擁有者的編輯衝突仍以唯讀差異人工覆核。演練中的刪除是獨立選項，只可作用在隔離副本，並會核對原目錄除此以外無差異，以及角色、筆記、權限等 20 張既有資料表逐列相同。

### 職業與法源道開放控制

`0011_catalog_selection.sql` 把既有名稱中的「未開放」一次轉成明確的停用記錄，保留原名稱與 ID。運行時先讀管理旗標，再讀 v1.1 匯入預設，最後沿用既有條目的預設開放狀態。匯入來源和管理旗標分開保存，重跑匯入可保留管理決定。新建職業與法源道先以停用狀態保存。

典藏管理室顯示自身旗標及所屬職業的限制。開放法源道前會核對所屬職業、初始信念及核心法術關聯。缺少正式開放確認時，會列出來源狀態或待補條目。新建及重選在寫入交易中再次核對開放狀態及定義版本。角色保留已有職業、法源道及法術；關閉來源會阻止新習得。

典藏管理室按相同 ID 顯示已分段的 v1.1 信念名稱與尊稱。擁有者可以帶入四個中英文欄位到草稿，儲存後套用至玩家的信念詳情及相應的中文標籤。原有欄位仍可供舊資料顯示。

回退至仍按名稱判斷的舊 Worker 會忽略新的管理旗標。回退計畫需保留支援旗標的版本或安排維護時段。

### 人本信念遷移演練

```powershell
python -B tools/import-current.py $oriaCurrentWorkbook --from-sqlite $oriaSyntheticBaseline --output .runtime/oria-v1-1/humanist-rehearsal.sqlite --rehearse-beliefs
```

比對結果 `belief_migration` 列出四個新 ID 的佔用情況、各學派的舊值和 CURRENT 值、待覆核的差異及持有舊信念的角色數。以 2026-12-07 唯讀快照核對，佩拉紀亞對應 5 個法源道、伊索尼斯 4 個、德米黛菲亞 4 個，涻聯研暫無對應法源道，可由 DM 按劇情授予。

演練在新副本加入四個新人本信念的雙語名稱、尊稱、引言及顯化，並更新已確認的 CURRENT 學派建角預設。依 2026-12-09 裁定，舊通用人本 `e9ba87fb` 使用既有軟刪除機制從新版典籍、角色信念介面、授予及祈願選項移除。資料庫保留原條目與舊角色引用供回復和核對。角色的舊信念逐筆保留原值，無替換、批次授予或轉派流程。碰撞或未覆核的學派差異會停止整批演練，結果可重跑驗證。正式變更需另行覆核、備份及授權。

正式前端沿用背景區的四個勢力色。佩拉紀亞使用 Velarchia，伊索尼斯使用 Exoris，德米黛菲亞使用 Demidelfia，涻聯研使用 SURF。法源道按已保存的初始信念取色，信念詳情與關聯法源道可互相開啟。無關聯法源道的信念不顯示該區。

### 典籍資訊頁採用演練

```powershell
python -B tools/import-current.py $oriaCurrentWorkbook --from-sqlite $oriaSyntheticBaseline --output .runtime/oria-v1-1/info-rehearsal.sqlite --rehearse-info
```

預檢按固定 ID 比對 CURRENT 與 0004 的公開種子內容。缺少的頁面列為新增，仍同種子內容的舊頁可更新，已採用的頁面可重跑。已刪除或內容有本地差異的頁面保留原樣，列入 `info_adoption`，缺席 CURRENT 的舊頁也保留。採用後才透過 `0013_archive_info_ruleset.sql` 的對照表讀取分類、關鍵詞及延伸閱讀。網站擁有者仍沿用既有權限和版本控制修改標題及正文。公開頁面支援 CURRENT 使用的標題、清單、粗體與行內程式碼，HTML 一律轉義。

### 職業、法源道與法術核對

```powershell
python -B tools/import-current.py $oriaCurrentWorkbook --from-sqlite $oriaSyntheticBaseline --output .runtime/oria-v1-1/catalog-rehearsal.sqlite --rehearse-catalog --rehearse-deletions
```

以 2026-12-07 唯讀快照比對，8 個職業和 34 個法源道均可配對，102 個 CURRENT 法術包含 100 個已配對 ID 與兩個已核准的新 ID。可依 `catalog.*.review` 逐欄核對原值、來源值、版本及封存狀態。匯入先加入「伺服附能」與「矢量推進」，核對各自的職業、法源道、附贈動作及專屬限制。同一資料可重跑，ID 或同派同名衝突、學派缺失及錯配均會阻止新增。既有條文、名稱、目標和結構差異保留原狀待覆核。

`catalog.schools.key_spell_review` 單列核心差異。木靈道已確認由「靈木槌擊」切換至 CURRENT 的「盤根錯節」，兩個法術均保留原 ID。演練會核對來源、兩個法術的歸屬與原關聯，並在同一交易確認木靈道無角色引用後才切換。學派已有角色或核心值已改成第三個法術時會停止整批，已完成的切換可重跑。舊快照沒有學派角色計數，新預檢會附上無角色識別的計數。

## 2026-12-07 基線與遷移邊界

- 最新 GitHub main 為 `0863ecd`，正式 D1 的 migration 名稱與此版本的 0001–0004 相符。正式 Worker 於香港時間 2026-11-11 15:17 有最新部署紀錄，Cloudflare 回應提供部署與 Worker 版本 ID，精確 Git SHA 仍待以發布紀錄確認。
- `0003` 的 `catalog_*`、`character_profiles`、`character_resources` 和引用是相容投影。更新既有典籍時沿用 `definitions`、版本與觸發器。擴充規則資料採加法，應先驗證任一新舊 Worker 寫入後投影仍一致。已有 `0004` 的 `archive_info` 和資訊頁 owner API，新增分類、slug、關聯及規則版本時保留現有 ID／revision。
- 正式 8 個職業均有唯一候選 ID、34 個開放學派均可按 ID 配對。既有 100 個 CURRENT 法術 ID 均可配對。已確認「伺服附能」使用新 ID `b1cb79ed`，「矢量推進」使用新 ID `6f77b249`。兩筆沿用工作簿的 `draft:servo_overclock` 及 `draft:vector_burst`，預檢會阻擋 ID 碰撞或新增同派同名法術。額外的 1 個職業、10 個學派及窺探光暈（`a30a123a`）保留。下列兩筆法術已明確列入刪除計畫。
- 四個新人本信念 ID 與現有信念目錄無碰撞。13 個學派的信念對應有差異，4 個角色仍持有舊人本信念。正典改動與個別角色保留分開核對。10 個既有資訊頁可沿用 ID，另外有 18 個新增候選。
- 角色容量候選有 7 個差額為 0、3 個差額為 −1。全 10 角皆無已儲存的建角基礎屬性來源。不以公式回填缺失紀錄，也不把候選差額當成實際 DM 調整。
- 正式站已能用信仰卡祈禱，且全隊長休會在一筆交易內補 HP/WP、清傷口並保留護盾。新版可沿用這些流程，逐項補上信念取得、移除可省略信念 ID 的路徑、更新長休護盾與死亡規則及加入短休。

## 已確認移除的舊法術

| 法術 | ID | 目前的刪除條件 |
|---|---|---|
| 震懾氣場 | `49ecc86c` | 角色習得、學派核心、正規化與舊角色表單的引用均為 0 |
| 守護力場 | `d2cc3efe` | 角色習得、學派核心、正規化與舊角色表單的引用均為 0 |
窺探光暈繼續作為翠映道（`7493bdec`）的核心法術。其所屬本源道使目前標為未開放，學派資料與關聯均保留。

`deletion_review` 記錄上述兩筆的個別狀態。 `guarded_deletion_sql` 只包含當次預檢中可移除的項目，供隔離庫及未來 migration 審查。該語句會重新驗證整批的版本、完整內容及引用，任何一筆有新引用或被編輯時，整批維持原狀。只在備份、審查和發布授權均完成後，才安排正式資料操作。已套用的 migrations 和正規化回退快照保留。

正式 migration 仍依 [發布流程](RELEASING.md) 獨立核對與執行。下一批服務可從版本化來源讀取已核准的規則，並沿用正式典籍的 revision、角色權限與既有交易保護。

## D1 批次準備及演練

先另存 `current-baseline.sql` 的九組完整唯讀結果為 `catalog.json`，再將下列補充唯讀查詢的 Wrangler JSON 結果另存為 `guards.json`。原始結果及產出的批次均留在 Git 忽略的 `.runtime/`。

```sql
SELECT kind,id,payload,version,archived
FROM definitions
WHERE kind='school' OR (kind='beliefs' AND id='e9ba87fb')
ORDER BY kind,id;
```

```powershell
python -B tools/prepare-current-d1.py $oriaCurrentWorkbook "$oriaReview/catalog.json" "$oriaReview/guards.json" "$oriaReview/current-d1-reviewed-batch.json"
# WRANGLER_MODULE_ROOT 設為本機 Wrangler 套件目錄，供 workerd 演練使用。
node tools/rehearse-current-d1.mjs $oriaReview
```

產物是帶參數的 SQL 陣列，指定 `0001–0017` 的完整 migration 名單、工作簿與快照 SHA-256，以及每筆操作的檢核名稱。本機演練在單次 `db.batch()` 內送出全部 SQL，失敗即整批回滾。正式執行方式需要另行審查和授權，須具相同的整批交易保證。如此才能同時驗證資料現況、套用改動及核對結果。 [Cloudflare D1 交易說明](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch)

批次匯入完整的版本化資料，並在現行典籍套用已確認的信念、法術、木靈道核心及資訊頁變更。其他欄位差異留在預檢報告，角色舊信念和容量原值保留。重跑會逐欄核對已套用值。若已套用的內容被編輯，或正式庫的引用、版本、名稱衝突與預檢不同，批次會停止，需重新產生預檢及審查。

玩家介面以相同固定 ID 讀取 CURRENT 職業介紹、已解鎖職業能力、學派介紹與被動，以及法術名稱、成本、目標和完整效果。未提供新版文字的條目沿用各自的典籍欄位。典藏管理室標明哪些欄位由 CURRENT 提供，保留 D1 原欄位供校對。開放狀態、學派歸屬、習得及核心法術關聯仍依既有寫入流程核對。
