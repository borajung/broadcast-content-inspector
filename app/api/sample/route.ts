// 프레임 샘플링 API (이 단계 검증용).
// 로컬 영상 파일 경로를 받아 ffmpeg로 샘플링하고 결과(JSON)를 돌려준다.
// 진행 로그는 `npm run dev` 터미널(콘솔)에 출력된다.

import { NextResponse } from 'next/server';
import { stat } from 'node:fs/promises';
import { sampleVideo } from '@/lib/ffmpeg';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(req: Request) {
  let body: { videoPath?: string; intervalSec?: number; maxFrames?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 본문(JSON)을 읽지 못했습니다.' }, { status: 400 });
  }

  const videoPath = body.videoPath?.trim();
  if (!videoPath) {
    return NextResponse.json({ error: 'videoPath(영상 파일 경로)가 필요합니다.' }, { status: 400 });
  }

  try {
    const info = await stat(videoPath);
    if (!info.isFile()) {
      return NextResponse.json({ error: '해당 경로는 파일이 아닙니다.' }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: `파일을 찾을 수 없습니다: ${videoPath}` }, { status: 400 });
  }

  try {
    const result = await sampleVideo(videoPath, {
      intervalSec: body.intervalSec,
      maxFrames: body.maxFrames,
    });
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[sample] 오류:', message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
