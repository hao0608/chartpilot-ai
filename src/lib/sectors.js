/**
 * 強勢族群掃描（上市股）
 *
 * 資料來源（皆為臺灣證券交易所公開資料）：
 * - 每日收盤行情：www.twse.com.tw MI_INDEX（type=ALLBUT0999，可帶日期，用來回補歷史）
 * - 產業別：openapi.twse.com.tw 上市公司基本資料 t187ap03_L（每週更新一次快取）
 *
 * 做法：
 * - 第一次使用時回補約 21 個交易日，照證交所頻率限制每 3.5 秒查一次，存在 chrome.storage.local。
 * - 之後每次只補缺少的交易日。
 * - 每個產業算：5 日漲幅、20 日漲幅（成分股中位數）、成交金額放大倍數（近 5 日 ÷ 近 20 日平均）、
 *   站上 20 日均線（月線）的家數比例；四項各自排名後平均，排出強勢族群。
 * - 每個強勢族群挑 2～3 檔有量的領頭股（近 5 日平均成交金額 ≥ 3000 萬，依 5 日漲幅排序）。
 */

const DAILY_KEY = 'tw_sector_daily_v1';
const INDUSTRY_KEY = 'tw_sector_industry_v1';

const DAILY_URL = (yyyymmdd) =>
  `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${yyyymmdd}&type=ALLBUT0999&response=json`;
const INDUSTRY_URL = 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L';

const REQUEST_GAP_MS = 3500; // 證交所約每 5 秒 3 次，抓太快會暫時封鎖 IP
const NEED_DAYS = 21; // 20 日漲幅需要 21 個收盤價
const MAX_LOOKBACK_DAYS = 45; // 最多往回找 45 個日曆天
const KEEP_DAYS = 60; // 超過 60 天的快取會刪掉
const INDUSTRY_TTL_MS = 7 * 24 * 3600 * 1000;
const MIN_LEADER_VALUE = 3e7; // 領頭股近 5 日平均成交金額門檻（3000 萬）
const MIN_MEMBERS = 3;

// 證交所產業別代碼
export const TWSE_INDUSTRY_NAMES = {
  '01': '水泥', '02': '食品', '03': '塑膠', '04': '紡織纖維', '05': '電機機械',
  '06': '電器電纜', '08': '玻璃陶瓷', '09': '造紙', '10': '鋼鐵', '11': '橡膠',
  '12': '汽車', '14': '建材營造', '15': '航運', '16': '觀光餐旅', '17': '金融保險',
  '18': '貿易百貨', '20': '其他', '21': '化學', '22': '生技醫療', '23': '油電燃氣',
  '24': '半導體', '25': '電腦及週邊', '26': '光電', '27': '通信網路', '28': '電子零組件',
  '29': '電子通路', '30': '資訊服務', '31': '其他電子', '32': '文化創意', '33': '農業科技',
  '34': '電子商務', '35': '綠能環保', '36': '數位雲端', '37': '運動休閒', '38': '居家生活',
};

// ── 小工具 ───────────────────────────────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toNumber(v) {
  if (v == null) return NaN;
  const s = String(v).replace(/,/g, '').replace(/<[^>]*>/g, '').trim();
  if (s === '' || s === '--' || s === '---') return NaN;
  return Number(s);
}

/** 台北時間的 YYYYMMDD 與星期 */
function taipeiDateParts(date) {
  const t = new Date(date.getTime() + 8 * 3600 * 1000);
  const y = t.getUTCFullYear();
  const m = String(t.getUTCMonth() + 1).padStart(2, '0');
  const d = String(t.getUTCDate()).padStart(2, '0');
  return { ymd: `${y}${m}${d}`, weekday: t.getUTCDay(), hour: t.getUTCHours(), minute: t.getUTCMinutes() };
}

function findCol(fields, names) {
  for (const n of names) {
    const i = fields.findIndex((f) => String(f).replace(/\s/g, '') === n);
    if (i >= 0) return i;
  }
  for (const n of names) {
    const i = fields.findIndex((f) => String(f).includes(n));
    if (i >= 0) return i;
  }
  return -1;
}

/**
 * 從 MI_INDEX 回應找出「每日收盤行情」那張表。
 * 新版回應是 { tables: [{ fields, data }] }，舊版是 { fields9, data9 }，兩種都支援。
 * 回傳 { stocks: { code: [close, value] }, names: { code: name } }，沒資料回傳 null。
 */
