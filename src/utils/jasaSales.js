// 자사판매 온보딩 설정 (서버 DB 저장)
// store: jasa_sales_onboarding = { startDate, endDate, enabled }
import { dbStoreGet, dbStoreSet } from './dbApi';

const STORE_KEY = 'jasa_sales_onboarding';

// KST 기준 오늘 날짜 문자열 (YYYY-MM-DD)
export const kstToday = () => {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export async function getJasaOnboarding() {
  const cfg = await dbStoreGet(STORE_KEY);
  if (!cfg || typeof cfg !== 'object') return { startDate: '', endDate: '', enabled: false };
  return { startDate: cfg.startDate || '', endDate: cfg.endDate || '', enabled: !!cfg.enabled };
}

export async function saveJasaOnboarding(cfg) {
  return dbStoreSet(STORE_KEY, {
    startDate: cfg.startDate || '',
    endDate: cfg.endDate || '',
    enabled: !!cfg.enabled,
  }, { logDesc: '자사판매 온보딩 설정' });
}

// 오늘이 운영 기간 내 && enabled 이면 true
export function isJasaActive(cfg, today = kstToday()) {
  return getJasaPhase(cfg, today) === 'ordering';
}

// 판매 단계: ordering(주문접수) | payment(입금요청, 기간 종료 후) | closed(미설정·시작 전·비활성)
export function getJasaPhase(cfg, today = kstToday()) {
  if (!cfg || !cfg.enabled || !cfg.startDate || !cfg.endDate) return 'closed';
  if (today < cfg.startDate) return 'closed';
  if (today > cfg.endDate) return 'payment';
  return 'ordering';
}

// ===== 상품 (업로드 목록) =====
export async function getJasaProducts() {
  const p = await dbStoreGet('jasa_sales_products');
  return Array.isArray(p) ? p : [];
}
export async function saveJasaProducts(list) {
  return dbStoreSet('jasa_sales_products', list, { logDesc: '자사판매 상품 업로드' });
}

// ===== 주문/정산/입금 기록 =====
export async function getJasaOrders() {
  const o = await dbStoreGet('jasa_sales_orders');
  return Array.isArray(o) ? o : [];
}
export async function saveJasaOrders(list) {
  return dbStoreSet('jasa_sales_orders', list, { logDesc: '자사판매 주문' });
}

// ===== 상품 이미지 (상품명 기준 · 상품별 개별 store) =====
// index store: jasa_sales_img_index = { [상품명]: 'jasa_img_<n>' }
// 같은 상품명은 같은 store를 재사용 → 자동 동일 매칭. 판매기간 종료 시 전체 비움(용량 확보).
const IMG_INDEX_KEY = 'jasa_sales_img_index';

export async function getJasaImageIndex() {
  const idx = await dbStoreGet(IMG_INDEX_KEY);
  return (idx && typeof idx === 'object' && !Array.isArray(idx)) ? idx : {};
}

async function saveJasaImageIndex(idx) {
  return dbStoreSet(IMG_INDEX_KEY, idx, { skipLog: true });
}

// 상품명 하나의 이미지 dataURL 반환 (없으면 '')
export async function getJasaImage(productName) {
  if (!productName) return '';
  const idx = await getJasaImageIndex();
  const store = idx[productName];
  if (!store) return '';
  const data = await dbStoreGet(store);
  return typeof data === 'string' ? data : '';
}

// 모든 상품 이미지 { [상품명]: dataURL } 반환
export async function getAllJasaImages() {
  const idx = await getJasaImageIndex();
  const names = Object.keys(idx);
  const out = {};
  await Promise.all(names.map(async (name) => {
    const data = await dbStoreGet(idx[name]);
    if (typeof data === 'string' && data) out[name] = data;
  }));
  return out;
}

// 상품명 기준 이미지 저장 (같은 상품명은 같은 store 재사용)
export async function saveJasaImage(productName, dataUrl) {
  if (!productName) return false;
  const idx = await getJasaImageIndex();
  let store = idx[productName];
  if (!store) {
    let max = 0;
    for (const s of Object.values(idx)) {
      const m = /^jasa_img_(\d+)$/.exec(s || '');
      if (m) max = Math.max(max, Number(m[1]));
    }
    store = `jasa_img_${max + 1}`;
    idx[productName] = store;
  }
  const ok = await dbStoreSet(store, dataUrl, { skipLog: true });
  if (ok) await saveJasaImageIndex(idx);
  return ok;
}

// 상품명 기준 이미지 삭제
export async function deleteJasaImage(productName) {
  if (!productName) return false;
  const idx = await getJasaImageIndex();
  const store = idx[productName];
  if (store) {
    await dbStoreSet(store, '', { skipLog: true });
    delete idx[productName];
    await saveJasaImageIndex(idx);
  }
  return true;
}

// 모든 자사판매 이미지 비우기 (판매기간 종료 시 용량 확보)
export async function clearJasaImages() {
  const idx = await getJasaImageIndex();
  const stores = Object.values(idx);
  if (!stores.length) return true;
  await Promise.all(stores.map(s => dbStoreSet(s, '', { skipLog: true })));
  await saveJasaImageIndex({});
  return true;
}

export const JASA_SHIPPING_FEE = 2200;

// 상품 식별 키 (바코드 없음 → 상품명+옵션명)
export const productKey = (p) => `${p.productName || ''}||${p.optionName || ''}`;

// 상품별 잔여재고 = 보유재고 - (해당 상품+옵션 주문 수량 합계)
export function computeRemaining(products, orders) {
  const sold = {};
  for (const o of (orders || [])) {
    for (const it of (o.items || [])) {
      const k = `${it.productName || ''}||${it.optionName || ''}`;
      sold[k] = (sold[k] || 0) + Number(it.qty || 0);
    }
  }
  return (products || []).map(p => ({
    ...p,
    remaining: Math.max(0, Number(p.stock || 0) - (sold[productKey(p)] || 0)),
  }));
}
