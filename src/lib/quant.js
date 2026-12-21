/**
 * 本地端量化數學與市場結構計算引擎
 * 取代原版封閉式雲端後端的 compute_levels 與 compute_smc，
 * 直接在瀏覽器記憶體對 K 線陣列算出精確價格與 Unix 秒級時間戳，避免 LLM 心算誤差。
 */

function roundPrice(v, decimals = 4) {
  if (!Number.isFinite(v)) return v;
  const abs = Math.abs(v);
  const d = abs >= 1000 ? 2 : abs >= 10 ? 3 : abs >= 1 ? 4 : 6;
  return Number(v.toFixed(Math.min(decimals, d) === decimals ? d : d));
}

export function calcAtr(bars, period = 14) {
  if (!Array.isArray(bars) || bars.length < 2) return 0;
  const trs = [];
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const prev = bars[i - 1];
    const tr = Math.max(
      b.high - b.low,
      Math.abs(b.high - prev.close),
      Math.abs(b.low - prev.close)
    );
    trs.push(tr);
  }
  const slice = trs.slice(-period);
  return slice.reduce((acc, v) => acc + v, 0) / slice.length;
}

export function calcEma(values, period) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const k = 2 / (period + 1);
  let ema = values[0];
  for (let i = 1; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

export function calcRsi(closes, period = 14) {
  if (!Array.isArray(closes) || closes.length <= period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(2));
}

/**
 * 簡單移動平均（台股習慣：5 / 10 / 20 / 60 日均線）
 * offset = 1 時取「前一根 K 線」的均線，用來判斷均線方向。
 */
export function calcSma(values, period, offset = 0) {
  if (!Array.isArray(values) || period <= 0) return null;
  const end = values.length - offset;
  if (end < period) return null;
  let sum = 0;
  for (let i = end - period; i < end; i++) sum += values[i];
  return sum / period;
}

/**
 * KD 隨機指標（台灣常用算法，預設 9,3,3）
 * RSV = (收盤 − N 日最低) ÷ (N 日最高 − N 日最低) × 100
 * K = (1 − 1/kSmooth) × 前一天 K + (1/kSmooth) × RSV，初值 50
 * D = (1 − 1/dSmooth) × 前一天 D + (1/dSmooth) × K，初值 50
 * 回傳最後兩根的 K、D，方便判斷交叉。
 */
export function calcKd(bars, period = 9, kSmooth = 3, dSmooth = 3) {
  if (!Array.isArray(bars) || bars.length < period + 1) return null;
  let k = 50;
  let d = 50;
  let prevK = null;
  let prevD = null;
  for (let i = period - 1; i < bars.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (bars[j].high > hh) hh = bars[j].high;
      if (bars[j].low < ll) ll = bars[j].low;
    }
    const rsv = hh === ll ? 50 : ((bars[i].close - ll) / (hh - ll)) * 100;
    prevK = k;
    prevD = d;
    k = (1 - 1 / kSmooth) * k + rsv / kSmooth;
    d = (1 - 1 / dSmooth) * d + k / dSmooth;
  }
  const r = (v) => Number(v.toFixed(2));
  return { k: r(k), d: r(d), prevK: r(prevK), prevD: r(prevD) };
}

/**
 * 台股均線與 KD 摘要：數值加上已判斷好的中文結論，讓 AI 直接引用，不必自己推。
 */
