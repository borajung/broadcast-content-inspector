// 음성 판정·통합 리포트 테스트 API (whisper 없이 자막을 직접 주입).
// POST { segments:[{start,end,text}], windowSec?, withImageDemo? }
//  - 자막을 윈도우로 묶어 gpt-5.5 로 §V(음성) 판정 → 통합 리포트(이미지 데모와 합쳐) 생성.

import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config } from '@/lib/config';
import { OUTPUT_ROOT } from '@/lib/ffmpeg';
import { judgeSegments } from '@/lib/judgeAudio';
import { windowSegments, type TranscriptSegment } from '@/lib/stt';
import { buildReport, writeReportFiles } from '@/lib/report';
import type { ReportFrameInput, ReportModels, VideoMeta } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(req: Request) {
  let body: { segments?: TranscriptSegment[]; windowSec?: number; withImageDemo?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: '요청 본문(JSON)을 읽지 못했습니다.' }, { status: 400 });
  }
  const segments = body.segments ?? [];
  if (segments.length === 0) {
    return NextResponse.json({ error: 'segments [{start,end,text}] 가 필요합니다.' }, { status: 400 });
  }

  const windows = windowSegments(segments, body.windowSec ?? config.audioWindowSec);
  const judged = await judgeSegments(windows.map((w) => w.text), undefined, () => {});

  const audioFrames: ReportFrameInput[] = windows.map((w, i) => ({
    source: 'audio',
    text: w.text,
    timecode: w.timecode,
    imagePath: null,
    detections: judged[i].detections,
    uncertain: judged[i].uncertain,
    parseFailed: judged[i].parseFailed,
    primaryModel: judged[i].model,
    primaryRaw: judged[i].raw,
    judgedAt: judged[i].judgedAt,
  }));

  const imageFrames: ReportFrameInput[] = body.withImageDemo
    ? [{ source: 'image', timecode: '00:00:02', imagePath: null, detections: [{ code: 'B1', category: 'B', grade: 'L2', blurred: false, reason: '데모 이미지 위반' }], primaryModel: config.primaryModel, primaryRaw: '{}' }]
    : [];

  const models: ReportModels = {
    primary: config.primaryModel, primarySnapshot: null,
    secondary: null, secondarySnapshot: null, secondaryUsed: false,
    rulesVersion: config.rulesVersion,
  };
  const video: VideoMeta = {
    fileName: 'audio-test', filePath: '', durationSec: 0, durationTimecode: '00:00:00',
    intervalSec: config.sampleIntervalSec, maxFrames: config.maxFrames, totalPossibleFrames: 0,
    sampledFrameCount: 0, evenlyResampled: false, samplingNote: '음성 판정 테스트',
  };

  const report = buildReport({
    video, models,
    processing: { startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() },
    frames: [...imageFrames, ...audioFrames],
  });
  const outputDir = path.join(OUTPUT_ROOT, `audiotest-${randomUUID()}`);
  const written = await writeReportFiles(outputDir, report);

  return NextResponse.json({
    written,
    verdict: report.verdict,
    frames: report.frames.map((f) => ({
      timecode: f.timecode, source: f.source, frameClass: f.frameClass,
      detections: f.detections.map((d) => `${d.category}·${d.code}(${d.grade})`),
      text: f.text,
    })),
  });
}
