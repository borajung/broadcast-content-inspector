// 설정값 중앙 관리. 모델명·샘플링 간격·프레임 상한·병렬 수·보정 기준 등을
// 모두 env에서 읽고, 없으면 기본값을 사용한다. (서버 전용 모듈)

function num(value: string | undefined, fallback: number): number {
  const n = value === undefined ? NaN : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

export const config = {
  // OpenAI
  openaiApiKey: process.env.OPENAI_API_KEY ?? '',

  // 프레임 샘플링
  sampleIntervalSec: num(process.env.SAMPLE_INTERVAL_SEC, 1), // N초 간격
  maxFrames: num(process.env.MAX_FRAMES, 100), // 프레임 수 상한(초과 시 균등 샘플링)

  // 모델 호출
  primaryModel: process.env.PRIMARY_MODEL ?? 'gpt-5.5', // 1차(속도·비용 효율)
  secondaryModel: process.env.SECONDARY_MODEL ?? 'gpt-5.5-pro', // 2차(상위 모델)
  secondaryEnabled: bool(process.env.SECONDARY_ENABLED, true), // 2차 재판정 on/off
  concurrency: num(process.env.CONCURRENCY, 3), // 동시 실행 제한
  retryCount: num(process.env.RETRY_COUNT, 2), // JSON 파싱 실패 시 재요청 횟수
  secondaryTimeoutMs: num(process.env.SECONDARY_TIMEOUT_MS, 600000), // 2차 모델 요청 타임아웃(기본 10분, 응답이 수 분 걸릴 수 있음)

  // 등급 보정
  clipConsecutiveThreshold: num(process.env.CLIP_CONSECUTIVE_THRESHOLD, 3), // 클립 연속 보정 기준 프레임 수

  // 음성(오디오) 검사
  audioEnabled: bool(process.env.AUDIO_ENABLED, true), // 음성 검사 단계 on/off
  sttModel: process.env.STT_MODEL ?? 'medium', // faster-whisper 모델 크기(tiny/base/small/medium/large-v3)
  sttLanguage: process.env.STT_LANGUAGE ?? 'ko', // 인식 언어(빈 값이면 자동 감지)
  sttComputeType: process.env.STT_COMPUTE_TYPE ?? 'int8', // CPU 권장 int8
  pythonCmd: process.env.PYTHON_CMD ?? 'python', // faster-whisper 실행 파이썬
  audioWindowSec: num(process.env.AUDIO_WINDOW_SEC, 15), // 음성 판정 구간(초) — 자막을 이 길이로 묶어 판정

  // 기준 문서
  rulesPath: process.env.RULES_PATH ?? 'rules/금칙기준.md',
  rulesVersion: process.env.RULES_VERSION ?? '1.0.0',
} as const;

export type AppConfig = typeof config;
