'use client';

// 프레임 판정 검증용 최소 화면.
// 프레임 이미지의 절대경로를 넣고, 모드를 골라 판정 결과(JSON)를 확인한다.
// - 실제 호출: OPENAI_API_KEY + 유효한 모델 필요
// - mock 모드: API 없이 파싱/재요청/검토필요 흐름만 확인
// (분류·보정·종합·정식 UI는 이후 단계)

import { useState } from 'react';
import type { FrameJudgement } from '@/lib/types';

const MODES = [
  { value: '', label: '실제 OpenAI 호출' },
  { value: 'valid', label: 'mock: 정상 JSON' },
  { value: 'uncertain', label: 'mock: uncertain=true' },
  { value: 'broken', label: 'mock: 깨진 응답(→검토필요)' },
  { value: 'broken-then-valid', label: 'mock: 깨짐→재요청 회복' },
];

export default function JudgePage() {
  const [imagePath, setImagePath] = useState('');
  const [mock, setMock] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    summary: { total: number; ok: number; review: number };
    judgements: FrameJudgement[];
  } | null>(null);

  async function run() {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/judge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imagePath, mock: mock || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? '판정 실패');
      setResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main style={{ maxWidth: 900, margin: '0 auto', padding: '48px 24px' }}>
      <h1 style={{ fontSize: 24, fontWeight: 800, margin: '0 0 4px' }}>프레임 판정 테스트</h1>
      <p style={{ color: 'var(--text-secondary)', margin: '0 0 24px' }}>
        프레임 이미지의 <strong>절대경로</strong>를 입력하세요. mock 모드는 실제 API 호출 없이
        파싱·재요청·검토필요 흐름만 확인합니다.
      </p>

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <input
          value={imagePath}
          onChange={(e) => setImagePath(e.target.value)}
          placeholder="프레임 이미지 절대경로 (output\\<jobId>\\frames\\frame_0000_...jpg)"
          spellCheck={false}
          style={{
            flex: '1 1 360px',
            padding: '10px 12px',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-card)',
            fontSize: 14,
          }}
        />
        <select
          value={mock}
          onChange={(e) => setMock(e.target.value)}
          style={{
            padding: '10px 12px',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-card)',
            fontSize: 14,
          }}
        >
          {MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
        <button
          onClick={run}
          disabled={loading || !imagePath.trim()}
          style={{
            padding: '10px 18px',
            border: 'none',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent)',
            color: '#fff',
            fontWeight: 700,
            fontSize: 14,
            cursor: loading ? 'default' : 'pointer',
            opacity: loading || !imagePath.trim() ? 0.6 : 1,
          }}
        >
          {loading ? '판정 중…' : '판정 실행'}
        </button>
      </div>

      {error && <p style={{ color: 'var(--grade-l3-fg)', fontSize: 14 }}>오류: {error}</p>}

      {result && (
        <section style={{ marginTop: 16 }}>
          <p style={{ fontSize: 14, color: 'var(--text-secondary)' }}>
            총 {result.summary.total} · ok {result.summary.ok} · 검토필요 {result.summary.review}
          </p>
          {result.judgements.map((j, i) => (
            <pre
              key={i}
              style={{
                background: 'var(--bg-card)',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-sm)',
                padding: 14,
                fontSize: 12.5,
                lineHeight: 1.6,
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-all',
              }}
            >
              {JSON.stringify(j, null, 2)}
            </pre>
          ))}
        </section>
      )}
    </main>
  );
}
