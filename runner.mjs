// pdd_relay runner — 由 `ego-browser nodejs` 執行，參數經 globalThis.PDD_ARGS 傳入
const A = globalThis.PDD_ARGS || {};
const SPACE_NAME = "pdd price compare relay";
const OUT = (o) => console.log(JSON.stringify(o, null, 1));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ensureTask() {
  const list = await listTaskSpaces();
  const found = list.find((s) => s.name === SPACE_NAME);
  if (!found) return await taskSpace(SPACE_NAME);
  if (found.ownership === "agent") return await taskSpace(found.id);
  if (found.ownership === "agentDelegatedToUser") return await takeOverTaskSpace(found.id);
  return await claimTaskSpace(found.id);
}

async function ensurePage(task) {
  const pages = await task.pages();
  if (pages.length) return pages[0];
  const tabs = await task.tabs();
  if (tabs.length) return await task.adopt(tabs[0].page);
  return await task.newPage();
}

async function cmdSearch(task, page) {
  const top = Number(A.top) || 20;
  const url =
    "https://mobile.yangkeduo.com/search_result.html?search_key=" +
    encodeURIComponent(A.kw || "");
  await page.goto(url, { timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(2500);
  if ((await page.url()).includes("login.html")) {
    OUT({ error: "LOGIN_REQUIRED", hint: "ego lite 尚未登入拼多多，請先 `pdd login` 掃碼" });
    return;
  }
  // 觸發懶載入，讓 rawData 的 list 增補
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.scrollBy(0, window.innerHeight * 1.5));
    await sleep(1100);
  }
  const raw = await page.evaluate(() => {
    const rd = window.rawData || {};
    const buckets = [];
    const seen = new Set();
    const walk = (o, d) => {
      if (d > 7 || !o || typeof o !== "object" || seen.has(o)) return;
      seen.add(o);
      if (Array.isArray(o) && o.length && o[0] && typeof o[0] === "object" && "goodsID" in o[0]) {
        buckets.push(o);
        return;
      }
      for (const v of Object.values(o)) walk(v, d + 1);
    };
    walk(rd, 0);
    const map = new Map();
    for (const b of buckets) {
      for (const it of b) {
        if (!it || !it.goodsID) continue;
        const id = String(it.goodsID);
        const toNum = (v) => {
          const n = Number(String(v).replace(/[^0-9.]/g, ""));
          return Number.isFinite(n) && n > 0 ? n : null;
        };
        const origin = it.price != null ? Number(it.price) / 100 : null;
        const after = toNum(it.priceInfo);
        map.set(id, {
          id,
          title: String(it.goodsName || "").trim(),
          price: after ?? origin,
          origin,
          coupon: String(it.pricePrefixInfo || "").trim(),
          sales: String(it.salesTip || "").trim(),
          url: "https://mobile.yangkeduo.com/goods.html?goods_id=" + id,
        });
      }
    }
    return { items: [...map.values()], buckets: buckets.length };
  });
  let items = raw.items.filter((x) => x.title && x.price);
  if (!items.length) {
    const dbg = await page.evaluate(() => ({
      url: location.href,
      hasRaw: !!window.rawData,
      text: (document.body.innerText || "").slice(0, 300),
    }));
    OUT({ error: "NO_ITEMS", debug: dbg, buckets: raw.buckets });
    return;
  }
  items.sort((a, b) => a.price - b.price);
  items = items.slice(0, top);
  OUT({ query: A.kw, count: items.length, items });
}

async function cmdCompare(task, page) {
  const links = (A.links || []).filter(Boolean);
  const results = [];
  for (const link of links) {
    try {
      await page.goto(link, { timeout: 45000 });
      await page.waitForTimeout(2600);
      if ((await page.url()).includes("login.html")) {
        results.push({ link, error: "LOGIN_REQUIRED" });
        break;
      }
      const d = await page.evaluate(() => {
        const rd = window.rawData || {};
        let goods = null;
        const seen = new Set();
        const walk = (o, depth) => {
          if (goods || depth > 7 || !o || typeof o !== "object" || seen.has(o)) return;
          seen.add(o);
          if (!Array.isArray(o) && o.goodsName && (o.goodsID || o.goodsId)) {
            goods = o;
            return;
          }
          for (const v of Object.values(o)) walk(v, depth + 1);
        };
        walk(rd, 0);
        const txt = document.body.innerText || "";
        return {
          url: location.href,
          title: document.title,
          goods: goods
            ? {
                id: String(goods.goodsID || goods.goodsId),
                name: String(goods.goodsName || ""),
                price: goods.price != null ? Number(goods.price) / 100 : null,
                sales: String(goods.salesTip || goods.sales || ""),
              }
            : null,
          lines: txt.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 40),
          prices: (txt.match(/[¥￥]\s*[0-9]+(\.[0-9]+)?/g) || []).slice(0, 12),
        };
      });
      const priceNums = d.prices
        .map((s) => Number(s.replace(/[^0-9.]/g, "")))
        .filter((n) => Number.isFinite(n) && n > 0);
      results.push({
        link,
        url: d.url,
        title: d.goods?.name || d.title,
        price: priceNums.length ? Math.min(...priceNums) : null,
        prices: d.prices,
        goods: d.goods,
      });
    } catch (e) {
      results.push({ link, error: String(e && e.message ? e.message : e) });
    }
    await sleep(2000 + Math.floor(Math.random() * 1800));
  }
  OUT({ count: results.length, results });
}

async function cmdLogin(task, page) {
  await page.goto("https://mobile.yangkeduo.com/login.html", { timeout: 45000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await task.handOff();
  OUT({ ok: true, message: "已開啟拼多多登入頁，請在 ego lite 掃碼登入，完成後再跑 pdd search" });
}

async function cmdClose(task) {
  await task.finish({ keep: [] });
  OUT({ ok: true, message: "已關閉中繼任務空間" });
}

try {
  const task = await ensureTask();
  const page = await ensurePage(task);
  switch (A.cmd) {
    case "search":
      await cmdSearch(task, page);
      break;
    case "compare":
      await cmdCompare(task, page);
      break;
    case "login":
      await cmdLogin(task, page);
      break;
    case "close":
      await cmdClose(task);
      break;
    default:
      OUT({ error: "UNKNOWN_CMD", cmd: A.cmd });
  }
  console.log("SPACE_ID=" + task.spaceId);
} catch (e) {
  OUT({ error: "RUNNER_FAILED", message: String(e && e.message ? e.message : e) });
  process.exitCode = 1;
}
