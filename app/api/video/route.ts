// 결과 화면 플레이어용 영상 스트리밍. Range 요청을 지원해 타임코드 seek 가 가능하다.
// /api/video?job=<jobId> — 해당 작업의 원본 영상(sampling.json meta.filePath)을 스트리밍.

import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { OUTPUT_ROOT } from '@/lib/ffmpeg';

export const runtime = 'nodejs';

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.ts': 'video/mp2t', '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg',
};

export async function GET(req: Request) {
  const url = new URL(req.url);
  const job = url.searchParams.get('job');
  if (!job) return new Response('job 파라미터가 필요합니다.', { status: 400 });

  // 경로 탈출 방지: job 은 output 하위 폴더명만 허용
  const jobDir = path.resolve(OUTPUT_ROOT, job);
  if (path.dirname(jobDir) !== path.resolve(OUTPUT_ROOT)) {
    return new Response('허용되지 않은 job 입니다.', { status: 403 });
  }

  let videoPath: string;
  try {
    const sampling = JSON.parse(await readFile(path.join(jobDir, 'sampling.json'), 'utf-8'));
    videoPath = sampling.meta.filePath;
  } catch {
    return new Response('작업 정보를 찾을 수 없습니다.', { status: 404 });
  }

  let size: number;
  try {
    size = (await stat(videoPath)).size;
  } catch {
    return new Response('영상 파일을 찾을 수 없습니다.', { status: 404 });
  }

  const type = MIME[path.extname(videoPath).toLowerCase()] ?? 'application/octet-stream';
  const range = req.headers.get('range');

  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    const start = m && m[1] ? parseInt(m[1], 10) : 0;
    const end = m && m[2] ? parseInt(m[2], 10) : size - 1;
    if (start >= size || end >= size || start > end) {
      return new Response('Range Not Satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    }
    const nodeStream = createReadStream(videoPath, { start, end });
    const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;
    return new Response(webStream, {
      status: 206,
      headers: {
        'Content-Type': type,
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1),
        'Cache-Control': 'no-store',
      },
    });
  }

  const nodeStream = createReadStream(videoPath);
  const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;
  return new Response(webStream, {
    headers: {
      'Content-Type': type,
      'Accept-Ranges': 'bytes',
      'Content-Length': String(size),
      'Cache-Control': 'no-store',
    },
  });
}
