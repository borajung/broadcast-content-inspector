# faster-whisper STT — 오디오 파일을 자막(타임코드 포함)으로 변환.
# 사용: python transcribe.py <audio> <model> <language> <compute_type>
# stdout 에 JSON 한 줄: {"language":..., "duration":..., "segments":[{"start","end","text"}, ...]}
# (다운로드/진행 로그는 stderr 로 나가므로 stdout JSON 파싱에 영향 없음)

import sys
import json


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"error": "audio path required"}))
        sys.exit(1)

    audio = sys.argv[1]
    model_size = sys.argv[2] if len(sys.argv) > 2 else "medium"
    language = sys.argv[3] if len(sys.argv) > 3 else ""
    compute_type = sys.argv[4] if len(sys.argv) > 4 else "int8"
    if language in ("", "auto"):
        language = None

    from faster_whisper import WhisperModel

    # 로컬 CPU 환경 기준(GPU 없음)
    model = WhisperModel(model_size, device="cpu", compute_type=compute_type)
    segments, info = model.transcribe(audio, language=language, vad_filter=True)

    out = {"language": info.language, "duration": info.duration, "segments": []}
    for s in segments:
        text = (s.text or "").strip()
        if text:
            out["segments"].append({"start": float(s.start), "end": float(s.end), "text": text})

    sys.stdout.write(json.dumps(out, ensure_ascii=False))
    sys.stdout.flush()


if __name__ == "__main__":
    main()
