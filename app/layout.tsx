import type { Metadata } from 'next';
import { Nanum_Gothic } from 'next/font/google';
import './globals.css';

// 모든 한글 결과물의 폰트는 나눔고딕(NanumGothic)으로 지정한다.
const nanumGothic = Nanum_Gothic({
  weight: ['400', '700', '800'],
  subsets: ['latin'],
  variable: '--font-nanum',
  display: 'swap',
});

export const metadata: Metadata = {
  title: '금칙 이미지 검수 · 영상 검수 도구',
  description:
    '방송심의규정 기반 금칙 이미지 자동 검출 · 영상 검수 웹앱 (로컬 실행, 1차 필터)',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ko" className={nanumGothic.variable}>
      <body>{children}</body>
    </html>
  );
}
