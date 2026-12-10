// 실판매 기반 '정규화 주간판매' 공용 유틸.
// 품절일(쿠팡재고 0)인 날은 '못 판 날'로 보고 수요 계산에서 제외한다.
// 원본 로직은 발주추천(OrderRecommend.jsx)의 정규화 주간판매 계산에서 추출했으며,
// 발주추천·입고신청 등이 같은 판매 기준을 공유하도록 한 곳에 모은다.
import { dbStoreGet } from './dbApi';

const STORE_PREFIX = 'soldout_analysis_';   // 일별 실판매 스냅샷 store (items[].salesQty / coupangStock)
const MIN_WEEK_INSTOCK_DAYS = 3;            // 한 주 재고일이 이보다 적으면 정규화 안 함(반짝판매 뻥튀기 방지)
const HOLT_ALPHA = 0.3;                     // Holt 레벨 평활 계수 (발주추천과 동일)
const HOLT_BETA = 0.1;                      // Holt 트렌드 평활 계수 (발주추천과 동일)

const pad2 = (n) => String(n).padStart(2, '0');

// 로컬 기준 YYYYMMDD (발주추천 dateToKey와 동일 — store 키 형식 통일)
export function dateToKey(d) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`;
}

// 최근 days일의 일별 실판매/재고를 로드.
//   반환: { itemsByKey(날짜키→Map<optionId,salesQty>), stockByKey(날짜키→Map<optionId,coupangStock>), availKeys[], appeared:Set<optionId> }
export async function loadDailySales(days) {
  const dayList = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - i);
    dayList.push(d);
  }
  const stores = await Promise.all(
    dayList.map((d) => dbStoreGet(`${STORE_PREFIX}${dateToKey(d)}`).catch(() => null))
  );
  const itemsByKey = {};
  const stockByKey = {};
  const availKeys = [];
  const appeared = new Set();
  dayList.forEach((d, i) => {
    const st = stores[i];
    if (!st?.items) return;
    const key = dateToKey(d);
    const m = new Map();
    const sm = new Map();
    for (const it of st.items) {
      m.set(it.optionId, it.salesQty || 0);
      sm.set(it.optionId, Number(it.coupangStock) || 0);
      appeared.add(it.optionId);
    }
    itemsByKey[key] = m;
    stockByKey[key] = sm;
    availKeys.push(key);
  });
  return { itemsByKey, stockByKey, availKeys, appeared };
}

// 최근 데이터일을 앵커로 bucketDays 단위 롤링 윈도우. 반환: [[날짜키...], ...] 오래된→최근.
// (발주추천 makeRecentWindows와 동일)
export function makeRecentWindows(availKeys, bucketDays = 7) {
  if (availKeys.length === 0) return [];
  const last = availKeys[availKeys.length - 1];
  const anchor = new Date(+last.slice(0, 4), +last.slice(4, 6) - 1, +last.slice(6, 8));
  const map = new Map();
  for (const k of availKeys) {
    const d = new Date(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8));
    const daysAgo = Math.floor((anchor - d) / 86400000);
    const wi = Math.floor(daysAgo / bucketDays);
    if (!map.has(wi)) map.set(wi, []);
    map.get(wi).push(k);
  }
  return [...map.entries()].sort((a, b) => b[0] - a[0]).map(([, keys]) => keys);
}

// optionId의 '정규화 주간판매' 시계열(오래된→최근). 품절일(재고0) 제외.
//   주간판매[주] = (재고 있던 날 일판매 합 / 재고일 수) × 7
//   재고일 3일 미만 주는 null → 직전/직후 유효주로 캐리. corrections: {`${날짜키}_${optionId}`: {corrected}} (옵션)
export function normalizedWeeklySeries(optionId, data, buckets, corrections = null) {
  const { itemsByKey, stockByKey, appeared } = data;
  if (!optionId || !appeared.has(optionId)) return [];
  const inStock = (k) => itemsByKey[k].has(optionId) && (stockByKey[k]?.get(optionId) || 0) > 0;
  const rawQty = (k) => itemsByKey[k].get(optionId) || 0;
  const corrQty = (k, raw) => {
    if (!corrections) return raw;
    const c = corrections[`${k}_${optionId}`];
    return c && typeof c.corrected === 'number' ? c.corrected : raw;
  };
  const dayQty = (k) => Math.max(0, corrQty(k, rawQty(k))); // 음수(반품)는 0

  const weeklyNorm = buckets.map((ks) => {
    const days = ks.filter(inStock);
    if (days.length < MIN_WEEK_INSTOCK_DAYS) return null;
    return (days.reduce((s, k) => s + dayQty(k), 0) / days.length) * 7;
  });
  // null 주는 직전(없으면 직후) 유효주 값으로 캐리 — 0으로 넣지 않는다.
  for (let i = 0, last = null; i < weeklyNorm.length; i++) {
    if (weeklyNorm[i] == null) weeklyNorm[i] = last;
    else last = weeklyNorm[i];
  }
  for (let i = weeklyNorm.length - 1, next = null; i >= 0; i--) {
    if (weeklyNorm[i] == null) weeklyNorm[i] = next;
    else next = weeklyNorm[i];
  }
  return weeklyNorm.filter((v) => v != null);
}

// optionId의 '재고 있던 날' 일판매 시계열(최신→오래된). 품절일(재고0)·미등장일 제외.
//   추세 기반 수요추정(예: 최근N일 vs 앞M일)이 품절일에 희석되지 않도록 쓰는 저수준 헬퍼.
export function inStockDailySeries(optionId, data, corrections = null) {
  const { itemsByKey, stockByKey, availKeys, appeared } = data;
  if (!optionId || !appeared.has(optionId)) return [];
  const corrQty = (k, raw) => {
    if (!corrections) return raw;
    const c = corrections[`${k}_${optionId}`];
    return c && typeof c.corrected === 'number' ? c.corrected : raw;
  };
  const out = [];
  // availKeys는 오래된→최근. 최신→오래된 순으로 수집.
  for (let i = availKeys.length - 1; i >= 0; i--) {
    const k = availKeys[i];
    if (!itemsByKey[k].has(optionId)) continue;          // 그날 스냅샷에 미등장
    if ((stockByKey[k]?.get(optionId) || 0) <= 0) continue; // 품절일(재고0) 제외
    out.push(Math.max(0, corrQty(k, itemsByKey[k].get(optionId) || 0)));
  }
  return out; // [최신 재고일 … 오래된]
}

// optionId가 최근 days일(기본 14) 내에 품절(쿠팡재고 0)난 적이 있는지.
//   입고신청 2트랙 분기용: true면 '품절 경험'(실판매로 추정), false면 '무품절'(시트 예상판매주 역산).
//   판매 스냅샷에 미등장이면 false(품절 경험으로 보지 않음).
export function hadRecentStockout(optionId, data, days = 14) {
  const { itemsByKey, stockByKey, availKeys, appeared } = data;
  if (!optionId || !appeared.has(optionId) || !availKeys.length) return false;
  const lastKey = availKeys[availKeys.length - 1];
  const anchor = new Date(+lastKey.slice(0, 4), +lastKey.slice(4, 6) - 1, +lastKey.slice(6, 8));
  const cutoff = new Date(anchor);
  cutoff.setDate(cutoff.getDate() - (days - 1));
  for (const k of availKeys) {
    const d = new Date(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8));
    if (d < cutoff) continue;
    if (!itemsByKey[k].has(optionId)) continue;             // 그날 스냅샷에 미등장
    if ((stockByKey[k]?.get(optionId) || 0) <= 0) return true; // 품절일(재고0) 발견
  }
  return false;
}

// optionId의 '최근 N주 정규화 주간판매 평균'. 데이터 없으면 0.
export function avgWeeklySales(optionId, data, buckets, { weeks = 4, corrections = null } = {}) {
  const series = normalizedWeeklySeries(optionId, data, buckets, corrections);
  if (!series.length) return 0;
  const recent = series.slice(-weeks);
  return recent.reduce((a, b) => a + b, 0) / recent.length;
}

// optionId의 'Holt 선형(레벨+추세) 지수평활 주간판매'. 최근 추세(하락/상승)를 반영.
//   발주추천(OrderRecommend.jsx)의 holtCumForecast와 동일한 계수(α=0.3, β=0.1)로 판매기준을 통일한다.
//   L = α·실제 + (1-α)(전L+전T), T = β(L-전L) + (1-β)·전T, 향후 horizon주 예측 L+k·T(음수컷)의 주당 평균을 반환.
//   추세가 음(최근 급감)이면 단순평균보다 낮게, 양(상승)이면 높게 나온다.
//   정규화 주간이 2개 미만이면 추세 추정 불가 → 단순평균(avgWeeklySales)으로 폴백.
export function holtWeeklySales(optionId, data, buckets, { weeks = 4, horizon = 4, corrections = null } = {}) {
  const series = normalizedWeeklySeries(optionId, data, buckets, corrections);
  if (!series.length) return 0;
  if (series.length < 2) {
    const recent = series.slice(-weeks);
    return recent.reduce((a, b) => a + b, 0) / recent.length;
  }
  let L = series[0];
  let T = 0; // 초기 추세 0 — 런치 램프/노이즈로 인한 추세 폭주 방지
  for (let t = 1; t < series.length; t++) {
    const prevL = L;
    L = HOLT_ALPHA * series[t] + (1 - HOLT_ALPHA) * (L + T);
    T = HOLT_BETA * (L - prevL) + (1 - HOLT_BETA) * T;
  }
  let sum = 0;
  for (let k = 1; k <= horizon; k++) sum += Math.max(0, L + k * T);
  return sum / horizon; // 주당 평균 예측(추세 반영)
}

// optionId의 '가장 최근 주' 정규화 주간판매(시계열 마지막). 데이터 없으면 0.
//   커버리지 가드용: 현재고 ÷ 최근주간판매 ≥ N주면 과재고로 보고 추가입고를 막는다.
export function recentWeeklySales(optionId, data, buckets, { corrections = null } = {}) {
  const series = normalizedWeeklySeries(optionId, data, buckets, corrections);
  if (!series.length) return 0;
  return series[series.length - 1];
}

// optionId의 최근 days일 '품절일 비율' = 품절일 ÷ (품절일 + 재고일). 등장일만 분모, 미등장일 제외.
//   입고신청 '품절 리스크 보정'용: 비율이 높을수록 (품절 풀린 날 몰린 반짝수요 뻥튀기 + 랭킹 하락에
//   따른 향후 판매 손상 위험)을 반영해 수요추정을 그만큼 하향한다. 데이터 없으면 0.
export function recentStockoutRatio(optionId, data, days = 14) {
  const { itemsByKey, stockByKey, availKeys, appeared } = data;
  if (!optionId || !appeared.has(optionId) || !availKeys.length) return 0;
  const lastKey = availKeys[availKeys.length - 1];
  const anchor = new Date(+lastKey.slice(0, 4), +lastKey.slice(4, 6) - 1, +lastKey.slice(6, 8));
  const cutoff = new Date(anchor);
  cutoff.setDate(cutoff.getDate() - (days - 1));
  let soDays = 0;
  let inStockDays = 0;
  for (const k of availKeys) {
    const d = new Date(+k.slice(0, 4), +k.slice(4, 6) - 1, +k.slice(6, 8));
    if (d < cutoff) continue;
    if (!itemsByKey[k].has(optionId)) continue;         // 그날 스냅샷에 미등장
    if ((stockByKey[k]?.get(optionId) || 0) <= 0) soDays++;
    else inStockDays++;
  }
  const total = soDays + inStockDays;
  return total > 0 ? soDays / total : 0;
}
