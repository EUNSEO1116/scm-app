import { useState, useEffect, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getJasaOnboarding, getJasaPhase, kstToday,
  getJasaProducts, getJasaOrders, saveJasaOrders,
  computeRemaining, productKey, JASA_SHIPPING_FEE, getAllJasaImages,
} from '../utils/jasaSales';

const won = (n) => Number(n || 0).toLocaleString('ko-KR');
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

  useEffect(() => {
    let alive = true;
    Promise.all([getJasaOnboarding(), getJasaProducts(), getJasaOrders(), getAllJasaImages()]).then(([cfg, p, o, imgs]) => {
      if (!alive) return;
      const ph = getJasaPhase(cfg);
      // 업로드한 이미지를 상품명 기준으로 병합 (엑셀 URL보다 업로드 이미지 우선)
      const merged = (p || []).map(x => ({ ...x, image: imgs[x.productName] || x.image || '' }));
      setProducts(merged); setOrders(o); setPhase(ph);
      if (ph === 'closed') navigate('/', { replace: true });
    });
    return () => { alive = false; };
  }, [navigate]);

  if (phase === 'loading' || phase === 'closed') {
    return <div style={{ padding: 60, textAlign: 'center', color: '#8b8ba7' }}>불러오는 중...</div>;
  }
  if (phase === 'payment') return <PaymentRequest orders={orders} setOrders={setOrders} />;
  return <OrderFlow products={products} orders={orders} setOrders={setOrders} />;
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

