// 전체 검수 파이프라인 (서버 전용): 샘플링 → 1차 판정 → 분류 → (2차 재판정) → 리포트.
// 기존 모듈(ffmpeg/judge/classify/report)을 그대로 조립한다. 분류·보정·판정 로직은 바꾸지 않는다.

import path from 'node:path';
import pLimit from 'p-limit';
import { config } from './config';
import { OUTPUT_ROOT, extractAudio, hasAudioStream, sampleVideo } from './ffmpeg';
import { judgeFrame } from './judge';
import { judgeSegments } from './judgeAudio';
import { transcribeAudio, windowSegments } from './stt';
import { classifyFrames } from './classify';
import { buildReport, writeReportFiles, type WriteReportResult } from './report';
import type {
  FrameJudgement,
  JudgementInput,
  Report,
  ReportFrameInput,
  ReportModels,
} from './types';

export type ProgressEvent =
  | { type: 'stage'; stage: 'sampling' | 'primary' | 'secondary' | 'audio_extract' | 'audio_stt' | 'audio_judge' | 'report'; message: string }
  | { type: 'progress'; stage: 'primary' | 'secondary' | 'audio'; done: number; total: number }
  | { type: 'meta'; total: number; durationTimecode: string; fileName: string };

export interface UiFrame {
  index: number;
  source: 'image' | 'audio'; // 출처
  text: string | null; // 음성: 발화 텍스트
  timecode: string;
  seconds: number;
  frameClass: string;
  baseClass: string;
  detections: { code: string; category: string; grade: string; blurred: boolean; reason: string }[];
  corrections: { type: string; code: string; from: string; to: string; note: string }[];
  reviewReasons: string[];
  inReviewQueue: boolean;
  captureImagePath: string;
  firstPassClass: string; // 1차 분류
  secondaryApplied: boolean; // 2차 재판정 대상이었는지
  secondaryChanged: boolean; // 2차로 분류가 바뀌었는지(검토필요 → 정상/L1~L3)
}

export interface PipelineResult {
  jobId: string;
  outputDir: string;
  written: WriteReportResult;
  report: Report;
  ui: {
    verdict: string;
    verdictLabel: string;
    counts: Record<string, number>;
    reviewPendingCount: number;
    reviewQueueCount: number;
    secondaryUsed: boolean;
    audioUsed: boolean;
    sttModel: string | null;
    video: { fileName: string; durationTimecode: string; samplingNote: string; intervalSec: number; sampledFrameCount: number };
    frames: UiFrame[];
  };
}

/** 동시 실행 제한 하에 프레임들을 판정하며 진행률 콜백을 호출. timeoutMs 지정 시 요청 타임아웃 적용(2차용). */
async function judgeBatch(
  paths: string[],
  model: string,
  onEach: (done: number, total: number) => void,
  timeoutMs?: number
): Promise<FrameJudgement[]> {
  const limit = pLimit(Math.max(1, config.concurrency));
  let done = 0;
  return Promise.all(
    paths.map((p) =>
      limit(async () => {
        const j = await judgeFrame(p, { model, timeoutMs });
        done++;
        onEach(done, paths.length);
        return j;
      })
    )
  );
}