export function parseDailyQuotes(json) {
  if (!json || (json.stat && json.stat !== 'OK')) return null;
  const tables = [];
  if (Array.isArray(json.tables)) {
    for (const t of json.tables) if (t && Array.isArray(t.fields) && Array.isArray(t.data)) tables.push(t);
  }
  for (const key of Object.keys(json)) {
    const m = key.match(/^fields(\d+)$/);
    if (m && Array.isArray(json[key]) && Array.isArray(json[`data${m[1]}`])) {
      tables.push({ fields: json[key], data: json[`data${m[1]}`] });
    }
  }
  for (const t of tables) {
    const iCode = findCol(t.fields, ['證券代號']);
    const iName = findCol(t.fields, ['證券名稱']);
    const iClose = findCol(t.fields, ['收盤價']);
    const iValue = findCol(t.fields, ['成交金額']);
    if (iCode < 0 || iClose < 0 || iValue < 0) continue;
    const stocks = {};
    const names = {};
    for (const row of t.data) {
      const code = String(row[iCode] ?? '').trim();
      if (!/^\d{4}$/.test(code)) continue; // 只收 4 碼普通股
      const close = toNumber(row[iClose]);
      const value = toNumber(row[iValue]);
      if (!Number.isFinite(close) || close <= 0) continue;
      stocks[code] = [close, Number.isFinite(value) ? value : 0];
      if (iName >= 0) names[code] = String(row[iName] ?? '').trim();
    }
    if (Object.keys(stocks).length > 0) return { stocks, names };
  }
  return null;
}

/** 從上市公司基本資料取 { 公司代號: 產業別代碼 } */
export function parseIndustryMap(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const keys = Object.keys(list[0]);
  const kCode = keys.find((k) => k.includes('公司代號')) || keys.find((k) => /code/i.test(k));
  const kInd = keys.find((k) => k.includes('產業別')) || keys.find((k) => /industry/i.test(k));
  if (!kCode || !kInd) return null;
  const map = {};
  for (const row of list) {
    const code = String(row[kCode] ?? '').trim();
    let ind = String(row[kInd] ?? '').trim();
    if (/^\d$/.test(ind)) ind = `0${ind}`;
    if (code && ind) map[code] = ind;
  }
  return Object.keys(map).length ? map : null;
}

// ── 抓資料與快取 ─────────────────────────────────────────────

async function storageGet(key) {
  const data = await chrome.storage.local.get(key);
  return data[key];
}

async function storageSet(key, value) {
  await chrome.storage.local.set({ [key]: value });
}

