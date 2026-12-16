import { useState, useEffect, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getJasaOnboarding, getJasaPhase, kstToday,
  getJasaProducts, getJasaOrders, saveJasaOrders,
  computeRemaining, productKey, getAllJasaImages,
  jasaBoxCount, jasaShipping, jasaShippingUnit, recalcOrder,
  effectiveOrder,
} from '../utils/jasaSales';

const won = (n) => Number(n || 0).toLocaleString('ko-KR');

// 주문의 택배비 안내 문구 (박스수·단가 반영, 직접픽업은 택배비 없음)
const boxNote = (o) => {
  const bc = jasaBoxCount(o);
  if (bc === 0) return '직접 픽업 · 택배비 없음';
  const unit = jasaShippingUnit(o.boxFee);
  return `택배비 ${won(o.shippingFee)}원 포함 · ${won(unit)}원 × ${bc}박스`;
};
const normContact = (s) => String(s || '').replace(/[^0-9]/g, '');

function RemainBadge({ n }) {
  if (n === 0) return <span className="jasa-remain no">마감</span>;
  if (n <= 5) return <span className="jasa-remain low">{n}개 남음</span>;
  return <span className="jasa-remain ok">{n}개</span>;
}

// 상품명 기준으로 묶어 옵션 나열 (이미지/링크는 그룹 대표값)
function groupByProduct(list) {
  const m = new Map();
  for (const p of list) {
    const key = p.productName || '';
    if (!m.has(key)) m.set(key, { name: key, link: '', image: '', opts: [] });
    const g = m.get(key);
    if (!g.link && p.link) g.link = p.link;
    if (!g.image && p.image) g.image = p.image;
    g.opts.push(p);
  }
  const arr = [...m.values()];
  arr.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  return arr;
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <path d="M15 3h6v6M10 14L21 3" />
    </svg>
  );
}

export default function JasaSales() {
  const navigate = useNavigate();
  const [phase, setPhase] = useState('loading');
  const [products, setProducts] = useState([]);
  const [orders, setOrders] = useState([]);
  const [shipUnit, setShipUnit] = useState(2200);

  useEffect(() => {
    let alive = true;
    Promise.all([getJasaOnboarding(), getJasaProducts(), getJasaOrders(), getAllJasaImages()]).then(([cfg, p, o, imgs]) => {
      if (!alive) return;
      const ph = getJasaPhase(cfg);
      // 업로드한 이미지를 상품명 기준으로 병합 (엑셀 URL보다 업로드 이미지 우선)
      const merged = (p || []).map(x => ({ ...x, image: imgs[x.productName] || x.image || '' }));
      setProducts(merged); setOrders(o); setPhase(ph); setShipUnit(jasaShippingUnit(cfg.shippingUnit));
      if (ph === 'closed') navigate('/', { replace: true });
    });
    return () => { alive = false; };
  }, [navigate]);

  if (phase === 'loading' || phase === 'closed') {
    return <div style={{ padding: 60, textAlign: 'center', color: '#8b8ba7' }}>불러오는 중...</div>;
  }
  if (phase === 'payment') return <PaymentRequest orders={orders} setOrders={setOrders} />;
  return <OrderFlow products={products} orders={orders} setOrders={setOrders} shipUnit={shipUnit} />;
}

function Steps({ step }) {
  const items = [[1, '상품 선택'], [2, '정보 입력'], [3, '완료']];
  return (
    <div className="jasa-steps">
      {items.map(([n, label], i) => (
        <Fragment key={n}>
          <div className={`jasa-step${step >= n ? ' on' : ''}`}>
            <span className="dot">{step > n ? '✓' : n}</span><span>{label}</span>
          </div>
          {i < items.length - 1 && <span className="bar" />}
        </Fragment>
      ))}
    </div>
  );
}

// ===== 주문 플로우 (판매기간 중) =====
const PAGE_SIZE = 12;

