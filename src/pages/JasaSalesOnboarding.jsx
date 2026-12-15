import { useState, useEffect, useRef, Fragment } from 'react';
import { Link } from 'react-router-dom';
import * as XLSX from 'xlsx';
import {
  getJasaOnboarding, saveJasaOnboarding, kstToday, getJasaPhase,
  getJasaProducts, saveJasaProducts,
  getJasaOrders, saveJasaOrders, computeRemaining, productKey,
  jasaBoxCount, jasaShippingUnit, recalcOrder, saveJasaShippingUnit,
  getAllJasaImages, saveJasaImage, deleteJasaImage,
  getJasaVersions, getCurrentVersionId, setCurrentVersionId, startNewVersion,
  effectiveOrder,
} from '../utils/jasaSales';

const won = (n) => Number(n || 0).toLocaleString('ko-KR');

// 브라우저에서 이미지 축소·압축 → 작은 JPEG dataURL (용량 최소화)
function compressImage(blob, maxSize = 240, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width, height } = img;
      if (width >= height) {
        if (width > maxSize) { height = Math.round(height * maxSize / width); width = maxSize; }
      } else {
        if (height > maxSize) { width = Math.round(width * maxSize / height); height = maxSize; }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('이미지를 읽을 수 없습니다.')); };
    img.src = url;
  });
}

// 클립보드/드롭 데이터에서 첫 이미지 파일 추출
function pickImageFile(dt) {
  if (!dt) return null;
  const items = dt.items ? Array.from(dt.items) : [];
  for (const it of items) {
    if (it.kind === 'file' && it.type.startsWith('image/')) return it.getAsFile();
  }
  const files = dt.files ? Array.from(dt.files) : [];
  for (const f of files) {
    if (f.type.startsWith('image/')) return f;
  }
  return null;
}

// 상품 이미지 셀 — 붙여넣기(Ctrl+V)·드래그&드롭·클릭 업로드 지원
function ImageCell({ productName, src, busy, onUpload, onClear }) {
  const inputRef = useRef(null);
  const [over, setOver] = useState(false);
  return (
    <div
      tabIndex={0}
      onPaste={(e) => { const f = pickImageFile(e.clipboardData); if (f) { e.preventDefault(); onUpload(f); } }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = pickImageFile(e.dataTransfer); if (f) onUpload(f); }}
      onClick={() => !busy && inputRef.current?.click()}
      title="클릭하면 파일 선택 · 포커스 후 Ctrl+V 붙여넣기 · 이미지 드래그&드롭"
      style={{
        width: 72, height: 72, margin: '0 auto', borderRadius: 10, cursor: 'pointer',
        border: over ? '2px dashed #1a73e8' : (src ? '1px solid #e5e7eb' : '1.5px dashed #c7ccd1'),
        background: over ? '#eef4fe' : (src ? '#fff' : '#f8f9fa'), position: 'relative', overflow: 'hidden',
        display: 'flex', alignItems: 'center', justifyContent: 'center', outline: 'none',
        transition: 'border-color 0.12s, background 0.12s',
      }}
    >
      <input ref={inputRef} type="file" accept="image/*" style={{ display: 'none' }}
        onChange={(e) => { const f = e.target.files[0]; if (f) onUpload(f); e.target.value = ''; }} />
      {busy ? (
        <span style={{ fontSize: 11, color: '#5f6368' }}>처리중</span>
      ) : src ? (
        <>
          <img src={src} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          <button
            onClick={(e) => { e.stopPropagation(); onClear(); }}
            title="이미지 삭제"
            style={{
              position: 'absolute', top: 1, right: 1, width: 16, height: 16, lineHeight: '14px',
              borderRadius: '50%', border: 'none', background: 'rgba(0,0,0,0.55)', color: '#fff',
              fontSize: 11, cursor: 'pointer', padding: 0,
            }}
          >×</button>
        </>
      ) : (
        <span style={{ fontSize: 18, color: '#9aa0a6' }}>＋</span>
      )}
    </div>
  );
}

// 엑셀 헤더 → 내부 필드 매핑 (키워드 포함 검사)
function mapHeader(h) {
  const s = String(h || '').replace(/\s/g, '');
  if (s.includes('이미지') || s.includes('사진') || s.toLowerCase().includes('image') || s.toLowerCase() === 'img') return 'image';
  if (s.includes('링크')) return 'link';
  if (s.includes('옵션')) return 'optionName';
  if (s.includes('상품') || s.includes('품명')) return 'productName';
  if (s.includes('재고')) return 'stock';
  if (s.includes('원가')) return 'cost';
  if (s.includes('판매') || s.includes('가격') || s === '단가') return 'price';
  return null;
}

