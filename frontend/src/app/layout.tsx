import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import '@fontsource-variable/dm-sans/index.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import '@/styles/globals.css';
import { Providers } from '@/components/providers';

// Nonce-based CSP requires server rendering on every request so Next.js can
// apply the per-request nonce to its framework scripts.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_APP_URL || 'https://paveguard.onrender.com'),
  title: {
    default: 'SmartPothole AI - AI-Powered Road Damage Detection',
    template: '%s | SmartPothole AI',
  },
  description: 'Production-ready AI-powered road pothole and road-damage detection platform. Detect potholes from images, videos, live camera feeds, and dashcam footage.',
  keywords: ['pothole detection', 'road damage', 'computer vision', 'AI', 'YOLO', 'road safety'],
  authors: [{ name: 'SmartPothole AI Team' }],
  creator: 'SmartPothole AI',
  publisher: 'SmartPothole AI',
  robots: 'index, follow',
  openGraph: {
    type: 'website',
    locale: 'en_US',
    url: '/',
    siteName: 'SmartPothole AI',
    title: 'SmartPothole AI - AI-Powered Road Damage Detection',
    description: 'Production-ready AI-powered road pothole and road-damage detection platform.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'SmartPothole AI',
    description: 'AI-Powered Road Damage Detection Platform',
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f7f6f3' },
    { media: '(prefers-color-scheme: dark)', color: '#141f1a' },
  ],
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Middleware sets this per request. next-themes injects a blocking script;
  // it must carry the same nonce or the CSP will block it.
  const nonce = (await headers()).get('x-nonce') ?? undefined;

  return (
    <html lang="en" suppressHydrationWarning>
      <body className="antialiased font-sans">
        <Providers nonce={nonce}>{children}</Providers>
      </body>
    </html>
  );
}