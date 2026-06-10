// 프레임 판정 API (이 단계 검증용).
// imagePaths(1~여러 장)를 받아 gpt-5.5로 판정하고 결과(JSON)를 돌려준다.
//
// 오프라인 검증을 위해 mock 응답기를 주입할 수 있다(실제 API 호출 없이 흐름 확인):
//   mock = "valid" | "uncertain" | "broken" | "broken-then-valid"

import { NextResponse } from 'next/server';
import { stat } from 'node:fs/promises';
import { judgeFrames, type RawResponder } from '@/lib/judge';

export const runtime = 'nodejs';
export const maxDuration = 300;

const VALID_RESPONSE = JSON.stringify({
  uncertain: false,
  detections: [
    { code: 'C1', category: 'C', grade: 'L1', blurred: false, reason: '테스트용 정상 응답' },
  ],
});
const UNCERTAIN_RESPONSE = JSON.stringify({ uncertain: true, detections: [] });
const BROKEN_RESPONSE = '죄송합니다. 이 이미지는 JSON이 아니라 일반 문장으로 답합니다.';

function mockResponder(kind: string): RawResponder {
  return async (_url, _model, attempt) => {
    switch (kind) {
      case 'valid':
        return VALID_RESPONSE;
      case 'uncertain':
        return UNCERTAIN_RESPONSE;
      case 'broken':
        return BROKEN_RESPONSE; // 항상 깨진 응답 → 재요청 후 검토필요
      case 'broken-then-valid':
        return attempt === 0 ? BROKEN_RESPONSE : VALID_RESPONSE; // 첫 시도 실패 후 회복
      default:
        return BROKEN_RESPONSE;
    }
  };
}

export async function POST(req: Request) {
  let body: { imagePath?: string; imagePaths?: string[]; mock?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 본문(JSON)을 읽지 못했습니다.' }, { status: 400 });
  }

  const paths = body.imagePaths ?? (body.imagePath ? [body.imagePath] : []);
  if (paths.length === 0) {
    return NextResponse.json({ error: 'imagePath 또는 imagePaths가 필요합니다.' }, { status: 400 });
  }

  // 경로 존재 확인 (mock이어도 이미지 읽기/경로 검증은 실제로 수행)
  for (const p of paths) {
    try {
      const info = await stat(p);
      if (!info.isFile()) {
        return NextResponse.json({ error: `파일이 아닙니다: ${p}` }, { status: 400 });
      }
    } catch {
      return NextResponse.json({ error: `파일을 찾을 수 없습니다: ${p}` }, { status: 400 });
    }
  }

  const responder = body.mock ? mockResponder(body.mock) : undefined;
  console.log(
    `[judge] 시작 frames=${paths.length} mode=${body.mock ? `mock:${body.mock}` : '실제 OpenAI 호출'}`
  );

  try {
    const judgements = await judgeFrames(paths, { responder });
    const summary = {
      total: judgements.length,
      ok: judgements.filter((j) => j.status === 'ok').length,
      review: judgements.filter((j) => j.status === '검토필요').length,
    };
    console.log(`[judge] 완료 ok=${summary.ok} 검토필요=${summary.review}`);
    return NextResponse.json({ summary, judgements });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[judge] 오류:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
