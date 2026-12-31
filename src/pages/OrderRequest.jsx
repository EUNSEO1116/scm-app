import { useState, useMemo, useEffect, useCallback } from 'react';
import XLSX_STYLE from 'xlsx-js-style';
import { dbStoreGet, dbStoreSet } from '../utils/dbApi';

const SHEET_ID = '1NXhW_gG0b-gXuVqrhbY9ErWi8uO_7pXIy-NTo4FbE1I';
const TSV_CALC = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/export?format=tsv&gid=1349677364`;
const CSV_BARCODE = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent('쿠팡바코드')}`;
const CSV_ORDER_FORM = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent('발주서 양식')}`;
const CSV_SPECIAL = `https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent('특별 관리 상품')}`;

// 브랜드 → 코드 매핑 기본값 (DB store 'order_brand_code'가 비어있을 때 시드)
const DEFAULT_BRAND_CODES = [
  { brand: '일상포인트', code: 'AE-I' },
  { brand: '하루모음', code: 'AE-HM' },
  { brand: '리빙스타일', code: 'AE-L' },
  { brand: '어리플', code: 'AE-S' },
  { brand: '룸앤업', code: 'AE-R' },
  { brand: '펄빈', code: 'AE-P' },
  { brand: '생활기준', code: 'AE-SH' },
  { brand: '토글리', code: 'AE-T' },
  { brand: '에브리잇템', code: 'AE-E' },
  { brand: '프루드', code: 'AE-E' },
  { brand: '타플벨', code: 'AE-E' },
  { brand: '로즈바운드', code: 'AE-B' },
  { brand: '원데이홈', code: 'AE-O' },
];

// 상태(쿠팡바코드 시트) 키워드 → 코드 오버라이드 기본값 (DB store 'order_status_code')
const DEFAULT_STATUS_CODES = [
  { keyword: '3PL', code: 'AE-G' },
];

// 상태 텍스트에 키워드가 포함되면 해당 코드를 반환 (브랜드보다 우선). 없으면 null
function getStatusCode(status, statusMappings) {
  if (!status) return null;
  const s = status.toLowerCase();
  for (const m of statusMappings) {
    const kw = (m.keyword || '').toLowerCase().trim();
    if (kw && s.includes(kw)) return m.code;
  }
  return null;
}

// 경기광주/안성 센터면 AE-I, AE-HM만 코드 뒤에 2 붙임
function getBrandCode(brand, center, codeMap) {
  const base = codeMap[brand] || 'AE-X';
  if (center && (center.includes('경기광주') || center.includes('안성'))) {
    if (base === 'AE-I' || base === 'AE-HM') return base + '2';
  }
  return base;
}

function getDateCode() {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return yy + mm + dd;
}

function parseCsvRow(line) {
  const result = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else current += ch;
    } else {
      if (ch === '"') inQuotes = true;
      else if (ch === ',') { result.push(current); current = ''; }
      else current += ch;
    }
  }
  result.push(current);
  return result;
}

// CSV 전체를 줄바꿈 포함하여 행 단위로 파싱 (따옴표 보존하여 parseCsvRow가 올바르게 처리)
function parseCsvRows(text) {
  const rows = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { current += '""'; i++; }
      else if (ch === '"') { inQuotes = false; current += '"'; }
      else current += ch;
    } else {
      if (ch === '"') { inQuotes = true; current += '"'; }
      else if (ch === '\n' || (ch === '\r' && text[i + 1] === '\n')) {
        rows.push(parseCsvRow(current));
        current = '';
        if (ch === '\r') i++; // skip \n after \r
      } else {
        current += ch;
      }
    }
  }
  if (current.trim()) rows.push(parseCsvRow(current));
  return rows;
}

function safeNum(v) {
  if (!v || v === '-') return 0;
  const n = Number(String(v).replace(/,/g, ''));
  return isNaN(n) ? 0 : n;
}

export default function OrderRequest() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [brandMappings, setBrandMappings] = useState([]);
  const [statusMappings, setStatusMappings] = useState([]);
  const [showSettings, setShowSettings] = useState(false);
  const [newBrand, setNewBrand] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newKeyword, setNewKeyword] = useState('');
  const [newStatusCode, setNewStatusCode] = useState('');

  const fetchData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [calcRes, barcodeRes, formRes, specialRes] = await Promise.all([fetch(TSV_CALC), fetch(CSV_BARCODE), fetch(CSV_ORDER_FORM), fetch(CSV_SPECIAL)]);

      // 쿠팡바코드: barcode → { brand, center }
      const barcodeMap = {};
      if (barcodeRes.ok) {
        const csv = await barcodeRes.text();
        const barcodeRows = parseCsvRows(csv);
        for (let i = 1; i < barcodeRows.length; i++) {
          const cols = barcodeRows[i];
          const barcode = (cols[5] || '').trim();
          const brand = (cols[8] || '').trim();
          const status = (cols[9] || '').trim(); // 상태(효자/기준미달/FBC 등 자유텍스트)
          const center = (cols[11] || '').trim();
          const orderUnit = (cols[12] || '').trim(); // 발주단위
          const note = (cols[13] || '').trim(); // 비고
          if (barcode) barcodeMap[barcode] = { brand, status, center, orderUnit, note };
        }
      }

      // 발주서 양식: SKU(col2) → 비고(col4) — 줄바꿈 포함 파싱
      const formNoteMap = {};
      if (formRes.ok) {
        const csv2 = await formRes.text();
        const formRows = parseCsvRows(csv2);
        for (let i = 1; i < formRows.length; i++) {
          const cols = formRows[i];
          const sku = (cols[2] || '').trim();
          const note = (cols[4] || '').trim();
          if (sku && note) formNoteMap[sku] = note;
        }
      }

      // 특별관리 상품: SKU → { sewing, fbcItem, oneTime }
      const specialMap = {};
      if (specialRes.ok) {
        const spCsv = await specialRes.text();
        const spRows = parseCsvRows(spCsv);
        for (let i = 1; i < spRows.length; i++) {
          const cols = spRows[i];
          const sku = (cols[0] || '').trim();
          if (sku) {
            specialMap[sku] = {
              sewing: (cols[5] || '').trim(),
              fbcItem: (cols[6] || '').trim(),
              oneTime: (cols[8] || '').trim(),
            };
          }
        }
      }

      // 카톤 규격 아카이브: SKU → 박스입수량(확정값만, 미확정값은 매칭 제외)
      const cartonArchive = await dbStoreGet('carton_spec_archive');
      const cartonQty = {};
      if (cartonArchive && typeof cartonArchive === 'object' && !Array.isArray(cartonArchive)) {
        for (const sku of Object.keys(cartonArchive)) {
          const rec = cartonArchive[sku];
          if (!rec) continue;
          const q = rec.confirmedMax;
          if (q != null && q > 0) cartonQty[sku] = q;
        }
      }

      // 재고 계산기: Q열(col16)에 수량이 있는 행만
      const rows = [];
      if (calcRes.ok) {
        const tsv = await calcRes.text();
        const tsvLines = tsv.split('\n').filter(l => l.trim());
        for (let i = 1; i < tsvLines.length; i++) {
          const c = tsvLines[i].split('\t');
          const qtyRaw = (c[16] || '').trim();
          if (!qtyRaw || safeNum(qtyRaw) <= 0) continue;

          const sku = (c[2] || '').trim();
          const productName = (c[3] || '').trim();
          const optionName = (c[4] || '').trim();
          const qty = safeNum(qtyRaw);
          const bcInfo = barcodeMap[sku] || {};
          const brand = bcInfo.brand || '';
          const center = bcInfo.center || '';
          const totalWeeks = safeNum(c[22]); // W열(col22) = 총재고 예상 판매 주
          const note = formNoteMap[sku] || bcInfo.note || '';

          const sp = specialMap[sku] || {};
          rows.push({
            sku,
            productName: productName + (optionName ? ' ' + optionName : ''),
            qty,
            brand,
            center,
            totalWeeks,
            note,
            status: bcInfo.status || '',
            orderUnit: bcInfo.orderUnit || '',
            perBox: cartonQty[sku] || 0,
            sewing: sp.sewing || '',
            fbcItem: sp.fbcItem || '',
            oneTime: sp.oneTime || '',
          });
        }
      }

      setData(rows);
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  // 브랜드→코드 매핑 로드 (비어있으면 기본값으로 시드)
  useEffect(() => {
    dbStoreGet('order_brand_code').then(d => {
      if (Array.isArray(d) && d.length > 0) {
        setBrandMappings(d);
      } else {
        setBrandMappings(DEFAULT_BRAND_CODES);
        dbStoreSet('order_brand_code', DEFAULT_BRAND_CODES, { logDesc: '발주 브랜드 코드 기본값 시드' }).catch(() => {});
      }
    }).catch(() => setBrandMappings(DEFAULT_BRAND_CODES));
  }, []);

  // 상태→코드 오버라이드 로드 (비어있으면 기본값으로 시드)
  useEffect(() => {
    dbStoreGet('order_status_code').then(d => {
      if (Array.isArray(d) && d.length > 0) {
        setStatusMappings(d);
      } else {
        setStatusMappings(DEFAULT_STATUS_CODES);
        dbStoreSet('order_status_code', DEFAULT_STATUS_CODES, { logDesc: '발주 상태 코드 기본값 시드' }).catch(() => {});
      }
    }).catch(() => setStatusMappings(DEFAULT_STATUS_CODES));
  }, []);

  const saveBrandMappings = async (updated) => {
    setBrandMappings(updated);
    await dbStoreSet('order_brand_code', updated, { logDesc: '발주 브랜드 코드 수정' });
  };

  const saveStatusMappings = async (updated) => {
    setStatusMappings(updated);
    await dbStoreSet('order_status_code', updated, { logDesc: '발주 상태 코드 수정' });
  };

  const handleEditStatusCode = (keyword, value) => {
    saveStatusMappings(statusMappings.map(s => s.keyword === keyword ? { ...s, code: value } : s));
  };

  const handleDeleteStatus = (keyword) => {
    saveStatusMappings(statusMappings.filter(s => s.keyword !== keyword));
  };

  const handleAddStatus = () => {
    const keyword = newKeyword.trim();
    const code = newStatusCode.trim();
    if (!keyword || !code) return;
    if (statusMappings.some(s => s.keyword.toLowerCase() === keyword.toLowerCase())) {
      alert(`상태 키워드 "${keyword}"는 이미 등록되어 있습니다.`);
      return;
    }
    saveStatusMappings([...statusMappings, { keyword, code }]);
    setNewKeyword('');
    setNewStatusCode('');
  };

  const handleEditCode = (brand, value) => {
    saveBrandMappings(brandMappings.map(b => b.brand === brand ? { ...b, code: value } : b));
  };

  const handleDeleteMapping = (brand) => {
    saveBrandMappings(brandMappings.filter(b => b.brand !== brand));
  };

  const handleAddMapping = () => {
    const brand = newBrand.trim();
    const code = newCode.trim();
    if (!brand || !code) return;
    if (brandMappings.some(b => b.brand === brand)) {
      alert(`브랜드 "${brand}"는 이미 등록되어 있습니다.`);
      return;
    }
    saveBrandMappings([...brandMappings, { brand, code }]);
    setNewBrand('');
    setNewCode('');
  };

  // 브랜드명 → 코드 조회 맵
  const codeMap = useMemo(() => {
    const m = {};
    for (const b of brandMappings) m[b.brand] = b.code;
    return m;
  }, [brandMappings]);

  // 발주번호 계산 (매핑 변경 시 시트 재요청 없이 즉시 반영)
  // 우선순위: 상태 키워드 오버라이드(브랜드 무시) → 브랜드 매핑(+센터 2 규칙)
  const computedData = useMemo(() => {
    if (!data) return null;
    const dateCode = getDateCode();
    return data.map(r => {
      const brandCode = getStatusCode(r.status, statusMappings) || getBrandCode(r.brand, r.center, codeMap);
      return { ...r, brandCode, orderNo: brandCode + '-' + dateCode };
    });
  }, [data, codeMap, statusMappings]);

  // 발주번호별 그룹
  const grouped = useMemo(() => {
    if (!computedData) return [];
    const map = {};
    for (const row of computedData) {
      if (!map[row.orderNo]) map[row.orderNo] = [];
      map[row.orderNo].push(row);
    }
    return Object.entries(map).sort((a, b) => a[0].localeCompare(b[0]));
  }, [computedData]);

  const [copiedGroup, setCopiedGroup] = useState(null);
  const [copiedAll, setCopiedAll] = useState(false);
  const [imgCounts, setImgCounts] = useState({});
  const [photoModal, setPhotoModal] = useState(null); // { items: [...] }
  const [photoIdx, setPhotoIdx] = useState(0);
  const [photoLoading, setPhotoLoading] = useState(false);

  // 이슈관리 이미지 카운트 로드
  useEffect(() => {
    dbStoreGet('issue_img_counts').then(counts => {
      if (counts && typeof counts === 'object') setImgCounts(counts);
    }).catch(() => {});
  }, []);

  const totalItems = data ? data.length : 0;
  const totalQty = data ? data.reduce((s, r) => s + r.qty, 0) : 0;

  // 탭 구분 복사 (엑셀 붙여넣기용) — 비고 안의 줄바꿈은 제거
  // G열=박스수(수량÷입수량, 입수량 없으면 빈칸), H열=상태에 FBC 포함 시 'FBC', I열=발주단위
  const buildTsv = (rows) => {
    return rows.map(r => {
      const box = (r.perBox && r.perBox > 0) ? String(Math.round((r.qty / r.perBox) * 100) / 100) : '';
      const fbc = /fbc/i.test(r.status || '') ? 'FBC' : '';
      return [r.orderNo, r.productName, r.sku, r.qty, (r.note || '').replace(/[\r\n]+/g, ' '), '', box, fbc, r.orderUnit || ''].join('\t');
    }).join('\n');
  };

  // 복사 후 사진 있는 상품 확인 + 상품개선 재수배 매칭 → 모달 표시
  const showPhotosAfterCopy = async (rows) => {
    setPhotoLoading(true);
    setPhotoModal({ items: [] });

    // 1) 이슈관리 사진 — 바코드별 개별 저장소에서 조회
    const withImg = rows.filter(r => imgCounts[r.sku] > 0);
    const fetched = await Promise.all(withImg.map(async (r) => {
      let images = [];
      try { const imgs = await dbStoreGet(`issue_img_${r.sku.toLowerCase()}`); if (Array.isArray(imgs)) images = imgs; } catch {}
      return { source: 'issue', orderNo: r.orderNo, productName: r.productName, sku: r.sku, images };
    }));
    const photoItems = fetched.filter(it => it.images.length > 0);

    // 2) 상품개선 재수배(시작전/처리중) 중 발주신청 상품명과 키워드 매칭
    let impItems = [];
    try {
      let dbImpItems = await dbStoreGet('improvement_items');
      if (!Array.isArray(dbImpItems) || dbImpItems.length === 0) {
        try { dbImpItems = JSON.parse(localStorage.getItem('improvement_items') || 'null'); } catch {}
      }
      // 레거시 블롭/로컬 폴백 맵 (항목별 저장소 우선, 없으면 폴백)
      let dbImpImages = await dbStoreGet('improvement_images');
      if (!dbImpImages || typeof dbImpImages !== 'object') {
        try { dbImpImages = JSON.parse(localStorage.getItem('improvement_images') || 'null'); } catch {}
      }
      const impImgFallback = (dbImpImages && typeof dbImpImages === 'object') ? dbImpImages : {};
      if (Array.isArray(dbImpItems)) {
        const normalize = s => (s || '').replace(/\s+/g, ' ').trim();
        const orderProductNames = rows.map(r => normalize(r.productName));
        const matchedImps = dbImpItems
          .filter(imp => (imp.type === '재수배' || imp.type === '상품문제') && (imp.status === '시작전' || imp.status === '처리중'))
          .filter(imp => {
            const impName = normalize(imp.productName);
            if (!impName) return false;
            const keywords = impName.split(/\s+/).filter(k => k.length > 0);
            if (keywords.length === 0) return false;
            return orderProductNames.some(orderName => {
              const matched = keywords.filter(k => orderName.includes(k)).length;
              return matched >= Math.ceil(keywords.length * 0.7);
            });
          });
        impItems = await Promise.all(matchedImps.map(async (imp) => {
          let images = [];
          try { const imgs = await dbStoreGet(`imp_img_${imp.id}`); if (Array.isArray(imgs)) images = imgs; } catch {}
          if (images.length === 0 && Array.isArray(impImgFallback[imp.id])) images = impImgFallback[imp.id];
          return {
            source: 'improvement',
            impType: imp.type,
            productName: imp.productName,
            barcode: imp.barcode || '',
            images,
          };
        }));
      }
    } catch {}

    const allItems = [...photoItems, ...impItems];
    if (allItems.length === 0) { setPhotoModal(null); setPhotoLoading(false); return; }
    setPhotoModal({ items: allItems });
    setPhotoIdx(0);
    setPhotoLoading(false);
  };

  const copyGroup = (orderNo, rows) => {
    navigator.clipboard.writeText(buildTsv(rows)).then(() => {
      setCopiedGroup(orderNo);
      setTimeout(() => setCopiedGroup(null), 2000);
      showPhotosAfterCopy(rows);
    });
  };

  const copyAll = () => {
    const allRows = grouped.flatMap(([, rows]) => rows);
    navigator.clipboard.writeText(buildTsv(allRows)).then(() => {
      setCopiedAll(true);
      setTimeout(() => setCopiedAll(false), 2000);
      showPhotosAfterCopy(allRows);
    });
  };

  const handleExport = () => {
    if (!data || data.length === 0) return;
    const wb = XLSX_STYLE.utils.book_new();

    const baseFont = { name: 'Arial', sz: 10 };
    const baseAlign = { horizontal: 'center', vertical: 'center' };

    // 양식대로: 발주번호*, 한글옵션명*, SKU*, 수량*, 비고, 실패 원인, 입고센터
    const wsData = [
      ['발주번호*', '한글옵션명*', 'SKU*', '수량*', '비고', '실패 원인', '입고센터'],
    ];

    // 발주번호별 정렬 후 전부 1시트에
    for (const [orderNo, rows] of grouped) {
      for (const r of rows) {
        wsData.push([r.orderNo, r.productName, r.sku, r.qty, r.note, '', r.center]);
      }
    }

    const ws = XLSX_STYLE.utils.aoa_to_sheet(wsData);

    // 전체 셀 스타일
    const range = XLSX_STYLE.utils.decode_range(ws['!ref']);
    for (let ri = range.s.r; ri <= range.e.r; ri++) {
      for (let ci = range.s.c; ci <= range.e.c; ci++) {
        const ref = XLSX_STYLE.utils.encode_cell({ r: ri, c: ci });
        if (!ws[ref]) ws[ref] = { v: '', t: 's' };
        if (ws[ref].t === 'n') {
          ws[ref].v = String(ws[ref].v);
          ws[ref].t = 's';
        }
        ws[ref].s = { font: { ...baseFont }, alignment: { ...baseAlign } };
      }
    }

    // Row 0 (헤더)
    for (let ci = 0; ci <= 6; ci++) {
      const ref = XLSX_STYLE.utils.encode_cell({ r: 0, c: ci });
      if (ws[ref]) {
        ws[ref].s = {
          font: { name: 'Arial', bold: true, sz: 10 },
          alignment: { ...baseAlign },
        };
      }
    }

    ws['!cols'] = [
      { wch: 22 },  // 발주번호*
      { wch: 55 },  // 한글옵션명*
      { wch: 18 },  // SKU*
      { wch: 8 },   // 수량*
      { wch: 30 },  // 비고
      { wch: 15 },  // 실패 원인
      { wch: 20 },  // 입고센터
    ];

    XLSX_STYLE.utils.book_append_sheet(wb, ws, '주문서엑셀양식');

    const dateCode = getDateCode();
    XLSX_STYLE.writeFile(wb, `CN발주서_${dateCode}.xlsx`);
  };

  if (loading) {
    return (
      <div className="loading" style={{ padding: 40, flexDirection: 'column', gap: 8 }}>
        <div className="spinner" />
        <p>발주 데이터 로딩 중...</p>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{ padding: 40, textAlign: 'center' }}>
        <p style={{ color: 'var(--danger)', marginBottom: 12 }}>{error}</p>
        <button className="btn btn-primary" onClick={fetchData}>다시 시도</button>
      </div>
    );
  }

  if (!data || data.length === 0) {
    return (
      <div className="placeholder-page">
        <div className="icon">📋</div>
        <h2>발주 신청 대상 없음</h2>
        <p>재고 계산기 Q열(CN 발주)에 수량이 입력된 상품이 없습니다</p>
        <button className="btn btn-outline" style={{ marginTop: 16 }} onClick={fetchData}>🔄 새로고침</button>
      </div>
    );
  }

  return (
    <div>
      {/* 요약 + 다운로드 */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-body">
          <div className="filter-bar">
            <div>
              <strong>발주 신청 목록</strong>
              <span style={{ marginLeft: 12, fontSize: 13, color: '#666' }}>
                {grouped.length}건 발주서 · {totalItems}개 품목 · 총 {totalQty.toLocaleString()}개
              </span>
            </div>
            <div style={{ flex: 1 }} />
            <button className="btn btn-outline btn-sm" onClick={() => setShowSettings(s => !s)}>⚙️ 브랜드 코드</button>
            <button className="btn btn-primary btn-sm" onClick={copyAll}>
              {copiedAll ? '✅ 전체 복사됨' : '📋 전체 복사'}
            </button>
            <button className="btn btn-outline btn-sm" onClick={handleExport}>📥 엑셀 다운로드</button>
            <button className="btn btn-outline btn-sm" onClick={fetchData}>🔄 새로고침</button>
          </div>
        </div>
      </div>

      {/* 브랜드 → 코드 매핑 설정 패널 */}
      {showSettings && (
        <div className="card" style={{ marginBottom: 16, padding: 20 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>브랜드 → 코드 매핑</h3>
            <span style={{ fontSize: 12, color: '#666' }}>
              발주번호 앞부분(<b>코드</b>-날짜)을 결정합니다 · 목록에 없는 브랜드는 AE-X
            </span>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
            {brandMappings.map(b => (
              <div key={b.brand} style={{
                display: 'flex', alignItems: 'center', gap: 6,
                background: '#f0f4f8', borderRadius: 6, padding: '4px 10px', fontSize: 13,
              }}>
                <span style={{ fontWeight: 500, color: '#333' }}>{b.brand}</span>
                <span style={{ color: '#666' }}>&rarr;</span>
                <input
                  value={b.code}
                  onChange={(e) => handleEditCode(b.brand, e.target.value)}
                  style={{
                    border: '1px solid transparent', background: '#fff', fontSize: 13,
                    width: Math.max(64, b.code.length * 10 + 20), fontWeight: 600,
                    color: '#1976d2', outline: 'none', padding: '2px 6px',
                    borderRadius: 4, textAlign: 'center',
                  }}
                  onFocus={(e) => e.target.style.borderColor = '#1976d2'}
                  onBlur={(e) => e.target.style.borderColor = 'transparent'}
                />
                <button
                  onClick={() => handleDeleteMapping(b.brand)}
                  style={{ background: 'none', border: 'none', color: '#999', cursor: 'pointer', fontSize: 14, padding: '0 2px' }}
                  title="삭제"
                >&times;</button>
              </div>
            ))}
          </div>

          {/* 새 브랜드 추가 */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              value={newBrand}
              onChange={(e) => setNewBrand(e.target.value)}
              placeholder="브랜드명 (예: 새브랜드)"
              style={{ width: 160, padding: '6px 10px', border: '1px solid var(--border, #ddd)', borderRadius: 6, fontSize: 13 }}
              onKeyDown={(e) => e.key === 'Enter' && handleAddMapping()}
            />
            <span style={{ color: '#666' }}>&rarr;</span>
            <input
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              placeholder="코드 (예: AE-F)"
              style={{ width: 120, padding: '6px 10px', border: '1px solid var(--border, #ddd)', borderRadius: 6, fontSize: 13, textAlign: 'center' }}
              onKeyDown={(e) => e.key === 'Enter' && handleAddMapping()}
            />
            <button className="btn btn-primary btn-sm" onClick={handleAddMapping}>추가</button>
          </div>

          {/* 상태 → 코드 오버라이드 */}
          <div style={{ borderTop: '1px solid #eee', marginTop: 20, paddingTop: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 15 }}>상태 → 코드 (우선 적용)</h3>
              <span style={{ fontSize: 12, color: '#666' }}>
                상태 열에 키워드가 포함되면 <b>브랜드와 무관하게</b> 이 코드로 발주번호가 나갑니다
              </span>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
              {statusMappings.map(s => (
                <div key={s.keyword} style={{
                  display: 'flex', alignItems: 'center', gap: 6,
                  background: '#fff4e5', borderRadius: 6, padding: '4px 10px', fontSize: 13,
                }}>
                  <span style={{ fontWeight: 500, color: '#333' }}>{s.keyword}</span>
                  <span style={{ color: '#666' }}>&rarr;</span>
                  <input
                    value={s.code}
                    onChange={(e) => handleEditStatusCode(s.keyword, e.target.value)}
                    style={{
                      border: '1px solid transparent', background: '#fff', fontSize: 13,
                      width: Math.max(64, s.code.length * 10 + 20), fontWeight: 600,
                      color: '#e65100', outline: 'none', padding: '2px 6px',
                      borderRadius: 4, textAlign: 'center',
                    }}
                    onFocus={(e) => e.target.style.borderColor = '#e65100'}
                    onBlur={(e) => e.target.style.borderColor = 'transparent'}
                  />
                  <button
                    onClick={() => handleDeleteStatus(s.keyword)}
                    style={{ background: 'none', border: 'none', color: '#999', cursor: 'pointer', fontSize: 14, padding: '0 2px' }}
                    title="삭제"
                  >&times;</button>
                </div>
              ))}
            </div>

            {/* 새 상태 키워드 추가 */}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                value={newKeyword}
                onChange={(e) => setNewKeyword(e.target.value)}
                placeholder="상태 키워드 (예: 3PL)"
                style={{ width: 160, padding: '6px 10px', border: '1px solid var(--border, #ddd)', borderRadius: 6, fontSize: 13 }}
                onKeyDown={(e) => e.key === 'Enter' && handleAddStatus()}
              />
              <span style={{ color: '#666' }}>&rarr;</span>
              <input
                value={newStatusCode}
                onChange={(e) => setNewStatusCode(e.target.value)}
                placeholder="코드 (예: AE-G)"
                style={{ width: 120, padding: '6px 10px', border: '1px solid var(--border, #ddd)', borderRadius: 6, fontSize: 13, textAlign: 'center' }}
                onKeyDown={(e) => e.key === 'Enter' && handleAddStatus()}
              />
              <button className="btn btn-primary btn-sm" onClick={handleAddStatus}>추가</button>
            </div>
          </div>
        </div>
      )}

      {/* 발주번호별 카드 — 엑셀 양식 구조 */}
      {grouped.map(([orderNo, rows]) => (
        <div className="card" key={orderNo} style={{ marginBottom: 16 }}>
          <div className="card-header">
            <h2 style={{ fontSize: 15, fontWeight: 600 }}>{orderNo}</h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12, color: '#666' }}>
                {rows[0].brand} · {rows[0].center || '-'} · {rows.length}품목 · {rows.reduce((s, r) => s + r.qty, 0).toLocaleString()}개
              </span>
              <button
                className="btn btn-outline btn-sm"
                style={{ fontSize: 11, padding: '2px 8px' }}
                onClick={() => copyGroup(orderNo, rows)}
              >
                {copiedGroup === orderNo ? '✅ 복사됨' : '📋 복사'}
              </button>
            </div>
          </div>
          <div className="card-body" style={{ padding: 0 }}>
            <div className="table-wrapper">
              <table className="data-table">
                <thead>
                  <tr>
                    <th style={{ minWidth: 160 }}>발주번호*</th>
                    <th style={{ minWidth: 280 }}>한글옵션명*</th>
                    <th style={{ minWidth: 140 }}>SKU*</th>
                    <th className="num" style={{ minWidth: 60 }}>수량*</th>
                    <th style={{ minWidth: 200 }}>비고</th>
                    <th style={{ minWidth: 80 }}>실패 원인</th>
                    <th style={{ minWidth: 120 }}>입고센터</th>
                    <th style={{ minWidth: 50 }}>봉제</th>
                    <th style={{ minWidth: 50 }}>FBC</th>
                    <th style={{ minWidth: 100 }}>기타(1회성)</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={i}>
                      <td style={{ fontSize: 12 }}>{r.orderNo}</td>
                      <td style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.productName}</td>
                      <td style={{ fontSize: 11, color: '#666' }}>{r.sku}</td>
                      <td className="num">{r.qty.toLocaleString()}</td>
                      <td style={{ fontSize: 11, maxWidth: 200, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{r.note || ''}</td>
                      <td></td>
                      <td style={{ fontSize: 12 }}>{r.center || '-'}</td>
                      <td style={{ fontSize: 11, color: r.sewing ? '#c62828' : '#ccc' }}>{r.sewing || '-'}</td>
                      <td style={{ fontSize: 11, color: r.fbcItem ? '#1565c0' : '#ccc' }}>{r.fbcItem || '-'}</td>
                      <td style={{ fontSize: 11, color: r.oneTime ? '#e65100' : '#ccc' }}>{r.oneTime || '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ))}

      {/* 이슈관리 사진 모달 — 화살표로 상품별 이동 */}
      {photoModal && (() => {
        const items = photoModal.items;
        const cur = items[photoIdx] || null;
        const total = items.length;
        const arrowBtn = {
          background: 'none', border: 'none', fontSize: 28, cursor: 'pointer',
          color: '#1976d2', padding: '4px 8px', lineHeight: 1, userSelect: 'none',
        };
        const arrowDisabled = { ...arrowBtn, color: '#ccc', cursor: 'default' };
        return (
          <div style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            background: 'rgba(0,0,0,0.5)', zIndex: 9999,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }} onClick={() => setPhotoModal(null)}>
            <div style={{
              background: '#fff', borderRadius: 12, padding: 24,
              maxWidth: 600, width: '90%', boxShadow: '0 8px 32px rgba(0,0,0,0.2)',
            }} onClick={e => e.stopPropagation()}>
              {/* 헤더 */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <h3 style={{ margin: 0, fontSize: 16 }}>{cur && cur.source === 'improvement' ? '🔄 상품개선 알림' : '📷 이슈관리 등록 사진'}</h3>
                <button onClick={() => setPhotoModal(null)} style={{
                  background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#666',
                }}>✕</button>
              </div>

              {photoLoading ? (
                <div style={{ textAlign: 'center', padding: 32 }}>
                  <div className="spinner" />
                  <p style={{ marginTop: 8, color: '#666' }}>불러오는 중...</p>
                </div>
              ) : total === 0 ? (
                <p style={{ textAlign: 'center', color: '#999', padding: 20 }}>표시할 항목이 없습니다.</p>
              ) : (
                <>
                  {/* 소스 구분 배지 */}
                  <div style={{ marginBottom: 12 }}>
                    <span style={{
                      display: 'inline-block',
                      background: cur.source === 'improvement' ? '#6a1b9a' : '#1976d2',
                      color: '#fff', padding: '2px 10px', borderRadius: 4, fontSize: 12, fontWeight: 600,
                    }}>{cur.source === 'improvement' ? `상품개선 · ${cur.impType || '재수배'}` : '이슈관리 사진'}</span>
                  </div>

                  <div style={{ padding: 16, background: '#f8f9fa', borderRadius: 8, border: '1px solid #e9ecef' }}>
                    {cur.source === 'improvement' ? (
                      <>
                        {/* 상품개선 재수배 항목 */}
                        <div style={{ marginBottom: 10 }}>
                          <span style={{ fontSize: 14, fontWeight: 600, color: '#333' }}>{cur.productName}</span>
                          {cur.barcode && <span style={{ fontSize: 11, color: '#999', marginLeft: 8 }}>{cur.barcode}</span>}
                        </div>
                        {cur.images.length > 0 ? (
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                            {cur.images.map((img, imgIdx) => (
                              <img key={imgIdx} src={img} alt={`imp-${imgIdx}`} style={{
                                width: 160, height: 160, objectFit: 'cover',
                                borderRadius: 6, border: '1px solid #ddd', cursor: 'pointer',
                              }} onClick={() => { const m = img.match(/^data:(image\/\w+);base64,(.+)$/); if (m) { const b = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0)); window.open(URL.createObjectURL(new Blob([b], { type: m[1] })), '_blank'); } else { window.open(img, '_blank'); } }} />
                            ))}
                          </div>
                        ) : (
                          <p style={{ textAlign: 'center', color: '#999', fontSize: 13 }}>첨부 사진 없음</p>
                        )}
                      </>
                    ) : (
                      <>
                        {/* 이슈관리 사진 (기존) */}
                        <div style={{ marginBottom: 10 }}>
                          <span style={{
                            display: 'inline-block', background: '#1976d2', color: '#fff',
                            padding: '2px 8px', borderRadius: 4, fontSize: 12, fontWeight: 600, marginRight: 8,
                          }}>{cur.orderNo}</span>
                          <span style={{ fontSize: 13, color: '#333' }}>{cur.productName}</span>
                          <span style={{ fontSize: 11, color: '#999', marginLeft: 8 }}>{cur.sku}</span>
                        </div>
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                          {cur.images.map((img, imgIdx) => (
                            <img key={imgIdx} src={img} alt={`${cur.sku}-${imgIdx}`} style={{
                              width: 160, height: 160, objectFit: 'cover',
                              borderRadius: 6, border: '1px solid #ddd', cursor: 'pointer',
                            }} onClick={() => { const m = img.match(/^data:(image\/\w+);base64,(.+)$/); if (m) { const b = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0)); window.open(URL.createObjectURL(new Blob([b], { type: m[1] })), '_blank'); } else { window.open(img, '_blank'); } }} />
                          ))}
                        </div>
                      </>
                    )}
                  </div>

                  {/* 화살표 네비게이션 */}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, marginTop: 16 }}>
                    <button
                      style={photoIdx > 0 ? arrowBtn : arrowDisabled}
                      disabled={photoIdx <= 0}
                      onClick={() => setPhotoIdx(i => i - 1)}
                    >◀</button>
                    <span style={{ fontSize: 13, color: '#666' }}>{photoIdx + 1} / {total}</span>
                    <button
                      style={photoIdx < total - 1 ? arrowBtn : arrowDisabled}
                      disabled={photoIdx >= total - 1}
                      onClick={() => setPhotoIdx(i => i + 1)}
                    >▶</button>
                  </div>
                </>
              )}
            </div>
          </div>
        );
      })()}
    </div>
  );
}
