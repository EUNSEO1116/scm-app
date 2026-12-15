import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import * as XLSX from 'xlsx';
import { getJasaOrders, saveJasaOrders, kstToday, jasaBoxCount, effectiveOrder } from '../utils/jasaSales';

const won = (n) => Number(n || 0).toLocaleString('ko-KR');

export default function JasaSalesUnpaid() {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    getJasaOrders().then(o => { if (alive) { setOrders(o); setLoading(false); } });
    return () => { alive = false; };
  }, []);

  const unpaid = orders.filter(o => !o.paid);
  const unpaidTotal = unpaid.reduce((s, o) => s + effectiveOrder(o).effTotal, 0);

  const togglePaid = async (id, paid) => {
    const next = orders.map(o => o.id === id ? { ...o, paid, paidDate: paid ? kstToday() : '' } : o);
    const ok = await saveJasaOrders(next);
    if (ok) setOrders(next);
  };

  const downloadUnpaid = () => {
    const aoa = [['구매일', '지원자명', '연락처', '주소', '구매상품', '소계', '박스수', '택배비', '총합계']];
    for (const o of unpaid) {
      const eff = effectiveOrder(o);
      const items = eff.effItems
        .filter(it => it.effQty > 0)
        .map(it => `${it.productName}${it.optionName ? '(' + it.optionName + ')' : ''}×${it.effQty}`).join(', ');
      aoa.push([o.orderDate || '', o.name || '', o.contact || '', o.address || '', items, eff.effSubtotal, jasaBoxCount(o), eff.effShipping, eff.effTotal]);
    }
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '입금미완료');
    XLSX.writeFile(wb, `자사판매_입금미완료_${kstToday()}.xlsx`);
  };

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>불러오는 중...</div>;

  return (
    <div className="card" style={{ maxWidth: 1040, margin: '0 auto' }}>
      <div className="card-header">
        <h2>입금 미완료 집계 ({unpaid.length}건 · {won(unpaidTotal)}원)</h2>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button className="btn btn-sm btn-primary" onClick={downloadUnpaid} disabled={unpaid.length === 0}>엑셀 다운로드</button>
          <Link to="/jasa-sales/onboarding" className="btn btn-sm btn-outline">온보딩으로</Link>
        </div>
      </div>
      {unpaid.length === 0 ? (
        <div style={{ padding: 40, textAlign: 'center', color: '#1e8e3e', fontWeight: 600 }}>✓ 모든 주문이 입금 완료되었습니다.</div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table className="data-table" style={{ width: '100%', textAlign: 'center' }}>
            <thead><tr>
              <th>구매일</th><th>지원자명</th><th>연락처</th><th>주소</th><th>구매상품</th><th>총합계</th><th>처리</th>
            </tr></thead>
            <tbody>
              {unpaid.map(o => {
                const eff = effectiveOrder(o);
                const cancelMap = {};
                (o.canceled || []).forEach(c => { cancelMap[`${c.productName || ''}||${c.optionName || ''}`] = Math.max(0, Number(c.qty || 0)); });
                return (
                <tr key={o.id}>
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
                  <td style={{ fontWeight: 600 }}>
                    {eff.hasCanceled
                      ? <span><del style={{ color: '#9aa0a6', fontWeight: 400 }}>{won(o.total)}</del> <b style={{ color: '#d32f2f' }}>{won(eff.effTotal)}</b></span>
                      : won(o.total)}
                  </td>
                  <td><button className="btn btn-sm btn-outline" onClick={() => togglePaid(o.id, true)}>입금완료 처리</button></td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
