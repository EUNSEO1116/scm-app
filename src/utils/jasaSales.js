// 자사판매 온보딩 설정 + 회차(버전) 관리 (서버 DB 저장)
//
// [회차 버전화] 자사판매는 회차(기간)별로 상품·주문·정산을 완전히 분리 보존한다.
//   index store: jasa_sales_versions = [{ id, label, startDate, orderEndDate, settleEndDate, enabled, createdAt }]
//   current store: jasa_sales_current = <현재 회차 id(number)>
//   회차별 데이터: jasa_sales_products_<id> / jasa_sales_orders_<id> / jasa_sales_img_index_<id>
//   이미지 블롭: jasa_img_<id>_<n>
//   레거시(마이그레이션 원본, 롤백용 보존): jasa_sales_onboarding / jasa_sales_products / jasa_sales_orders / jasa_sales_img_index
import { dbStoreGet, dbStoreSet } from './dbApi';

const VERSIONS_KEY = 'jasa_sales_versions';
const CURRENT_KEY = 'jasa_sales_current';

// KST 기준 오늘 날짜 문자열 (YYYY-MM-DD)
export const kstToday = () => {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Seoul' }));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// YYYY-MM-DD → YYYY-MM (회차 기본 라벨)
const yearMonth = (d) => (d && typeof d === 'string') ? d.slice(0, 7) : '';

// ===== 마이그레이션 (레거시 단일 데이터 → 회차 1) =====
// 세션 1회만 실행 (module-level promise 캐시). versions store 유무로 판단.
let _migratePromise = null;
async function ensureMigrated() {
  if (_migratePromise) return _migratePromise;
  _migratePromise = (async () => {
    const existing = await dbStoreGet(VERSIONS_KEY);
    if (Array.isArray(existing)) return; // 이미 마이그레이션됨([]도 마이그레이션 완료 센티넬)

    // 레거시 데이터 수집
    const legacyCfg = await dbStoreGet('jasa_sales_onboarding');
    const legacyProducts = await dbStoreGet('jasa_sales_products');
    const legacyOrders = await dbStoreGet('jasa_sales_orders');
    const legacyImgIdx = await dbStoreGet('jasa_sales_img_index');

    const hasLegacy =
      (legacyCfg && typeof legacyCfg === 'object' && legacyCfg.startDate) ||
      (Array.isArray(legacyProducts) && legacyProducts.length) ||
      (Array.isArray(legacyOrders) && legacyOrders.length);

    if (!hasLegacy) {
      await dbStoreSet(VERSIONS_KEY, [], { skipLog: true }); // 신규 설치: 빈 센티넬
      return;
    }

    const startDate = (legacyCfg && legacyCfg.startDate) || '';
    const v = {
      id: 1,
      label: yearMonth(startDate) || kstToday().slice(0, 7),
      startDate,
      orderEndDate: (legacyCfg && legacyCfg.endDate) || '',
      settleEndDate: '',
      enabled: !!(legacyCfg && legacyCfg.enabled),
      createdAt: kstToday(),
    };
    await dbStoreSet('jasa_sales_products_1', Array.isArray(legacyProducts) ? legacyProducts : [], { skipLog: true });
    await dbStoreSet('jasa_sales_orders_1', Array.isArray(legacyOrders) ? legacyOrders : [], { skipLog: true });
    if (legacyImgIdx && typeof legacyImgIdx === 'object' && !Array.isArray(legacyImgIdx)) {
      // 기존 jasa_img_<n> 블롭을 그대로 참조 (문자열 키 복사)
      await dbStoreSet('jasa_sales_img_index_1', legacyImgIdx, { skipLog: true });
    }
    await dbStoreSet(VERSIONS_KEY, [v], { skipLog: true });
    await dbStoreSet(CURRENT_KEY, 1, { skipLog: true });
  })();
  return _migratePromise;
}

// ===== 회차(버전) 관리 =====
export async function getJasaVersions() {
  await ensureMigrated();
  const v = await dbStoreGet(VERSIONS_KEY);
  return Array.isArray(v) ? v : [];
}

async function saveJasaVersions(list) {
  return dbStoreSet(VERSIONS_KEY, list, { skipLog: true });
}

// 현재 회차 id (없으면 최신 회차로 폴백, 그래도 없으면 null)
async function resolveCurrentId() {
  const versions = await getJasaVersions();
  if (!versions.length) return null;
  const cur = await dbStoreGet(CURRENT_KEY);
  if (typeof cur === 'number' && versions.some(v => v.id === cur)) return cur;
  const latest = Math.max(...versions.map(v => v.id));
  await dbStoreSet(CURRENT_KEY, latest, { skipLog: true });
  return latest;
}

export async function getCurrentVersionId() {
  return resolveCurrentId();
}

export async function setCurrentVersionId(id) {
  await ensureMigrated();
  await dbStoreSet(CURRENT_KEY, id, { skipLog: true });
  return true;
}

export async function getCurrentVersion() {
  const id = await resolveCurrentId();
  if (id == null) return null;
  const versions = await getJasaVersions();
  return versions.find(v => v.id === id) || null;
}

// 새 회차 시작 → 새 id 생성, 현재 회차로 지정
export async function startNewVersion({ label, startDate, orderEndDate, settleEndDate, enabled, shippingUnit } = {}) {
  const versions = await getJasaVersions();
  const id = versions.length ? Math.max(...versions.map(v => v.id)) + 1 : 1;
  const v = {
    id,
    label: label || yearMonth(startDate) || kstToday().slice(0, 7),
    startDate: startDate || '',
    orderEndDate: orderEndDate || '',
    settleEndDate: settleEndDate || '',
    enabled: enabled !== false,
    shippingUnit: jasaShippingUnit(shippingUnit),
    createdAt: kstToday(),
  };
  await saveJasaVersions([...versions, v]);
  await dbStoreSet(CURRENT_KEY, id, { skipLog: true });
  return v;
}

// ===== 온보딩 설정 (현재 회차 기준) =====
export async function getJasaOnboarding() {
  const v = await getCurrentVersion();
  if (!v) return { id: null, label: '', startDate: '', orderEndDate: '', endDate: '', settleEndDate: '', enabled: false, shippingUnit: JASA_SHIPPING_FEE };
  return {
    id: v.id,
    label: v.label || '',
    startDate: v.startDate || '',
    orderEndDate: v.orderEndDate || '',
    endDate: v.orderEndDate || '', // 레거시 호환 별칭
    settleEndDate: v.settleEndDate || '',
    enabled: !!v.enabled,
    shippingUnit: jasaShippingUnit(v.shippingUnit),
  };
}

// 현재 회차 설정 저장 (없으면 회차 1 생성)
export async function saveJasaOnboarding(cfg) {
  const orderEndDate = cfg.orderEndDate || cfg.endDate || '';
  const versions = await getJasaVersions();
  const curId = await resolveCurrentId();
  if (curId == null) {
    const v = {
      id: 1,
      label: cfg.label || yearMonth(cfg.startDate) || kstToday().slice(0, 7),
      startDate: cfg.startDate || '',
      orderEndDate,
      settleEndDate: cfg.settleEndDate || '',
      enabled: !!cfg.enabled,
      shippingUnit: jasaShippingUnit(cfg.shippingUnit),
      createdAt: kstToday(),
    };
    await saveJasaVersions([v]);
    await dbStoreSet(CURRENT_KEY, 1, { skipLog: true });
    return true;
  }
  const next = versions.map(v => v.id === curId ? {
    ...v,
    label: cfg.label !== undefined ? cfg.label : v.label,
    startDate: cfg.startDate || '',
    orderEndDate,
    settleEndDate: cfg.settleEndDate || '',
    enabled: !!cfg.enabled,
    shippingUnit: cfg.shippingUnit !== undefined ? jasaShippingUnit(cfg.shippingUnit) : jasaShippingUnit(v.shippingUnit),
  } : v);
  return saveJasaVersions(next);
}

// 현재 회차의 박스당 택배비 단가만 변경 → 그 회차 전체 주문 재계산·저장
export async function saveJasaShippingUnit(unit) {
  const curId = await resolveCurrentId();
  if (curId == null) return false;
  const u = jasaShippingUnit(unit);
  const versions = await getJasaVersions();
  await saveJasaVersions(versions.map(v => v.id === curId ? { ...v, shippingUnit: u } : v));
  const orders = await getJasaOrders(curId);
  const recomputed = orders.map(o => recalcOrder(o, undefined, u));
  await saveJasaOrders(recomputed, curId);
  return true;
}

// 오늘이 주문 접수 기간이면 true
export function isJasaActive(cfg, today = kstToday()) {
  return getJasaPhase(cfg, today) === 'ordering';
}

// 판매 단계 (3단계):
//   closed   : 미설정 · 시작 전 · 비활성 · 정산마감 후(보존)
//   ordering : 시작일 ~ 주문마감일 (주문 접수)
//   payment  : 주문마감일 다음날 ~ 정산마감일 (입금/정산)
export function getJasaPhase(cfg, today = kstToday()) {
  if (!cfg || !cfg.enabled || !cfg.startDate) return 'closed';
  const orderEnd = cfg.orderEndDate || cfg.endDate || '';
  if (!orderEnd) return 'closed';
  if (today < cfg.startDate) return 'closed';
  if (today <= orderEnd) return 'ordering';
  const settle = cfg.settleEndDate || '';
  if (settle && today > settle) return 'closed'; // 정산 종료 → 보존(비노출)
  return 'payment';
}

// ===== 회차별 데이터 store 키 해석 (id 미지정 시 현재 회차) =====
async function versionKey(prefix, id) {
  const vid = (id != null) ? id : await resolveCurrentId();
  return vid != null ? `${prefix}_${vid}` : null;
}

// ===== 상품 (업로드 목록) =====
export async function getJasaProducts(id) {
  const key = await versionKey('jasa_sales_products', id);
  if (!key) return [];
  const p = await dbStoreGet(key);
  return Array.isArray(p) ? p : [];
}
export async function saveJasaProducts(list, id) {
  const key = await versionKey('jasa_sales_products', id);
  if (!key) return false;
  return dbStoreSet(key, list, { logDesc: '자사판매 상품 업로드' });
}

// ===== 주문/정산/입금 기록 =====
export async function getJasaOrders(id) {
  const key = await versionKey('jasa_sales_orders', id);
  if (!key) return [];
  const o = await dbStoreGet(key);
  return Array.isArray(o) ? o : [];
}
export async function saveJasaOrders(list, id) {
  const key = await versionKey('jasa_sales_orders', id);
  if (!key) return false;
  return dbStoreSet(key, list, { logDesc: '자사판매 주문' });
}

// ===== 상품 이미지 (회차별 · 상품명 기준 · 상품별 개별 store) =====
// index store: jasa_sales_img_index_<id> = { [상품명]: 'jasa_img_<id>_<n>' }
export async function getJasaImageIndex(id) {
  const key = await versionKey('jasa_sales_img_index', id);
  if (!key) return {};
  const idx = await dbStoreGet(key);
  return (idx && typeof idx === 'object' && !Array.isArray(idx)) ? idx : {};
}

async function saveJasaImageIndex(idx, id) {
  const key = await versionKey('jasa_sales_img_index', id);
  if (!key) return false;
  return dbStoreSet(key, idx, { skipLog: true });
}

// 상품명 하나의 이미지 dataURL 반환 (없으면 '')
export async function getJasaImage(productName, id) {
  if (!productName) return '';
  const idx = await getJasaImageIndex(id);
  const store = idx[productName];
  if (!store) return '';
  const data = await dbStoreGet(store);
  return typeof data === 'string' ? data : '';
}

// 모든 상품 이미지 { [상품명]: dataURL } 반환
export async function getAllJasaImages(id) {
  const idx = await getJasaImageIndex(id);
  const names = Object.keys(idx);
  const out = {};
  await Promise.all(names.map(async (name) => {
    const data = await dbStoreGet(idx[name]);
    if (typeof data === 'string' && data) out[name] = data;
  }));
  return out;
}

// 상품명 기준 이미지 저장 (같은 상품명은 같은 store 재사용)
export async function saveJasaImage(productName, dataUrl, id) {
  if (!productName) return false;
  const vid = (id != null) ? id : await resolveCurrentId();
  if (vid == null) return false;
  const idx = await getJasaImageIndex(vid);
  let store = idx[productName];
  if (!store) {
    let max = 0;
    for (const s of Object.values(idx)) {
      const m = new RegExp(`^jasa_img_(?:${vid}_)?(\\d+)$`).exec(s || '');
      if (m) max = Math.max(max, Number(m[1]));
    }
    store = `jasa_img_${vid}_${max + 1}`;
    idx[productName] = store;
  }
  const ok = await dbStoreSet(store, dataUrl, { skipLog: true });
  if (ok) await saveJasaImageIndex(idx, vid);
  return ok;
}

// 상품명 기준 이미지 삭제
export async function deleteJasaImage(productName, id) {
  if (!productName) return false;
  const idx = await getJasaImageIndex(id);
  const store = idx[productName];
  if (store) {
    await dbStoreSet(store, '', { skipLog: true });
    delete idx[productName];
    await saveJasaImageIndex(idx, id);
  }
  return true;
}

// 회차 이미지 전체 비우기 (용량 확보용)
export async function clearJasaImages(id) {
  const idx = await getJasaImageIndex(id);
  const stores = Object.values(idx);
  if (!stores.length) return true;
  await Promise.all(stores.map(s => dbStoreSet(s, '', { skipLog: true })));
  await saveJasaImageIndex({}, id);
  return true;
}

export const JASA_SHIPPING_FEE = 2200; // 박스 1개당 기본 택배비(회차 미설정 시 폴백 단가)

// 유효한 박스당 단가로 정규화 (0 미만·NaN → 기본 2200)
export function jasaShippingUnit(unit) {
  const n = Number(unit);
  return Number.isFinite(n) && n >= 0 ? n : JASA_SHIPPING_FEE;
}

// 주문의 박스 수 (0=직접픽업, 기본 1박스). 기존 주문은 boxCount 없으면 저장된 택배비÷단가로 역산.
export function jasaBoxCount(o) {
  if (o && o.boxCount != null) return Math.max(0, Number(o.boxCount) || 0);
  const unit = jasaShippingUnit(o && o.boxFee);
  const fee = Number(o && o.shippingFee);
  if (Number.isFinite(fee) && fee > 0 && unit > 0) return Math.max(1, Math.round(fee / unit));
  return 1;
}

// 박스 수 × 단가 → 택배비
export function jasaShipping(boxCount, unit) {
  return Math.max(0, Number(boxCount) || 0) * jasaShippingUnit(unit);
}

// 주문의 소계·택배비·총합계를 items + boxCount + 단가 기준으로 재계산
export function recalcOrder(o, boxCount, unit) {
  const subtotal = (o.items || []).reduce((s, it) => s + Number(it.price || 0) * Number(it.qty || 0), 0);
  const bc = boxCount != null ? Math.max(0, Number(boxCount) || 0) : jasaBoxCount(o);
  const boxFee = unit != null ? jasaShippingUnit(unit) : jasaShippingUnit(o && o.boxFee);
  const shippingFee = bc * boxFee;
  return { ...o, boxCount: bc, boxFee, subtotal, shippingFee, total: subtotal + shippingFee };
}

// 상품 식별 키 (바코드 없음 → 상품명+옵션명)
export const productKey = (p) => `${p.productName || ''}||${p.optionName || ''}`;

// ===== 못보냄(강제취소) 반영 유효값 =====
// 관리자가 정산 탭에서 "못 보내는 상품·갯수"를 지정하면 order.canceled에 저장된다.
//   order.canceled = [{ productName, optionName, qty }]  (원 주문 items는 그대로 보존)
// 이 헬퍼가 유효(effective) 수량·금액을 파생 계산 → 정산·입금·엑셀·송장이 모두 동일 기준 사용.
//   - 택배비: 일부라도 보낼 게 남으면 그대로 유지, 전부 못보내면 0원(직접픽업과 동일)
export function effectiveOrder(o) {
  const cancelMap = {};
  for (const c of (o && o.canceled) || []) {
    const k = `${c.productName || ''}||${c.optionName || ''}`;
    cancelMap[k] = (cancelMap[k] || 0) + Math.max(0, Number(c.qty || 0));
  }
  let anyLeft = false;
  const effItems = ((o && o.items) || []).map((it) => {
    const k = `${it.productName || ''}||${it.optionName || ''}`;
    const orderedQty = Number(it.qty || 0);
    const canceledQty = Math.min(orderedQty, cancelMap[k] || 0);
    const effQty = Math.max(0, orderedQty - canceledQty);
    if (effQty > 0) anyLeft = true;
    return { ...it, orderedQty, canceledQty, effQty };
  });
  const canceledQty = effItems.reduce((s, it) => s + it.canceledQty, 0);
  const effSubtotal = effItems.reduce((s, it) => s + Number(it.price || 0) * it.effQty, 0);
  const origShipping = Number((o && o.shippingFee) || 0);
  const effShipping = anyLeft ? origShipping : 0; // 전부 못보냄 → 택배비 0
  const effTotal = anyLeft ? effSubtotal + effShipping : 0;
  return { effItems, canceledQty, hasCanceled: canceledQty > 0, anyLeft, effSubtotal, effShipping, effTotal };
}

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
