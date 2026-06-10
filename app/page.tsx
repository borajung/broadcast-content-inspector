'use client';

// 금칙 이미지 검수 — 업로드 → 검수 진행 → 결과 화면 흐름.
// 백엔드 로직(샘플링·판정·분류·보정·종합판정·리포트)은 기존 모듈을 그대로 사용한다.
// 디자인: 라이트·미니멀, 중립 베이스 + 등급색만 강조(신호등 원리), 나눔고딕.

import { useCallback, useRef, useState } from 'react';

// ── 등급 색 토큰 (디자인 정의 고정값) ──
const GRADE_VAR: Record<string, [string, string]> = {
  정상: ['--grade-pass-bg', '--grade-pass-fg'],
  통과: ['--grade-pass-bg', '--grade-pass-fg'],
  L1: ['--grade-l1-bg', '--grade-l1-fg'],
  주의: ['--grade-l1-bg', '--grade-l1-fg'],
  L2: ['--grade-l2-bg', '--grade-l2-fg'],
  경고: ['--grade-l2-bg', '--grade-l2-fg'],
  L3: ['--grade-l3-bg', '--grade-l3-fg'],
  방영불가: ['--grade-l3-bg', '--grade-l3-fg'],
  검토필요: ['--grade-review-bg', '--grade-review-fg'],
};
const gc = (k: string) => {
  const v = GRADE_VAR[k] ?? GRADE_VAR['검토필요'];
  return { bg: `var(${v[0]})`, fg: `var(${v[1]})` };
};

const VIDEO_EXT = ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'mpg', 'mpeg', 'wmv', 'flv', 'ts'];

type UiFrame = {
  index: number;
  timecode: string;
  seconds: number;
  frameClass: string;
  baseClass: string;
  detections: { code: string; category: string; grade: string; blurred: boolean; reason: string }[];
  corrections: { type: string; code: string; from: string; to: string; note: string }[];
  reviewReasons: string[];
  inReviewQueue: boolean;
  captureImagePath: string;
  firstPassClass: string;
  secondaryApplied: boolean;
  secondaryChanged: boolean;
  source: 'image' | 'audio';
  text: string | null;
};
type Ui = {
  verdict: string;
  verdictLabel: string;
  counts: Record<string, number>;
  reviewPendingCount: number;
  reviewQueueCount: number;
  secondaryUsed: boolean;
  audioUsed: boolean;
  sttModel: string | null;
  video: { fileName: string; durationTimecode: string; samplingNote: string; intervalSec: number; sampledFrameCount: number };
  frames: UiFrame[];
};

type Phase = 'upload' | 'inspecting' | 'result';

function fmtSize(bytes: number): string {
  if (bytes >= 1 << 30) return (bytes / (1 << 30)).toFixed(2) + ' GB';
  if (bytes >= 1 << 20) return (bytes / (1 << 20)).toFixed(1) + ' MB';
  return (bytes / 1024).toFixed(0) + ' KB';
}

// ── 등급 배지 (색 + 텍스트 라벨 항상 함께) ──
function Badge({ label, size = 'sm' }: { label: string; size?: 'sm' | 'lg' }) {
  const c = gc(label);
  const big = size === 'lg';
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: big ? 10 : 6,
        background: c.bg,
        color: c.fg,
        border: `1px solid ${c.fg}`,
        borderRadius: big ? 12 : 999,
        padding: big ? '12px 20px' : '4px 10px',
        fontSize: big ? 22 : 12.5,
        fontWeight: 800,
        lineHeight: 1.1,
        whiteSpace: 'nowrap',
      }}
    >
      <span style={{ width: big ? 12 : 7, height: big ? 12 : 7, borderRadius: 999, background: c.fg }} />
      {label}
    </span>
  );
}

