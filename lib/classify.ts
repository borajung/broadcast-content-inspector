// 분류 · 등급 보정 · 종합판정 (순수 로직, 외부 호출 없음).
// 입력: 프레임별 판정 결과(JudgementInput[]) — 배열 순서 = 프레임(샘플링) 순서.
// 금칙기준.md §3~§5를 그대로 구현한다.

import { config } from './config';
import type {
  AppliedCorrection,
  Category,
  FrameClass,
  FrameClassification,
  FrameDetection,
  JudgementInput,
  ViolationGrade,
  VerdictResult,
} from './types';

// 등급 사다리: 정상(0) < L1(1) < L2(2) < L3(3)
const LADDER: ViolationGrade[] = ['정상', 'L1', 'L2', 'L3'];
const rank = (g: ViolationGrade): number => LADDER.indexOf(g);
const downOne = (g: ViolationGrade): ViolationGrade => LADDER[Math.max(0, rank(g) - 1)];
const upOne = (g: ViolationGrade): ViolationGrade => LADDER[Math.min(3, rank(g) + 1)];
const isViolationGrade = (g: string): g is ViolationGrade =>
  g === 'L1' || g === 'L2' || g === 'L3'; // 정상은 모델 검출 등급으로 오지 않음

type Kind = 'a4l3' | 'review' | 'normal' | 'candidate';

interface CodeState {
  code: string;
  category: Category;
  origGrade: ViolationGrade; // 보정 전
  grade: ViolationGrade; // 보정 후(작업용)
  blurred: boolean;
}

interface Work {
  input: JudgementInput;
  index: number;
  kind: Kind;
  reason: string;
  codeStates: CodeState[]; // candidate에서만 채움
  corrections: AppliedCorrection[];
}

/** 1패스: 프레임별 1차 분류(A4 격리 / 검토필요 / 정상 / 후보) */
function buildWork(input: JudgementInput, index: number): Work {
  const detections = input.detections ?? [];
  const work: Work = { input, index, kind: 'candidate', reason: '', codeStates: [], corrections: [] };

  // 1) A4 검출(의심 포함) → 즉시 L3, 다른 규칙·보정 무시
  if (detections.some((d) => d.code === 'A4')) {
    work.kind = 'a4l3';
    work.reason = 'A4(미성년 성적대상화) 검출 → 즉시 L3 격리';
    return work;
  }

  // 2) uncertain 또는 파싱 실패 → 검토필요 (절대 정상 아님)
  if (input.parseFailed) {
    work.kind = 'review';
    work.reason = 'JSON 파싱 실패 → 검토필요';
    return work;
  }
  if (input.uncertain === true) {
    work.kind = 'review';
    work.reason = '모델 uncertain=true → 검토필요';
    return work;
  }

  // 3) 검출 없음 → 정상
  if (detections.length === 0) {
    work.kind = 'normal';
    work.reason = '검출 코드 없음 → 정상';
    return work;
  }

  // 4) 등급 있는(L1~L3) 검출만 후보로. E·F 등 grade='검토필요'만 있으면 검토필요.
  const graded = detections.filter((d) => isViolationGrade(d.grade));
  if (graded.length === 0) {
    work.kind = 'review';
    work.reason = '맥락 판단 필요(검토필요 등급) 검출만 존재 → 검토필요';
    return work;
  }
  work.kind = 'candidate';
  work.codeStates = graded.map((d) => ({
    code: d.code,
    category: d.category,
    origGrade: d.grade as ViolationGrade,
    grade: d.grade as ViolationGrade,
    blurred: d.blurred,
  }));
  return work;
}

/** 후보 프레임 최고 등급(보정 반영). 모두 정상이면 '정상'. */
function maxGrade(states: CodeState[], useOrig = false): ViolationGrade {
  let best: ViolationGrade = '정상';
  for (const s of states) {
    const g = useOrig ? s.origGrade : s.grade;
    if (rank(g) > rank(best)) best = g;
  }
  return best;
}

