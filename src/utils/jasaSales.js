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
  if (!cfg || !cfg.enabled) return false;
  if (!cfg.startDate || !cfg.endDate) return false;
  return cfg.startDate <= today && today <= cfg.endDate;
}