// 2차 재판정으로 분류가 바뀐 프레임 표시 (중립색 — 등급색/인디고와 섞지 않음)
function SecondaryTag({ from, to }: { from: string; to: string }) {
  return (
    <span
      title={`1차 ${from} → 2차 재판정으로 ${to} 로 갱신`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        background: '#f1f2f5',
        color: 'var(--text-secondary)',
        border: '1px solid var(--border)',
        borderRadius: 999,
        padding: '2px 8px',
        fontSize: 11,
        fontWeight: 700,
        whiteSpace: 'nowrap',
      }}
    >
      ↻ 2차
    </span>
  );
}

// 출처(이미지/음성) 표시 — 중립색(등급/인디고와 분리)
function SourceTag({ source }: { source: 'image' | 'audio' }) {
  const audio = source === 'audio';
  return (
    <span
      title={audio ? '음성(발화) 기반 검출' : '이미지(프레임) 기반 검출'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        background: audio ? '#eef1fb' : '#eef0f4',
        color: 'var(--text-secondary)',
        border: '1px solid var(--border)',
        borderRadius: 6,
        padding: '2px 7px',
        fontSize: 11,
        fontWeight: 700,
        whiteSpace: 'nowrap',
      }}
    >
      {audio ? '🔊 음성' : '🖼 이미지'}
    </span>
  );
}

const card = {
  background: 'var(--bg-card)',
  border: '1px solid var(--border)',
  borderRadius: 'var(--radius-md)',
} as const;

const indigoBtn = {
  padding: '10px 18px',
  border: 'none',
  borderRadius: 'var(--radius-sm)',
  background: 'var(--accent)',
  color: '#fff',
  fontWeight: 700,
  fontSize: 14,
  cursor: 'pointer',
} as const;

