// 음성(발화) 텍스트 판정 (서버 전용). 자막 구간 텍스트를 gpt-5.5 에 보내
// 금칙기준.md §V(음성 기준)으로 판정한다. 응답 형식·재시도·검토필요 처리는 이미지와 동일.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import OpenAI from 'openai';
import pLimit from 'p-limit';
import { config } from './config';
import { parseJudgement } from './judge';
import type { AudioJudgement } from './types';

// 음성 응답 스키마: 이미지와 동일 형식, category 는 'V' 고정.
export const AUDIO_RESPONSE_SCHEMA = {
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
          category: { type: 'string', enum: ['V'] },
          grade: { type: 'string', enum: ['L1', 'L2', 'L3', '검토필요'] },
          blurred: { type: 'boolean' },
          reason: { type: 'string' },
        },
      },
    },
  },
} as const;

let rulesCache: string | null = null;
async function loadRules(): Promise<string> {
  if (rulesCache === null) rulesCache = await readFile(path.join(process.cwd(), config.rulesPath), 'utf-8');
  return rulesCache;
}

async function buildAudioSystemPrompt(): Promise<string> {
  const rules = await loadRules();
  return [
    '당신은 방송 콘텐츠 심의 보조 도구입니다. 아래는 영상에서 추출한 발화(자막) 텍스트입니다.',
    '이미지가 아니라 "말의 내용"만으로 음성 기반 위반을 판정합니다.',
    '규칙:',
    '- 기준표의 §V(음성 기준, 코드 V1~V4, 카테고리 V)만 사용하세요. 이미지 코드(A~F)는 쓰지 마세요.',
    '- 반드시 지정된 JSON 스키마로만 출력하세요. 설명·코드펜스 금지. blurred 는 항상 false.',
    '- 위반이 없으면 detections 를 빈 배열 []. 모호하면 uncertain 을 true.',
    '- V4(허위·과장 효능 등)는 맥락 판단이 필요하므로 기본 grade 는 "검토필요".',
    '',
    '=== 판정 기준 (rules/금칙기준.md) ===',
    rules,
  ].join('\n');
}

export type TextResponder = (text: string, model: string, attempt: number) => Promise<string>;

let _client: OpenAI | null = null;
function getClient(): OpenAI {
  if (!_client) {
    if (!config.openaiApiKey) throw new Error('OPENAI_API_KEY가 설정되지 않았습니다(.env 확인).');
    _client = new OpenAI({ apiKey: config.openaiApiKey });
  }
  return _client;
}

export function makeAudioResponder(timeoutMs?: number): TextResponder {
  return async (text, model) => {
    const system = await buildAudioSystemPrompt();
    const res = await getClient().chat.completions.create(
      {
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: `다음 발화 텍스트를 §V 기준으로 판정하고 JSON으로만 출력하세요.\n"""${text}"""` },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'audio_judgement', strict: true, schema: AUDIO_RESPONSE_SCHEMA as unknown as Record<string, unknown> },
        },
      },
      timeoutMs ? { timeout: timeoutMs } : undefined
    );
    return res.choices[0]?.message?.content ?? '';
  };
}

/** 발화 구간 1건 판정. 파싱 실패 시 재요청 → 그래도 실패면 '검토필요'. */
export async function judgeSegment(
  text: string,
  opts?: { model?: string; responder?: TextResponder; timeoutMs?: number }
): Promise<AudioJudgement> {
  const model = opts?.model ?? config.primaryModel;
  const responder = opts?.responder ?? makeAudioResponder(opts?.timeoutMs);
  const maxAttempts = 1 + Math.max(0, config.retryCount);
  const rawAttempts: string[] = [];
  let lastError = '';

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let raw = '';
    try {
      raw = await responder(text, model, attempt);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    rawAttempts.push(raw);
    const parsed = parseJudgement(raw);
    if (parsed.ok) {
      return {
        text,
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
  }

  return {
    text,
    status: '검토필요',
    parseFailed: true,
    uncertain: null,
    detections: [],
    reviewReason: `음성 JSON 파싱 실패(재요청 ${maxAttempts - 1}회 후에도): ${lastError}`,
    model,
    attempts: maxAttempts,
    raw: rawAttempts[rawAttempts.length - 1] ?? '',
    rawAttempts,
    judgedAt: new Date().toISOString(),
  };
}

/** 여러 발화 구간 판정 (동시 실행 제한 + 진행률 콜백) */
export async function judgeSegments(
  texts: string[],
  opts: { model?: string; responder?: TextResponder; timeoutMs?: number } | undefined,
  onEach: (done: number, total: number) => void
): Promise<AudioJudgement[]> {
  const limit = pLimit(Math.max(1, config.concurrency));
  let done = 0;
  return Promise.all(
    texts.map((t) =>
      limit(async () => {
        const j = await judgeSegment(t, opts);
        done++;
        onEach(done, texts.length);
        return j;
      })
    )
  );
}