async function fetchJson(url, fetchImpl) {
  const res = await fetchImpl(url, { credentials: 'omit' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function loadIndustryMap(fetchImpl, now) {
  const cached = await storageGet(INDUSTRY_KEY);
  if (cached?.map && now - (cached.fetchedAt || 0) < INDUSTRY_TTL_MS) return cached.map;
  try {
    const map = parseIndustryMap(await fetchJson(INDUSTRY_URL, fetchImpl));
    if (map) {
      await storageSet(INDUSTRY_KEY, { fetchedAt: now, map });
      return map;
    }
  } catch (_) {
    // 抓不到就用舊快取
  }
  if (cached?.map) return cached.map;
  throw new Error('讀不到證交所的產業分類資料（上市公司基本資料），格式可能改了或暫時連不上。');
}

/**
 * 確保快取裡有最近 NEED_DAYS 個交易日的收盤資料，缺的才去抓。
 * 回傳由舊到新的交易日陣列 [{ ymd, stocks }] 與股名對照。
 */
async function ensureDailyHistory({ fetchImpl, now, onProgress, gapMs }) {
  const store = (await storageGet(DAILY_KEY)) || { days: {}, names: {} };
  store.days ||= {};
  store.names ||= {};

  const today = taipeiDateParts(new Date(now));
  // 下午 2 點半前，今天的收盤資料還沒出來
  const todayReady = today.hour > 14 || (today.hour === 14 && today.minute >= 30);

  const tradingDays = [];
  let fetched = 0;
  let lastFetchAt = 0;

  for (let back = 0; back < MAX_LOOKBACK_DAYS && tradingDays.length < NEED_DAYS; back++) {
    const p = taipeiDateParts(new Date(now - back * 86400 * 1000));
    if (p.weekday === 0 || p.weekday === 6) continue;
    if (back === 0 && !todayReady) continue;

    const cached = store.days[p.ymd];
    if (cached === null) continue; // 已知休市
    if (cached?.c) {
      tradingDays.push({ ymd: p.ymd, stocks: cached.c });
      continue;
    }

    const wait = gapMs - (Date.now() - lastFetchAt);
    if (lastFetchAt > 0 && wait > 0) await sleep(wait);
    lastFetchAt = Date.now();
    fetched++;
    onProgress?.(`正在下載 ${p.ymd} 的收盤資料（第 ${fetched} 天）`);

    // 失敗就隔一段時間重試同一天，最多 3 次；跳過會讓 5 日、20 日算錯
    let parsed = null;
    for (let attempt = 1; ; attempt++) {
      try {
        parsed = parseDailyQuotes(await fetchJson(DAILY_URL(p.ymd), fetchImpl));
        break;
      } catch (err) {
        if (attempt >= 3) {
          await storageSet(DAILY_KEY, store);
          throw new Error(`證交所連續 3 次讀取失敗（${err.message}），可能暫時封鎖查詢，請 10 分鐘後再試。已下載的資料會保留。`);
        }
        await sleep(gapMs * 2);
        lastFetchAt = Date.now();
      }
    }

    if (parsed) {
      store.days[p.ymd] = { c: parsed.stocks };
      Object.assign(store.names, parsed.names);
      tradingDays.push({ ymd: p.ymd, stocks: parsed.stocks });
    } else if (back > 0) {
      store.days[p.ymd] = null; // 過去的日子沒資料 = 休市
    }
    // 每抓一天就存一次，中途關掉側欄也不會白抓
    await storageSet(DAILY_KEY, store);
  }

  // 清掉太舊的快取
  const cutoff = taipeiDateParts(new Date(now - KEEP_DAYS * 86400 * 1000)).ymd;
  let pruned = false;
  for (const ymd of Object.keys(store.days)) {
    if (ymd < cutoff) {
      delete store.days[ymd];
      pruned = true;
    }
  }
  if (pruned || fetched > 0) await storageSet(DAILY_KEY, store);

  tradingDays.sort((a, b) => (a.ymd < b.ymd ? -1 : 1));
  return { tradingDays, names: store.names, fetched };
}

// ── 排名 ─────────────────────────────────────────────────────

function median(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const pct = (v) => (v == null ? null : Number((v * 100).toFixed(1)));

/**
 * 純計算：輸入由舊到新的交易日資料、產業對照、股名，回傳排名結果。
 */
export function rankSectors(tradingDays, industryMap, names, topN = 3) {
  const n = tradingDays.length;
  if (n < 6) {
    return { error: `交易日資料只有 ${n} 天，至少要 6 天才能算 5 日漲幅。` };
  }
  const last = n - 1;
  const has20 = n >= 21;

  // 每檔股票的收盤與成交金額序列
  const series = {};
  for (let i = 0; i < n; i++) {
    for (const [code, [close, value]] of Object.entries(tradingDays[i].stocks)) {
      if (!industryMap[code]) continue;
      if (!series[code]) series[code] = { closes: new Array(n).fill(null), values: new Array(n).fill(0) };
      series[code].closes[i] = close;
      series[code].values[i] = value;
    }
  }

  const groups = {};
  for (const [code, s] of Object.entries(series)) {
    const cNow = s.closes[last];
    const c5 = s.closes[last - 5];
    if (cNow == null || c5 == null) continue;
    const c20 = has20 ? s.closes[last - 20] : null;
    const win20 = s.closes.slice(Math.max(0, n - 20));
    const ma20 = has20 && win20.every((v) => v != null) ? win20.reduce((a, b) => a + b, 0) / 20 : null;
    const val5 = s.values.slice(n - 5).reduce((a, b) => a + b, 0) / 5;
    const val20 = s.values.slice(Math.max(0, n - 20)).reduce((a, b) => a + b, 0) / Math.min(20, n);

    const ind = industryMap[code];
    if (!groups[ind]) groups[ind] = [];
    groups[ind].push({
      code,
      r5: cNow / c5 - 1,
      r20: c20 ? cNow / c20 - 1 : null,
      above: ma20 != null ? cNow > ma20 : null,
      val5,
      val20,
    });
  }

  const sectors = [];
  for (const [ind, members] of Object.entries(groups)) {
    if (members.length < MIN_MEMBERS) continue;
    const r5 = median(members.map((m) => m.r5));
    const r20s = members.map((m) => m.r20).filter((v) => v != null);
    const r20 = r20s.length ? median(r20s) : null;
    const sumVal5 = members.reduce((a, m) => a + m.val5, 0);
    const sumVal20 = members.reduce((a, m) => a + m.val20, 0);
    const valueRatio = sumVal20 > 0 ? sumVal5 / sumVal20 : null;
    const aboveList = members.filter((m) => m.above != null);
    const aboveRatio = aboveList.length ? aboveList.filter((m) => m.above).length / aboveList.length : null;

    const leaders = members
      .filter((m) => m.val5 >= MIN_LEADER_VALUE && m.r5 > 0)
      .sort((a, b) => b.r5 - a.r5)
      .slice(0, 3)
      .map((m) => ({
        code: m.code,
        name: names[m.code] || m.code,
        symbol: `TWSE:${m.code}`,
        r5Pct: pct(m.r5),
        valueRatio: m.val20 > 0 ? Number((m.val5 / m.val20).toFixed(2)) : null,
      }));

    sectors.push({
      industryCode: ind,
      name: TWSE_INDUSTRY_NAMES[ind] || `產業 ${ind}`,
      members: members.length,
      r5, r20, valueRatio, aboveRatio,
      leaders,
    });
  }

  // 四項指標各自排名（數字越大越強），取平均名次
  const metrics = ['r5', 'r20', 'valueRatio', 'aboveRatio'];
  for (const key of metrics) {
    const valid = sectors.filter((s) => s[key] != null).sort((a, b) => b[key] - a[key]);
    // 同分給同一個名次，避免排序先後影響結果
    let rank = 0;
    valid.forEach((s, i) => {
      if (i === 0 || Math.abs(s[key] - valid[i - 1][key]) > 1e-9) rank = i + 1;
      (s._ranks ||= []).push(rank);
    });
  }
  for (const s of sectors) {
    const r = s._ranks || [];
    s.score = r.length ? r.reduce((a, b) => a + b, 0) / r.length : Infinity;
  }
  sectors.sort((a, b) => a.score - b.score);

  const format = (s, i) => ({
    rank: i + 1,
    name: s.name,
    members: s.members,
    r5Pct: pct(s.r5),
    r20Pct: pct(s.r20),
    valueRatio: s.valueRatio != null ? Number(s.valueRatio.toFixed(2)) : null,
    aboveMa20Pct: s.aboveRatio != null ? Math.round(s.aboveRatio * 100) : null,
    leaders: s.leaders,
  });

  const top = sectors.slice(0, topN);
  const noStrong = top.length === 0 || top.every((s) => s.r5 == null || s.r5 <= 0);

  return {
    asOf: tradingDays[last].ymd,
    marketNote: noStrong ? '最近 5 天沒有明顯上漲的族群，大多在跌或盤整' : null,
    tradingDays: n,
    market: '只含上市股票（證交所），不含上櫃',
    strongSectors: top.map(format),
    weakSectors: sectors.slice(-2).reverse().map((s) => ({ name: s.name, r5Pct: pct(s.r5) })),
    allSectorsByRank: sectors.map((s) => s.name),
    howRanked:
      '5 日漲幅、20 日漲幅（成分股中位數）、成交金額放大倍數（近 5 日 ÷ 近 20 日平均）、站上月線家數比例，四項排名平均',
  };
}

/**
 * 主入口：補資料後排名。
 */
export async function scanStrongSectors({
  topN = 3,
  fetchImpl = globalThis.fetch.bind(globalThis),
  now = Date.now(),
  onProgress,
  gapMs = REQUEST_GAP_MS,
} = {}) {
  const industryMap = await loadIndustryMap(fetchImpl, now);
  const { tradingDays, names, fetched } = await ensureDailyHistory({ fetchImpl, now, onProgress, gapMs });
  const result = rankSectors(tradingDays, industryMap, names, Math.min(Math.max(topN, 1), 8));
  if (!result.error) result.downloadedDays = fetched;
  return result;
}