export default function Home() {
  const [phase, setPhase] = useState<Phase>('upload');
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [fileInfo, setFileInfo] = useState<{ fileName: string; durationTimecode: string; sizeBytes: number; videoPath: string } | null>(null);
  const [pathInput, setPathInput] = useState('');

  const [stageLabel, setStageLabel] = useState('');
  const [primary, setPrimary] = useState({ done: 0, total: 0 });
  const [secondary, setSecondary] = useState({ done: 0, total: 0, active: false });
  const [audio, setAudio] = useState({ done: 0, total: 0, active: false });

  const [result, setResult] = useState<{ jobId: string; ui: Ui } | null>(null);
  const [selected, setSelected] = useState<UiFrame | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const esRef = useRef<EventSource | null>(null);

  // ── 업로드 ──
  const uploadFile = useCallback(async (file: File) => {
    setError(null);
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    if (!file.type.startsWith('video/') && !VIDEO_EXT.includes(ext)) {
      setError(`영상 파일 형식만 업로드할 수 있습니다. (.${ext || '알수없음'} 은 허용되지 않음)`);
      return;
    }
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/upload', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? '업로드 실패');
      setFileInfo({ fileName: data.fileName, durationTimecode: data.durationTimecode, sizeBytes: data.sizeBytes, videoPath: data.videoPath });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const f = e.dataTransfer.files?.[0];
      if (f) uploadFile(f);
    },
    [uploadFile]
  );

  // ── 검수 시작 (SSE) ──
  const startInspect = useCallback((videoPath: string) => {
    setError(null);
    setResult(null);
    setSelected(null);
    setPrimary({ done: 0, total: 0 });
    setSecondary({ done: 0, total: 0, active: false });
    setAudio({ done: 0, total: 0, active: false });
    setStageLabel('준비 중…');
    setPhase('inspecting');

    const es = new EventSource(`/api/inspect?videoPath=${encodeURIComponent(videoPath)}`);
    esRef.current = es;
    es.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === 'stage') {
        setStageLabel(m.message);
        if (m.stage === 'secondary') setSecondary((s) => ({ ...s, active: true }));
        if (m.stage === 'audio_extract' || m.stage === 'audio_stt' || m.stage === 'audio_judge') {
          setAudio((s) => ({ ...s, active: true }));
        }
      } else if (m.type === 'meta') {
        setPrimary({ done: 0, total: m.total });
      } else if (m.type === 'progress') {
        if (m.stage === 'primary') setPrimary({ done: m.done, total: m.total });
        else if (m.stage === 'audio') setAudio({ done: m.done, total: m.total, active: true });
        else setSecondary({ done: m.done, total: m.total, active: true });
      } else if (m.type === 'done') {
        setResult({ jobId: m.jobId, ui: m.ui });
        setPhase('result');
        es.close();
      } else if (m.type === 'error') {
        setError(m.message);
        setPhase('upload');
        es.close();
      }
    };
    es.onerror = () => {
      setError('검수 연결이 끊겼습니다. (서버 로그 확인)');
      setPhase('upload');
      es.close();
    };
  }, []);

  // ── 결과: 프레임 선택 → 플레이어 seek + 캡처 표시 ──
  const selectFrame = useCallback((f: UiFrame) => {
    setSelected(f);
    const v = videoRef.current;
    if (v) {
      v.currentTime = f.seconds;
      v.play().catch(() => {});
    }
  }, []);

  const reset = () => {
    esRef.current?.close();
    setPhase('upload');
    setFileInfo(null);
    setPathInput('');
    setResult(null);
    setSelected(null);
    setError(null);
  };

  return (
    <main style={{ maxWidth: 1120, margin: '0 auto', padding: '40px 24px 80px' }}>
      <header style={{ marginBottom: 28 }}>
        <p style={{ color: 'var(--text-hint)', fontSize: 12.5, letterSpacing: '0.06em', margin: 0, textTransform: 'uppercase' }}>
          방송심의규정 기반 · 로컬 검수 · 1차 필터
        </p>
        <h1 style={{ fontSize: 26, fontWeight: 800, margin: '6px 0 0' }}>금칙 이미지 자동 검출 · 영상 검수</h1>
      </header>

      {error && (
        <div style={{ ...card, borderColor: 'var(--grade-l3-fg)', background: 'var(--grade-l3-bg)', color: 'var(--grade-l3-fg)', padding: '12px 16px', marginBottom: 20, fontSize: 14, fontWeight: 600 }}>
          {error}
        </div>
      )}

      {/* ── 1) 업로드 ── */}
      {phase === 'upload' && (
        <section className="reveal">
          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => fileInputRef.current?.click()}
            style={{
              ...card,
              borderStyle: 'dashed',
              borderColor: dragOver ? 'var(--accent)' : 'var(--border)',
              background: dragOver ? '#f5f5ff' : 'var(--bg-card)',
              padding: '48px 24px',
              textAlign: 'center',
              cursor: 'pointer',
              transition: 'all 0.15s ease',
            }}
          >
            <div style={{ fontSize: 34, marginBottom: 10 }}>🎬</div>
            <p style={{ margin: '0 0 4px', fontWeight: 700, fontSize: 16 }}>
              영상을 드래그앤드롭하거나 클릭해 파일을 선택하세요
            </p>
            <p style={{ margin: '0 0 18px', color: 'var(--text-hint)', fontSize: 13 }}>
              지원 형식: {VIDEO_EXT.map((e) => '.' + e).join(' · ')}
            </p>
            <button type="button" style={indigoBtn} onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }} disabled={uploading}>
              {uploading ? '업로드 중…' : '파일 선택'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="video/*"
              hidden
              onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadFile(f); e.target.value = ''; }}
            />
          </div>

          {/* 대용량 영상: 로컬 경로 직접 입력 */}
          <details style={{ marginTop: 14 }}>
            <summary style={{ cursor: 'pointer', color: 'var(--text-secondary)', fontSize: 13 }}>
              대용량 영상은 로컬 파일 경로로 검수 (업로드 생략)
            </summary>
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <input
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
                placeholder="영상 파일 절대경로 (예: D:\\videos\\sample.mp4)"
                spellCheck={false}
                style={{ flex: 1, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-card)', fontSize: 14 }}
              />
              <button type="button" style={indigoBtn} disabled={!pathInput.trim()} onClick={() => startInspect(pathInput.trim())}>
                경로로 검수
              </button>
            </div>
          </details>

          {/* 업로드 완료: 파일 정보 + 검수 시작 */}
          {fileInfo && (
            <div style={{ ...card, padding: 18, marginTop: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 14 }}>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>{fileInfo.fileName}</div>
                <div style={{ color: 'var(--text-secondary)' }}>
                  길이 <span className="mono">{fileInfo.durationTimecode}</span> · 용량 {fmtSize(fileInfo.sizeBytes)}
                </div>
              </div>
              <button type="button" style={indigoBtn} onClick={() => startInspect(fileInfo.videoPath)}>
                검수 시작 →
              </button>
            </div>
          )}
        </section>
      )}

      {/* ── 2) 검수 진행 ── */}
      {phase === 'inspecting' && (
        <section className="reveal" style={{ ...card, padding: 28 }}>
          <p style={{ margin: '0 0 18px', fontWeight: 700, fontSize: 15 }}>{stageLabel}</p>
          <ProgressBar label="1차 판정" done={primary.done} total={primary.total} />
          {secondary.active && (
            <div style={{ marginTop: 14 }}>
              <ProgressBar label="2차 재판정 (검토필요)" done={secondary.done} total={secondary.total} accent />
            </div>
          )}
          {audio.active && (
            <div style={{ marginTop: 14 }}>
              <ProgressBar label="음성 검사 (STT·발화 판정)" done={audio.done} total={audio.total} />
            </div>
          )}
          <p style={{ margin: '18px 0 0', color: 'var(--text-hint)', fontSize: 12.5 }}>
            샘플링한 프레임을 모델로 판정하는 중입니다. 프레임 수와 2차 사용 여부에 따라 시간이 걸릴 수 있습니다.
          </p>
        </section>
      )}

      {/* ── 3) 결과 ── */}
      {phase === 'result' && result && (
        <ResultView data={result} selected={selected} onSelect={selectFrame} videoRef={videoRef} onReset={reset} />
      )}
    </main>
  );
}