export function computeTwSignals(bars) {
  const closes = bars.map((b) => b.close);
  const lastClose = closes[closes.length - 1];
  const ma = {};
  for (const n of [5, 10, 20, 60]) {
    const now = calcSma(closes, n);
    const prev = calcSma(closes, n, 1);
    ma[`ma${n}`] = now != null ? roundPrice(now) : null;
    ma[`ma${n}Trend`] = now != null && prev != null ? (now > prev ? '上彎' : now < prev ? '下彎' : '走平') : null;
  }

  const kd = calcKd(bars, 9, 3, 3);
  const notes = [];
  // 只有日線圖才叫週線／月線／季線；其他時框只說「N 根均線」，避免把 60 分鐘線說成季線
  let minGap = Infinity;
  for (let i = 1; i < bars.length; i++) {
    const g = bars[i].time - bars[i - 1].time;
    if (g > 0 && g < minGap) minGap = g;
  }
  const isDaily = minGap >= 72000 && minGap <= 100000;
  const names = isDaily
    ? { 5: '5 日均線（週線）', 20: '20 日均線（月線）', 60: '60 日均線（季線）' }
    : { 5: '5 根均線', 20: '20 根均線', 60: '60 根均線' };
  for (const n of [5, 20, 60]) {
    const v = ma[`ma${n}`];
    if (v == null) continue;
    const trend = ma[`ma${n}Trend`];
    notes.push(`收盤${lastClose >= v ? '站上' : '跌破'} ${names[n]}${trend ? `，均線${trend}` : ''}`);
  }
  if (ma.ma5 != null && ma.ma10 != null && ma.ma20 != null && ma.ma60 != null) {
    if (ma.ma5 > ma.ma10 && ma.ma10 > ma.ma20 && ma.ma20 > ma.ma60) notes.push('均線多頭排列（短在上、長在下）');
    else if (ma.ma5 < ma.ma10 && ma.ma10 < ma.ma20 && ma.ma20 < ma.ma60) notes.push('均線空頭排列（短在下、長在上）');
    else notes.push('均線糾結，方向不明');
  }

  let kdCross = null;
  let kdZone = null;
  if (kd) {
    if (kd.prevK <= kd.prevD && kd.k > kd.d) kdCross = '黃金交叉';
    else if (kd.prevK >= kd.prevD && kd.k < kd.d) kdCross = '死亡交叉';
    if (kd.k >= 80) kdZone = '高檔（80 以上，漲多了）';
    else if (kd.k <= 20) kdZone = '低檔（20 以下，跌深了）';
    else kdZone = '中間區';
    notes.push(`KD 在${kdZone}${kdCross ? `，剛出現${kdCross}` : ''}`);
  }

  return {
    ...ma,
    kd: kd ? { k: kd.k, d: kd.d, cross: kdCross, zone: kdZone } : null,
    isDailyChart: isDaily,
    summary: notes,
  };
}

/**
 * 尋找波段轉折高低點 (Fractal Pivot Highs / Lows)
 */
export function findSwingPivots(bars, left = 3, right = 3) {
  const highs = [];
  const lows = [];
  if (!Array.isArray(bars) || bars.length < left + right + 1) {
    return { highs, lows };
  }

  for (let i = left; i < bars.length - right; i++) {
    const curH = bars[i].high;
    const curL = bars[i].low;
    let isHigh = true;
    let isLow = true;

    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (bars[j].high > curH) isHigh = false;
      if (bars[j].low < curL) isLow = false;
      if (!isHigh && !isLow) break;
    }

    if (isHigh) {
      highs.push({ index: i, time: bars[i].time, price: roundPrice(curH), volume: bars[i].volume || 0 });
    }
    if (isLow) {
      lows.push({ index: i, time: bars[i].time, price: roundPrice(curL), volume: bars[i].volume || 0 });
    }
  }
  return { highs, lows };
}

/**
 * 聚類相近轉折點形成關鍵支撐與壓力區間 (Support & Resistance Zones)
 */
