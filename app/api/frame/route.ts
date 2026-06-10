// 추출된 프레임 이미지를 미리보기로 제공한다.
// 보안: output/ 디렉터리 안의 파일만 허용한다(경로 탈출 차단).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { OUTPUT_ROOT } from '@/lib/ffmpeg';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const file = url.searchParams.get('file');
  if (!file) {
    return new Response('file 파라미터가 필요합니다.', { status: 400 });
  }

  const resolved = path.resolve(file);
  const rel = path.relative(OUTPUT_ROOT, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return new Response('허용되지 않은 경로입니다.', { status: 403 });
  }

  try {
    const data = await readFile(resolved);
    return new Response(new Uint8Array(data), {
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' },
    });
  } catch {
    return new Response('이미지를 찾을 수 없습니다.', { status: 404 });
  }
}
