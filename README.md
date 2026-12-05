# pdd-relay

拼多多比價中繼。復用本機已登入的 **ego lite** 瀏覽器，讀拼多多 H5 搜尋頁的 SSR 資料，輸出結構化商品（券後價、原價、銷量、連結），並可經本機 HTTP 或 Cloudflare 臨時隧道供其他程式調用。

> 只讀工具：不代填登入、不繞驗證碼、不下單、不付款。

## 為何不用 DOM

拼多多 H5 的 class 名混淆（如 `_3glhOBhU`），商品標題多為圖片，`innerText` 取不全。本工具改讀頁面 SSR 資料：

```
window.rawData.stores.store.data.ssrListData.list
```

欄位：`goodsID` / `goodsName` / `price`（分） / `priceInfo`（券後價） / `salesTip`。

## 依賴

- macOS
- ego-browser（ego lite），且已在其中登入拼多多
- Python 3

## 安裝

```bash
git clone https://github.com/tmnfjk6m-max/pdd-relay.git
cd pdd-relay
chmod +x pdd
```

## CLI

```bash
./pdd search "100W 氮化鎵 充電器" --top 10 --json
./pdd compare links.txt --json        # 每行一個 goods.html 連結
./pdd sku "<goods URL>" --json         # 打開規格層，取真實價
./pdd login                            # 未登入時開掃碼頁並交還控制
./pdd close                            # 關閉任務空間
```

輸出：

```json
{
  "query": "100W 氮化鎵 充電器",
  "count": 6,
  "items": [
    {"id": "...", "title": "...", "price": 65, "origin": 65, "coupon": "券後", "sales": "品牌熱銷5000萬+件", "url": "https://mobile.yangkeduo.com/goods.html?goods_id=..."}
  ]
}
```

`price` 為券後價；`origin` 為原價；缺券後價時 `price` 回原價。

## 真實價口徑

**列表價只是參考，真實價須打開商品頁、進入規格選擇層方準。**

搜尋列表的 `price` 來自 SSR，常與規格層不同。實測同一商品：

- 列表／商詳首屏：券後 ¥26.9
- 規格選擇層：券後 ¥29.9（券前 ¥34.9，2件9.3折、4件8.8折）

故：

- `search` 輸出帶 `priceBasis: "list"` 與提示；
- `compare` 會自動點開規格層，成功則 `priceBasis: "sku"`、`price` 取規格價，`listPrice` 留參考；
- 單品可用 `pdd sku <url>` 直接取規格層價與已選規格。

```json
{
  "url": "...",
  "skuOpened": true,
  "sku": {"skuPrice": 29.9, "skuOrigin": 34.9, "selected": "黑色PD65W【20V3.25A】Typec接口"}
}
```

同一商品，款式不同價差可觀（實測）：

- 黑色 PD65W：券後 ¥29.9
- 黑色 PD100W：券後 ¥40.9

故須「點到該款式」方為真實價：

```bash
./pdd sku "<goods URL>" --pick "黑色PD100W" --json
./pdd sku "<goods URL>" --all --json      # 逐款點選，慢速
```

**風控**：短時間連續點多件、多款，拼多多會把價格遮成「前往APP查看價格」；見 `PRICE_MASKED` 即停，靜置後再試。建議一次一件、一款，間隔 30 秒以上。

## 本機 HTTP（只讀）

```bash
./pdd serve --port 8787
# 另開終端
TOKEN=$(cat .token)
curl -H "X-Token: $TOKEN" "http://127.0.0.1:8787/search?kw=100W充電器&top=5"
curl -H "X-Token: $TOKEN" "http://127.0.0.1:8787/compare?links=<url1>,<url2>"
curl "http://127.0.0.1:8787/health"
```

- 認證：`X-Token` 標頭或 `?token=`；令牌存 `.token`（0600，首次啟動自動生成）。
- 限流：全局限 1.2 秒一次，降低風控風險。
- 端點：`GET /health`、`GET /search`、`GET|POST /compare`、`GET /sku?url=`。

## 公網隧道（可選）

```bash
cloudflared tunnel --url http://127.0.0.1:8787 --no-autoupdate
```

每次重啟換新 `*.trycloudflare.com` 域名；長期使用請以 Cloudflare 帳號綁自有域名，並加 Access 政策。

## 停用

```bash
lsof -ti :8787 | xargs kill
pkill -f "cloudflared tunnel --url http://127.0.0.1:8787"
```

## 風險與限制

- 依賴 ego lite 的拼多多登入態；登出即失效，需人工重掃。
- 拼多多改版（`rawData` 路徑或欄位變更）即失效，需重調。
- 搜尋頁 lazy load，目前滾三屏；要更多需加滾動輪次。
- 遇驗證碼、滑塊即停，轉人工處理。
- 僅供個人低頻比價自用；請遵守平台條款，勿批量抓取或轉售數據。
- 價格隨時變動，以下單頁為準；未計運費與跨境時效。

## License

MIT
