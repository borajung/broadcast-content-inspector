// ffmpeg 기반 프레임 샘플링 (서버 전용).
// 시스템 ffmpeg 설치에 의존하지 않고 ffmpeg-static / ffprobe-static 번들 바이너리를 사용한다.

import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import ffmpegPath from 'ffmpeg-static';
import ffprobeStatic from 'ffprobe-static';
import { config } from './config';
import type { FrameSample, SamplingResult, VideoMeta } from './types';

const ffmpegBin = ffmpegPath as unknown as string | null;
const ffprobeBin = ffprobeStatic.path;

/** 산출물 루트: <cwd>/output */
export const OUTPUT_ROOT = path.join(process.cwd(), 'output');

/** 초 → "HH:MM:SS" 타임코드 */
export function secondsToTimecode(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}`;
}

function runProcess(
  bin: string,
  args: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d.toString()));
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

/** ffprobe로 영상 길이(초)를 구한다 */
export async function probeDurationSec(videoPath: string): Promise<number> {
  const { code, stdout, stderr } = await runProcess(ffprobeBin, [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'default=noprint_wrappers=1:nokey=1',
    videoPath,
  ]);
  const duration = Number.parseFloat(stdout.trim());
  if (code !== 0 || !Number.isFinite(duration)) {
    throw new Error(`ffprobe로 영상 길이를 읽지 못했습니다: ${stderr.trim() || stdout.trim()}`);
  }
  return duration;
}

/** 영상에 오디오 스트림이 있는지 확인한다 */
export async function hasAudioStream(videoPath: string): Promise<boolean> {
  const { stdout } = await runProcess(ffprobeBin, [
    '-v', 'error',
    '-select_streams', 'a',
    '-show_entries', 'stream=index',
    '-of', 'csv=p=0',
    videoPath,
  ]);
  return stdout.trim().length > 0;
}

/** 영상에서 오디오를 16kHz mono wav 로 추출한다(STT 입력용) */
export async function extractAudio(videoPath: string, outPath: string): Promise<void> {
  if (!ffmpegBin) {
    throw new Error('ffmpeg 바이너리를 찾지 못했습니다. `npm install` 로 ffmpeg-static을 설치하세요.');
  }
  const { code, stderr } = await runProcess(ffmpegBin, [
    '-i', videoPath,
    '-vn', // 비디오 제외
    '-ac', '1', // mono
    '-ar', '16000', // 16kHz
    '-y', outPath,
  ]);
  if (code !== 0) {
    throw new Error(`오디오 추출 실패: ${stderr.trim()}`);
  }
}

/**
 * 샘플링 지점(초) 목록을 계산한다.
 * - 기본: 0초부터 interval 간격.
 * - 상한 초과 시: 전체 구간에 고르게 분포하도록 maxFrames개로 균등 재샘플링.
 */
export function computeTimestamps(
  durationSec: number,
  intervalSec: number,
  maxFrames: number
): { stamps: number[]; evenlyResampled: boolean; totalPossibleFrames: number } {
  const base: number[] = [];
  for (let t = 0; t < durationSec; t += intervalSec) base.push(t);
  if (base.length === 0) base.push(0);

  if (base.length > maxFrames) {
    const even: number[] = [];
    for (let i = 0; i < maxFrames; i++) {
      even.push((durationSec * i) / maxFrames);
    }
    return { stamps: even, evenlyResampled: true, totalPossibleFrames: base.length };
  }
  return { stamps: base, evenlyResampled: false, totalPossibleFrames: base.length };
}

/** 지정 시점의 프레임 1장을 jpg로 추출한다 */
async function extractFrame(videoPath: string, sec: number, outPath: string): Promise<void> {
  if (!ffmpegBin) {
    throw new Error('ffmpeg 바이너리를 찾지 못했습니다. `npm install` 로 ffmpeg-static을 설치하세요.');
  }
  const { code, stderr } = await runProcess(ffmpegBin, [
    '-ss',
    sec.toFixed(3),
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-q:v',
    '2',
    '-y',
    outPath,
  ]);
  if (code !== 0) {
    throw new Error(`프레임 추출 실패(t=${sec}s): ${stderr.trim()}`);
  }
}

/**
 * 영상 1개를 프레임 샘플링한다.
 * 결과(타임코드·이미지 경로 목록 + 영상 메타)를 반환하고 output/<jobId>/ 에 저장한다.
 */
export async function sampleVideo(
  videoPath: string,
  opts?: { intervalSec?: number; maxFrames?: number }
): Promise<SamplingResult> {
  const intervalSec = opts?.intervalSec ?? config.sampleIntervalSec;
  const maxFrames = opts?.maxFrames ?? config.maxFrames;

  const startedAt = new Date().toISOString();
  const jobId = randomUUID();
  const fileName = path.basename(videoPath);

  const durationSec = await probeDurationSec(videoPath);
  const { stamps, evenlyResampled, totalPossibleFrames } = computeTimestamps(
    durationSec,
    intervalSec,
    maxFrames
  );

  const framesDir = path.join(OUTPUT_ROOT, jobId, 'frames');
  await mkdir(framesDir, { recursive: true });

  console.log(
    `[sample] 시작 job=${jobId} file="${fileName}" 길이=${secondsToTimecode(durationSec)}` +
      ` 간격=${intervalSec}s 상한=${maxFrames} → 추출 예정 ${stamps.length}장` +
      (evenlyResampled ? ` (상한 초과: ${totalPossibleFrames}→${stamps.length} 균등 재샘플링)` : '')
  );

  const frames: FrameSample[] = [];
  for (let i = 0; i < stamps.length; i++) {
    const sec = stamps[i];
    const timecode = secondsToTimecode(sec);
    const imageName = `frame_${String(i).padStart(4, '0')}_${timecode.replace(/:/g, '-')}.jpg`;
    const imagePath = path.join(framesDir, imageName);
    await extractFrame(videoPath, sec, imagePath);
    frames.push({ index: i, seconds: Number(sec.toFixed(3)), timecode, imagePath });
    console.log(`[sample]   ${i + 1}/${stamps.length}  ${timecode}  → ${imageName}`);
  }

  const samplingNote = `샘플링 간격 ${intervalSec}초 — 프레임 사이 구간은 미검사`;
  const meta: VideoMeta = {
    fileName,
    filePath: videoPath,
    durationSec,
    durationTimecode: secondsToTimecode(durationSec),
    intervalSec,
    maxFrames,
    totalPossibleFrames,
    sampledFrameCount: frames.length,
    evenlyResampled,
    samplingNote,
  };

  const finishedAt = new Date().toISOString();
  const result: SamplingResult = { jobId, meta, frames, startedAt, finishedAt };

  await writeFile(
    path.join(OUTPUT_ROOT, jobId, 'sampling.json'),
    JSON.stringify(result, null, 2),
    'utf-8'
  );
  console.log(`[sample] 완료 job=${jobId} 저장=${path.join(OUTPUT_ROOT, jobId)}`);

  return result;
}
