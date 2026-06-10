// 음성→텍스트 (faster-whisper, 서버 전용). Python 스크립트를 자식 프로세스로 실행한다.

import { spawn } from 'node:child_process';
import path from 'node:path';
import { config } from './config';
import { secondsToTimecode } from './ffmpeg';

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

export interface AudioWindow {
  index: number;
  start: number;
  end: number;
  timecode: string;
  text: string;
}

/** faster-whisper 로 오디오를 자막 세그먼트로 변환 */
export async function transcribeAudio(
  audioPath: string
): Promise<{ language?: string; duration?: number; segments: TranscriptSegment[] }> {
  const script = path.join(process.cwd(), 'scripts', 'transcribe.py');
  const args = [script, audioPath, config.sttModel, config.sttLanguage, config.sttComputeType];

  return new Promise((resolve, reject) => {
    const child = spawn(config.pythonCmd, args);
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (err += d.toString()));
    child.on('error', (e) =>
      reject(new Error(`STT 실행 실패(${config.pythonCmd}): ${e.message}. Python/ faster-whisper 설치를 확인하세요.`))
    );
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`STT 종료코드 ${code}: ${err.trim().split('\n').slice(-3).join(' ')}`));
        return;
      }
      try {
        const line = out.trim().split('\n').filter(Boolean).pop() ?? '{}';
        const json = JSON.parse(line);
        if (json.error) throw new Error(json.error);
        resolve(json);
      } catch (e) {
        reject(new Error(`STT 출력 파싱 실패: ${(e as Error).message} / 앞부분: ${out.slice(0, 200)}`));
      }
    });
  });
}

/** 자막 세그먼트를 N초 윈도우로 묶는다(판정 호출 수·비용 절감) */
export function windowSegments(
  segments: TranscriptSegment[],
  windowSec = config.audioWindowSec
): AudioWindow[] {
  const groups: { start: number; end: number; text: string }[] = [];
  let cur: { start: number; end: number; text: string } | null = null;
  for (const s of segments) {
    const text = s.text.trim();
    if (!text) continue;
    if (!cur || s.start - cur.start >= windowSec) {
      if (cur) groups.push(cur);
      cur = { start: s.start, end: s.end, text };
    } else {
      cur.end = s.end;
      cur.text += ' ' + text;
    }
  }
  if (cur) groups.push(cur);
  return groups.map((g, i) => ({
    index: i,
    start: g.start,
    end: g.end,
    timecode: secondsToTimecode(g.start),
    text: g.text.trim(),
  }));
}
