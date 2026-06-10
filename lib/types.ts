// 공통 타입. (단계가 진행되면서 확장된다)

/** 추출된 프레임 한 장 */
export interface FrameSample {
  index: number; // 0부터, 시간 순
  seconds: number; // 추출 지점(초)
  timecode: string; // 예: "00:01:23"
  imagePath: string; // 저장된 프레임 이미지 절대경로
}

/** 영상 메타 + 샘플링 정보 */
export interface VideoMeta {
  fileName: string;
  filePath: string;
  durationSec: number;
  durationTimecode: string;
  intervalSec: number; // 적용된 샘플링 간격(초)
  maxFrames: number; // 프레임 수 상한
  totalPossibleFrames: number; // 간격 기준 총 프레임 수(상한 적용 전)
  sampledFrameCount: number; // 실제 저장된 프레임 수
  evenlyResampled: boolean; // 상한 초과로 균등 재샘플링했는지
  samplingNote: string; // "프레임 사이 구간 미검사" 고지
}

/** 샘플링 1회 결과 */
export interface SamplingResult {
  jobId: string;
  meta: VideoMeta;
  frames: FrameSample[];
  startedAt: string; // ISO
  finishedAt: string; // ISO
}

// ── 프레임 판정 (gpt-5.5 vision) ────────────────────────────
export type Grade = 'L1' | 'L2' | 'L3' | '검토필요';
export type Category = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

/** 모델이 검출한 금칙 요소 1건 (금칙기준.md 응답 스키마) */
export interface FrameDetection {
  code: string;
  category: Category;
  grade: Grade;
  blurred: boolean;
  reason: string;
}

/**
 * 프레임 1장의 판정 결과 + 증거(raw·모델명·시각).
 * 이 단계는 "판정"까지만 한다. 정상/L1~L3 분류·보정·종합은 이후 단계.
 * 단, JSON 파싱이 끝내 실패하면 여기서 '검토필요'로 표시한다(절대 '정상' 아님).
 */
export interface FrameJudgement {
  imagePath: string;
  status: 'ok' | '검토필요'; // 판정 수행 상태(최종 분류 아님)
  parseFailed: boolean; // JSON 파싱 실패로 검토필요가 됐는지
  uncertain: boolean | null; // 모델 uncertain (파싱 실패 시 null)
  detections: FrameDetection[];
  reviewReason: string | null; // 검토필요 사유
  model: string;
  attempts: number; // 실제 호출 횟수(초기 1회 + 재요청)
  raw: string; // 마지막 raw 응답
  rawAttempts: string[]; // 모든 시도의 raw 응답
  judgedAt: string; // 판정 완료 시각(ISO)
}

/** 음성(발화) 구간 1건의 판정 결과 (이미지 FrameJudgement 의 텍스트판) */
export interface AudioJudgement {
  text: string;
  status: 'ok' | '검토필요';
  parseFailed: boolean;
  uncertain: boolean | null;
  detections: FrameDetection[];
  reviewReason: string | null;
  model: string;
  attempts: number;
  raw: string;
  rawAttempts: string[];
  judgedAt: string;
}

// ── 분류 · 보정 · 종합판정 ──────────────────────────────────
export type FrameClass = '정상' | 'L1' | 'L2' | 'L3' | '검토필요';
/** 보정 계산에 쓰는 등급 사다리(검토필요 제외): 정상 < L1 < L2 < L3 */
export type ViolationGrade = '정상' | 'L1' | 'L2' | 'L3';

/** 적용된 등급 보정 1건 (증거용) */
export interface AppliedCorrection {
  type: 'blur' | 'clip'; // 블러 보정 / 클립 연속 보정
  code: string;
  category: Category;
  from: ViolationGrade;
  to: ViolationGrade;
  note: string;
}

/** 분류 단계 입력 (이전 단계 FrameJudgement 호환, 일부만 있어도 됨) */
export interface JudgementInput {
  index?: number;
  imagePath?: string | null;
  timecode?: string | null;
  uncertain?: boolean | null;
  parseFailed?: boolean;
  detections?: FrameDetection[];
}

/** 프레임 1장의 최종 분류 결과 */
export interface FrameClassification {
  index: number;
  imagePath: string | null;
  timecode: string | null;
  frameClass: FrameClass; // 보정까지 반영한 최종 분류
  baseClass: FrameClass; // 보정 전 분류(증거용)
  corrections: AppliedCorrection[];
  inReviewQueue: boolean;
  reviewReasons: string[];
  reason: string; // 분류 사유 요약
  uncertain: boolean | null;
  parseFailed: boolean;
  detections: FrameDetection[]; // 원본 검출
}

/** 영상 전체 종합 판정 결과 */
export interface VerdictResult {
  verdict: '방영불가' | '경고' | '주의' | '통과';
  verdictLabel: string; // 예: "통과(검토 대기 2건)"
  counts: Record<FrameClass, number>;
  reviewPendingCount: number; // 검토필요 프레임 수(검토 대기 배지용)
  reviewQueueCount: number; // 인간 검토 큐 크기(검토필요 + L3 + L2)
  reviewQueue: number[]; // 큐에 오른 프레임 index 목록
  clipThreshold: number; // 적용된 클립 연속 보정 기준
  frames: FrameClassification[];
}

// ── 결과 출력 (report.json / violations.csv / 위반 이미지) ───
/** 리포트 생성 입력: 프레임별 (샘플링 + 판정) 결합 정보 (배열 순서 = 프레임 순서) */
export interface ReportFrameInput {
  timecode?: string | null;
  imagePath?: string | null;
  detections?: FrameDetection[];
  uncertain?: boolean | null;
  parseFailed?: boolean;
  primaryModel?: string;
  primaryRaw?: string;
  secondaryModel?: string | null;
  secondaryRaw?: string | null;
  judgedAt?: string | null;
  source?: 'image' | 'audio'; // 출처 (기본 image)
  text?: string | null; // 음성: 발화 텍스트
}

/** 사용 모델 정보 */
export interface ReportModels {
  primary: string;
  primarySnapshot: string | null;
  secondary: string | null;
  secondarySnapshot: string | null;
  secondaryUsed: boolean;
  rulesVersion: string;
}

/** report.json 프레임 레코드 */
export interface ReportFrameRecord {
  index: number;
  source: 'image' | 'audio'; // 출처
  text: string | null; // 음성: 발화 텍스트(이미지는 null)
  timecode: string | null;
  imagePath: string | null; // 원본 캡처 경로(음성은 null)
  violationImagePath: string | null; // 위반 모음 폴더 경로(정상 외 이미지만)
  frameClass: FrameClass;
  baseClass: FrameClass;
  reason: string;
  detections: FrameDetection[]; // 검출 코드/카테고리/등급/사유
  corrections: AppliedCorrection[]; // 적용된 보정 내역
  reviewReasons: string[];
  uncertain: boolean | null;
  parseFailed: boolean;
  primaryModel: string | null;
  primaryRaw: string | null; // 1차 raw 응답
  secondaryModel: string | null;
  secondaryRaw: string | null; // 2차 raw 응답(있으면)
  judgedAt: string | null;
}

/** report.json 전체 구조 */
export interface Report {
  schemaVersion: string;
  video: VideoMeta;
  models: ReportModels;
  processing: { startedAt: string; finishedAt: string };
  verdict: {
    verdict: VerdictResult['verdict'];
    verdictLabel: string;
    counts: Record<FrameClass, number>;
    reviewPendingCount: number;
    reviewQueueCount: number;
    reviewQueue: number[];
  };
  frames: ReportFrameRecord[];
}
