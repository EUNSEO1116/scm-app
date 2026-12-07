import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { getJasaOnboarding, isJasaActive } from '../utils/jasaSales';

export default function JasaSales() {
  const navigate = useNavigate();
  const [state, setState] = useState('loading'); // loading | active | blocked

  useEffect(() => {
    let alive = true;
    getJasaOnboarding().then(cfg => {
      if (!alive) return;
      if (isJasaActive(cfg)) {
        setState('active');
      } else {
        // 기간 밖·미설정 → 홈으로 리다이렉트
        setState('blocked');
        navigate('/', { replace: true });
      }
    });
    return () => { alive = false; };
  }, [navigate]);

  if (state !== 'active') {
    return <div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>불러오는 중...</div>;
  }

  return (
    <div>
      <div className="card" style={{ maxWidth: 720, margin: '0 auto' }}>
        <div className="card-header">
          <h2>자사판매</h2>
        </div>
        <div style={{ padding: 40, textAlign: 'center', color: '#5f6368' }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>✨</div>
          <p style={{ fontSize: 15, margin: 0 }}>자사판매 페이지 준비 중입니다.</p>
          <p style={{ fontSize: 13, marginTop: 8 }}>세부 기능은 곧 추가됩니다.</p>
        </div>
      </div>
    </div>
  );
}
