import './globals.css';
import type { Metadata } from 'next';
import { Plus_Jakarta_Sans, JetBrains_Mono } from 'next/font/google';

const jakarta = Plus_Jakarta_Sans({
    subsets: ['latin'],
    variable: '--font-sans',
    weight: ['400', '500', '600', '700'],
});

const mono = JetBrains_Mono({
    subsets: ['latin'],
    variable: '--font-mono',
    weight: ['400', '500', '600'],
});

export const metadata: Metadata = {
    title: 'OmniFetch — Universal Media & Document Studio',
    description:
        'Fast multi-platform media extraction with real-time SSE progress, playlist batching, SponsorBlock, keyframe trimming, and PDF utilities.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
    return (
        <html lang="en" data-theme="dark" className={`${jakarta.variable} ${mono.variable}`}>
            <body>{children}</body>
        </html>
    );
}