export default function JasaSalesOnboarding() {
  const [tab, setTab] = useState('period'); // period | products | settle
  const [cfg, setCfg] = useState({ label: '', startDate: '', orderEndDate: '', settleEndDate: '', enabled: false });
  const [versions, setVersions] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const [products, setProducts] = useState([]);
  const [orders, setOrders] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [images, setImages] = useState({}); // { [상품명]: dataURL }
  const [imgBusy, setImgBusy] = useState(null); // 업로드 중인 상품명
  const [shipUnitInput, setShipUnitInput] = useState(''); // 박스당 택배비 단가 입력
  const [cancelEdit, setCancelEdit] = useState(null); // 못보냄 편집 중인 주문 id
  const [cancelDraft, setCancelDraft] = useState({}); // { itemKey: 못보낼 갯수 }
  const fileRef = useRef(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const vers = await getJasaVersions();
      const curId = await getCurrentVersionId();
      const [c, p, o, imgs] = await Promise.all([getJasaOnboarding(), getJasaProducts(), getJasaOrders(), getAllJasaImages()]);
      if (!alive) return;
      setVersions(vers); setCurrentId(curId);
      setCfg(c); setProducts(p); setOrders(o); setImages(imgs);
      setShipUnitInput(String(jasaShippingUnit(c.shippingUnit))); setLoading(false);
    })();
    return () => { alive = false; };
  }, []);

  // 회차 전환 후 현재 회차 데이터 다시 로드
  const reloadVersionData = async () => {
    const [c, p, o, imgs] = await Promise.all([getJasaOnboarding(), getJasaProducts(), getJasaOrders(), getAllJasaImages()]);
    setCfg(c); setProducts(p); setOrders(o); setImages(imgs);
    setShipUnitInput(String(jasaShippingUnit(c.shippingUnit)));
  };

  const handleSwitchVersion = async (id) => {
    setMessage(null);
    await setCurrentVersionId(id);
    setCurrentId(id);
    await reloadVersionData();
  };

  const handleNewVersion = async () => {
    if (!window.confirm('새 회차를 시작할까요?\n상품·주문·정산이 비어 있는 새 회차가 생성되고 현재 회차로 전환됩니다.\n(이전 회차 기록은 그대로 보존됩니다)')) return;
    const label = window.prompt('새 회차 이름(라벨)을 입력하세요. 예) 2026-12', kstToday().slice(0, 7));
    if (label === null) return;
    const v = await startNewVersion({ label: label || kstToday().slice(0, 7), startDate: '', orderEndDate: '', settleEndDate: '', enabled: false });
    const vers = await getJasaVersions();
    setVersions(vers); setCurrentId(v.id);
    await reloadVersionData();
    notify('success', `${v.id}회차(${v.label})를 시작했습니다.`);
  };

  const today = kstToday();
  const phase = getJasaPhase(cfg, today);
  const currentVersion = versions.find(v => v.id === currentId) || null;
  const withRemain = computeRemaining(products, orders);
  // 상품명 기준으로 묶기 (이미지 셀 rowSpan 병합이 항상 깔끔하게 되도록)
  const tableGroups = (() => {
    const out = []; const idx = new Map();
    for (const p of withRemain) {
      const key = p.productName || '';
      if (!idx.has(key)) { idx.set(key, out.length); out.push({ name: key, rows: [] }); }
      out[idx.get(key)].rows.push(p);
    }
    return out;
  })();

  const notify = (type, text) => { setMessage({ type, text }); };

  const handleSave = async () => {
    setMessage(null);
    if (!cfg.startDate || !cfg.orderEndDate) return notify('error', '시작일과 주문마감일을 모두 입력하세요.');
    if (cfg.startDate > cfg.orderEndDate) return notify('error', '시작일이 주문마감일보다 늦을 수 없습니다.');
    if (cfg.settleEndDate && cfg.settleEndDate < cfg.orderEndDate) return notify('error', '정산마감일은 주문마감일 이후여야 합니다.');
    setSaving(true);
    const ok = await saveJasaOnboarding(cfg);
    if (ok) {
      const vers = await getJasaVersions();
      const cid = await getCurrentVersionId();
      setVersions(vers); setCurrentId(cid);
    }
    setSaving(false);
    notify(ok ? 'success' : 'error', ok ? '저장되었습니다.' : '저장에 실패했습니다.');
  };

  const handleFile = async (file) => {
    if (!file) return;
    setMessage(null);
    setUploading(true);
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false });
      if (rows.length < 2) throw new Error('데이터가 없습니다.');
      // 같은 필드로 매핑되는 칸이 여러 개면(예: 설명문에 '옵션명' 포함) 첫 칸만 사용
      const seen = new Set();
      const header = rows[0].map(mapHeader).map(f => {
        if (!f || seen.has(f)) return null;
        seen.add(f);
        return f;
      });
      const parsed = [];
      for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        if (!row || row.every(c => c === '' || c == null)) continue;
        const rec = { image: '', link: '', productName: '', optionName: '', stock: 0, cost: 0, price: 0 };
        header.forEach((field, c) => {
          if (!field) return;
          const v = row[c];
          if (field === 'stock' || field === 'cost' || field === 'price') {
            const num = Number(String(v ?? '').replace(/[^0-9.-]/g, '')) || 0;
            rec[field] = field === 'price' ? Math.ceil(num) : num; // 판매가는 소수점 올림
          }
          else rec[field] = String(v ?? '').trim();
        });
        if (!rec.productName) continue;
        parsed.push(rec);
      }
      if (parsed.length === 0) throw new Error('유효한 상품 행이 없습니다. 헤더(상품명·옵션명·보유재고·원가·판매가·판매링크)를 확인하세요.');
      const ok = await saveJasaProducts(parsed);
      if (!ok) throw new Error('DB 저장 실패');
      setProducts(parsed);
      notify('success', `${parsed.length}개 상품을 업로드했습니다.`);
    } catch (e) {
      notify('error', e.message || '업로드 중 오류가 발생했습니다.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleUploadImage = async (productName, blob) => {
    if (!productName || !blob) return;
    setImgBusy(productName);
    setMessage(null);
    try {
      const dataUrl = await compressImage(blob);
      const ok = await saveJasaImage(productName, dataUrl);
      if (!ok) throw new Error('이미지 저장 실패');
      setImages(prev => ({ ...prev, [productName]: dataUrl }));
    } catch (e) {
      notify('error', e.message || '이미지 업로드 중 오류가 발생했습니다.');
    } finally {
      setImgBusy(null);
    }
  };

  const handleClearImage = async (productName) => {
    await deleteJasaImage(productName);
    setImages(prev => { const n = { ...prev }; delete n[productName]; return n; });
  };

  const handleClearProducts = async () => {
    if (!window.confirm('업로드된 상품 목록을 모두 삭제할까요? (주문 기록은 유지됩니다)')) return;
    const ok = await saveJasaProducts([]);
    if (ok) { setProducts([]); notify('success', '상품 목록을 비웠습니다.'); }
  };

  // 상품 잔여 엑셀 — 1상품옵션 1행 (판매수량=실제 보낸 수량, 못보냄 별도 열)
  //   보유재고 = 판매수량(실제보냄) + 못보냄 + 잔여
  const handleDownloadProducts = () => {
    const canceledByKey = {};
    for (const o of orders) {
      for (const c of (o.canceled || [])) {
        const k = `${c.productName || ''}||${c.optionName || ''}`;
        canceledByKey[k] = (canceledByKey[k] || 0) + Math.max(0, Number(c.qty || 0));
      }
    }
    const header = ['상품명', '옵션명', '보유재고', '판매수량', '못보냄', '잔여', '원가', '판매가', '판매링크'];
    const aoa = [header];
    for (const p of withRemain) {
      const stock = Number(p.stock || 0);
      const remaining = Number(p.remaining || 0);
      const ordered = stock - remaining; // 주문된 수량
      const canceled = Math.min(ordered, canceledByKey[productKey(p)] || 0);
      const shipped = ordered - canceled; // 실제 보낸 수량
      aoa.push([p.productName || '', p.optionName || '', stock, shipped, canceled, remaining, Number(p.cost || 0), Number(p.price || 0), p.link || '']);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 34 }, { wch: 16 }, { wch: 9 }, { wch: 9 }, { wch: 8 }, { wch: 8 }, { wch: 10 }, { wch: 10 }, { wch: 40 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '상품잔여');
    const verPart = currentVersion ? `_${currentVersion.id}회차${currentVersion.label ? '_' + currentVersion.label : ''}` : '';
    XLSX.writeFile(wb, `자사판매_상품잔여${verPart}_${today}.xlsx`);
  };

  // 연간 기록 엑셀 — 모든 회차 집계(요약 시트) + 전 회차 주문 상세(통합상세 시트)
  const handleDownloadRecords = async () => {
    setMessage(null);
    const vers = await getJasaVersions();
    if (!vers.length) return notify('error', '기록할 회차가 없습니다.');
    const perVersion = await Promise.all(vers.map(async (v) => ({ v, ord: await getJasaOrders(v.id) })));

    // 1) 요약 시트 — 회차별 집계 + 합계 (못보냄 반영 유효 금액 기준)
    const sumAoa = [['회차', '라벨', '시작일', '주문마감', '정산마감', '주문건수', '총매출', '입금완료액', '미입금액']];
    let gTotal = 0, gPaid = 0;
    for (const { v, ord } of perVersion) {
      const total = ord.reduce((s, o) => s + effectiveOrder(o).effTotal, 0);
      const paid = ord.filter(o => o.paid).reduce((s, o) => s + effectiveOrder(o).effTotal, 0);
      gTotal += total; gPaid += paid;
      sumAoa.push([v.id, v.label || '', v.startDate || '', v.orderEndDate || '', v.settleEndDate || '', ord.length, total, paid, total - paid]);
    }
    sumAoa.push(['', '', '', '', '합계', perVersion.reduce((s, x) => s + x.ord.length, 0), gTotal, gPaid, gTotal - gPaid]);

    // 2) 통합상세 시트 — 전 회차 주문(옵션 1줄당 1행, 지원자 정보는 첫 행에만)
    //    못보냄 반영: 못보낸갯수 열 + 상품소계·택배비·총합계는 유효(실제 보낼 것) 기준
    const detAoa = [['회차', '라벨', '자사구매일', '지원자명', '연락처', '주소', '상품명', '옵션명', '구매갯수', '못보낸갯수', '상품소계', '박스수', '택배비', '총합계', '입금여부', '입금일']];
    for (const { v, ord } of perVersion) {
      for (const o of ord) {
        const eff = effectiveOrder(o);
        const items = eff.effItems;
        const bc = jasaBoxCount(o);
        if (items.length === 0) {
          detAoa.push([v.id, v.label || '', o.orderDate || '', o.name || '', o.contact || '', o.address || '', '', '', '', '', eff.effSubtotal, bc, eff.effShipping, eff.effTotal, o.paid ? '완료' : '미완료', o.paidDate || '']);
          continue;
        }
        items.forEach((it, idx) => {
          detAoa.push([
            idx === 0 ? v.id : '', idx === 0 ? (v.label || '') : '',
            idx === 0 ? (o.orderDate || '') : '', idx === 0 ? (o.name || '') : '',
            idx === 0 ? (o.contact || '') : '', idx === 0 ? (o.address || '') : '',
            it.productName || '', it.optionName || '', it.orderedQty, it.canceledQty,
            idx === 0 ? eff.effSubtotal : '', idx === 0 ? bc : '', idx === 0 ? eff.effShipping : '',
            idx === 0 ? eff.effTotal : '', idx === 0 ? (o.paid ? '완료' : '미완료') : '', idx === 0 ? (o.paidDate || '') : '',
          ]);
        });
      }
    }

    const wb = XLSX.utils.book_new();
    const ws1 = XLSX.utils.aoa_to_sheet(sumAoa);
    ws1['!cols'] = [{ wch: 6 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 9 }, { wch: 13 }, { wch: 13 }, { wch: 13 }];
    XLSX.utils.book_append_sheet(wb, ws1, '요약');
    const ws2 = XLSX.utils.aoa_to_sheet(detAoa);
    ws2['!cols'] = [{ wch: 6 }, { wch: 12 }, { wch: 12 }, { wch: 10 }, { wch: 14 }, { wch: 36 }, { wch: 28 }, { wch: 14 }, { wch: 8 }, { wch: 9 }, { wch: 11 }, { wch: 7 }, { wch: 9 }, { wch: 11 }, { wch: 8 }, { wch: 12 }];
    XLSX.utils.book_append_sheet(wb, ws2, '통합상세');
    XLSX.writeFile(wb, `자사판매_연간기록_${today}.xlsx`);
  };

  // 송장신청 양식 — 주문 1건당 1행 (헤더는 택배사 템플릿과 동일)
  const handleDownloadInvoice = () => {
    const header = ['받는분성명', '받는분전화번호', '받는분주소(전체, 분할)', '고객주문번호', '품목명', '배송메세지1', '박스수량'];
    const aoa = [header];
    for (const o of orders) {
      const bc = jasaBoxCount(o);
      if (bc <= 0) continue; // 직접 픽업(0박스)은 송장 제외
      if (!effectiveOrder(o).anyLeft) continue; // 전부 못보냄은 송장 제외
      aoa.push([o.name || '', o.contact || '', o.address || '', '', '에이피데이', '', bc]);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    XLSX.writeFile(wb, `자사판매_송장신청_${today}.xlsx`);
  };

  // 배송요청 양식 — 옵션 1줄당 1행 (지원자 정보는 첫 행에만, 상품명·옵션명 분리)
  //   못보냄 반영: 실제 보낼 수량(effQty>0)만 출력, 전부 못보낸 주문은 제외
  const handleDownloadShipping = () => {
    const header = ['지원자명', '연락처', '주소', '상품명', '옵션명', '갯수'];
    const aoa = [header];
    for (const o of orders) {
      const items = effectiveOrder(o).effItems.filter(it => it.effQty > 0);
      if (items.length === 0) continue; // 전부 못보냄 → 배송요청 제외
      items.forEach((it, idx) => {
        aoa.push([
          idx === 0 ? (o.name || '') : '',
          idx === 0 ? (o.contact || '') : '',
          idx === 0 ? (o.address || '') : '',
          it.productName || '',
          it.optionName || '',
          it.effQty,
        ]);
      });
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{ wch: 10 }, { wch: 14 }, { wch: 40 }, { wch: 34 }, { wch: 14 }, { wch: 6 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
    XLSX.writeFile(wb, `자사판매_배송요청_${today}.xlsx`);
  };

  const handleDeleteOrder = async (o) => {
    if (!window.confirm(`'${o.name}' 님의 구매내역을 삭제할까요?\n삭제하면 해당 수량만큼 재고가 복구됩니다. (되돌릴 수 없음)`)) return;
    const fresh = await getJasaOrders();
    const next = fresh.filter(x => x.id !== o.id);
    const ok = await saveJasaOrders(next);
    if (ok) { setOrders(next); notify('success', '구매내역을 삭제했습니다.'); }
    else notify('error', '삭제에 실패했습니다. 다시 시도하세요.');
  };

  // 입금 상태 토글 (미완료↔완료). 완료→미완료 되돌릴 땐 확인
  const handleTogglePaid = async (o) => {
    const next = !o.paid;
    if (!next && !window.confirm(`'${o.name}' 님 주문을 미입금으로 되돌릴까요?\n입금미완료 집계에 다시 포함됩니다.`)) return;
    const fresh = await getJasaOrders();
    const updated = fresh.map(x => x.id === o.id ? { ...x, paid: next, paidDate: next ? kstToday() : '' } : x);
    const ok = await saveJasaOrders(updated);
    if (ok) { setOrders(updated); notify('success', next ? '입금완료 처리했습니다.' : '미입금으로 되돌렸습니다.'); }
    else notify('error', '처리에 실패했습니다. 다시 시도하세요.');
  };

  // 못보냄(강제취소) 편집 열기 — 현재 canceled 값으로 초기화
  const openCancelEdit = (o) => {
    const d = {};
    (o.items || []).forEach(it => { d[`${it.productName || ''}||${it.optionName || ''}`] = 0; });
    (o.canceled || []).forEach(c => { d[`${c.productName || ''}||${c.optionName || ''}`] = Math.max(0, Number(c.qty || 0)); });
    setCancelDraft(d);
    setCancelEdit(o.id);
  };

  const setCancelQty = (key, qty) => setCancelDraft(d => ({ ...d, [key]: Math.max(0, qty) }));

  // 못보냄 저장 — canceled 배열(갯수>0만) 기록, 원 주문 items는 보존
  const handleSaveCancel = async (o) => {
    const canceled = (o.items || []).map(it => {
      const k = `${it.productName || ''}||${it.optionName || ''}`;
      const qty = Math.min(Number(it.qty || 0), Math.max(0, Number(cancelDraft[k] || 0)));
      return { productName: it.productName, optionName: it.optionName, qty };
    }).filter(c => c.qty > 0);
    const fresh = await getJasaOrders();
    const next = fresh.map(x => x.id === o.id ? { ...x, canceled } : x);
    const ok = await saveJasaOrders(next);
    if (ok) {
      setOrders(next); setCancelEdit(null);
      notify('success', canceled.length ? '못보냄 처리를 저장했습니다.' : '못보냄 처리를 모두 해제했습니다.');
    } else notify('error', '저장에 실패했습니다. 다시 시도하세요.');
  };

  const shipUnit = jasaShippingUnit(cfg.shippingUnit);

  // 박스 수 변경 → 그 주문의 택배비·총합계 재계산·저장
  const handleBoxChange = async (o, nextBox) => {
    const bc = Math.max(0, Number(nextBox) || 0);
    if (bc === jasaBoxCount(o)) return;
    const fresh = await getJasaOrders();
    const next = fresh.map(x => x.id === o.id ? recalcOrder(x, bc, shipUnit) : x);
    const ok = await saveJasaOrders(next);
    if (ok) setOrders(next);
    else notify('error', '박스 수 저장에 실패했습니다. 다시 시도하세요.');
  };

  // 박스당 택배비 단가 변경 → 현재 회차 전체 주문 재계산
  const handleApplyShippingUnit = async () => {
    setMessage(null);
    const u = Number(shipUnitInput);
    if (!Number.isFinite(u) || u < 0) return notify('error', '택배비 단가를 0 이상 숫자로 입력하세요.');
    if (u === shipUnit) return notify('error', '현재 단가와 동일합니다.');
    if (!window.confirm(`박스당 택배비를 ${won(u)}원으로 변경하고,\n현재 회차 모든 주문(${orders.length}건)의 택배비·총합계를 재계산합니다.\n(입금완료 건 포함) 계속할까요?`)) return;
    const ok = await saveJasaShippingUnit(u);
    if (!ok) return notify('error', '변경에 실패했습니다. 다시 시도하세요.');
    const [c, o] = await Promise.all([getJasaOnboarding(), getJasaOrders()]);
    setCfg(c); setOrders(o); setShipUnitInput(String(jasaShippingUnit(c.shippingUnit)));
    notify('success', `박스당 택배비를 ${won(u)}원으로 변경하고 전체 재계산했습니다.`);
  };

  const paidCount = orders.filter(o => o.paid).length;
  const totalAmount = orders.reduce((s, o) => s + effectiveOrder(o).effTotal, 0);

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>불러오는 중...</div>;

  const TabBtn = ({ id, label }) => (
    <button
      onClick={() => { setTab(id); setMessage(null); }}
      style={{
        padding: '8px 18px', border: 'none', borderBottom: tab === id ? '2px solid #1a73e8' : '2px solid transparent',
        background: 'none', fontSize: 14, fontWeight: tab === id ? 700 : 500,
        color: tab === id ? '#1a73e8' : '#5f6368', cursor: 'pointer',
      }}
    >{label}</button>
  );

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'center', gap: 4, borderBottom: '1px solid #e8eaed', marginBottom: 20 }}>
        <TabBtn id="period" label="기간 설정" />
        <TabBtn id="products" label="상품 관리" />
        <TabBtn id="settle" label="정산" />
      </div>

      {message && (
        <div style={{
          maxWidth: 720, margin: '0 auto 16px', padding: '12px 16px', borderRadius: 8, textAlign: 'center', fontSize: 14, fontWeight: 500,
          background: message.type === 'success' ? '#e8f5e9' : '#ffeef0',
          color: message.type === 'success' ? '#2e7d32' : '#d32f2f',
        }}>
          {message.type === 'success' ? '✓' : '✕'} {message.text}
        </div>
      )}

      {tab !== 'period' && currentVersion && (
        <div style={{ textAlign: 'center', marginBottom: 14, fontSize: 13, color: '#5f6368' }}>
          현재 회차 — <b style={{ color: '#1a73e8' }}>{currentVersion.id}회차 · {currentVersion.label || '(라벨 없음)'}</b> 의 {tab === 'products' ? '상품' : '정산'}을 보고 있습니다
        </div>
      )}

      {/* ===== 기간 설정 ===== */}
      {tab === 'period' && (
        <div className="card" style={{ maxWidth: 560, margin: '0 auto' }}>
          <div className="card-header"><h2>자사판매 회차 설정</h2></div>
          <div style={{ padding: 20 }}>
            {/* 회차 선택 + 새 회차 시작 */}
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: '#3c4043' }}>회차</span>
              {versions.length > 0 ? (
                <select value={currentId ?? ''} onChange={(e) => handleSwitchVersion(Number(e.target.value))}
                  style={{ padding: '8px 12px', border: '1px solid #dadce0', borderRadius: 8, fontSize: 14, background: '#fff', minWidth: 180 }}>
                  {[...versions].sort((a, b) => b.id - a.id).map(v => (
                    <option key={v.id} value={v.id}>{v.id}회차 · {v.label || '(라벨 없음)'}</option>
                  ))}
                </select>
              ) : (
                <span style={{ fontSize: 13, color: '#9aa0a6' }}>아직 회차가 없습니다 — 저장하면 1회차가 생성됩니다</span>
              )}
              <button className="btn btn-sm btn-outline" onClick={handleNewVersion}>+ 새 회차 시작</button>
            </div>

            <p style={{ textAlign: 'center', color: '#5f6368', fontSize: 13, marginTop: 0, marginBottom: 18 }}>
              회차별로 상품·주문·정산이 <b>따로 보존</b>됩니다. 주문마감일까지는 구매 접수, 그 이후 정산마감일까지는 입금/정산 단계입니다.
            </p>

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#3c4043', maxWidth: 320, margin: '0 auto 16px' }}>
              <span style={{ textAlign: 'center', fontWeight: 600 }}>회차 이름(라벨)</span>
              <input type="text" value={cfg.label} placeholder="예) 2026-12" onChange={(e) => setCfg({ ...cfg, label: e.target.value })}
                style={{ padding: '8px 10px', border: '1px solid #dadce0', borderRadius: 8, fontSize: 14, textAlign: 'center' }} />
            </label>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginBottom: 20, flexWrap: 'wrap' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#3c4043' }}>
                <span style={{ textAlign: 'center', fontWeight: 600 }}>시작일</span>
                <input type="date" value={cfg.startDate} onChange={(e) => setCfg({ ...cfg, startDate: e.target.value })}
                  style={{ padding: '8px 10px', border: '1px solid #dadce0', borderRadius: 8, fontSize: 14, textAlign: 'center' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#3c4043' }}>
                <span style={{ textAlign: 'center', fontWeight: 600 }}>주문마감일</span>
                <input type="date" value={cfg.orderEndDate} onChange={(e) => setCfg({ ...cfg, orderEndDate: e.target.value })}
                  style={{ padding: '8px 10px', border: '1px solid #dadce0', borderRadius: 8, fontSize: 14, textAlign: 'center' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#3c4043' }}>
                <span style={{ textAlign: 'center', fontWeight: 600 }}>정산마감일<span style={{ color: '#9aa0a6', fontWeight: 400 }}> (선택)</span></span>
                <input type="date" value={cfg.settleEndDate} onChange={(e) => setCfg({ ...cfg, settleEndDate: e.target.value })}
                  style={{ padding: '8px 10px', border: '1px solid #dadce0', borderRadius: 8, fontSize: 14, textAlign: 'center' }} />
              </label>
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center', marginBottom: 20, cursor: 'pointer', fontSize: 14, color: '#3c4043' }}>
              <input type="checkbox" checked={cfg.enabled} onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })} style={{ width: 16, height: 16 }} />
              <span>이 회차 활성화 (체크 시, 단계에 맞춰 버튼 노출)</span>
            </label>
            {cfg.startDate && cfg.orderEndDate && (
              <div style={{
                padding: '10px 14px', borderRadius: 8, marginBottom: 16, textAlign: 'center', fontSize: 13,
                background: phase === 'ordering' ? '#e6f4ea' : (phase === 'payment' ? '#e8f0fe' : '#f1f3f4'),
                color: phase === 'ordering' ? '#1e8e3e' : (phase === 'payment' ? '#1a73e8' : '#5f6368'),
              }}>
                오늘({today}) 기준 — {phase === 'ordering' ? '✓ 주문 접수 중 · 버튼 노출' : (phase === 'payment' ? '💳 입금/정산 단계 · 입금 버튼 노출' : '운영 기간 아님 · 버튼 숨김')}
              </div>
            )}
            <div style={{ textAlign: 'center' }}>
              <button className="btn btn-primary" onClick={handleSave} disabled={saving}>{saving ? '저장 중...' : '저장'}</button>
            </div>
          </div>
        </div>
      )}

      {/* ===== 상품 관리 ===== */}
      {tab === 'products' && (
        <div>
          <div className="upload-area" style={{ padding: '30px 24px', marginBottom: 20, opacity: uploading ? 0.6 : 1, maxWidth: 720, margin: '0 auto 20px' }}
            onClick={() => !uploading && fileRef.current?.click()}>
            <input ref={fileRef} type="file" accept=".xlsx,.xls" style={{ display: 'none' }} onChange={(e) => handleFile(e.target.files[0])} />
            <div className="icon" style={{ textAlign: 'center' }}>{uploading ? '⏳' : '📦'}</div>
            <h3 style={{ textAlign: 'center' }}>{uploading ? '처리 중...' : '상품 엑셀 업로드'}</h3>
            <p style={{ textAlign: 'center' }}>열: 상품명 · 옵션명 · 판매링크 · 보유재고 · 원가 · 판매가 (업로드 시 기존 목록 교체) · 이미지는 아래 목록에서 등록</p>
          </div>

          {products.length > 0 && (
            <div className="card" style={{ maxWidth: 960, margin: '0 auto' }}>
              <div className="card-header">
                <h2>상품 목록 ({products.length})</h2>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button className="btn btn-sm btn-primary" onClick={handleDownloadProducts}>엑셀 다운로드</button>
                  <button className="btn btn-sm btn-outline" onClick={handleClearProducts}>전체 삭제</button>
                </div>
              </div>
              <div style={{ padding: '4px 16px 12px', textAlign: 'center', fontSize: 12.5, color: '#5f6368' }}>
                이미지 칸을 클릭해 파일을 고르거나, 칸을 누른 뒤 <b>Ctrl+V</b>로 붙여넣거나, 이미지를 <b>드래그&드롭</b> 하세요. 같은 상품명은 이미지가 자동으로 동일하게 매칭됩니다.
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table" style={{ width: '100%', textAlign: 'center' }}>
                  <thead><tr>
                    <th>이미지</th><th>상품명</th><th>옵션명</th><th>보유재고</th><th>잔여</th><th>원가</th><th>판매가</th><th>링크</th>
                  </tr></thead>
                  <tbody>
                    {tableGroups.map((grp) => grp.rows.map((p, ri) => (
                      <tr key={`${grp.name}__${ri}`}>
                        {ri === 0 && (
                          <td rowSpan={grp.rows.length} style={{ verticalAlign: 'middle' }}>
                            <ImageCell
                              productName={grp.name}
                              src={images[grp.name] || grp.rows[0].image || ''}
                              busy={imgBusy === grp.name}
                              onUpload={(blob) => handleUploadImage(grp.name, blob)}
                              onClear={() => handleClearImage(grp.name)}
                            />
                          </td>
                        )}
                        <td>{p.productName}</td>
                        <td>{p.optionName}</td>
                        <td>{won(p.stock)}</td>
                        <td style={{ color: p.remaining === 0 ? '#d32f2f' : '#1e8e3e', fontWeight: 600 }}>{p.remaining === 0 ? '마감' : won(p.remaining)}</td>
                        <td>{won(p.cost)}</td>
                        <td>{won(p.price)}</td>
                        <td>{p.link ? <a href={p.link} target="_blank" rel="noreferrer">보기</a> : '-'}</td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===== 정산 ===== */}
      {tab === 'settle' && (
        <div className="card" style={{ maxWidth: 1040, margin: '0 auto' }}>
          <div className="card-header">
            <h2>정산 — 구매내역 ({orders.length}건 · 입금 {paidCount}/{orders.length})</h2>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button className="btn btn-sm btn-primary" onClick={handleDownloadRecords} disabled={versions.length === 0}>연간 기록 엑셀</button>
              <button className="btn btn-sm btn-outline" onClick={handleDownloadInvoice} disabled={orders.length === 0}>송장 다운로드</button>
              <button className="btn btn-sm btn-outline" onClick={handleDownloadShipping} disabled={orders.length === 0}>배송요청 다운로드</button>
              <Link to="/jasa-sales/unpaid" className="btn btn-sm btn-outline">입금미완료 집계</Link>
            </div>
          </div>
          <div style={{ padding: '10px 16px', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 16, flexWrap: 'wrap', fontSize: 13, color: '#5f6368' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              박스당 택배비
              <input type="number" min={0} step={100} value={shipUnitInput}
                onChange={(e) => setShipUnitInput(e.target.value)}
                style={{ width: 92, padding: '4px 8px', border: '1px solid #dadce0', borderRadius: 6, fontSize: 13, fontWeight: 700, textAlign: 'right' }} />
              원
              <button className="btn btn-sm btn-outline" onClick={handleApplyShippingUnit}
                disabled={Number(shipUnitInput) === shipUnit}>적용</button>
            </span>
            <span style={{ color: '#9aa0a6' }}>|</span>
            <span>총 매출 <b style={{ color: '#3c4043' }}>{won(totalAmount)}원</b></span>
          </div>
          <div style={{ padding: '0 16px 8px', textAlign: 'center', fontSize: 12, color: '#9aa0a6' }}>
            박스 수를 바꾸면 택배비 = 단가 × 박스수로 자동 계산됩니다. 직접 픽업은 0박스(택배비 0원).
          </div>
          {orders.length === 0 ? (
            <div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>아직 주문이 없습니다.</div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="data-table" style={{ width: '100%', textAlign: 'center' }}>
                <thead><tr>
                  <th>구매일</th><th>지원자명</th><th>연락처</th><th>주소</th><th>구매상품</th><th>소계</th><th>택배비</th><th>총합계</th><th>입금</th><th>관리</th>
                </tr></thead>
                <tbody>
                  {orders.map((o) => {
                    const eff = effectiveOrder(o);
                    const cancelMap = {};
                    (o.canceled || []).forEach(c => { cancelMap[`${c.productName || ''}||${c.optionName || ''}`] = Math.max(0, Number(c.qty || 0)); });
                    const bc = jasaBoxCount(o);
                    return (
                    <Fragment key={o.id}>
                    <tr>
                      <td>{o.orderDate}</td>
                      <td>{o.name}</td>
                      <td>{o.contact}</td>
                      <td style={{ maxWidth: 220, whiteSpace: 'normal' }}>{o.address}</td>
                      <td style={{ maxWidth: 260, whiteSpace: 'normal' }}>
                        {(o.items || []).map((it, k) => {
                          const cq = cancelMap[`${it.productName || ''}||${it.optionName || ''}`] || 0;
                          return (
                            <div key={k}>
                              {it.productName}{it.optionName ? ` (${it.optionName})` : ''} × {it.qty}
                              {cq > 0 && <span style={{ color: '#d32f2f', fontWeight: 700, marginLeft: 4 }}>✕{cq}개 못보냄</span>}
                            </div>
                          );
                        })}
                      </td>
                      <td>
                        {eff.hasCanceled
                          ? <span><del style={{ color: '#9aa0a6' }}>{won(o.subtotal)}</del> <b style={{ color: '#d32f2f' }}>{won(eff.effSubtotal)}</b></span>
                          : won(o.subtotal)}
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                            <button onClick={() => handleBoxChange(o, bc - 1)} disabled={bc <= 0}
                              style={{ width: 22, height: 22, borderRadius: 5, border: '1px solid #dadce0', background: '#fff', cursor: bc <= 0 ? 'default' : 'pointer', fontWeight: 900, lineHeight: 1, color: '#5f6368' }}>−</button>
                            <span style={{ minWidth: 42, fontWeight: 700, fontSize: 12, color: bc === 0 ? '#1a73e8' : '#3c4043' }}>{bc === 0 ? '직접픽업' : `${bc}박스`}</span>
                            <button onClick={() => handleBoxChange(o, bc + 1)}
                              style={{ width: 22, height: 22, borderRadius: 5, border: '1px solid #dadce0', background: '#fff', cursor: 'pointer', fontWeight: 900, lineHeight: 1, color: '#5f6368' }}>+</button>
                          </div>
                          {eff.anyLeft
                            ? <span style={{ fontSize: 12 }}>{won(o.shippingFee)}원</span>
                            : <span style={{ fontSize: 12 }}><del style={{ color: '#9aa0a6' }}>{won(o.shippingFee)}</del> <b style={{ color: '#d32f2f' }}>0원</b></span>}
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>
                        {eff.hasCanceled
                          ? <div style={{ lineHeight: 1.4 }}><del style={{ color: '#9aa0a6', fontWeight: 400 }}>{won(o.total)}</del><div style={{ color: '#d32f2f', fontWeight: 700 }}>{won(eff.effTotal)}</div></div>
                          : won(o.total)}
                      </td>
                      <td>
                        {o.paid ? (
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                            <span style={{ color: '#1e8e3e', fontWeight: 700, fontSize: 12 }}>✓ 완료{o.paidDate ? ` (${o.paidDate})` : ''}</span>
                            <button className="btn btn-sm btn-outline" style={{ fontSize: 11, padding: '2px 8px', color: '#5f6368' }}
                              onClick={() => handleTogglePaid(o)}>미입금 되돌리기</button>
                          </div>
                        ) : (
                          <button className="btn btn-sm btn-primary" onClick={() => handleTogglePaid(o)}>입금완료 처리</button>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                          <button className="btn btn-sm btn-outline" style={eff.hasCanceled ? { color: '#d32f2f', borderColor: '#f3c0c0', fontWeight: 700 } : undefined}
                            onClick={() => cancelEdit === o.id ? setCancelEdit(null) : openCancelEdit(o)}>
                            {eff.hasCanceled ? `못보냄 ${eff.canceledQty}개` : '못보냄'}
                          </button>
                          <button className="btn btn-sm btn-outline" style={{ color: '#d32f2f', borderColor: '#f3c0c0' }}
                            onClick={() => handleDeleteOrder(o)}>삭제</button>
                        </div>
                      </td>
                    </tr>
                    {cancelEdit === o.id && (
                      <tr>
                        <td colSpan={10} style={{ background: '#fafafa', padding: '14px 16px' }}>
                          <div style={{ maxWidth: 560, margin: '0 auto' }}>
                            <div style={{ fontWeight: 700, marginBottom: 10, color: '#3c4043', textAlign: 'center' }}>
                              못 보내는 상품·갯수 지정 — {o.name}
                            </div>
                            {(o.items || []).map((it, k) => {
                              const key = `${it.productName || ''}||${it.optionName || ''}`;
                              const q = cancelDraft[key] || 0;
                              const max = Number(it.qty || 0);
                              return (
                                <div key={k} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '7px 0', borderBottom: '1px solid #eef0f4' }}>
                                  <span style={{ textAlign: 'left', flex: 1 }}>
                                    {it.productName}{it.optionName ? ` (${it.optionName})` : ''} <span style={{ color: '#9aa0a6' }}>· 주문 {max}개</span>
                                  </span>
                                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                    <button onClick={() => setCancelQty(key, q - 1)} disabled={q <= 0}
                                      style={{ width: 24, height: 24, borderRadius: 5, border: '1px solid #dadce0', background: '#fff', cursor: q <= 0 ? 'default' : 'pointer', fontWeight: 900, lineHeight: 1, color: '#5f6368' }}>−</button>
                                    <span style={{ minWidth: 70, textAlign: 'center', fontWeight: 700, fontSize: 12, color: q > 0 ? '#d32f2f' : '#9aa0a6' }}>{q > 0 ? `${q}개 못보냄` : '0'}</span>
                                    <button onClick={() => setCancelQty(key, Math.min(max, q + 1))} disabled={q >= max}
                                      style={{ width: 24, height: 24, borderRadius: 5, border: '1px solid #dadce0', background: '#fff', cursor: q >= max ? 'default' : 'pointer', fontWeight: 900, lineHeight: 1, color: '#5f6368' }}>+</button>
                                  </div>
                                </div>
                              );
                            })}
                            <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 14 }}>
                              <button className="btn btn-sm btn-outline" onClick={() => setCancelEdit(null)}>닫기</button>
                              <button className="btn btn-sm btn-primary" onClick={() => handleSaveCancel(o)}>저장</button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