function OrderFlow({ products, orders, setOrders }) {
  const [step, setStep] = useState(1);
  const [qty, setQty] = useState({});
  const [form, setForm] = useState({ name: '', contact: '', address: '' });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);

  const withRemain = computeRemaining(products, orders);
  // 상품명 기준으로 묶어 한 카드에 옵션 나열
  const groups = groupByProduct(withRemain);
  const pageCount = Math.max(1, Math.ceil(groups.length / PAGE_SIZE));
  const curPage = Math.min(page, pageCount);
  const pageGroups = groups.slice((curPage - 1) * PAGE_SIZE, curPage * PAGE_SIZE);
  const selected = withRemain.filter(p => (qty[productKey(p)] || 0) > 0);
  const subtotal = selected.reduce((s, p) => s + Number(p.price || 0) * (qty[productKey(p)] || 0), 0);
  const total = selected.length > 0 ? subtotal + JASA_SHIPPING_FEE : 0;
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
    const order = {
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: form.name.trim(), contact: form.contact.trim(), address: form.address.trim(),
      items: selected.map(p => ({ productName: p.productName, optionName: p.optionName, qty: qty[productKey(p)], price: Number(p.price || 0) })),
      subtotal, shippingFee: JASA_SHIPPING_FEE, total, orderDate: kstToday(), paid: false, paidDate: '',
    };
    const next = [...fresh, order];
    const ok = await saveJasaOrders(next);
    setSubmitting(false);
    if (!ok) return setError('주문 저장에 실패했습니다. 다시 시도하세요.');
    setOrders(next); setStep(3);
  };

  if (step === 3) {
    return (
      <div className="jasa-page">
        <div className="jasa-panel" style={{ textAlign: 'center', paddingTop: 40, paddingBottom: 40 }}>
          <div style={{ fontSize: 52, marginBottom: 12 }}>🎉</div>
          <h1 style={{ fontSize: 22, fontWeight: 900, color: '#111827', marginBottom: 10 }}>주문이 접수되었어요</h1>
          <p style={{ color: '#374151', fontSize: 15 }}>총 결제 예정 금액 <b style={{ color: '#dc2626', fontSize: 18 }}>{won(total)}원</b> (택배비 포함)</p>
          <p style={{ color: '#6b7280', fontSize: 13, marginTop: 6 }}>판매 기간 종료 후 입금요청 안내를 확인해주세요.</p>
          <button className="btn btn-outline" style={{ marginTop: 20 }}
            onClick={() => { setStep(1); setQty({}); setForm({ name: '', contact: '', address: '' }); }}>추가 주문하기</button>
        </div>
      </div>
    );
  }

  return (
    <div className="jasa-page">
      <div className="jasa-hero">
        <h1>✨ 자사판매</h1>
        <p>원하는 상품을 담고 주문해보세요</p>
      </div>
      <Steps step={step} />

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
        <div className="jasa-panel">
          <div className="jasa-recap">
            {selected.map((p, i) => (
              <div key={i} className="jasa-recap-row">
                <span>{p.productName}{p.optionName ? ` · ${p.optionName}` : ''} × {qty[productKey(p)]}</span>
                <span style={{ fontWeight: 700 }}>{won(Number(p.price) * qty[productKey(p)])}원</span>
              </div>
            ))}
            <div className="jasa-recap-row" style={{ color: '#6b7280', marginTop: 4 }}>
              <span>상품 소계 + 택배비</span>
              <span>{won(subtotal)}원 + {won(JASA_SHIPPING_FEE)}원</span>
            </div>
            <div className="jasa-recap-total"><span>합계</span><span>{won(total)}원</span></div>
          </div>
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
      )}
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

      <div className="jasa-panel" style={{ maxWidth: 520, marginBottom: 20 }}>
        <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
          <input className="jasa-lookup" placeholder="이름" value={lookup.name} onChange={(e) => setLookup({ ...lookup, name: e.target.value })}
            style={{ padding: '11px 14px', border: '1px solid #e0e0ea', borderRadius: 12, fontSize: 15, textAlign: 'center' }} />
          <input placeholder="연락처" value={lookup.contact} onChange={(e) => setLookup({ ...lookup, contact: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && search()}
            style={{ padding: '11px 14px', border: '1px solid #e0e0ea', borderRadius: 12, fontSize: 15, textAlign: 'center' }} />
          <button className="jasa-cta" style={{ padding: '11px 26px' }} onClick={search}>조회</button>
        </div>
      </div>

      {msg && <div className="jasa-alert err">{msg}</div>}
      {found && found.length === 0 && <div style={{ textAlign: 'center', color: '#b0b0c3', padding: 20 }}>해당 이름·연락처의 주문을 찾을 수 없습니다.</div>}

      {found && found.length > 0 && found.map(o => (
        <div key={o.id} className="jasa-panel" style={{ maxWidth: 560, marginBottom: 16 }}>
          <div style={{ fontSize: 12, color: '#6b7280', marginBottom: 12, fontWeight: 600, letterSpacing: '0.3px', textTransform: 'uppercase' }}>주문일 {o.orderDate}</div>
          <div className="jasa-recap">
            {(o.items || []).map((it, k) => (
              <div key={k} className="jasa-recap-row">
                <span style={{ color: '#111827', fontWeight: 600 }}>{it.productName}{it.optionName ? ` · ${it.optionName}` : ''} × {it.qty}</span>
                <span style={{ fontWeight: 700, color: '#374151' }}>{won(Number(it.price) * it.qty)}원</span>
              </div>
            ))}
            <div className="jasa-recap-total">
              <span>합계</span>
              <span>{won(o.total)}원 <span style={{ fontSize: 12, fontWeight: 500, color: '#6b7280' }}>(택배비 {won(o.shippingFee)}원 포함)</span></span>
            </div>
          </div>
          <div style={{ marginTop: 18, textAlign: 'center' }}>
            {o.paid
              ? <span style={{ color: '#15803d', fontWeight: 800, fontSize: 15, background: '#dcfce7', padding: '8px 20px', borderRadius: 8, display: 'inline-block' }}>✓ 입금완료 ({o.paidDate})</span>
              : <button className="jasa-cta" onClick={() => markPaid(o.id)} disabled={busy}>입금완료</button>}
          </div>
        </div>
      ))}
    </div>
  );
}