function OrderFlow({ products, orders, setOrders, shipUnit = 2200 }) {
  const [view, setView] = useState('order'); // 'order' | 'myorders'
  const [step, setStep] = useState(1);
  const [qty, setQty] = useState({});
  const [form, setForm] = useState({ name: '', contact: '', address: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [addMode, setAddMode] = useState(false); // 방금 주문에 추가 모드
  const [lastOrder, setLastOrder] = useState(null); // 방금 접수/추가된 주문

  const withRemain = computeRemaining(products, orders);
  // 상품명 기준으로 묶어 한 카드에 옵션 나열
  const groups = groupByProduct(withRemain);
  const pageCount = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
  const curPage = Math.min(page, pageCount);
  const pageGroups = groups.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE);
  const selected = withRemain.filter(p => (qty[productKey(p)] || 0) > 0);
  const subtotal = selected.reduce((s, p) => s + Number(p.price || 0) * (qty[productKey(p)] || 0), 0);
  const total = selected.length > 0 ? subtotal + shipUnit : 0;
  const totalQty = selected.reduce((s, p) => s + (qty[productKey(p)] || 0), 0);

  const setQ = (p, v) => {
    const k = productKey(p);
    const n = Math.max(0, Math.min(Number(v) || 0, p.remaining));
    setQty({ ...qty, [k]: n });
  };

  const goNext = () => {
    if (selected.length === 0) { setError('상품을 1개 이상 선택하세요.'); return; }
    setError(''); setStep(2);
  };

  const submit = async () => {
    setError('');
    if (!form.name.trim()) return setError('지원자명을 입력하세요.');
    if (!normContact(form.contact)) return setError('연락처를 입력하세요.');
    if (!form.address.trim()) return setError('주소를 입력하세요.');
    setSubmitting(true);
    const fresh = await getJasaOrders();
    const freshRemain = computeRemaining(products, fresh);
    const remMap = {}; freshRemain.forEach(p => { remMap[productKey(p)] = p.remaining; });
    for (const p of selected) {
      const want = qty[productKey(p)] || 0;
      if (want > (remMap[productKey(p)] || 0)) {
        setSubmitting(false); setOrders(fresh);
        return setError(`'${p.productName}${p.optionName ? ' / ' + p.optionName : ''}' 재고가 부족합니다. 잔여 ${remMap[productKey(p)] || 0}개로 수량을 조정하세요.`);
      }
    }
    let savedOrder = null, next = null;
    // ➕ 방금 주문에 추가: 같은 주문(id)에 품목 병합 — 같은 상품+옵션은 수량 합산, 택배비는 1회만 유지
    if (addMode && lastOrder) {
      const target = fresh.find(o => o.id === lastOrder.id);
      if (target) {
        const mergedItems = (target.items || []).map(it => ({ ...it }));
        for (const p of selected) {
          const k = productKey(p);
          const ex = mergedItems.find(it => `${it.productName || ''}||${it.optionName || ''}` === k);
          if (ex) ex.qty = Number(ex.qty || 0) + (qty[k] || 0);
          else mergedItems.push({ productName: p.productName, optionName: p.optionName, qty: qty[k], price: Number(p.price || 0) });
        }
        // 택배비는 기존 박스수·단가를 그대로 유지 (추가로 부과하지 않음)
        savedOrder = recalcOrder({ ...target, items: mergedItems });
        next = fresh.map(o => o.id === target.id ? savedOrder : o);
      }
    }
    // 🆕 새로 주문하기(기본): 새 주문 생성
    if (!savedOrder) {
      savedOrder = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: form.name.trim(), contact: form.contact.trim(), address: form.address.trim(),
        items: selected.map(p => ({ productName: p.productName, optionName: p.optionName, qty: qty[productKey(p)], price: Number(p.price || 0) })),
        boxCount: 1, boxFee: shipUnit, subtotal, shippingFee: shipUnit, total, orderDate: kstToday(), paid: false, paidDate: '',
      };
      next = [...fresh, savedOrder];
    }
    const ok = await saveJasaOrders(next);
    setSubmitting(false);
    if (!ok) return setError('주문 저장에 실패했습니다. 다시 시도하세요.');
    setOrders(next); setLastOrder(savedOrder); setAddMode(false); setStep(3);
  };

  if (view === 'myorders') {
    return <MyOrders products={products} orders={orders} setOrders={setOrders} onBack={() => setView('order')} />;
  }

  if (step === 3) {
    const doneTotal = lastOrder ? Number(lastOrder.total || 0) : total;
    return (
      <div className="jasa-page">
        <div className="jasa-panel" style={{ textAlign: 'center', paddingTop: 40, paddingBottom: 40 }}>
          <div style={{ fontSize: 52, marginBottom: 12 }}>🎉</div>
          <h1 style={{ fontSize: 22, fontWeight: 900, color: '#111827', marginBottom: 10 }}>주문이 접수되었어요</h1>
          <p style={{ color: '#374151', fontSize: 15 }}>총 결제 예정 금액 <b style={{ color: '#dc2626', fontSize: 18 }}>{won(doneTotal)}원</b> (택배비 포함)</p>
          <p style={{ color: '#6b7280', fontSize: 13, marginTop: 6 }}>판매 기간 종료 후 입금요청 안내를 확인해주세요.</p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap', marginTop: 22 }}>
            <button className="jasa-cta" style={{ padding: '11px 22px' }}
              onClick={() => { setAddMode(true); setQty({}); setError(''); setPage(1); setStep(1); }}>➕ 방금 주문에 추가</button>
            <button className="btn btn-outline"
              onClick={() => { setAddMode(false); setLastOrder(null); setQty({}); setForm({ name: '', contact: '', address: '' }); setError(''); setPage(1); setStep(1); }}>🆕 새로 주문하기</button>
          </div>
          <p style={{ color: '#9ca3af', fontSize: 12, marginTop: 14, lineHeight: 1.6 }}>
            <b style={{ color: '#6b7280' }}>방금 주문에 추가</b>하면 같은 주문으로 묶여 택배비가 한 번만 부과돼요.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="jasa-page">
      <div className="jasa-hero">
        <h1>✨ 자사판매</h1>
        <p>원하는 상품을 담고 주문해보세요</p>
        <button onClick={() => setView('myorders')}
          style={{ marginTop: 12, background: '#eef2ff', color: '#4f46e5', border: '1px solid #c7d2fe', padding: '8px 18px', borderRadius: 999, fontSize: 13, fontWeight: 800, cursor: 'pointer' }}>
          🧾 내 주문 조회·수정
        </button>
      </div>
      <Steps step={step} />

      {addMode && (
        <div className="jasa-alert" style={{ background: '#eef2ff', color: '#4338ca', border: '1px solid #c7d2fe', textAlign: 'center' }}>
          ➕ <b>{form.name || '방금'}</b> 님의 주문에 품목을 <b>추가</b>합니다. 택배비는 추가로 부과되지 않아요.
        </div>
      )}

      {error && <div className="jasa-alert err">{error}</div>}

      {step === 1 && (
        <>
          {groups.length === 0 ? (
            <div style={{ textAlign: 'center', color: '#b0b0c3', padding: 50 }}>등록된 상품이 없습니다.</div>
          ) : (
            <>
              <div className="jasa-list">
                {pageGroups.map((g, gi) => {
                  const anyPicked = g.opts.some(p => (qty[productKey(p)] || 0) > 0);
                  return (
                    <div key={gi} className={`jasa-group${anyPicked ? ' sel' : ''}`}>
                      <div className="jasa-group-thumbwrap">
                        {g.image
                          ? <img className="jasa-group-thumb" src={g.image} alt="" />
                          : <span className="jasa-group-thumb empty" aria-hidden="true" />}
                      </div>
                      <div className="jasa-group-body">
                        <div className="jasa-group-head">
                          <span className="jasa-group-name">{g.name}</span>
                          {g.link && <a className="jasa-card-link" href={g.link} target="_blank" rel="noreferrer">상품보기 <LinkIcon /></a>}
                        </div>
                        <div className="jasa-optlist">
                          {g.opts.map((p, oi) => {
                            const k = productKey(p);
                            const q = qty[k] || 0;
                            const soldout = p.remaining === 0;
                            return (
                              <div key={oi} className={`jasa-optrow${soldout ? ' soldout' : ''}${q > 0 ? ' picked' : ''}`}>
                                <span className="o-opt">{p.optionName || '기본'}</span>
                                <span className="o-price">{won(p.price)}<i>원</i></span>
                                <span className="o-remain"><RemainBadge n={p.remaining} /></span>
                                <span className="o-qty">
                                  {soldout
                                    ? <span className="jasa-soldout-tag">품절</span>
                                    : (
                                      <div className="jasa-stepper">
                                        <button onClick={() => setQ(p, q - 1)} disabled={q <= 0}>−</button>
                                        <input type="number" min={0} max={p.remaining} value={q || ''} placeholder="0" onChange={(e) => setQ(p, e.target.value)} />
                                        <button onClick={() => setQ(p, q + 1)} disabled={q >= p.remaining}>+</button>
                                      </div>
                                    )}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {pageCount > 1 && (
                <div className="jasa-pager">
                  <button onClick={() => setPage(curPage - 1)} disabled={curPage <= 1}>‹</button>
                  {Array.from({ length: pageCount }, (_, i) => i + 1).map(n => (
                    <button key={n} className={n === curPage ? 'on' : ''} onClick={() => setPage(n)}>{n}</button>
                  ))}
                  <button onClick={() => setPage(curPage + 1)} disabled={curPage >= pageCount}>›</button>
                </div>
              )}
            </>
          )}

          <div className="jasa-summary-bar">
            <div className="jasa-summary-text">
              {selected.length > 0 ? <>선택 {selected.length}종 · {totalQty}개 · 택배비 포함 <b>{won(total)}원</b></> : '상품을 선택해주세요'}
            </div>
            <button className="jasa-cta" onClick={goNext} disabled={selected.length === 0}>다음</button>
          </div>
        </>
      )}

      {step === 2 && (
        <div className="jasa-panel" style={{ maxWidth: 900 }}>
          <div className="jasa-table">
            <div className="jasa-trow jasa-table-head">
              <span className="jt-name">상품명</span><span className="jt-opt">옵션</span><span className="jt-qty">수량</span><span className="jt-price">금액</span>
            </div>
            {selected.map((p, i) => (
              <div key={i} className="jasa-trow">
                <span className="jt-name">{p.productName}</span>
                <span className="jt-opt">{p.optionName || '-'}</span>
                <span className="jt-qty">{qty[productKey(p)]}</span>
                <span className="jt-price">{won(Number(p.price) * qty[productKey(p)])}원</span>
              </div>
            ))}
            <div className="jasa-table-total">
              <span>합계</span>
              <span>{won(total)}원 <small>(상품 {won(subtotal)}원 + 택배비 {won(shipUnit)}원 · 1박스)</small></span>
            </div>
          </div>
          <div style={{ maxWidth: 520, margin: '0 auto' }}>
            {[['name', '지원자명', '이름을 입력하세요'], ['contact', '연락처', "'-' 없이 입력"], ['address', '주소', '배송받을 주소']].map(([k, label, ph]) => (
              <div key={k} className="jasa-field">
                <label>{label}</label>
                <input type="text" placeholder={ph} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
              </div>
            ))}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 20 }}>
              <button className="btn btn-outline" onClick={() => setStep(1)} disabled={submitting}>이전</button>
              <button className="jasa-cta" onClick={submit} disabled={submitting}>{submitting ? '접수 중...' : '주문 접수'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ===== 내 주문 조회·수정 (판매기간 중) =====
function MyOrders({ products, orders, setOrders, onBack }) {
  const [lookup, setLookup] = useState({ name: '', contact: '' });
  const [searched, setSearched] = useState(false);
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const n = lookup.name.trim();
  const c = normContact(lookup.contact);
  const mine = (orders || []).filter(o => (o.name || '').trim() === n && normContact(o.contact) === c);

  const search = async () => {
    setMsg('');
    if (!n || !c) { setMsg('이름과 연락처를 모두 입력하세요.'); return; }
    setLoading(true);
    const fresh = await getJasaOrders(); // 최신 주문으로 갱신 (관리자 변경분 반영)
    setLoading(false);
    setOrders(fresh);
    setSearched(true);
  };

  return (
    <div className="jasa-page">
      <div className="jasa-hero">
        <h1>🧾 내 주문 조회·수정</h1>
        <p>이름·연락처로 주문을 조회한 뒤, 품목 수량을 바꾸거나 추가·삭제할 수 있어요. (판매 기간에만 가능)</p>
        <button onClick={onBack}
          style={{ marginTop: 12, background: '#f3f4f6', color: '#374151', border: '1px solid #e5e7eb', padding: '8px 18px', borderRadius: 999, fontSize: 13, fontWeight: 800, cursor: 'pointer' }}>
          ← 주문 화면으로
        </button>
      </div>

      {searched ? (
        <div className="jasa-lookup-bar">
          <span className="who">👤 {lookup.name.trim()}<span className="sep">·</span>{lookup.contact.trim()}</span>
          <button onClick={() => { setSearched(false); setMsg(''); }}>다시 조회</button>
        </div>
      ) : (
        <div className="jasa-panel" style={{ maxWidth: 900, marginBottom: 20 }}>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap', maxWidth: 520, margin: '0 auto' }}>
            <input placeholder="이름" value={lookup.name} onChange={(e) => setLookup({ ...lookup, name: e.target.value })}
              style={{ padding: '11px 14px', border: '1px solid #e0e0ea', borderRadius: 12, fontSize: 15, textAlign: 'center' }} />
            <input placeholder="연락처" value={lookup.contact} onChange={(e) => setLookup({ ...lookup, contact: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && search()}
              style={{ padding: '11px 14px', border: '1px solid #e0e0ea', borderRadius: 12, fontSize: 15, textAlign: 'center' }} />
            <button className="jasa-cta" style={{ padding: '11px 26px' }} onClick={search} disabled={loading}>{loading ? '조회 중...' : '조회'}</button>
          </div>
        </div>
      )}

      {msg && <div className="jasa-alert err">{msg}</div>}
      {searched && mine.length === 0 && <div style={{ textAlign: 'center', color: '#b0b0c3', padding: 20 }}>해당 이름·연락처의 주문을 찾을 수 없습니다.</div>}

      {searched && mine.map(o => (
        <OrderEditCard key={o.id} order={o} products={products} allOrders={orders} setOrders={setOrders} />
      ))}
    </div>
  );
}

function OrderEditCard({ order, products, allOrders, setOrders }) {
  const [draft, setDraft] = useState(() => (order.items || []).map(it => ({ ...it })));
  const [picker, setPicker] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');

  const dkey = (it) => `${it.productName || ''}||${it.optionName || ''}`;
  // 이 주문을 제외한 잔여 = 이 주문이 가질 수 있는 최대 수량(capacity)
  const others = (allOrders || []).filter(o => o.id !== order.id);
  const cap = {};
  computeRemaining(products, others).forEach(p => { cap[productKey(p)] = p.remaining; });
  const draftKeys = new Set(draft.map(dkey));
  const addable = (products || []).filter(p => (cap[productKey(p)] || 0) > 0 && !draftKeys.has(productKey(p)));

  const draftSub = draft.reduce((s, it) => s + Number(it.price || 0) * Number(it.qty || 0), 0);
  const ship = Number(order.shippingFee != null ? order.shippingFee : jasaShipping(jasaBoxCount(order), order.boxFee));
  const draftTotal = draft.length > 0 ? draftSub + ship : 0;

  const setQ = (i, v) => {
    setErr(''); setOk('');
    setDraft(d => d.map((it, idx) => {
      if (idx !== i) return it;
      const max = cap[dkey(it)] || 0;
      return { ...it, qty: Math.max(0, Math.min(Number(v) || 0, max)) };
    }));
  };
  const removeRow = (i) => { setErr(''); setOk(''); setDraft(d => d.filter((_, idx) => idx !== i)); };
  const addRow = (p) => {
    setErr(''); setOk('');
    setDraft(d => d.some(it => dkey(it) === productKey(p)) ? d : [...d, { productName: p.productName, optionName: p.optionName, qty: 1, price: Number(p.price || 0) }]);
    setPicker(false);
  };

  const save = async () => {
    setErr(''); setOk('');
    const clean = draft.filter(it => Number(it.qty || 0) > 0);
    for (const it of clean) {
      const max = cap[dkey(it)] || 0;
      if (Number(it.qty) > max) { setErr(`'${it.productName}${it.optionName ? ' / ' + it.optionName : ''}' 재고 초과 (최대 ${max}개)`); return; }
    }
    if (clean.length === 0) {
      if (!window.confirm('품목이 모두 비었습니다. 이 주문을 삭제할까요?')) return;
    }
    setBusy(true);
    const fresh = await getJasaOrders();
    let next;
    if (clean.length === 0) {
      next = fresh.filter(o => o.id !== order.id);
    } else {
      const sub = clean.reduce((s, it) => s + Number(it.price || 0) * Number(it.qty || 0), 0);
      const updated = { ...order, items: clean, subtotal: sub, shippingFee: ship, total: sub + ship };
      next = fresh.map(o => o.id === order.id ? updated : o);
    }
    const okSave = await saveJasaOrders(next);
    setBusy(false);
    if (!okSave) { setErr('저장에 실패했습니다. 다시 시도하세요.'); return; }
    setOrders(next);
    setOk(clean.length === 0 ? '주문이 삭제되었습니다.' : '수정이 저장되었습니다.');
  };

  const deleteWhole = async () => {
    if (!window.confirm('이 주문 전체를 삭제할까요? 삭제하면 수량이 판매 가능 재고로 복구됩니다.')) return;
    setErr(''); setOk('');
    setBusy(true);
    const fresh = await getJasaOrders();
    const next = fresh.filter(o => o.id !== order.id);
    const okSave = await saveJasaOrders(next);
    setBusy(false);
    if (!okSave) { setErr('삭제에 실패했습니다. 다시 시도하세요.'); return; }
    setOrders(next);
    setOk('주문이 삭제되었습니다.');
  };

  if (ok) {
    return (
      <div className="jasa-panel" style={{ maxWidth: 900, marginBottom: 16, textAlign: 'center' }}>
        <div style={{ color: '#15803d', fontWeight: 800, fontSize: 15, background: '#dcfce7', padding: '10px 20px', borderRadius: 10, display: 'inline-block' }}>✓ {ok}</div>
      </div>
    );
  }

  return (
    <div className="jasa-panel" style={{ maxWidth: 900, marginBottom: 16 }}>
      <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 12, fontWeight: 600, letterSpacing: '0.3px' }}>주문일 {order.orderDate}{order.paid ? ' · 입금완료' : ''}</div>
      {err && <div className="jasa-alert err">{err}</div>}

      <div className="jasa-recap">
        {draft.length === 0 && <div style={{ textAlign: 'center', color: '#b0b0c3', padding: 12 }}>품목이 없습니다. 아래에서 상품을 추가하거나 주문을 삭제하세요.</div>}
        {draft.map((it, i) => {
          const max = cap[dkey(it)] || 0;
          return (
            <div key={i} style={{ padding: '10px 0', borderBottom: i < draft.length - 1 ? '1px solid #eef0f4' : 'none', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1, minWidth: 0, textAlign: 'left', lineHeight: 1.35 }}>
                <span style={{ color: '#111827', fontWeight: 700, fontSize: 13, wordBreak: 'break-word' }}>{it.productName}</span>
                {it.optionName ? <span style={{ color: '#9ca3af', fontWeight: 500, fontSize: 12, marginLeft: 6, wordBreak: 'break-word' }}>{it.optionName}</span> : null}
              </div>
              <div className="jasa-stepper sm" style={{ flexShrink: 0 }}>
                <button onClick={() => setQ(i, it.qty - 1)} disabled={it.qty <= 0}>−</button>
                <input type="number" min={0} max={max} value={it.qty || ''} placeholder="0" onChange={(e) => setQ(i, e.target.value)} />
                <button onClick={() => setQ(i, it.qty + 1)} disabled={it.qty >= max}>+</button>
              </div>
              <span style={{ fontWeight: 800, color: '#374151', fontSize: 13, whiteSpace: 'nowrap', minWidth: 58, textAlign: 'right', flexShrink: 0 }}>{won(Number(it.price) * it.qty)}원</span>
              <button onClick={() => removeRow(i)} title="품목 삭제"
                style={{ border: 'none', background: '#fee2e2', color: '#dc2626', width: 24, height: 24, borderRadius: 7, cursor: 'pointer', fontWeight: 900, flexShrink: 0, fontSize: 14, lineHeight: 1 }}>×</button>
            </div>
          );
        })}
        <div className="jasa-recap-total" style={{ marginTop: 6 }}><span>합계</span><span>{won(draftTotal)}원 {draft.length > 0 && <span style={{ fontSize: 12, fontWeight: 500, color: '#6b7280' }}>({boxNote(order)})</span>}</span></div>
      </div>

      {picker ? (
        <div style={{ marginTop: 12, border: '1px solid #e5e7eb', borderRadius: 12, padding: 10, maxHeight: 220, overflowY: 'auto' }}>
          {addable.length === 0 ? <div style={{ textAlign: 'center', color: '#b0b0c3', padding: 10, fontSize: 13 }}>추가할 수 있는 상품이 없습니다.</div>
            : addable.map((p, i) => (
              <button key={i} onClick={() => addRow(p)}
                style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '9px 10px', border: 'none', borderBottom: i < addable.length - 1 ? '1px solid #f1f1f5' : 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left' }}>
                <span style={{ fontWeight: 600, color: '#111827' }}>{p.productName}{p.optionName ? ` · ${p.optionName}` : ''}</span>
                <span style={{ color: '#6b7280', fontSize: 13 }}>{won(p.price)}원 · 잔여 {cap[productKey(p)] || 0}개</span>
              </button>
            ))}
          <button className="btn btn-outline" style={{ marginTop: 8, width: '100%' }} onClick={() => setPicker(false)}>닫기</button>
        </div>
      ) : (
        <button className="btn btn-outline" style={{ marginTop: 12, width: '100%' }} onClick={() => setPicker(true)}>+ 품목 추가</button>
      )}

      <div style={{ display: 'flex', gap: 10, justifyContent: 'center', marginTop: 16 }}>
        <button className="btn btn-outline" style={{ color: '#dc2626', borderColor: '#fecaca' }} onClick={deleteWhole} disabled={busy}>주문 전체 삭제</button>
        <button className="jasa-cta" onClick={save} disabled={busy}>{busy ? '저장 중...' : '수정 저장'}</button>
      </div>
    </div>
  );
}

// ===== 입금 계좌 안내 =====
function AccountNotice() {
  const [copied, setCopied] = useState(false);
  const accountNo = '3333-32-3575239';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(accountNo);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* 클립보드 미지원 시 무시 */ }
  };
  return (
    <div style={{ marginTop: 16, background: '#f8fafc', border: '1px solid #e5e7eb', borderRadius: 12, padding: 14, textAlign: 'center' }}>
      <div style={{ fontWeight: 800, fontSize: 13, color: '#374151', marginBottom: 10 }}>■ 입금 계좌</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, alignItems: 'center' }}>
        <div style={{ fontSize: 13 }}><span style={{ color: '#6b7280' }}>은행 </span><span style={{ color: '#111827', fontWeight: 700 }}>카카오뱅크</span></div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          <span style={{ color: '#6b7280', fontSize: 13 }}>계좌번호 </span>
          <span style={{ color: '#111827', fontWeight: 800, fontSize: 15, letterSpacing: '0.3px' }}>{accountNo}</span>
          <button onClick={copy}
            style={{ border: '1px solid #d1d5db', background: copied ? '#dcfce7' : '#fff', color: copied ? '#15803d' : '#374151', borderRadius: 7, padding: '3px 10px', fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}>
            {copied ? '✓ 복사됨' : '복사'}
          </button>
        </div>
        <div style={{ fontSize: 13 }}><span style={{ color: '#6b7280' }}>예금주 </span><span style={{ color: '#111827', fontWeight: 700 }}>박은서</span></div>
      </div>
    </div>
  );
}

// ===== 입금요청 (판매기간 종료 후) =====
function PaymentRequest({ orders, setOrders }) {
  const [lookup, setLookup] = useState({ name: '', contact: '' });
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const search = () => {
    setMsg('');
    const n = lookup.name.trim(); const c = normContact(lookup.contact);
    if (!n || !c) { setMsg('이름과 연락처를 모두 입력하세요.'); return; }
    setFound(orders.filter(o => (o.name || '').trim() === n && normContact(o.contact) === c));
  };

  const markPaid = async (id) => {
    setBusy(true);
    const fresh = await getJasaOrders();
    const next = fresh.map(o => o.id === id ? { ...o, paid: true, paidDate: kstToday() } : o);
    const ok = await saveJasaOrders(next);
    setBusy(false);
    if (!ok) { setMsg('처리에 실패했습니다. 다시 시도하세요.'); return; }
    setOrders(next);
    const n = lookup.name.trim(); const c = normContact(lookup.contact);
    setFound(next.filter(o => (o.name || '').trim() === n && normContact(o.contact) === c));
  };

  return (
    <div className="jasa-page">
      <div className="jasa-hero">
        <h1>💳 입금 요청</h1>
        <p>판매 기간이 종료되었습니다. 이름·연락처로 주문을 조회한 뒤, 입금 완료 시 버튼을 눌러주세요.</p>
      </div>

      {found === null ? (
        <div className="jasa-panel" style={{ maxWidth: 900, marginBottom: 20 }}>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap', maxWidth: 520, margin: '0 auto' }}>
            <input className="jasa-lookup" placeholder="이름" value={lookup.name} onChange={(e) => setLookup({ ...lookup, name: e.target.value })}
              style={{ padding: '11px 14px', border: '1px solid #e0e0ea', borderRadius: 12, fontSize: 15, textAlign: 'center' }} />
            <input placeholder="연락처" value={lookup.contact} onChange={(e) => setLookup({ ...lookup, contact: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && search()}
              style={{ padding: '11px 14px', border: '1px solid #e0e0ea', borderRadius: 12, fontSize: 15, textAlign: 'center' }} />
            <button className="jasa-cta" style={{ padding: '11px 26px' }} onClick={search}>조회</button>
          </div>
        </div>
      ) : (
        <div className="jasa-lookup-bar">
          <span className="who">👤 {lookup.name.trim()}<span className="sep">·</span>{lookup.contact.trim()}</span>
          <button onClick={() => { setFound(null); setMsg(''); }}>다시 조회</button>
        </div>
      )}

      {msg && <div className="jasa-alert err">{msg}</div>}
      {found && found.length === 0 && <div style={{ textAlign: 'center', color: '#b0b0c3', padding: 20 }}>해당 이름·연락처의 주문을 찾을 수 없습니다.</div>}

      {found && found.length > 0 && found.map(o => {
        const eff = effectiveOrder(o);
        return (
        <div key={o.id} className="jasa-panel" style={{ maxWidth: 900, marginBottom: 16 }}>
          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 12, fontWeight: 600, letterSpacing: '0.3px', textTransform: 'uppercase' }}>주문일 {o.orderDate}</div>
          {eff.hasCanceled && (
            <div className="jasa-alert" style={{ background: '#fff7ed', color: '#b45309', border: '1px solid #fed7aa', textAlign: 'center' }}>
              ⚠ 재고 사정으로 <b>일부 상품은 보내드리지 못해요.</b> 아래 금액은 <b>보내드릴 상품 기준</b>으로 다시 계산된 금액입니다.
            </div>
          )}
          <div className="jasa-table">
            <div className="jasa-trow jasa-table-head">
              <span className="jt-name">상품명</span><span className="jt-opt">옵션</span><span className="jt-qty">수량</span><span className="jt-price">금액</span>
            </div>
            {eff.effItems.map((it, k) => {
              const gone = it.effQty === 0;
              return (
                <div key={k} className="jasa-trow" style={gone ? { opacity: 0.55 } : undefined}>
                  <span className="jt-name" style={gone ? { textDecoration: 'line-through' } : undefined}>{it.productName}</span>
                  <span className="jt-opt">{it.optionName || '-'}</span>
                  <span className="jt-qty">
                    {it.effQty}
                    {it.canceledQty > 0 && <small style={{ color: '#dc2626', display: 'block', fontWeight: 700 }}>못보냄 {it.canceledQty}</small>}
                  </span>
                  <span className="jt-price">{won(Number(it.price) * it.effQty)}원</span>
                </div>
              );
            })}
            <div className="jasa-table-total">
              <span>합계</span>
              <span>{won(eff.effTotal)}원 {eff.anyLeft && <small>({boxNote(o)})</small>}</span>
            </div>
          </div>
          {!o.paid && eff.anyLeft && <AccountNotice />}
          <div style={{ marginTop: 18, textAlign: 'center' }}>
            {o.paid
              ? <span style={{ color: '#15803d', fontWeight: 800, fontSize: 15, background: '#dcfce7', padding: '8px 20px', borderRadius: 8, display: 'inline-block' }}>✓ 입금완료 ({o.paidDate})</span>
              : eff.anyLeft
                ? <button className="jasa-cta" onClick={() => markPaid(o.id)} disabled={busy}>입금완료</button>
                : <span style={{ color: '#b45309', fontWeight: 700, fontSize: 14, background: '#fff7ed', padding: '8px 20px', borderRadius: 8, display: 'inline-block' }}>보내드릴 수 있는 상품이 없어 입금이 필요하지 않습니다</span>}
          </div>
        </div>
        );
      })}
    </div>
  );
}
