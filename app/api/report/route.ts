// 결과 출력 테스트 API (실제 모델 호출 없음).
//  - { demo: true } : 기존에 추출해 둔 실제 프레임 이미지로 가짜 판정 세트를 만들어
//                     report.json / violations.csv / 위반 이미지 복사까지 수행.
//  - { frames:[ReportFrameInput], video?, models? } : 직접 데이터 투입.

import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { config } from '@/lib/config';
import { OUTPUT_ROOT } from '@/lib/ffmpeg';
import { buildReport, writeReportFiles } from '@/lib/report';
import type { ReportFrameInput, ReportModels, VideoMeta } from '@/lib/types';

export const runtime = 'nodejs';

const DEFAULT_MODELS: ReportModels = {
  primary: config.primaryModel,
  primarySnapshot: null,
  secondary: config.secondaryEnabled ? config.secondaryModel : null,
  secondarySnapshot: null,
  secondaryUsed: false,
  rulesVersion: config.rulesVersion,
};

/** 기존 output 하위 각 작업폴더의 frames 폴더에서 실제 프레임 jpg 경로를 최대 limit개 모은다. */
async function findRealFrames(limit: number): Promise<string[]> {
  const found: string[] = [];
  let jobs: string[] = [];
  try {
    jobs = await readdir(OUTPUT_ROOT);
  } catch {
    return found;
  }
  for (const job of jobs) {
    const framesDir = path.join(OUTPUT_ROOT, job, 'frames');
    try {
      const files = (await readdir(framesDir)).filter((f) => f.endsWith('.jpg')).sort();
      for (const f of files) {
        found.push(path.join(framesDir, f));
        if (found.length >= limit) return found;
      }
    } catch {
      /* frames 폴더 없음 */
    }
  }
  return found;
}

function demoFrames(images: string[]): ReportFrameInput[] {
  // 이미지가 모자라면 순환 사용(복사 시 index 접두어로 이름 충돌 방지)
  const img = (i: number): string | null => (images.length ? images[i % images.length] : null);
  const raw = (obj: unknown) => JSON.stringify(obj);
  const model = config.primaryModel;
  const at = '2026-06-10T06:00:00.000Z';

  return [
    { timecode: '00:00:00', imagePath: img(0), detections: [], primaryModel: model, primaryRaw: raw({ uncertain: false, detections: [] }), judgedAt: at },
    {
      timecode: '00:00:05', imagePath: img(1),
      detections: [{ code: 'B2', category: 'B', grade: 'L3', blurred: false, reason: '유혈 묘사' }],
      primaryModel: model, primaryRaw: raw({ uncertain: false, detections: [{ code: 'B2', category: 'B', grade: 'L3', blurred: false, reason: '유혈 묘사' }] }), judgedAt: at,
    },
    {
      timecode: '00:00:10', imagePath: img(2),
      detections: [{ code: 'C1', category: 'C', grade: 'L1', blurred: false, reason: '음주 장면' }],
      primaryModel: model, primaryRaw: raw({ uncertain: false, detections: [{ code: 'C1', category: 'C', grade: 'L1', blurred: false, reason: '음주 장면' }] }), judgedAt: at,
    },
    {
      timecode: '00:00:15', imagePath: img(3), uncertain: true,
      detections: [{ code: 'A1', category: 'A', grade: 'L2', blurred: false, reason: '노출 의심(불확실)' }],
      primaryModel: model, primaryRaw: raw({ uncertain: true, detections: [{ code: 'A1', category: 'A', grade: 'L2', blurred: false, reason: '노출 의심(불확실)' }] }), judgedAt: at,
    },
    {
      timecode: '00:00:20', imagePath: img(4), parseFailed: true,
      detections: [],
      primaryModel: model, primaryRaw: '이것은 JSON이 아닙니다(파싱 실패 재현)', judgedAt: at,
    },
  ];
}

function demoMeta(frameCount: number): VideoMeta {
  const intervalSec = config.sampleIntervalSec;
  return {
    fileName: 'demo.mp4',
    filePath: 'D:\\demo\\demo.mp4',
    durationSec: 25,
    durationTimecode: '00:00:25',
    intervalSec,
    maxFrames: config.maxFrames,
    totalPossibleFrames: frameCount,
    sampledFrameCount: frameCount,
    evenlyResampled: false,
    samplingNote: `샘플링 간격 ${intervalSec}초 — 프레임 사이 구간은 미검사`,
  };
}

export async function POST(req: Request) {
  let body: {
    demo?: boolean;
    frames?: ReportFrameInput[];
    video?: VideoMeta;
    models?: ReportModels;
    clipThreshold?: number;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 본문(JSON)을 읽지 못했습니다.' }, { status: 400 });
  }

  const startedAt = new Date().toISOString();

  let frames: ReportFrameInput[];
  let video: VideoMeta;
  let models: ReportModels;

  if (body.demo) {
    const images = await findRealFrames(5);
    frames = demoFrames(images);
    video = demoMeta(frames.length);
    models = DEFAULT_MODELS;
    console.log(`[report] demo 모드: 실제 프레임 이미지 ${images.length}장 사용`);
  } else if (Array.isArray(body.frames)) {
    frames = body.frames;
    video = body.video ?? demoMeta(frames.length);
    models = body.models ?? DEFAULT_MODELS;
  } else {
    return NextResponse.json({ error: 'demo:true 또는 frames 배열이 필요합니다.' }, { status: 400 });
  }

  const finishedAt = new Date().toISOString();
  const report = buildReport({ video, models, processing: { startedAt, finishedAt }, frames, clipThreshold: body.clipThreshold });

  const outputDir = path.join(OUTPUT_ROOT, `report-${randomUUID()}`);
  const written = await writeReportFiles(outputDir, report);
  console.log(`[report] 저장 완료: ${written.outputDir} (위반 ${written.violationRows}행, 이미지 ${written.copiedImages}장 복사)`);

  return NextResponse.json({
    written,
    verdict: report.verdict,
    frameClasses: report.frames.map((f) => ({ index: f.index, timecode: f.timecode, frameClass: f.frameClass })),
  });
}
