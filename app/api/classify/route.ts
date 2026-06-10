// 분류·보정·종합판정 테스트 API (실제 모델 호출 없음).
// 두 가지 입력을 받는다:
//   1) { judgements: JudgementInput[], clipThreshold? }  — 직접 가짜 판정 배열 투입
//   2) { scenario: "<이름>" }                            — 내장 경계 케이스 픽스처 사용
// 내장 시나리오: a4-blurred, clip-consecutive, blur-clip-order, uncertain, blur-only, comprehensive

import { NextResponse } from 'next/server';
import { classifyFrames } from '@/lib/classify';
import type { Category, FrameDetection, JudgementInput } from '@/lib/types';

export const runtime = 'nodejs';

function det(
  code: string,
  category: Category,
  grade: FrameDetection['grade'],
  blurred = false
): FrameDetection {
  return { code, category, grade, blurred, reason: `테스트:${code}` };
}
const frame = (detections: FrameDetection[]): JudgementInput => ({ detections });
const emptyFrame: JudgementInput = { detections: [] };

const SCENARIOS: Record<string, { desc: string; expect: string; frames: JudgementInput[] }> = {
  'a4-blurred': {
    desc: 'A4가 blurred=true여도 즉시 L3 유지(블러 보정 미적용)',
    expect: '프레임 L3, 종합 방영불가',
    frames: [frame([det('A4', 'A', 'L3', true)])],
  },
  'clip-consecutive': {
    desc: '같은 코드(B1·L1)가 3프레임 연속 → 클립 보정으로 L1→L2',
    expect: '프레임1~3 L2, 종합 경고',
    frames: [emptyFrame, frame([det('B1', 'B', 'L1')]), frame([det('B1', 'B', 'L1')]), frame([det('B1', 'B', 'L1')]), emptyFrame],
  },
  'blur-clip-order': {
    desc: 'C2·L2·blurred가 3프레임 연속. 순서 블러→클립: L2→(블러)L1→(클립)L2',
    expect: '각 프레임 corrections=[blur L2→L1, clip L1→L2], 최종 L2 (순서가 뒤바뀌면 결과가 달라짐)',
    frames: [frame([det('C2', 'C', 'L2', true)]), frame([det('C2', 'C', 'L2', true)]), frame([det('C2', 'C', 'L2', true)])],
  },
  uncertain: {
    desc: 'uncertain=true 프레임은 검출이 있어도 정상으로 새지 않고 검토필요',
    expect: '해당 프레임 검토필요, 종합 통과(검토 대기 1건)',
    frames: [emptyFrame, { uncertain: true, detections: [det('C1', 'C', 'L1')] }],
  },
  'blur-only': {
    desc: 'A1·L2·blurred 단독 → 블러 보정으로 L1 (클립 없음)',
    expect: '프레임 L1, 종합 주의',
    frames: [frame([det('A1', 'A', 'L2', true)])],
  },
  comprehensive: {
    desc: '정상/L1/L2/L3/uncertain/파싱실패 혼합 — 종합판정·검토큐 확인',
    expect: '방영불가(검토 대기 2건), 검토큐=L3+L2+검토필요2=4',
    frames: [
      emptyFrame,
      frame([det('B2', 'B', 'L3')]),
      frame([det('B1', 'B', 'L2')]),
      frame([det('C1', 'C', 'L1')]),
      { uncertain: true, detections: [] },
      { parseFailed: true, detections: [] },
    ],
  },
};

export async function POST(req: Request) {
  let body: { judgements?: JudgementInput[]; scenario?: string; clipThreshold?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 본문(JSON)을 읽지 못했습니다.' }, { status: 400 });
  }

  let inputs: JudgementInput[];
  let meta: { scenario?: string; desc?: string; expect?: string } = {};

  if (body.scenario) {
    const sc = SCENARIOS[body.scenario];
    if (!sc) {
      return NextResponse.json(
        { error: `알 수 없는 시나리오: ${body.scenario}`, available: Object.keys(SCENARIOS) },
        { status: 400 }
      );
    }
    inputs = sc.frames;
    meta = { scenario: body.scenario, desc: sc.desc, expect: sc.expect };
  } else if (Array.isArray(body.judgements)) {
    inputs = body.judgements;
  } else {
    return NextResponse.json(
      { error: 'judgements 배열 또는 scenario 이름이 필요합니다.', scenarios: Object.keys(SCENARIOS) },
      { status: 400 }
    );
  }

  const result = classifyFrames(inputs, { clipThreshold: body.clipThreshold });
  return NextResponse.json({ ...meta, result });
}

export async function GET() {
  return NextResponse.json({
    usage: 'POST { scenario } 또는 POST { judgements:[...] }',
    scenarios: Object.fromEntries(
      Object.entries(SCENARIOS).map(([k, v]) => [k, { desc: v.desc, expect: v.expect }])
    ),
  });
}