export async function runPipeline(
  videoPath: string,
  onProgress: (e: ProgressEvent) => void
): Promise<PipelineResult> {
  const startedAt = new Date().toISOString();

  // 1) 샘플링
  onProgress({ type: 'stage', stage: 'sampling', message: '프레임 샘플링 중…' });
  const sampling = await sampleVideo(videoPath);
  const frames = sampling.frames;
  onProgress({
    type: 'meta',
    total: frames.length,
    durationTimecode: sampling.meta.durationTimecode,
    fileName: sampling.meta.fileName,
  });

  // 2) 1차 판정
  onProgress({ type: 'stage', stage: 'primary', message: '1차 판정 중…' });
  const primary = await judgeBatch(frames.map((f) => f.imagePath), config.primaryModel, (done, total) =>
    onProgress({ type: 'progress', stage: 'primary', done, total })
  );

  // 1차 결과로 분류 → 검토필요 프레임 식별
  const toInputs = (judgements: FrameJudgement[]): JudgementInput[] =>
    frames.map((f, i) => ({
      index: i,
      imagePath: f.imagePath,
      timecode: f.timecode,
      uncertain: judgements[i].uncertain,
      parseFailed: judgements[i].parseFailed,
      detections: judgements[i].detections,
    }));

  const verdict1 = classifyFrames(toInputs(primary));

  // 3) 2차 재판정 (검토필요 프레임만, 토글)
  const secondaryByIndex = new Map<number, FrameJudgement>();
  const reviewIdx = verdict1.frames.filter((f) => f.frameClass === '검토필요').map((f) => f.index);
  let secondaryUsed = false;
  if (config.secondaryEnabled && reviewIdx.length > 0) {
    secondaryUsed = true;
    onProgress({ type: 'stage', stage: 'secondary', message: `2차 재판정 중… (검토필요 ${reviewIdx.length}건)` });
    const subPaths = reviewIdx.map((i) => frames[i].imagePath);
    // 2차는 응답이 수 분 걸릴 수 있어 넉넉한 타임아웃을 둔다.
    const sub = await judgeBatch(
      subPaths,
      config.secondaryModel,
      (done, total) => onProgress({ type: 'progress', stage: 'secondary', done, total }),
      config.secondaryTimeoutMs
    );
    reviewIdx.forEach((idx, k) => secondaryByIndex.set(idx, sub[k]));
  } else {
    onProgress({ type: 'stage', stage: 'secondary', message: config.secondaryEnabled ? '2차 재판정 대상 없음' : '2차 재판정 비활성' });
  }

  // 최종 판정 = 2차가 있으면 2차, 없으면 1차
  const finalJudge = (i: number): FrameJudgement => secondaryByIndex.get(i) ?? primary[i];

  // 4) 이미지 리포트 입력 구성 (출처 image)
  const imageReportFrames: ReportFrameInput[] = frames.map((f, i) => {
    const fin = finalJudge(i);
    const sec = secondaryByIndex.get(i);
    return {
      source: 'image',
      timecode: f.timecode,
      imagePath: f.imagePath,
      detections: fin.detections,
      uncertain: fin.uncertain,
      parseFailed: fin.parseFailed,
      primaryModel: primary[i].model,
      primaryRaw: primary[i].raw,
      secondaryModel: sec ? sec.model : null,
      secondaryRaw: sec ? sec.raw : null,
      judgedAt: fin.judgedAt,
    };
  });
  const imageSeconds = frames.map((f) => f.seconds);

  // 5) 음성(오디오) 검사 — 이미지와 별개로 얹는다 (토글). 실패해도 이미지 결과는 유지.
  const audioReportFrames: ReportFrameInput[] = [];
  const audioSeconds: number[] = [];
  let audioUsed = false;
  if (config.audioEnabled) {
    const has = await hasAudioStream(videoPath).catch(() => false);
    if (has) {
      try {
        onProgress({ type: 'stage', stage: 'audio_extract', message: '오디오 추출 중…' });
        const audioPath = path.join(OUTPUT_ROOT, sampling.jobId, 'audio.wav');
        await extractAudio(videoPath, audioPath);

        onProgress({ type: 'stage', stage: 'audio_stt', message: `음성→텍스트 변환 중… (faster-whisper ${config.sttModel}, 수 분 걸릴 수 있음)` });
        const tr = await transcribeAudio(audioPath);
        const windows = windowSegments(tr.segments);

        onProgress({ type: 'stage', stage: 'audio_judge', message: `음성 판정 중… (${windows.length}구간)` });
        const judged = await judgeSegments(
          windows.map((w) => w.text),
          undefined,
          (done, total) => onProgress({ type: 'progress', stage: 'audio', done, total })
        );

        windows.forEach((w, i) => {
          audioReportFrames.push({
            source: 'audio',
            text: w.text,
            timecode: w.timecode,
            imagePath: null,
            detections: judged[i].detections,
            uncertain: judged[i].uncertain,
            parseFailed: judged[i].parseFailed,
            primaryModel: judged[i].model,
            primaryRaw: judged[i].raw,
            secondaryModel: null,
            secondaryRaw: null,
            judgedAt: judged[i].judgedAt,
          });
          audioSeconds.push(w.start);
        });
        audioUsed = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[pipeline] 음성 검사 실패:', msg);
        onProgress({ type: 'stage', stage: 'audio_stt', message: `음성 검사 건너뜀: ${msg}` });
      }
    } else {
      onProgress({ type: 'stage', stage: 'audio_stt', message: '오디오 트랙 없음 — 음성 검사 생략' });
    }
  }

  // 6) 통합 리포트(이미지+음성) + 파일 출력
  onProgress({ type: 'stage', stage: 'report', message: '리포트 생성 중…' });
  const combinedFrames = [...imageReportFrames, ...audioReportFrames];
  const N = imageReportFrames.length; // report.frames 앞쪽 N개 = 이미지

  const finishedAt = new Date().toISOString();
  const models: ReportModels = {
    primary: config.primaryModel,
    primarySnapshot: null,
    secondary: config.secondaryEnabled ? config.secondaryModel : null,
    secondarySnapshot: null,
    secondaryUsed,
    rulesVersion: config.rulesVersion,
  };

  const report = buildReport({
    video: sampling.meta,
    models,
    processing: { startedAt, finishedAt },
    frames: combinedFrames,
  });

  const outputDir = path.join(OUTPUT_ROOT, sampling.jobId);
  const written = await writeReportFiles(outputDir, report);

  // UI 프레임 (report.frames 기준: 앞 N개 이미지, 이후 음성). 타임라인 순 정렬.
  const inQueue = (cls: string) => cls === '검토필요' || cls === 'L3' || cls === 'L2';
  const uiFrames: UiFrame[] = report.frames.map((r, i) => {
    if (i < N) {
      const secondaryApplied = secondaryByIndex.has(i);
      return {
        index: i,
        source: 'image' as const,
        text: null,
        timecode: r.timecode ?? '',
        seconds: imageSeconds[i],
        frameClass: r.frameClass,
        baseClass: r.baseClass,
        detections: r.detections,
        corrections: r.corrections,
        reviewReasons: r.reviewReasons,
        inReviewQueue: inQueue(r.frameClass),
        captureImagePath: r.imagePath ?? '',
        firstPassClass: verdict1.frames[i].frameClass,
        secondaryApplied,
        secondaryChanged: secondaryApplied && r.frameClass !== '검토필요',
      };
    }
    const j = i - N;
    return {
      index: i,
      source: 'audio' as const,
      text: r.text,
      timecode: r.timecode ?? '',
      seconds: audioSeconds[j],
      frameClass: r.frameClass,
      baseClass: r.baseClass,
      detections: r.detections,
      corrections: r.corrections,
      reviewReasons: r.reviewReasons,
      inReviewQueue: inQueue(r.frameClass),
      captureImagePath: '',
      firstPassClass: r.frameClass,
      secondaryApplied: false,
      secondaryChanged: false,
    };
  });
  uiFrames.sort((a, b) => a.seconds - b.seconds);

  return {
    jobId: sampling.jobId,
    outputDir,
    written,
    report,
    ui: {
      verdict: report.verdict.verdict,
      verdictLabel: report.verdict.verdictLabel,
      counts: report.verdict.counts,
      reviewPendingCount: report.verdict.reviewPendingCount,
      reviewQueueCount: report.verdict.reviewQueueCount,
      secondaryUsed,
      audioUsed,
      sttModel: audioUsed ? config.sttModel : null,
      video: {
        fileName: sampling.meta.fileName,
        durationTimecode: sampling.meta.durationTimecode,
        samplingNote: sampling.meta.samplingNote,
        intervalSec: sampling.meta.intervalSec,
        sampledFrameCount: sampling.meta.sampledFrameCount,
      },
      frames: uiFrames,
    },
  };
}
