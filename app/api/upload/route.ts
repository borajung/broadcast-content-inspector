// 영상 업로드: 디스크에 저장하고 길이/용량을 돌려준다.
// (대용량 영상은 업로드 대신 로컬 경로 입력 방식을 쓸 수 있다 — /api/inspect 가 videoPath 를 직접 받음)

import { NextResponse } from 'next/server';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { OUTPUT_ROOT, probeDurationSec, secondsToTimecode } from '@/lib/ffmpeg';

export const runtime = 'nodejs';
export const maxDuration = 300;

const VIDEO_EXT = ['.mp4', '.mov', '.mkv', '.avi', '.webm', '.m4v', '.mpg', '.mpeg', '.wmv', '.flv', '.ts'];

export async function POST(req: Request) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: '업로드 본문을 읽지 못했습니다.' }, { status: 400 });
  }
  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: '영상 파일이 필요합니다.' }, { status: 400 });
  }

  const ext = path.extname(file.name).toLowerCase();
  const isVideo = file.type.startsWith('video/') || VIDEO_EXT.includes(ext);
  if (!isVideo) {
    return NextResponse.json({ error: '영상 파일 형식만 업로드할 수 있습니다.' }, { status: 415 });
  }

  const uploadsDir = path.join(OUTPUT_ROOT, '_uploads');
  await mkdir(uploadsDir, { recursive: true });
  const safeName = file.name.replace(/[^\w.\-가-힣]/g, '_');
  const videoPath = path.join(uploadsDir, `${randomUUID()}_${safeName}`);

  const buf = Buffer.from(await file.arrayBuffer());
  await writeFile(videoPath, buf);

  let durationSec = 0;
  try {
    durationSec = await probeDurationSec(videoPath);
  } catch {
    return NextResponse.json({ error: '영상 길이를 읽지 못했습니다(유효한 영상인지 확인).' }, { status: 422 });
  }

  return NextResponse.json({
    videoPath,
    fileName: file.name,
    sizeBytes: buf.length,
    durationSec,
    durationTimecode: secondsToTimecode(durationSec),
  });
}