function ProgressBar({ label, done, total, accent }: { label: string; done: number; total: number; accent?: boolean }) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
        <span style={{ fontWeight: 600 }}>{label}</span>
        <span className="mono" style={{ color: 'var(--text-secondary)' }}>{done} / {total || '…'} ({pct}%)</span>
      </div>
      <div style={{ height: 8, background: '#eef0f4', borderRadius: 999, overflow: 'hidden' }}>
        <div style={{ width: `${pct}%`, height: '100%', background: accent ? 'var(--grade-review-fg)' : 'var(--accent)', borderRadius: 999, transition: 'width 0.3s ease' }} />
      </div>
    </div>
  );
}

function CountCard({ label, value }: { label: string; value: number }) {
  const c = gc(label);
  return (
    <div style={{ background: c.bg, border: `1px solid ${c.fg}`, borderRadius: 'var(--radius-md)', padding: '14px 16px', minWidth: 92, flex: '1 1 92px' }}>
      <div style={{ fontSize: 26, fontWeight: 800, color: c.fg, lineHeight: 1 }}>{value}</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
        <span style={{ width: 7, height: 7, borderRadius: 999, background: c.fg }} />
        <span style={{ fontSize: 12.5, fontWeight: 700, color: c.fg }}>{label}</span>
      </div>
    </div>
  );
}