export function computeKeyLevels(bars) {
  if (!Array.isArray(bars) || bars.length < 15) {
    return { error: 'K 線數量不足，無法計算關鍵價位（至少需要 15 根 K 線）。' };
  }

  const lastBar = bars[bars.length - 1];
  const lastClose = lastBar.close;
  const atr = calcAtr(bars, 14);
  const closes = bars.map((b) => b.close);
  const ema20 = calcEma(closes, 20);
  const ema50 = bars.length >= 50 ? calcEma(closes, 50) : null;
  const ema200 = bars.length >= 200 ? calcEma(closes, 200) : null;
  const rsi14 = calcRsi(closes, 14);

  const { highs, lows } = findSwingPivots(bars, 3, 3);
  const candidates = [
    ...highs.map((p) => ({ ...p, kind: 'high' })),
    ...lows.map((p) => ({ ...p, kind: 'low' })),
  ];

  // 以 0.65 * ATR 作為區間合併寬度
  const bandWidth = atr > 0 ? atr * 0.65 : lastClose * 0.004;
  const clusters = [];

  for (const pt of candidates) {
    const existing = clusters.find((c) => Math.abs(c.mid - pt.price) <= bandWidth);
    if (existing) {
      existing.points.push(pt);
      const prices = existing.points.map((x) => x.price);
      existing.low = Math.min(...prices);
      existing.high = Math.max(...prices);
      existing.mid = prices.reduce((a, b) => a + b, 0) / prices.length;
      existing.firstTime = Math.min(existing.firstTime, pt.time);
      existing.lastTime = Math.max(existing.lastTime, pt.time);
    } else {
      clusters.push({
        points: [pt],
        low: pt.price,
        high: pt.price,
        mid: pt.price,
        firstTime: pt.time,
        lastTime: pt.time,
      });
    }
  }

  // 若單點叢集厚度過薄，給予 ±0.18 ATR 的視覺合理區間厚度
  const minHalfThickness = atr > 0 ? atr * 0.18 : lastClose * 0.001;
  const zones = clusters.map((c) => {
    let zLow = c.low;
    let zHigh = c.high;
    if (zHigh - zLow < minHalfThickness * 2) {
      zLow = c.mid - minHalfThickness;
      zHigh = c.mid + minHalfThickness;
    }
    const role = c.mid >= lastClose ? 'resistance' : 'support';
    // 觸及次數越多、越近期權重越高
    const recencyScore = (c.lastTime - bars[0].time) / Math.max(1, lastBar.time - bars[0].time);
    const strength = Number((c.points.length * 1.6 + recencyScore).toFixed(2));
    return {
      role,
      midPrice: roundPrice(c.mid),
      zoneLow: roundPrice(zLow),
      zoneHigh: roundPrice(zHigh),
      touches: c.points.length,
      strength,
      firstTouchTime: c.firstTime,
      lastTouchTime: c.lastTime,
      distanceAtr: atr > 0 ? Number((Math.abs(c.mid - lastClose) / atr).toFixed(2)) : null,
    };
  });

  const supports = zones
    .filter((z) => z.role === 'support')
    .sort((a, b) => b.midPrice - a.midPrice)
    .slice(0, 4);

  const resistances = zones
    .filter((z) => z.role === 'resistance')
    .sort((a, b) => a.midPrice - b.midPrice)
    .slice(0, 4);

  // 最近一個主要波段高低點（方便直接畫 Fibonacci）
  const recentWindow = bars.slice(-Math.min(120, bars.length));
  let majorHigh = recentWindow[0];
  let majorLow = recentWindow[0];
  for (const b of recentWindow) {
    if (b.high >= majorHigh.high) majorHigh = b;
    if (b.low <= majorLow.low) majorLow = b;
  }

  return {
    lastClose: roundPrice(lastClose),
    lastBarTime: lastBar.time,
    firstBarTime: bars[0].time,
    barCount: bars.length,
    atr14: roundPrice(atr),
    indicators: {
      ema20: ema20 != null ? roundPrice(ema20) : null,
      ema50: ema50 != null ? roundPrice(ema50) : null,
      ema200: ema200 != null ? roundPrice(ema200) : null,
      rsi14,
    },
    twIndicators: computeTwSignals(bars),
    nearestSupports: supports,
    nearestResistances: resistances,
    recentSwingRange: {
      swingHigh: { time: majorHigh.time, price: roundPrice(majorHigh.high) },
      swingLow: { time: majorLow.time, price: roundPrice(majorLow.low) },
      impulseDirection: majorLow.time < majorHigh.time ? 'up' : 'down',
    },
    recentSwingHighs: highs.slice(-5),
    recentSwingLows: lows.slice(-5),
  };
}

/**
 * SMC 聰明錢結構分析（BOS / CHoCH / 未回補 FVG 公允價值缺口 / 訂單塊 Order Blocks）
 */
