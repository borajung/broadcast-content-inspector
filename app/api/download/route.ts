// 결과 다운로드: report.json / violations.csv / 위반 이미지 ZIP.
// /api/download?job=<jobId>&type=report|csv|images

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { OUTPUT_ROOT } from '@/lib/ffmpeg';
import { makeZip, type ZipEntry } from '@/lib/zip';

export const runtime = 'nodejs';

function resolveJobDir(job: string | null): string | null {
  if (!job) return null;
  const jobDir = path.resolve(OUTPUT_ROOT, job);
  if (path.dirname(jobDir) !== path.resolve(OUTPUT_ROOT)) return null;
  return jobDir;
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const jobDir = resolveJobDir(url.searchParams.get('job'));
  const type = url.searchParams.get('type');
  if (!jobDir) return new Response('잘못된 job 입니다.', { status: 400 });

  try {
    if (type === 'report') {
      const data = await readFile(path.join(jobDir, 'report.json'));
      return new Response(new Uint8Array(data), {
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="report.json"' },
      });
    }
    if (type === 'csv') {
      const data = await readFile(path.join(jobDir, 'violations.csv'));
      return new Response(new Uint8Array(data), {
        headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="violations.csv"' },
      });
    }
    if (type === 'images') {
      const dir = path.join(jobDir, 'violations');
      const files = (await readdir(dir)).filter((f) => f.endsWith('.jpg')).sort();
      const entries: ZipEntry[] = [];
      for (const f of files) entries.push({ name: f, data: await readFile(path.join(dir, f)) });
      const zip = makeZip(entries);
      return new Response(new Uint8Array(zip), {
        headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="violation_frames.zip"' },
      });
    }
    return new Response('type 은 report|csv|images 중 하나여야 합니다.', { status: 400 });
  } catch {
    return new Response('파일을 찾을 수 없습니다.', { status: 404 });
  }
}