function ResultView({
  data,
  selected,
  onSelect,
  videoRef,
  onReset,
}: {
  data: { jobId: string; ui: Ui };
  selected: UiFrame | null;
  onSelect: (f: UiFrame) => void;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  onReset: () => void;
}) {
  const { jobId, ui } = data;
  const violations = ui.frames.filter((f) => f.frameClass !== '정상');
  const dl = (type: string) => `/api/download?job=${jobId}&type=${type}`;

  return (
    <div>
      {/* 상단 요약 */}
      <section className="reveal" style={{ ...card, padding: 24, marginBottom: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 20 }}>
          <Badge label={ui.verdict} size="lg" />
          {ui.reviewPendingCount > 0 && (
            <span style={{ background: gc('검토필요').bg, color: gc('검토필요').fg, border: `1px solid ${gc('검토필요').fg}`, borderRadius: 999, padding: '8px 14px', fontSize: 13, fontWeight: 700 }}>
              검토 대기 {ui.reviewPendingCount}건
            </span>
          )}
          <div style={{ marginLeft: 'auto', textAlign: 'right', fontSize: 12.5, color: 'var(--text-secondary)' }}>
            <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{ui.video.fileName}</div>
            <div>
              길이 <span className="mono">{ui.video.durationTimecode}</span> · 프레임 {ui.video.sampledFrameCount}장 · 2차 {ui.secondaryUsed ? '사용' : '미사용'}
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <CountCard label="정상" value={ui.counts['정상'] ?? 0} />
          <CountCard label="L1" value={ui.counts['L1'] ?? 0} />
          <CountCard label="L2" value={ui.counts['L2'] ?? 0} />
          <CountCard label="L3" value={ui.counts['L3'] ?? 0} />
          <CountCard label="검토필요" value={ui.counts['검토필요'] ?? 0} />
        </div>

        <p style={{ margin: '16px 0 0', color: 'var(--text-hint)', fontSize: 12.5 }}>⚠ {ui.video.samplingNote}. 검출은 위반 확정이 아니라 검토 후보 선별이며, 최종 판정은 사람이 합니다.</p>

        <div style={{ display: 'flex', gap: 8, marginTop: 18, flexWrap: 'wrap' }}>
          <a href={dl('report')} style={{ ...indigoBtn, textDecoration: 'none', display: 'inline-block' }}>report.json</a>
          <a href={dl('csv')} style={{ ...indigoBtn, textDecoration: 'none', display: 'inline-block' }}>violations.csv</a>
          <a href={dl('images')} style={{ ...indigoBtn, textDecoration: 'none', display: 'inline-block' }}>위반 이미지 ZIP</a>
          <button type="button" onClick={onReset} style={{ padding: '10px 18px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-card)', color: 'var(--text-secondary)', fontWeight: 700, fontSize: 14, cursor: 'pointer', marginLeft: 'auto' }}>
            새 검수
          </button>
        </div>
      </section>

      {/* 결과 목록 + 플레이어 */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.1fr) minmax(0, 1fr)', gap: 18, alignItems: 'start' }}>
        {/* 목록 */}
        <section className="reveal" style={{ ...card, padding: 6 }}>
          <div style={{ padding: '12px 14px', fontWeight: 700, fontSize: 14, borderBottom: '1px solid var(--border)' }}>
            정상 외 프레임 <span style={{ color: 'var(--text-hint)', fontWeight: 500 }}>({violations.length})</span>
          </div>
          {violations.length === 0 && (
            <p style={{ padding: 24, textAlign: 'center', color: 'var(--text-hint)', fontSize: 14 }}>정상 외 프레임이 없습니다.</p>
          )}
          <div style={{ maxHeight: 560, overflowY: 'auto' }}>
            {violations.map((f) => {
              const c = gc(f.frameClass);
              const emphasize = f.frameClass === 'L3' || f.frameClass === '검토필요';
              const isSel = selected?.index === f.index;
              const d0 = f.detections[0];
              return (
                <button
                  key={f.index}
                  onClick={() => onSelect(f)}
                  style={{
                    display: 'block',
                    width: '100%',
                    textAlign: 'left',
                    border: 'none',
                    borderBottom: '1px solid var(--border)',
                    borderLeft: emphasize ? `3px solid ${c.fg}` : '3px solid transparent',
                    background: isSel ? '#f5f5ff' : 'transparent',
                    padding: '12px 14px',
                    cursor: 'pointer',
                    transition: 'background 0.12s ease',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <Badge label={f.frameClass} />
                    <SourceTag source={f.source} />
                    <span className="mono" style={{ fontSize: 13, fontWeight: 700 }}>{f.timecode}</span>
                    {d0 && (
                      <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        {d0.category}·{d0.code}
                        {f.detections.length > 1 ? ` 외 ${f.detections.length - 1}` : ''}
                      </span>
                    )}
                    {f.secondaryChanged && (
                      <span style={{ marginLeft: 'auto' }}>
                        <SecondaryTag from={f.firstPassClass} to={f.frameClass} />
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    {f.source === 'audio' && f.text && (
                      <span style={{ color: 'var(--text-primary)' }}>“{f.text}” </span>
                    )}
                    {d0 ? d0.reason : f.reviewReasons.join(' · ') || '검토필요'}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 플레이어 + 캡처 */}
        <section className="reveal" style={{ position: 'sticky', top: 16 }}>
          <div style={{ ...card, padding: 12, marginBottom: 12 }}>
            <video ref={videoRef} src={`/api/video?job=${jobId}`} controls playsInline style={{ width: '100%', borderRadius: 8, background: '#000', display: 'block' }} />
          </div>
          {selected ? (
            <div style={{ ...card, padding: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
                <Badge label={selected.frameClass} />
                <SourceTag source={selected.source} />
                <span className="mono" style={{ fontWeight: 700 }}>{selected.timecode}</span>
                <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--text-hint)' }}>
                  {selected.source === 'audio' ? '발화 구간' : '이 시점 캡처'}
                </span>
              </div>
              {selected.source === 'image' ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={`/api/frame?file=${encodeURIComponent(selected.captureImagePath)}`}
                  alt={selected.timecode}
                  style={{ width: '100%', borderRadius: 8, border: '1px solid var(--border)', display: 'block' }}
                />
              ) : (
                <div style={{ padding: 12, borderRadius: 8, border: '1px solid var(--border)', background: '#f8f9fb', fontSize: 14, lineHeight: 1.6, color: 'var(--text-primary)' }}>
                  “{selected.text || '(발화 텍스트 없음)'}”
                </div>
              )}
              {selected.detections.length > 0 && (
                <div style={{ marginTop: 12 }}>
                  {selected.detections.map((d, i) => (
                    <div key={i} style={{ fontSize: 13, padding: '6px 0', borderTop: i ? '1px solid var(--border)' : 'none' }}>
                      <strong>{d.category}·{d.code}</strong> <span style={{ color: 'var(--text-hint)' }}>({d.grade}{d.blurred ? ', blurred' : ''})</span>
                      <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>{d.reason}</div>
                    </div>
                  ))}
                </div>
              )}
              {selected.secondaryApplied && (
                <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  <SecondaryTag from={selected.firstPassClass} to={selected.frameClass} />
                  {selected.secondaryChanged
                    ? `2차 재판정으로 갱신: 1차 ${selected.firstPassClass} → ${selected.frameClass}`
                    : '2차 재판정했으나 검토필요 유지'}
                </div>
              )}
              {selected.corrections.length > 0 && (
                <div style={{ marginTop: 10, fontSize: 12.5, color: 'var(--text-secondary)' }}>
                  보정: {selected.corrections.map((x) => `${x.type === 'blur' ? '블러' : '클립'} ${x.code} ${x.from}→${x.to}`).join(', ')}
                </div>
              )}
              {selected.reviewReasons.length > 0 && (
                <div style={{ marginTop: 10, fontSize: 12.5, color: gc('검토필요').fg }}>{selected.reviewReasons.join(' · ')}</div>
              )}
            </div>
          ) : (
            <div style={{ ...card, padding: 24, textAlign: 'center', color: 'var(--text-hint)', fontSize: 13 }}>
              왼쪽 목록에서 항목을 클릭하면 해당 타임코드로 이동하고 캡처가 표시됩니다.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
