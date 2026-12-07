import { useState, useEffect } from 'react';
import { getJasaOnboarding, saveJasaOnboarding, isJasaActive, kstToday } from '../utils/jasaSales';

export default function JasaSalesOnboarding() {
  const [cfg, setCfg] = useState({ startDate: '', endDate: '', enabled: false });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  useEffect(() => {
    let alive = true;
    getJasaOnboarding().then(c => { if (alive) { setCfg(c); setLoading(false); } });
    return () => { alive = false; };
  }, []);

  const today = kstToday();
  const active = isJasaActive(cfg, today);

  const handleSave = async () => {
    setMessage(null);
    if (!cfg.startDate || !cfg.endDate) {
      setMessage({ type: 'error', text: '시작일과 종료일을 모두 입력하세요.' });
      return;
    }
    if (cfg.startDate > cfg.endDate) {
      setMessage({ type: 'error', text: '시작일이 종료일보다 늦을 수 없습니다.' });
      return;
    }
    setSaving(true);
    const ok = await saveJasaOnboarding(cfg);
    setSaving(false);
    setMessage(ok
      ? { type: 'success', text: '저장되었습니다.' }
      : { type: 'error', text: '저장에 실패했습니다. 다시 시도하세요.' });
  };

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>불러오는 중...</div>;

  return (
    <div>
      <div className="card" style={{ maxWidth: 560, margin: '0 auto' }}>
        <div className="card-header">
          <h2>자사판매 온보딩</h2>
        </div>
        <div style={{ padding: 20 }}>
          <p style={{ textAlign: 'center', color: '#5f6368', fontSize: 14, marginTop: 0, marginBottom: 20 }}>
            자사판매 운영 기간을 설정하면, 그 기간에만 상단 메뉴에 반짝이는 <b>자사판매</b> 버튼이 나타납니다.
          </p>

          <div style={{ display: 'flex', gap: 12, justifyContent: 'center', marginBottom: 20 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#3c4043' }}>
              <span style={{ textAlign: 'center', fontWeight: 600 }}>시작일</span>
              <input
                type="date"
                value={cfg.startDate}
                onChange={(e) => setCfg({ ...cfg, startDate: e.target.value })}
                style={{ padding: '8px 10px', border: '1px solid #dadce0', borderRadius: 8, fontSize: 14, textAlign: 'center' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: '#3c4043' }}>
              <span style={{ textAlign: 'center', fontWeight: 600 }}>종료일</span>
              <input
                type="date"
                value={cfg.endDate}
                onChange={(e) => setCfg({ ...cfg, endDate: e.target.value })}
                style={{ padding: '8px 10px', border: '1px solid #dadce0', borderRadius: 8, fontSize: 14, textAlign: 'center' }}
              />
            </label>
          </div>

          <label style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'center', marginBottom: 20, cursor: 'pointer', fontSize: 14, color: '#3c4043' }}>
            <input
              type="checkbox"
              checked={cfg.enabled}
              onChange={(e) => setCfg({ ...cfg, enabled: e.target.checked })}
              style={{ width: 16, height: 16 }}
            />
            <span>온보딩 활성화 (체크 시, 기간 내에만 버튼 노출)</span>
          </label>

          {cfg.startDate && cfg.endDate && (
            <div style={{
              padding: '10px 14px', borderRadius: 8, marginBottom: 16, textAlign: 'center', fontSize: 13,
              background: active ? '#e6f4ea' : '#f1f3f4',
              color: active ? '#1e8e3e' : '#5f6368',
            }}>
              오늘({today}) 기준 — {active ? '✓ 운영 기간 내 · 버튼 노출 중' : '운영 기간 아님 · 버튼 숨김'}
            </div>
          )}

          {message && (
            <div style={{
              padding: '12px 16px', borderRadius: 8, marginBottom: 16, textAlign: 'center', fontSize: 14, fontWeight: 500,
              background: message.type === 'success' ? '#e8f5e9' : '#ffeef0',
              color: message.type === 'success' ? '#2e7d32' : '#d32f2f',
            }}>
              {message.type === 'success' ? '✓' : '✕'} {message.text}
            </div>
          )}

          <div style={{ textAlign: 'center' }}>
            <button className="btn btn-primary" onClick={handleSave} disabled={saving}>
              {saving ? '저장 중...' : '저장'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