export function computeSmcStructure(bars) {
  if (!Array.isArray(bars) || bars.length < 20) {
    return { error: 'K 線數量不足，無法進行 SMC 結構分析（至少需要 20 根 K 線）。' };
  }

  const atr = calcAtr(bars, 14);
  const lastBar = bars[bars.length - 1];
  const { highs, lows } = findSwingPivots(bars, 2, 2);

  // 1. 判斷結構轉折與 BOS / CHoCH
  let trend = 'neutral';
  const structureBreaks = [];
  let activeSwingHigh = highs[0] || null;
  let activeSwingLow = lows[0] || null;
  let hPtr = 0;
  let lPtr = 0;

  for (let i = 3; i < bars.length; i++) {
    while (hPtr < highs.length && highs[hPtr].index <= i - 2) {
      activeSwingHigh = highs[hPtr++];
    }
    while (lPtr < lows.length && lows[lPtr].index <= i - 2) {
      activeSwingLow = lows[lPtr++];
    }
    const b = bars[i];
    if (activeSwingHigh && b.close > activeSwingHigh.price && !activeSwingHigh._broken) {
      activeSwingHigh._broken = true;
      const kind = trend === 'bearish' ? 'CHoCH_BULLISH' : 'BOS_BULLISH';
      trend = 'bullish';
      structureBreaks.push({
        kind,
        level: activeSwingHigh.price,
        pivotTime: activeSwingHigh.time,
        breakTime: b.time,
      });
    }
    if (activeSwingLow && b.close < activeSwingLow.price && !activeSwingLow._broken) {
      activeSwingLow._broken = true;
      const kind = trend === 'bullish' ? 'CHoCH_BEARISH' : 'BOS_BEARISH';
      trend = 'bearish';
      structureBreaks.push({
        kind,
        level: activeSwingLow.price,
        pivotTime: activeSwingLow.time,
        breakTime: b.time,
      });
    }
  }

  // 2. 偵測尚未完全回補的 FVG (Fair Value Gaps)
  const minGap = atr > 0 ? atr * 0.12 : 0;
  const unmitigatedFvgs = [];
  const lookbackStart = Math.max(2, bars.length - 120);

  for (let i = lookbackStart; i < bars.length; i++) {
    const b0 = bars[i - 2];
    const b2 = bars[i];

    // 多頭 FVG: 第 i-2 根最高價 < 第 i 根最低價
    if (b2.low - b0.high > minGap) {
      let top = b2.low;
      const bottom = b0.high;
      let filled = false;
      for (let k = i + 1; k < bars.length; k++) {
        if (bars[k].low <= bottom) {
          filled = true;
          break;
        }
        if (bars[k].low < top) top = bars[k].low;
      }
      if (!filled && top > bottom) {
        unmitigatedFvgs.push({
          type: 'bullish_fvg',
          bottom: roundPrice(bottom),
          top: roundPrice(top),
          startTime: bars[i - 1].time,
          latestTime: lastBar.time,
        });
      }
    }

    // 空頭 FVG: 第 i-2 根最低價 > 第 i 根最高價
    if (b0.low - b2.high > minGap) {
      const top = b0.low;
      let bottom = b2.high;
      let filled = false;
      for (let k = i + 1; k < bars.length; k++) {
        if (bars[k].high >= top) {
          filled = true;
          break;
        }
        if (bars[k].high > bottom) bottom = bars[k].high;
      }
      if (!filled && top > bottom) {
        unmitigatedFvgs.push({
          type: 'bearish_fvg',
          bottom: roundPrice(bottom),
          top: roundPrice(top),
          startTime: bars[i - 1].time,
          latestTime: lastBar.time,
        });
      }
    }
  }

  // 3. 尋找近期位移前最後一根反向 K 棒作為訂單塊 (Order Block)
  const orderBlocks = [];
  for (let i = lookbackStart; i < bars.length - 1; i++) {
    const prev = bars[i - 1];
    const disp = bars[i];
    const body = Math.abs(disp.close - disp.open);
    if (atr > 0 && body < atr * 1.25) continue;

    // 強勢上漲位移前的最後一根黑 K = 多頭訂單塊
    if (disp.close > disp.open && prev.close < prev.open) {
      let mitigated = false;
      for (let k = i + 1; k < bars.length; k++) {
        if (bars[k].close < prev.low) { mitigated = true; break; }
      }
      if (!mitigated) {
        orderBlocks.push({
          type: 'bullish_ob',
          low: roundPrice(prev.low),
          high: roundPrice(prev.high),
          time: prev.time,
        });
      }
    }
    // 強勢下跌位移前的最後一根紅 K = 空頭訂單塊
    if (disp.close < disp.open && prev.close > prev.open) {
      let mitigated = false;
      for (let k = i + 1; k < bars.length; k++) {
        if (bars[k].close > prev.high) { mitigated = true; break; }
      }
      if (!mitigated) {
        orderBlocks.push({
          type: 'bearish_ob',
          low: roundPrice(prev.low),
          high: roundPrice(prev.high),
          time: prev.time,
        });
      }
    }
  }

  return {
    marketBias: trend,
    lastClose: roundPrice(lastBar.close),
    lastBarTime: lastBar.time,
    atr14: roundPrice(atr),
    recentStructureBreaks: structureBreaks.slice(-5),
    unmitigatedFvgs: unmitigatedFvgs.slice(-6),
    activeOrderBlocks: orderBlocks.slice(-4),
  };
}
