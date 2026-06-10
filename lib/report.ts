// 결과 출력 (서버 전용): report.json + violations.csv + 위반 프레임 이미지 모음.
// 입력: 프레임별 (샘플링 + 판정) 결합 정보 + 영상 메타 + 모델 정보 + 처리 시각.

import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { classifyFrames } from './classify';
import type {
  JudgementInput,
  Report,
  ReportFrameInput,
  ReportFrameRecord,
  ReportModels,
  VideoMeta,
} from './types';

export interface BuildReportParams {
  video: VideoMeta;
  models: ReportModels;
  processing: { startedAt: string; finishedAt: string };
  frames: ReportFrameInput[];
  clipThreshold?: number;
}

/** 분류·종합판정을 돌리고 report 객체를 조립한다(파일 쓰기는 하지 않음). */
export function buildReport(params: BuildReportParams): Report {
  const judgementInputs: JudgementInput[] = params.frames.map((f, i) => ({
    index: i,
    imagePath: f.imagePath ?? null,
    timecode: f.timecode ?? null,
    uncertain: f.uncertain ?? null,
    parseFailed: f.parseFailed ?? false,
    detections: f.detections ?? [],
  }));

  const verdict = classifyFrames(judgementInputs, { clipThreshold: params.clipThreshold });

  const frames: ReportFrameRecord[] = verdict.frames.map((c, i) => {
    const src = params.frames[i];
    return {
      index: c.index,
      timecode: c.timecode,
      imagePath: c.imagePath,
      violationImagePath: null, // 파일 쓰기 단계에서 채움
      frameClass: c.frameClass,
      baseClass: c.baseClass,
      reason: c.reason,
      detections: c.detections,
      corrections: c.corrections,
      reviewReasons: c.reviewReasons,
      uncertain: c.uncertain,
      parseFailed: c.parseFailed,
      primaryModel: src.primaryModel ?? null,
      primaryRaw: src.primaryRaw ?? null,
      secondaryModel: src.secondaryModel ?? null,
      secondaryRaw: src.secondaryRaw ?? null,
      judgedAt: src.judgedAt ?? null,
    };
  });

  return {
    schemaVersion: '1.0.0',
    video: params.video,
    models: params.models,
    processing: params.processing,
    verdict: {
      verdict: verdict.verdict,
      verdictLabel: verdict.verdictLabel,
      counts: verdict.counts,
      reviewPendingCount: verdict.reviewPendingCount,
      reviewQueueCount: verdict.reviewQueueCount,
      reviewQueue: verdict.reviewQueue,
    },
    frames,
  };
}

function csvField(value: string): string {
  // 따옴표로 감싸고 내부 따옴표는 두 번으로 이스케이프
  return `"${value.replace(/"/g, '""')}"`;
}

/** violations.csv 문자열 생성 (정상 외 프레임만). UTF-8 BOM 포함. */
export function buildViolationsCsv(report: Report): string {
  const header = ['타임코드', '최종등급', '카테고리', '검출코드', '사유', '캡처이미지경로'];
  const rows: string[][] = [];

  for (const f of report.frames) {
    if (f.frameClass === '정상') continue;
    const capturePath = f.violationImagePath ?? f.imagePath ?? '';
    if (f.detections.length > 0) {
      for (const d of f.detections) {
        rows.push([f.timecode ?? '', f.frameClass, d.category, d.code, d.reason, capturePath]);
      }
    } else {
      // 검출 없는 검토필요(uncertain/파싱실패) 프레임
      rows.push([f.timecode ?? '', f.frameClass, '', '', f.reviewReasons.join('; ') || f.reason, capturePath]);
    }
  }

  const lines = [header, ...rows].map((cols) => cols.map(csvField).join(','));
  return '﻿' + lines.join('\r\n') + '\r\n'; // BOM + CRLF (엑셀 호환)
}

export interface WriteReportResult {
  outputDir: string;
  reportPath: string;
  csvPath: string;
  violationsDir: string;
  copiedImages: number;
  violationRows: number;
}

/**
 * report.json / violations.csv / 위반 이미지 모음을 outputDir에 저장한다.
 * 위반 이미지를 먼저 복사해 경로를 확정한 뒤 json/csv를 써서 경로를 일치시킨다.
 */
export async function writeReportFiles(
  outputDir: string,
  report: Report
): Promise<WriteReportResult> {
  await mkdir(outputDir, { recursive: true });
  const violationsDir = path.join(outputDir, 'violations');
  await mkdir(violationsDir, { recursive: true });

  // 1) 위반(정상 외) 프레임 이미지 복사 + 경로 확정
  let copiedImages = 0;
  for (const f of report.frames) {
    if (f.frameClass === '정상' || !f.imagePath) continue;
    const base = `${String(f.index).padStart(4, '0')}_${path.basename(f.imagePath)}`;
    const dest = path.join(violationsDir, base);
    try {
      await copyFile(f.imagePath, dest);
      f.violationImagePath = dest;
      copiedImages++;
    } catch {
      // 원본 이미지가 없으면 경로만 비워두고 계속(테스트/가짜 데이터 대비)
      f.violationImagePath = null;
    }
  }

  // 2) report.json (이미지 경로 확정 후)
  const reportPath = path.join(outputDir, 'report.json');
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf-8');

  // 3) violations.csv (UTF-8 BOM)
  const csv = buildViolationsCsv(report);
  const csvPath = path.join(outputDir, 'violations.csv');
  await writeFile(csvPath, csv, 'utf-8');

  const violationRows = report.frames.filter((f) => f.frameClass !== '정상').length;
  return { outputDir, reportPath, csvPath, violationsDir, copiedImages, violationRows };
}