export function classifyFrames(
  inputs: JudgementInput[],
  opts?: { clipThreshold?: number }
): VerdictResult {
  const clipThreshold = Math.max(1, opts?.clipThreshold ?? config.clipConsecutiveThreshold);
  const works = inputs.map((inp, i) => buildWork(inp, inp.index ?? i));

  // ── 보정 ① 블러/모자이크 (A·C & blurred, A4 제외) — 후보 프레임에만 ──
  for (const w of works) {
    if (w.kind !== 'candidate') continue;
    for (const cs of w.codeStates) {
      if ((cs.category === 'A' || cs.category === 'C') && cs.blurred && cs.code !== 'A4') {
        const from = cs.grade;
        const to = downOne(from);
        if (to !== from) {
          cs.grade = to;
          w.corrections.push({
            type: 'blur',
            code: cs.code,
            category: cs.category,
            from,
            to,
            note: `블러 보정: ${cs.code}(${cs.category}) blurred=true → 한 단계 하향`,
          });
        }
      }
    }
  }

  // ── 보정 ② 클립 연속 (같은 코드가 인접 프레임 threshold개 이상 연속) — 블러 다음 ──
  // 코드 존재 여부는 원본 detections 기준. 등급 상향은 후보 프레임의 (블러 후) 등급에 적용.
  const allCodes = new Set<string>();
  for (const inp of inputs) for (const d of inp.detections ?? []) allCodes.add(d.code);

  for (const code of allCodes) {
    const present = inputs.map((inp) => (inp.detections ?? []).some((d) => d.code === code));
    let runStart = -1;
    for (let i = 0; i <= present.length; i++) {
      if (i < present.length && present[i]) {
        if (runStart === -1) runStart = i;
      } else {
        if (runStart !== -1) {
          const runLen = i - runStart;
          if (runLen >= clipThreshold) {
            for (let j = runStart; j < i; j++) {
              const w = works[j];
              if (w.kind !== 'candidate') continue;
              const cs = w.codeStates.find((c) => c.code === code);
              if (!cs || rank(cs.grade) < rank('L1')) continue; // 정상으로 내려간 것은 올리지 않음
              const from = cs.grade;
              const to = upOne(from);
              if (to !== from) {
                cs.grade = to;
                w.corrections.push({
                  type: 'clip',
                  code: cs.code,
                  category: cs.category,
                  from,
                  to,
                  note: `클립 연속 보정: ${code} ${runLen}프레임 연속(기준 ${clipThreshold}) → 한 단계 상향`,
                });
              }
            }
          }
          runStart = -1;
        }
      }
    }
  }

  // ── 최종 분류 ──
  const frames: FrameClassification[] = works.map((w) => {
    let frameClass: FrameClass;
    let baseClass: FrameClass;
    if (w.kind === 'a4l3') {
      frameClass = 'L3';
      baseClass = 'L3';
    } else if (w.kind === 'review') {
      frameClass = '검토필요';
      baseClass = '검토필요';
    } else if (w.kind === 'normal') {
      frameClass = '정상';
      baseClass = '정상';
    } else {
      frameClass = maxGrade(w.codeStates, false);
      baseClass = maxGrade(w.codeStates, true);
    }

    const reviewReasons: string[] = [];
    if (frameClass === '검토필요') reviewReasons.push(w.reason || '검토필요');
    if (frameClass === 'L3') reviewReasons.push('L3 프레임 자동 검토 큐 포함');
    if (frameClass === 'L2') reviewReasons.push('L2 프레임 자동 검토 큐 포함');
    const inReviewQueue = reviewReasons.length > 0;

    const reason =
      w.kind === 'candidate'
        ? `검출 최고 등급 ${baseClass}` +
          (w.corrections.length ? ` → 보정 후 ${frameClass}` : '')
        : w.reason;

    return {
      index: w.index,
      imagePath: w.input.imagePath ?? null,
      timecode: w.input.timecode ?? null,
      frameClass,
      baseClass,
      corrections: w.corrections,
      inReviewQueue,
      reviewReasons,
      reason,
      uncertain: w.input.uncertain ?? null,
      parseFailed: w.input.parseFailed ?? false,
      detections: w.input.detections ?? [],
    };
  });

  // ── 종합 판정 ──
  const counts: Record<FrameClass, number> = { 정상: 0, L1: 0, L2: 0, L3: 0, 검토필요: 0 };
  for (const f of frames) counts[f.frameClass]++;

  let verdict: VerdictResult['verdict'];
  if (counts.L3 > 0) verdict = '방영불가';
  else if (counts.L2 > 0) verdict = '경고';
  else if (counts.L1 > 0) verdict = '주의';
  else verdict = '통과';

  const reviewQueue = frames.filter((f) => f.inReviewQueue).map((f) => f.index);
  const reviewPendingCount = counts['검토필요'];
  const verdictLabel =
    reviewPendingCount > 0 ? `${verdict}(검토 대기 ${reviewPendingCount}건)` : verdict;

  return {
    verdict,
    verdictLabel,
    counts,
    reviewPendingCount,
    reviewQueueCount: reviewQueue.length,
    reviewQueue,
    clipThreshold,
    frames,
  };
}
