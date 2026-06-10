// 프레임 1장 → gpt-5.5(vision) → 금칙기준.md 스키마 JSON 판정 (서버 전용).
// 분류/보정/종합판정은 여기서 하지 않는다. 단, JSON 파싱이 끝내 실패하면
// 해당 프레임을 '검토필요'로 표시한다(절대 '정상' 처리하지 않음).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import OpenAI from 'openai';
import pLimit from 'p-limit';
import { config } from './config';
import type { FrameDetection, FrameJudgement } from './types';

// ── structured output(JSON) 강제용 응답 스키마 ───────────────
// 금칙기준.md §6 응답 스키마와 동일하게 형식을 강제한다.
export const RESPONSE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['uncertain', 'detections'],
  properties: {
    uncertain: { type: 'boolean' },
    detections: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'category', 'grade', 'blurred', 'reason'],
        properties: {
          code: { type: 'string' },
          category: { type: 'string', enum: ['A', 'B', 'C', 'D', 'E', 'F'] },
          grade: { type: 'string', enum: ['L1', 'L2', 'L3', '검토필요'] },
          blurred: { type: 'boolean' },
          reason: { type: 'string' },
        },
      },
    },
  },
} as const;

// 판정 기준(금칙기준.md) 본문은 한 번만 읽어 캐시한다.
let rulesCache: string | null = null;
async function loadRules(): Promise<string> {
  if (rulesCache === null) {
    rulesCache = await readFile(path.join(process.cwd(), config.rulesPath), 'utf-8');
  }
  return rulesCache;
}

async function buildSystemPrompt(): Promise<string> {
  const rules = await loadRules();
  return [
    '당신은 방송 콘텐츠 심의 보조 도구입니다. 정지 프레임(이미지) 1장을 아래 기준표로 판정합니다.',
    '규칙:',
    '- 반드시 지정된 JSON 스키마 형식으로만 출력하세요. 설명·인사말·코드펜스 금지.',
    '- 검출 요소가 없으면 detections를 빈 배열 []로 두세요.',
    '- 화질·가림 등으로 확신할 수 없으면 uncertain을 true로 두세요.',
    '- 블러/모자이크는 blurred로만 보고하고 등급(grade)을 내리지 마세요(보정은 후처리).',
    '- 각 코드의 grade 기본값은 기준표를 따르세요.',
    '',
    '=== 판정 기준 (rules/금칙기준.md) ===',
    rules,
  ].join('\n');
}

/** 판정 1회 호출의 추상화 — 테스트(mock) 주입을 위해 분리한다. */
export type RawResponder = (
  imageDataUrl: string,
  model: string,
  attempt: number
) => Promise<string>;

let _openai: OpenAI | null = null;
function getOpenAI(): OpenAI {
  if (!_openai) {
    if (!config.openaiApiKey) {
      throw new Error('OPENAI_API_KEY가 설정되지 않았습니다(.env 확인).');
    }
    _openai = new OpenAI({ apiKey: config.openaiApiKey });
  }
  return _openai;
}

/** 실제 OpenAI vision 호출 (structured output). timeoutMs 지정 시 요청 타임아웃 적용(2차용). */
export function makeOpenAIResponder(timeoutMs?: number): RawResponder {
  return async (imageDataUrl, model) => {
    const system = await buildSystemPrompt();
    const res = await getOpenAI().chat.completions.create(
      {
        model,
        messages: [
          { role: 'system', content: system },
          {
            role: 'user',
            content: [
              { type: 'text', text: '이 프레임을 기준표에 따라 판정하고 JSON으로만 출력하세요.' },
              { type: 'image_url', image_url: { url: imageDataUrl } },
            ],
          },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'frame_judgement',
            strict: true,
            schema: RESPONSE_JSON_SCHEMA as unknown as Record<string, unknown>,
          },
        },
      },
      timeoutMs ? { timeout: timeoutMs } : undefined
    );
    return res.choices[0]?.message?.content ?? '';
  };
}

/** 기본 응답기(타임아웃 미지정 = SDK 기본) */
export const openAIResponder: RawResponder = makeOpenAIResponder();

const VALID_GRADES = new Set(['L1', 'L2', 'L3', '검토필요']);
// A~F: 이미지 코드, V: 음성(발화) 코드
const VALID_CATEGORIES = new Set(['A', 'B', 'C', 'D', 'E', 'F', 'V']);

