'use client';

// 프레임 샘플링 검증용 최소 화면.
// 로컬 영상 파일의 절대경로를 입력하고 "샘플링 실행"을 누르면,
// 추출된 프레임 썸네일과 타임코드, 영상 메타를 보여준다.
// (정식 업로드 UI는 이후 단계에서 만든다.)

import { useState } from 'react';
import type { SamplingResult } from '@/lib/types';

export default function SamplePage() {
  const [videoPath, setVideoPath] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SamplingResult | null>(null);

  async function run() {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch('/api/sample', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoPath }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? '샘플링 실패');
      setResult(data as SamplingResult);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main style={{ maxWidth: 980, margin: '0 auto', padding: '48px 24px' }}>
      <h1 style={{ fontSize: 24, fontWeight: 800, margin: '0 0 4px' }}>
        프레임 샘플링 테스트
      </h1>
      <p style={{ color: 'var(--text-secondary)', margin: '0 0 24px' }}>
        로컬 영상 파일의 <strong>절대경로</strong>를 입력하세요. (예:{' '}
        <code>D:\\videos\\sample.mp4</code>)
      </p>

      <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
        <input
          value={videoPath}
          onChange={(e) => setVideoPath(e.target.value)}
          placeholder="영상 파일 절대경로"
          spellCheck={false}
          style={{
            flex: 1,
            padding: '10px 12px',
            border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--bg-card)',
            fontSize: 14,
          }}
        />
        <button
          onClick={run}
          disabled={loading || !videoPath.trim()}
          style={{
            padding: '10px 18px',
            border: 'none',
            borderRadius: 'var(--radius-sm)',
            background: 'var(--accent)',
            color: '#fff',
            fontWeight: 700,
            fontSize: 14,
            cursor: loading ? 'default' : 'pointer',
            opacity: loading || !videoPath.trim() ? 0.6 : 1,
          }}
        >
          {loading ? '샘플링 중…' : '샘플링 실행'}
        </button>
      </div>

      {error && (
        <p style={{ color: 'var(--grade-l3-fg)', fontSize: 14 }}>오류: {error}</p>
      )}

      {result && (
        <section style={{ marginTop: 24 }}>
          <div
            style={{
              background: 'var(--bg-card)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
              padding: 16,
              marginBottom: 20,
              fontSize: 14,
              lineHeight: 1.9,
            }}
          >
            <div><strong>파일</strong> · {result.meta.fileName}</div>
            <div><strong>길이</strong> · {result.meta.durationTimecode} ({result.meta.durationSec.toFixed(1)}s)</div>
            <div>
              <strong>샘플링</strong> · 간격 {result.meta.intervalSec}s · 상한 {result.meta.maxFrames}장 ·
              추출 {result.meta.sampledFrameCount}장
              {result.meta.evenlyResampled
                ? ` (상한 초과: ${result.meta.totalPossibleFrames}→${result.meta.sampledFrameCount} 균등 재샘플링)`
                : ''}
            </div>
            <div style={{ color: 'var(--text-hint)' }}>⚠ {result.meta.samplingNote}</div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))',
              gap: 12,
            }}
          >
            {result.frames.map((f) => (
              <figure
                key={f.index}
                style={{
                  margin: 0,
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-sm)',
                  overflow: 'hidden',
                  background: 'var(--bg-card)',
                }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`/api/frame?file=${encodeURIComponent(f.imagePath)}`}
                  alt={f.timecode}
                  style={{ width: '100%', display: 'block', aspectRatio: '16 / 9', objectFit: 'cover' }}
                />
                <figcaption
                  style={{
                    padding: '6px 10px',
                    fontSize: 13,
                    fontWeight: 700,
                    color: 'var(--text-secondary)',
                  }}
                >
                  {f.timecode}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
