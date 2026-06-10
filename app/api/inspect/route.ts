// 검수 파이프라인 실행 + 진행률 SSE 스트리밍.
// EventSource(GET)로 호출: /api/inspect?videoPath=<절대경로>
// 진행 이벤트(stage/progress/meta)를 흘려보내고, 마지막에 { type:'done', ...ui } 를 보낸다.

import { stat } from 'node:fs/promises';
import { runPipeline } from '@/lib/pipeline';

export const runtime = 'nodejs';
// 2차(상위 모델) 재판정이 수 분 걸릴 수 있어 넉넉히 둔다. (로컬 dev 에선 상한 없이 실행됨)
export const maxDuration = 600;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const videoPath = url.searchParams.get('videoPath')?.trim();

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (obj: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        } catch {
          /* 닫힘 */
        }
      };

      if (!videoPath) {
        send({ type: 'error', message: 'videoPath 가 필요합니다.' });
        controller.close();
        return;
      }
      try {
        const info = await stat(videoPath);
        if (!info.isFile()) throw new Error('파일이 아님');
      } catch {
        send({ type: 'error', message: `영상 파일을 찾을 수 없습니다: ${videoPath}` });
        controller.close();
        return;
      }

      // 2차 재판정이 길어질 때 연결이 끊기지 않도록 주기적으로 keepalive 주석을 흘린다.
      const heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(': keepalive\n\n'));
        } catch {
          /* 닫힘 */
        }
      }, 15000);

      try {
        const result = await runPipeline(videoPath, send);
        send({
          type: 'done',
          jobId: result.jobId,
          ui: result.ui,
          files: {
            report: result.written.reportPath,
            csv: result.written.csvPath,
            violationsDir: result.written.violationsDir,
            copiedImages: result.written.copiedImages,
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('[inspect] 오류:', message);
        send({ type: 'error', message });
      } finally {
        clearInterval(heartbeat);
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