/** raw 문자열을 파싱·검증한다. 형식이 어긋나면 ok:false. */
export function parseJudgement(
  raw: string
): { ok: true; uncertain: boolean; detections: FrameDetection[] } | { ok: false; error: string } {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'JSON.parse 실패' };
  }
  if (typeof obj !== 'object' || obj === null) return { ok: false, error: '객체가 아님' };
  const o = obj as Record<string, unknown>;
  if (typeof o.uncertain !== 'boolean') return { ok: false, error: 'uncertain 누락/형식 오류' };
  if (!Array.isArray(o.detections)) return { ok: false, error: 'detections 누락/형식 오류' };

  const detections: FrameDetection[] = [];
  for (const d of o.detections) {
    if (typeof d !== 'object' || d === null) return { ok: false, error: 'detection 항목 형식 오류' };
    const r = d as Record<string, unknown>;
    if (
      typeof r.code !== 'string' ||
      typeof r.category !== 'string' ||
      !VALID_CATEGORIES.has(r.category) ||
      typeof r.grade !== 'string' ||
      !VALID_GRADES.has(r.grade) ||
      typeof r.blurred !== 'boolean' ||
      typeof r.reason !== 'string'
    ) {
      return { ok: false, error: 'detection 필드 형식 오류' };
    }
    detections.push({
      code: r.code,
      category: r.category as FrameDetection['category'],
      grade: r.grade as FrameDetection['grade'],
      blurred: r.blurred,
      reason: r.reason,
    });
  }
  return { ok: true, uncertain: o.uncertain, detections };
}

async function imageToDataUrl(imagePath: string): Promise<string> {
  const buf = await readFile(imagePath);
  return `data:image/jpeg;base64,${buf.toString('base64')}`;
}

/**
 * 프레임 1장 판정. 파싱 실패 시 설정 횟수만큼 재요청 → 그래도 실패면 '검토필요'.
 * @param responder 테스트용 응답기 주입(미지정 시 실제 OpenAI 호출)
 */
export async function judgeFrame(
  imagePath: string,
  opts?: { model?: string; responder?: RawResponder; timeoutMs?: number }
): Promise<FrameJudgement> {
  const model = opts?.model ?? config.primaryModel;
  const responder = opts?.responder ?? makeOpenAIResponder(opts?.timeoutMs);
  const maxAttempts = 1 + Math.max(0, config.retryCount); // 초기 1회 + 재요청 N회

  const dataUrl = await imageToDataUrl(imagePath);
  const rawAttempts: string[] = [];
  let lastError = '';

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let raw = '';
    try {
      raw = await responder(dataUrl, model, attempt);
    } catch (err) {
      raw = '';
      lastError = err instanceof Error ? err.message : String(err);
    }
    rawAttempts.push(raw);

    const parsed = parseJudgement(raw);
    if (parsed.ok) {
      return {
        imagePath,
        status: 'ok',
        parseFailed: false,
        uncertain: parsed.uncertain,
        detections: parsed.detections,
        reviewReason: null,
        model,
        attempts: attempt + 1,
        raw,
        rawAttempts,
        judgedAt: new Date().toISOString(),
      };
    }
    lastError = lastError || parsed.error;
    console.warn(`[judge] 파싱 실패(${attempt + 1}/${maxAttempts}) ${path.basename(imagePath)}: ${parsed.error}`);
  }

  // 재요청 후에도 실패 → 검토필요 (절대 정상 아님)
  console.warn(`[judge] 최종 파싱 실패 → 검토필요: ${path.basename(imagePath)}`);
  return {
    imagePath,
    status: '검토필요',
    parseFailed: true,
    uncertain: null,
    detections: [],
    reviewReason: `JSON 파싱 실패(재요청 ${maxAttempts - 1}회 후에도): ${lastError}`,
    model,
    attempts: maxAttempts,
    raw: rawAttempts[rawAttempts.length - 1] ?? '',
    rawAttempts,
    judgedAt: new Date().toISOString(),
  };
}

/** 여러 프레임 판정. 동시 실행을 설정값으로 제한한다. */
export async function judgeFrames(
  imagePaths: string[],
  opts?: { model?: string; responder?: RawResponder }
): Promise<FrameJudgement[]> {
  const limit = pLimit(Math.max(1, config.concurrency));
  return Promise.all(imagePaths.map((p) => limit(() => judgeFrame(p, opts))));
}
