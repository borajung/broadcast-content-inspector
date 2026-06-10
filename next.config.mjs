/** @type {import('next').NextConfig} */
const nextConfig = {
  // ffmpeg/ffprobe 바이너리는 번들하지 않고 외부 패키지로 실행한다(서버 전용).
  serverExternalPackages: ['ffmpeg-static', 'ffprobe-static'],
};

export default nextConfig;
