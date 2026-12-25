'use client';

import { DragEvent, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';

type MediaMode = 'video' | 'audio' | 'mute';
type AppSection = 'media' | 'pdf';
type QueueTab = 'queue' | 'history';

type QualityOption = {
    height: number;
    label: string;
    fps: number;
    size_bytes: number;
    size_mb: number | null;
    ext: string;
};

type PlaylistEntry = {
    index: number;
    id?: string;
    title: string;
    duration_str: string;
    url: string;
    thumbnail?: string | null;
};

type MediaInfo = {
    is_playlist: boolean;
    id?: string;
    title: string;
    uploader: string;
    platform: string;
    thumbnail?: string | null;
    duration?: number;
    duration_str: string;
    view_count?: number | null;
    filesize_mb?: number | null;
    direct_url?: string | null;
    available_qualities?: QualityOption[];
    count?: number;
    entries?: PlaylistEntry[];
};

type QueueItem = {
    localId: string;
    taskId: string | null;
    title: string;
    url: string;
    status: 'starting' | 'downloading' | 'processing' | 'completed' | 'error' | 'cancelled';
    percent: number;
    speed: string;
    eta: string;
    sizeMb?: number;
    errorMessage?: string;
};

type HistoryItem = {
    title: string;
    url: string;
    sizeMb?: number;
    ts: number;
};

type PdfPage = { page: number; text: string };

const MODES: Record<MediaMode, { q: string[]; f: string[] }> = {
    video: { q: ['2160p (4K)', '1440p', '1080p HD', '720p', '480p'], f: ['MP4', 'MKV', 'WEBM'] },
    audio: { q: ['320 kbps', '256 kbps', '192 kbps', '128 kbps'], f: ['MP3', 'M4A', 'FLAC', 'OPUS'] },
    mute: { q: ['2160p (4K)', '1080p HD', '720p'], f: ['MP4', 'WEBM'] },
};

const PLATFORMS = [
    { name: 'YouTube', rx: /(youtube\.com|youtu\.be)/i, color: '#ef4444' },
    { name: 'Instagram', rx: /instagram\.com/i, color: '#ec4899' },
    { name: 'TikTok', rx: /tiktok\.com/i, color: '#06b6d4' },
    { name: 'X / Twitter', rx: /(twitter\.com|x\.com)/i, color: '#94a3b8' },
    { name: 'Reddit', rx: /reddit\.com/i, color: '#f97316' },
    { name: 'SoundCloud', rx: /soundcloud\.com/i, color: '#f59e0b' },
    { name: 'Vimeo', rx: /vimeo\.com/i, color: '#0ea5e9' },
    { name: 'Twitch', rx: /twitch\.tv/i, color: '#22c55e' },
];

function resolveApiBase(): string {
    const configured = process.env.NEXT_PUBLIC_API_URL?.trim();
    if (configured) return configured.replace(/\/$/, '');
    if (typeof window !== 'undefined') {
        const host = window.location.hostname;
        if (host === 'localhost' || host === '127.0.0.1') {
            return 'http://127.0.0.1:8000';
        }
    }
    return 'https://format-studio-api.onrender.com';
}

export default function OmniFetchStudio() {
    const [apiBase, setApiBase] = useState('https://format-studio-api.onrender.com');
    const [theme, setTheme] = useState<'dark' | 'light'>('dark');
    const [section, setSection] = useState<AppSection>('media');

    // Engine health
    const [engineOnline, setEngineOnline] = useState(false);
    const [engineLabel, setEngineLabel] = useState('Connecting API...');
    const [ariaAvailable, setAriaAvailable] = useState(false);

    // Controls
    const [mode, setMode] = useState<MediaMode>('video');
    const [quality, setQuality] = useState(MODES.video.q[0]);
    const [format, setFormat] = useState(MODES.video.f[0]);
    const [batchMode, setBatchMode] = useState(false);
    const [advOpen, setAdvOpen] = useState(false);
    const [dragOver, setDragOver] = useState(false);

    // Inputs
    const [urlInput, setUrlInput] = useState('');
    const [batchInput, setBatchInput] = useState('');
    const [subtitles, setSubtitles] = useState(false);
    const [subLang, setSubLang] = useState('en');
    const [embedMeta, setEmbedMeta] = useState(true);
    const [sponsorblock, setSponsorblock] = useState(false);
    const [useAria2, setUseAria2] = useState(false);
    const [trimStart, setTrimStart] = useState('');
    const [trimEnd, setTrimEnd] = useState('');

    // Analysis & Preview
    const [analyzing, setAnalyzing] = useState(false);
    const [media, setMedia] = useState<MediaInfo | null>(null);
    const [selectedQualityChip, setSelectedQualityChip] = useState<number | null>(null);
    const [selectedPlaylistUrls, setSelectedPlaylistUrls] = useState<Record<string, boolean>>({});

    // Queue & History
    const [queueTab, setQueueTab] = useState<QueueTab>('queue');
    const [queue, setQueue] = useState<QueueItem[]>([]);
    const [history, setHistory] = useState<HistoryItem[]>([]);
    const eventSourcesRef = useRef<Record<string, EventSource>>({});

    // PDF Tools state
    const [mergeLoading, setMergeLoading] = useState(false);
    const [mergeError, setMergeError] = useState('');
    const [extractLoading, setExtractLoading] = useState(false);
    const [extractError, setExtractError] = useState('');
    const [pdfPages, setPdfPages] = useState<PdfPage[]>([]);

    // Toast
    const [toastMsg, setToastMsg] = useState('');
    const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const showToast = useCallback((msg: string) => {
        setToastMsg(msg);
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToastMsg(''), 3200);
    }, []);

    // Initialize client settings
    useEffect(() => {
        const resolved = resolveApiBase();
        setApiBase(resolved);

        const savedTheme = (localStorage.getItem('omnifetch_theme') as 'dark' | 'light') || 'dark';
        setTheme(savedTheme);
        document.documentElement.setAttribute('data-theme', savedTheme);

        try {
            const savedHist = JSON.parse(localStorage.getItem('omnifetch_history') || '[]') as HistoryItem[];
            setHistory(Array.isArray(savedHist) ? savedHist : []);
        } catch {
            setHistory([]);
        }
    }, []);

    // Poll backend health (also wakes Render free instance automatically)
    useEffect(() => {
        let cancelled = false;
        let retryTimer: ReturnType<typeof setTimeout> | null = null;

        const checkHealth = async () => {
            try {
                const res = await fetch(`${apiBase}/api/health`);
                if (!res.ok) throw new Error('Health check failed');
                const data = (await res.json()) as { aria2c_accelerated?: boolean; version?: string };
                if (cancelled) return;
                setEngineOnline(true);
                setAriaAvailable(Boolean(data.aria2c_accelerated));
                setEngineLabel(
                    data.aria2c_accelerated ? 'Engine Online • Aria2c + FFmpeg' : 'Engine Online • 16-Thread'
                );
            } catch {
                if (cancelled) return;
                setEngineOnline(false);
                setEngineLabel('Waking API Server...');
                retryTimer = setTimeout(checkHealth, 5000);
            }
        };

        checkHealth();
        return () => {
            cancelled = true;
            if (retryTimer) clearTimeout(retryTimer);
        };
    }, [apiBase]);

    // Clean up EventSources on unmount
    useEffect(() => {
        const sources = eventSourcesRef.current;
        return () => {
            Object.values(sources).forEach((es) => es.close());
        };
    }, []);

    // Escape closes advanced drawer
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setAdvOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    const toggleTheme = () => {
        const next = theme === 'dark' ? 'light' : 'dark';
        setTheme(next);
        document.documentElement.setAttribute('data-theme', next);
        localStorage.setItem('omnifetch_theme', next);
    };

    const handleModeChange = (nextMode: MediaMode) => {
        setMode(nextMode);
        setQuality(MODES[nextMode].q[0]);
        setFormat(MODES[nextMode].f[0]);
    };

    const detectedPlatform = useMemo(
        () => PLATFORMS.find((p) => p.rx.test(urlInput)) || null,
        [urlInput]
    );

    const saveHistory = useCallback((entry: HistoryItem) => {
        setHistory((prev) => {
            const next = [entry, ...prev.filter((i) => i.url !== entry.url)].slice(0, 25);
            localStorage.setItem('omnifetch_history', JSON.stringify(next));
            return next;
        });
    }, []);

    const analyzeUrl = async (targetUrl?: string) => {
        const cleanUrl = (targetUrl ?? urlInput).trim();
        if (!cleanUrl) {
            showToast('Paste a media URL first');
            return;
        }
        setAnalyzing(true);
        setMedia(null);
        setSelectedQualityChip(null);
        try {
            const res = await fetch(`${apiBase}/api/info`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ url: cleanUrl, allow_playlist: true }),
            });
            const data = (await res.json()) as MediaInfo & { detail?: string };
            if (!res.ok) throw new Error(data.detail || 'Extraction failed');

            setMedia(data);
            if (!data.is_playlist && data.available_qualities?.length) {
                setSelectedQualityChip(data.available_qualities[0].height);
            }
            if (data.is_playlist && data.entries?.length) {
                const map: Record<string, boolean> = {};
                data.entries.forEach((e) => {
                    if (e.url) map[e.url] = true;
                });
                setSelectedPlaylistUrls(map);
            }
        } catch (err) {
            showToast(`Error: ${err instanceof Error ? err.message : 'Extraction failed'}`);
        } finally {
            setAnalyzing(false);
        }
    };

    const enqueueDownload = async (targetUrl: string, titleText: string) => {
        const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const initial: QueueItem = {
            localId,
            taskId: null,
            title: titleText || targetUrl,
            url: targetUrl,
            status: 'starting',
            percent: 0,
            speed: 'Initializing...',
            eta: '--',
        };
        setQueue((prev) => [initial, ...prev]);
        setQueueTab('queue');

        const updateItem = (patch: Partial<QueueItem>) => {
            setQueue((prev) => prev.map((it) => (it.localId === localId ? { ...it, ...patch } : it)));
        };

        try {
            const res = await fetch(`${apiBase}/api/download`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    url: targetUrl,
                    mode,
                    quality,
                    format,
                    subtitles,
                    sub_lang: subLang,
                    embed_meta: embedMeta,
                    sponsorblock,
                    use_aria2: useAria2,
                    trim_start: trimStart.trim() || null,
                    trim_end: trimEnd.trim() || null,
                }),
            });
            const data = (await res.json()) as { task_id?: string; detail?: string };
            if (!res.ok || !data.task_id) throw new Error(data.detail || 'Failed to start download');

            const taskId = data.task_id;
            updateItem({ taskId });

            const es = new EventSource(`${apiBase}/api/progress/${taskId}`);
            eventSourcesRef.current[localId] = es;

            es.onmessage = (event) => {
                const msg = JSON.parse(event.data) as {
                    status: string;
                    percent?: number;
                    speed?: string;
                    eta?: string;
                    filename?: string;
                    size_mb?: number;
                    message?: string;
                };

                if (msg.status === 'starting' || msg.status === 'downloading' || msg.status === 'processing') {
                    updateItem({
                        status: msg.status,
                        percent: msg.percent ?? 0,
                        speed: msg.speed ?? '',
                        eta: msg.eta ?? '--',
                    });
                } else if (msg.status === 'completed') {
                    updateItem({
                        status: 'completed',
                        percent: 100,
                        sizeMb: msg.size_mb,
                        speed: 'Complete',
                        eta: '0s',
                    });
                    es.close();
                    delete eventSourcesRef.current[localId];

                    const a = document.createElement('a');
                    a.href = `${apiBase}/api/file/${taskId}`;
                    a.download = msg.filename || 'media';
                    document.body.appendChild(a);
                    a.click();
                    a.remove();

                    saveHistory({
                        title: titleText || msg.filename || targetUrl,
                        url: targetUrl,
                        sizeMb: msg.size_mb,
                        ts: Date.now(),
                    });
                    showToast('Download complete!');
                } else if (msg.status === 'error' || msg.status === 'cancelled') {
                    updateItem({
                        status: msg.status,
                        errorMessage: msg.message || (msg.status === 'cancelled' ? 'Cancelled' : 'Failed'),
                    });
                    es.close();
                    delete eventSourcesRef.current[localId];
                }
            };

            es.onerror = () => {
                es.close();
                delete eventSourcesRef.current[localId];
            };
        } catch (err) {
            updateItem({
                status: 'error',
                errorMessage: err instanceof Error ? err.message : 'Network error',
            });
        }
    };

    const cancelItem = async (item: QueueItem) => {
        if (item.taskId) {
            await fetch(`${apiBase}/api/cancel/${item.taskId}`, { method: 'POST' }).catch(() => {});
        }
        const es = eventSourcesRef.current[item.localId];
        if (es) {
            es.close();
            delete eventSourcesRef.current[item.localId];
        }
        setQueue((prev) =>
            prev.map((it) => (it.localId === item.localId ? { ...it, status: 'cancelled' } : it))
        );
    };

    const retryItem = (item: QueueItem) => {
        setQueue((prev) => prev.filter((it) => it.localId !== item.localId));
        void enqueueDownload(item.url, item.title);
    };

    const handleDrop = (e: DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setDragOver(false);
        const dropped = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
        if (dropped && dropped.trim().startsWith('http')) {
            const clean = dropped.trim();
            setUrlInput(clean);
            void analyzeUrl(clean);
        }
    };

    const handlePaste = async () => {
        try {
            const text = await navigator.clipboard.readText();
            setUrlInput(text);
        } catch {
            showToast('Clipboard blocked — paste with Ctrl+V');
        }
    };

    const handleBatchQueue = () => {
        const urls = batchInput
            .split(/\r?\n/)
            .map((u) => u.trim())
            .filter((u) => u.startsWith('http'));
        if (!urls.length) {
            showToast('Paste at least one valid URL');
            return;
        }
        urls.forEach((u) => void enqueueDownload(u, u));
        showToast(`Queued ${urls.length} downloads`);
    };

    // PDF Handlers
    const mergePdfs = async (files: FileList | null) => {
        if (!files?.length) return;
        setMergeLoading(true);
        setMergeError('');
        const formData = new FormData();
        Array.from(files).forEach((file) => formData.append('files', file));
        try {
            const res = await fetch(`${apiBase}/api/pdf/merge`, { method: 'POST', body: formData });
            if (!res.ok) throw new Error('PDF merge failed.');
            const link = document.createElement('a');
            link.href = URL.createObjectURL(await res.blob());
            link.download = 'merged_document.pdf';
            link.click();
            URL.revokeObjectURL(link.href);
            showToast('PDF merged!');
        } catch (err) {
            setMergeError(err instanceof Error ? err.message : 'PDF merge failed.');
        } finally {
            setMergeLoading(false);
        }
    };

    const extractPdfText = async (file: File | undefined) => {
        if (!file) return;
        setExtractLoading(true);
        setExtractError('');
        setPdfPages([]);
        const formData = new FormData();
        formData.append('file', file);
        try {
            const res = await fetch(`${apiBase}/api/pdf/extract-text`, { method: 'POST', body: formData });
            const payload = (await res.json()) as { status?: string; pages?: PdfPage[]; message?: string };
            if (!res.ok || payload.status === 'error') throw new Error(payload.message || 'Extraction failed.');
            setPdfPages(payload.pages || []);
        } catch (err) {
            setExtractError(err instanceof Error ? err.message : 'Text extraction failed.');
        } finally {
            setExtractLoading(false);
        }
    };

    const qualityOptions = useMemo(() => {
        const base = [...MODES[mode].q];
        if (selectedQualityChip && !base.some((q) => q.includes(String(selectedQualityChip)))) {
            base.unshift(`${selectedQualityChip}p`);
        }
        return base;
    }, [mode, selectedQualityChip]);

    const extractedText = pdfPages.map((p) => `Page ${p.page}\n${p.text}`).join('\n\n');

    return (
        <div className="mx-auto max-w-[880px] px-5 pb-20 pt-6">
            {/* Header */}
            <header className="mb-8 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    <div
                        className="grid h-9 w-9 shrink-0 place-items-center rounded-[10px] text-white"
                        style={{ background: 'var(--accent)' }}
                    >
                        <svg
                            width="18"
                            height="18"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        >
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                        </svg>
                    </div>
                    <span className="text-lg font-bold tracking-tight">OmniFetch</span>
                </div>

                <div className="flex items-center gap-2">
                    <div
                        className="font-mono-code inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs"
                        style={{
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            color: 'var(--text-secondary)',
                        }}
                    >
                        <span
                            className="h-2 w-2 rounded-full"
                            style={{ background: engineOnline ? 'var(--accent)' : 'var(--warn)' }}
                        />
                        <span>{engineLabel}</span>
                    </div>

                    <button
                        type="button"
                        onClick={toggleTheme}
                        title="Toggle light/dark theme"
                        aria-label="Toggle theme"
                        className="grid h-[34px] w-[34px] place-items-center rounded-[10px] transition"
                        style={{
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            color: 'var(--text-secondary)',
                        }}
                    >
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <circle cx="12" cy="12" r="5" />
                            <line x1="12" y1="1" x2="12" y2="3" />
                            <line x1="12" y1="21" x2="12" y2="23" />
                            <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                            <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                            <line x1="1" y1="12" x2="3" y2="12" />
                            <line x1="21" y1="12" x2="23" y2="12" />
                            <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                            <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
                        </svg>
                    </button>
                </div>
            </header>

            {/* Hero + Workspace Switch */}
            <section className="mb-6 flex flex-wrap items-end justify-between gap-4">
                <div>
                    <h1 className="mb-2 text-[clamp(1.75rem,4vw,2.45rem)] font-bold leading-[1.15] tracking-tight">
                        Fast media &amp; PDF workspace.
                    </h1>
                    <p className="max-w-[560px] text-[0.95rem]" style={{ color: 'var(--text-secondary)' }}>
                        16-thread fragment acceleration, playlist batching, SponsorBlock, keyframe trimming, and PDF utilities.
                    </p>
                </div>

                <div
                    className="inline-flex rounded-[10px] p-1"
                    style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
                >
                    {(['media', 'pdf'] as const).map((tabKey) => (
                        <button
                            key={tabKey}
                            type="button"
                            onClick={() => setSection(tabKey)}
                            className="rounded-[7px] px-3.5 py-1.5 text-xs font-semibold transition"
                            style={{
                                background: section === tabKey ? 'var(--accent)' : 'transparent',
                                color: section === tabKey ? '#fff' : 'var(--text-secondary)',
                            }}
                        >
                            {tabKey === 'media' ? 'Media Engine' : 'PDF Tools'}
                        </button>
                    ))}
                </div>
            </section>

            {section === 'media' ? (
                <>
                    {/* Main Control Card */}
                    <main
                        onDragEnter={(e) => {
                            e.preventDefault();
                            setDragOver(true);
                        }}
                        onDragOver={(e) => {
                            e.preventDefault();
                            setDragOver(true);
                        }}
                        onDragLeave={() => setDragOver(false)}
                        onDrop={handleDrop}
                        className="mb-5 rounded-[18px] p-5 transition"
                        style={{
                            background: 'var(--surface)',
                            border: `1px solid ${dragOver ? 'var(--accent)' : 'var(--border)'}`,
                            boxShadow: 'var(--shadow)',
                        }}
                    >
                        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
                            <div
                                className="inline-flex flex-wrap gap-0.5 rounded-[10px] p-[3px]"
                                style={{ background: 'var(--surface-elevated)', border: '1px solid var(--border)' }}
                            >
                                {(
                                    [
                                        ['video', 'Video + Audio'],
                                        ['audio', 'Audio Only'],
                                        ['mute', 'Muted Video'],
                                    ] as const
                                ).map(([key, label]) => (
                                    <button
                                        key={key}
                                        type="button"
                                        onClick={() => handleModeChange(key)}
                                        className="rounded-[7px] px-3 py-1.5 text-[0.82rem] transition"
                                        style={{
                                            background: mode === key ? 'var(--surface-hover)' : 'transparent',
                                            color: mode === key ? 'var(--text)' : 'var(--text-secondary)',
                                            fontWeight: mode === key ? 600 : 500,
                                        }}
                                    >
                                        {label}
                                    </button>
                                ))}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                                <div
                                    className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs"
                                    style={{
                                        background: 'var(--surface-elevated)',
                                        border: '1px solid var(--border)',
                                        color: 'var(--text-secondary)',
                                    }}
                                >
                                    <span
                                        className="h-2 w-2 rounded-full"
                                        style={{
                                            background: detectedPlatform ? detectedPlatform.color : 'var(--text-muted)',
                                        }}
                                    />
                                    <span>
                                        {detectedPlatform ? `${detectedPlatform.name} detected` : 'Ready for URL'}
                                    </span>
                                </div>

                                <button
                                    type="button"
                                    onClick={() => setBatchMode((v) => !v)}
                                    className="rounded-full px-3 py-1 text-xs font-medium transition"
                                    style={{
                                        background: batchMode ? 'var(--accent-soft)' : 'var(--surface-elevated)',
                                        color: batchMode ? 'var(--accent)' : 'var(--text-secondary)',
                                        border: '1px solid var(--border)',
                                    }}
                                >
                                    Batch URLs
                                </button>
                            </div>
                        </div>

                        {!batchMode ? (
                            <form
                                onSubmit={(e: FormEvent) => {
                                    e.preventDefault();
                                    void analyzeUrl();
                                }}
                                className="flex flex-wrap items-center gap-2 rounded-xl p-1.5 pl-3.5"
                                style={{
                                    background: 'var(--surface-elevated)',
                                    border: '1px solid var(--border)',
                                }}
                            >
                                <input
                                    type="url"
                                    value={urlInput}
                                    onChange={(e) => setUrlInput(e.target.value)}
                                    placeholder="Paste or drop YouTube, TikTok, Instagram, X, Reddit, or SoundCloud link..."
                                    className="min-w-0 flex-1 bg-transparent text-[0.95rem] outline-none"
                                    style={{ color: 'var(--text)' }}
                                    autoComplete="off"
                                />
                                <button
                                    type="button"
                                    onClick={handlePaste}
                                    className="rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                                    style={{ color: 'var(--text-secondary)' }}
                                >
                                    Paste
                                </button>
                                <button
                                    type="submit"
                                    disabled={analyzing}
                                    className="inline-flex w-full items-center justify-center gap-2 rounded-[9px] px-4 py-2.5 text-sm font-semibold text-white transition disabled:opacity-55 sm:w-auto"
                                    style={{ background: 'var(--accent)' }}
                                >
                                    <span>{analyzing ? 'Extracting...' : 'Analyze'}</span>
                                    <svg
                                        width="15"
                                        height="15"
                                        viewBox="0 0 24 24"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="2.3"
                                    >
                                        <line x1="5" y1="12" x2="19" y2="12" />
                                        <polyline points="12 5 19 12 12 19" />
                                    </svg>
                                </button>
                            </form>
                        ) : (
                            <div className="flex flex-col gap-2.5">
                                <textarea
                                    value={batchInput}
                                    onChange={(e) => setBatchInput(e.target.value)}
                                    placeholder="Paste multiple URLs (one per line) to queue them all at once..."
                                    className="font-mono-code min-h-[96px] w-full resize-y rounded-xl p-3 text-xs outline-none"
                                    style={{
                                        background: 'var(--surface-elevated)',
                                        border: '1px solid var(--border)',
                                        color: 'var(--text)',
                                    }}
                                />
                                <div className="flex justify-end">
                                    <button
                                        type="button"
                                        onClick={handleBatchQueue}
                                        className="rounded-[9px] px-4 py-2 text-sm font-semibold text-white"
                                        style={{ background: 'var(--accent)' }}
                                    >
                                        Queue All URLs
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Quality / Format / Advanced Bar */}
                        <div
                            className="mt-3.5 flex flex-wrap items-center justify-between gap-2.5 pt-3.5"
                            style={{ borderTop: '1px solid var(--border)' }}
                        >
                            <div className="flex flex-wrap gap-2">
                                <label
                                    className="inline-flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-xs"
                                    style={{
                                        background: 'var(--surface-elevated)',
                                        border: '1px solid var(--border)',
                                        color: 'var(--text-secondary)',
                                    }}
                                >
                                    Quality:
                                    <select
                                        value={quality}
                                        onChange={(e) => setQuality(e.target.value)}
                                        className="bg-transparent font-semibold outline-none"
                                        style={{ color: 'var(--text)' }}
                                    >
                                        {qualityOptions.map((q) => (
                                            <option key={q} value={q} style={{ background: 'var(--surface)' }}>
                                                {q}
                                            </option>
                                        ))}
                                    </select>
                                </label>

                                <label
                                    className="inline-flex items-center gap-1.5 rounded-[9px] px-2.5 py-1.5 text-xs"
                                    style={{
                                        background: 'var(--surface-elevated)',
                                        border: '1px solid var(--border)',
                                        color: 'var(--text-secondary)',
                                    }}
                                >
                                    Format:
                                    <select
                                        value={format}
                                        onChange={(e) => setFormat(e.target.value)}
                                        className="bg-transparent font-semibold outline-none"
                                        style={{ color: 'var(--text)' }}
                                    >
                                        {MODES[mode].f.map((f) => (
                                            <option key={f} value={f} style={{ background: 'var(--surface)' }}>
                                                {f}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            </div>

                            <button
                                type="button"
                                onClick={() => setAdvOpen((v) => !v)}
                                className="rounded-lg px-2.5 py-1.5 text-xs font-medium transition"
                                style={{ color: 'var(--text-secondary)' }}
                            >
                                {advOpen ? 'Hide Advanced' : 'Advanced Options'}
                            </button>
                        </div>

                        {advOpen && (
                            <div
                                className="mt-3.5 grid gap-3 rounded-xl p-3.5 sm:grid-cols-2 lg:grid-cols-3"
                                style={{
                                    background: 'var(--surface-elevated)',
                                    border: '1px solid var(--border)',
                                }}
                            >
                                <label
                                    className="flex cursor-pointer items-center justify-between gap-2 text-xs"
                                    style={{ color: 'var(--text-secondary)' }}
                                >
                                    <span>Embed Subtitles</span>
                                    <span className="flex items-center gap-1.5">
                                        <select
                                            value={subLang}
                                            onChange={(e) => setSubLang(e.target.value)}
                                            className="font-mono-code rounded px-1.5 py-0.5 text-[11px] outline-none"
                                            style={{
                                                background: 'var(--surface)',
                                                border: '1px solid var(--border)',
                                                color: 'var(--text)',
                                            }}
                                        >
                                            {['en', 'es', 'fr', 'de', 'ja', 'hi', 'ne', 'all'].map((l) => (
                                                <option key={l} value={l}>
                                                    {l.toUpperCase()}
                                                </option>
                                            ))}
                                        </select>
                                        <input
                                            type="checkbox"
                                            checked={subtitles}
                                            onChange={(e) => setSubtitles(e.target.checked)}
                                            className="h-4 w-4 accent-emerald-500"
                                        />
                                    </span>
                                </label>

                                <label
                                    className="flex cursor-pointer items-center justify-between gap-2 text-xs"
                                    style={{ color: 'var(--text-secondary)' }}
                                >
                                    <span>Embed Thumbnail &amp; Tags</span>
                                    <input
                                        type="checkbox"
                                        checked={embedMeta}
                                        onChange={(e) => setEmbedMeta(e.target.checked)}
                                        className="h-4 w-4 accent-emerald-500"
                                    />
                                </label>

                                <label
                                    className="flex cursor-pointer items-center justify-between gap-2 text-xs"
                                    style={{ color: 'var(--text-secondary)' }}
                                >
                                    <span>SponsorBlock Skip</span>
                                    <input
                                        type="checkbox"
                                        checked={sponsorblock}
                                        onChange={(e) => setSponsorblock(e.target.checked)}
                                        className="h-4 w-4 accent-emerald-500"
                                    />
                                </label>

                                <label
                                    className="flex cursor-pointer items-center justify-between gap-2 text-xs"
                                    style={{
                                        color: 'var(--text-secondary)',
                                        opacity: ariaAvailable ? 1 : 0.5,
                                    }}
                                >
                                    <span>Aria2c 16x Turbo</span>
                                    <input
                                        type="checkbox"
                                        checked={useAria2}
                                        disabled={!ariaAvailable}
                                        onChange={(e) => setUseAria2(e.target.checked)}
                                        className="h-4 w-4 accent-emerald-500"
                                    />
                                </label>

                                <div
                                    className="flex items-center justify-between gap-2 text-xs sm:col-span-2 lg:col-span-1"
                                    style={{ color: 'var(--text-secondary)' }}
                                >
                                    <span>Keyframe Trim</span>
                                    <span className="flex items-center gap-1.5">
                                        <input
                                            type="text"
                                            value={trimStart}
                                            onChange={(e) => setTrimStart(e.target.value)}
                                            placeholder="00:00"
                                            className="font-mono-code w-16 rounded px-2 py-1 text-[11px] outline-none"
                                            style={{
                                                background: 'var(--surface)',
                                                border: '1px solid var(--border)',
                                                color: 'var(--text)',
                                            }}
                                        />
                                        <span>-</span>
                                        <input
                                            type="text"
                                            value={trimEnd}
                                            onChange={(e) => setTrimEnd(e.target.value)}
                                            placeholder="00:30"
                                            className="font-mono-code w-16 rounded px-2 py-1 text-[11px] outline-none"
                                            style={{
                                                background: 'var(--surface)',
                                                border: '1px solid var(--border)',
                                                color: 'var(--text)',
                                            }}
                                        />
                                    </span>
                                </div>
                            </div>
                        )}
                    </main>

                    {/* Single Media Preview */}
                    {media && !media.is_playlist && (
                        <section
                            className="mb-5 rounded-[18px] p-5"
                            style={{
                                background: 'var(--surface)',
                                border: '1px solid var(--border)',
                                boxShadow: 'var(--shadow)',
                            }}
                        >
                            <div className="grid items-start gap-4 sm:grid-cols-[230px_1fr]">
                                <div
                                    className="relative aspect-video overflow-hidden rounded-xl"
                                    style={{
                                        background: 'var(--surface-elevated)',
                                        border: '1px solid var(--border)',
                                    }}
                                >
                                    {media.thumbnail && (
                                        // eslint-disable-next-line @next/next/no-img-element
                                        <img
                                            src={media.thumbnail}
                                            alt={media.title}
                                            className="h-full w-full object-cover"
                                        />
                                    )}
                                    <span className="font-mono-code absolute bottom-2 right-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] text-white">
                                        {media.duration_str}
                                    </span>
                                </div>

                                <div>
                                    <h2 className="mb-1.5 text-[1.05rem] font-semibold leading-snug">
                                        {media.title}
                                    </h2>
                                    <div
                                        className="mb-3 flex flex-wrap items-center gap-2 text-xs"
                                        style={{ color: 'var(--text-secondary)' }}
                                    >
                                        <span>{media.platform}</span>
                                        <span>•</span>
                                        <span>{media.uploader}</span>
                                        {media.view_count ? (
                                            <>
                                                <span>•</span>
                                                <span>{Number(media.view_count).toLocaleString()} views</span>
                                            </>
                                        ) : null}
                                    </div>

                                    {mode !== 'audio' &&
                                        media.available_qualities &&
                                        media.available_qualities.length > 0 && (
                                            <div className="mb-3.5 flex flex-wrap gap-1.5">
                                                {media.available_qualities.slice(0, 6).map((q) => {
                                                    const selected = selectedQualityChip === q.height;
                                                    return (
                                                        <button
                                                            key={q.height}
                                                            type="button"
                                                            onClick={() => {
                                                                setSelectedQualityChip(q.height);
                                                                const match = MODES[mode].q.find((opt) =>
                                                                    opt.includes(String(q.height))
                                                                );
                                                                setQuality(match || `${q.height}p`);
                                                            }}
                                                            className="font-mono-code rounded-md px-2.5 py-1 text-[11px] transition"
                                                            style={{
                                                                background: selected
                                                                    ? 'var(--accent-soft)'
                                                                    : 'var(--surface-elevated)',
                                                                color: selected
                                                                    ? 'var(--accent)'
                                                                    : 'var(--text-secondary)',
                                                                border: `1px solid ${
                                                                    selected ? 'var(--accent)' : 'var(--border)'
                                                                }`,
                                                                fontWeight: selected ? 600 : 400,
                                                            }}
                                                        >
                                                            {q.label}
                                                            {q.fps >= 50 ? ` ${q.fps}fps` : ''}
                                                            {q.size_mb ? ` • ${q.size_mb}MB` : ''}
                                                        </button>
                                                    );
                                                })}
                                            </div>
                                        )}

                                    <div className="flex flex-wrap items-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() => void enqueueDownload(urlInput.trim(), media.title)}
                                            className="rounded-[9px] px-4 py-2 text-sm font-semibold text-white"
                                            style={{ background: 'var(--accent)' }}
                                        >
                                            Download Now
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                window.open(
                                                    `${apiBase}/api/direct?url=${encodeURIComponent(urlInput.trim())}`,
                                                    '_blank'
                                                )
                                            }
                                            className="rounded-[9px] px-3.5 py-2 text-xs font-medium"
                                            style={{
                                                background: 'var(--surface-elevated)',
                                                border: '1px solid var(--border)',
                                                color: 'var(--text)',
                                            }}
                                        >
                                            Direct Stream ↗
                                        </button>
                                        <span
                                            className="font-mono-code rounded-lg px-2.5 py-1.5 text-xs"
                                            style={{
                                                background: 'var(--surface-elevated)',
                                                border: '1px solid var(--border)',
                                                color: 'var(--text-secondary)',
                                            }}
                                        >
                                            {media.filesize_mb ? `~${media.filesize_mb} MB` : 'Adaptive'}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        </section>
                    )}

                    {/* Playlist Preview */}
                    {media && media.is_playlist && media.entries && (
                        <section
                            className="mb-5 rounded-[18px] p-5"
                            style={{
                                background: 'var(--surface)',
                                border: '1px solid var(--border)',
                                boxShadow: 'var(--shadow)',
                            }}
                        >
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
                                <div>
                                    <h2 className="text-base font-semibold">{media.title}</h2>
                                    <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                                        {media.platform} • {media.count} items • {media.uploader}
                                    </p>
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const allOn = (media.entries || []).every(
                                                (e) => selectedPlaylistUrls[e.url]
                                            );
                                            const next: Record<string, boolean> = {};
                                            (media.entries || []).forEach((e) => {
                                                if (e.url) next[e.url] = !allOn;
                                            });
                                            setSelectedPlaylistUrls(next);
                                        }}
                                        className="rounded-[9px] px-3 py-1.5 text-xs font-medium"
                                        style={{
                                            background: 'var(--surface-elevated)',
                                            border: '1px solid var(--border)',
                                        }}
                                    >
                                        Toggle All
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const chosen = (media.entries || []).filter(
                                                (e) => e.url && selectedPlaylistUrls[e.url]
                                            );
                                            if (!chosen.length) {
                                                showToast('Select at least one track');
                                                return;
                                            }
                                            chosen.forEach((e) => void enqueueDownload(e.url, e.title));
                                            showToast(`Queued ${chosen.length} items`);
                                        }}
                                        className="rounded-[9px] px-3.5 py-1.5 text-xs font-semibold text-white"
                                        style={{ background: 'var(--accent)' }}
                                    >
                                        Download Selected
                                    </button>
                                </div>
                            </div>

                            <div
                                className="max-h-72 overflow-y-auto rounded-xl"
                                style={{
                                    background: 'var(--surface-elevated)',
                                    border: '1px solid var(--border)',
                                }}
                            >
                                {media.entries.map((entry) => (
                                    <label
                                        key={`${entry.index}-${entry.url}`}
                                        className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-xs"
                                        style={{ borderBottom: '1px solid var(--border)' }}
                                    >
                                        <input
                                            type="checkbox"
                                            checked={Boolean(selectedPlaylistUrls[entry.url])}
                                            onChange={(e) =>
                                                setSelectedPlaylistUrls((prev) => ({
                                                    ...prev,
                                                    [entry.url]: e.target.checked,
                                                }))
                                            }
                                            className="accent-emerald-500"
                                        />
                                        <span className="font-mono-code w-6" style={{ color: 'var(--text-muted)' }}>
                                            {String(entry.index).padStart(2, '0')}
                                        </span>
                                        <span className="flex-1 truncate">{entry.title}</span>
                                        <span className="font-mono-code" style={{ color: 'var(--text-secondary)' }}>
                                            {entry.duration_str}
                                        </span>
                                    </label>
                                ))}
                            </div>
                        </section>
                    )}

                    {/* Queue & History */}
                    <div className="mb-2.5 mt-6 flex items-center justify-between">
                        <div className="flex gap-1.5">
                            <button
                                type="button"
                                onClick={() => setQueueTab('queue')}
                                className="rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                                style={{
                                    background: queueTab === 'queue' ? 'var(--surface)' : 'transparent',
                                    border: queueTab === 'queue' ? '1px solid var(--border)' : '1px solid transparent',
                                    color: queueTab === 'queue' ? 'var(--text)' : 'var(--text-muted)',
                                }}
                            >
                                Active Queue ({queue.length})
                            </button>
                            <button
                                type="button"
                                onClick={() => setQueueTab('history')}
                                className="rounded-lg px-2.5 py-1.5 text-xs font-semibold"
                                style={{
                                    background: queueTab === 'history' ? 'var(--surface)' : 'transparent',
                                    border:
                                        queueTab === 'history' ? '1px solid var(--border)' : '1px solid transparent',
                                    color: queueTab === 'history' ? 'var(--text)' : 'var(--text-muted)',
                                }}
                            >
                                History ({history.length})
                            </button>
                        </div>

                        {queueTab === 'history' && history.length > 0 && (
                            <button
                                type="button"
                                onClick={() => {
                                    localStorage.removeItem('omnifetch_history');
                                    setHistory([]);
                                    showToast('History cleared');
                                }}
                                className="text-xs font-medium"
                                style={{ color: 'var(--text-secondary)' }}
                            >
                                Clear History
                            </button>
                        )}
                    </div>

                    {queueTab === 'queue' ? (
                        queue.length === 0 ? (
                            <div
                                className="rounded-xl p-7 text-center text-xs"
                                style={{ border: '1px dashed var(--border)', color: 'var(--text-muted)' }}
                            >
                                No active downloads. Paste a link above to begin.
                            </div>
                        ) : (
                            <div className="space-y-2.5">
                                {queue.map((item) => (
                                    <div
                                        key={item.localId}
                                        className="flex flex-col gap-2 rounded-xl p-3.5"
                                        style={{
                                            background: 'var(--surface)',
                                            border: '1px solid var(--border)',
                                        }}
                                    >
                                        <div className="flex items-center justify-between gap-3">
                                            <div className="min-w-0 flex-1 truncate text-sm font-semibold">
                                                {item.title}
                                            </div>
                                            <div className="flex shrink-0 items-center gap-2">
                                                <span
                                                    className="font-mono-code text-xs"
                                                    style={{
                                                        color:
                                                            item.status === 'completed'
                                                                ? 'var(--accent)'
                                                                : item.status === 'error' ||
                                                                  item.status === 'cancelled'
                                                                ? 'var(--danger)'
                                                                : 'var(--text-secondary)',
                                                    }}
                                                >
                                                    {item.status === 'completed'
                                                        ? `Done (${item.sizeMb ?? '--'} MB)`
                                                        : item.status === 'error' || item.status === 'cancelled'
                                                        ? item.errorMessage || 'Stopped'
                                                        : `${item.percent}% • ${item.speed} • ETA ${item.eta}`}
                                                </span>

                                                {item.status === 'starting' ||
                                                item.status === 'downloading' ||
                                                item.status === 'processing' ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => void cancelItem(item)}
                                                        className="rounded-md px-2 py-0.5 text-[11px] font-semibold"
                                                        style={{
                                                            background: 'var(--surface-elevated)',
                                                            border: '1px solid var(--border)',
                                                            color: 'var(--danger)',
                                                        }}
                                                    >
                                                        Cancel
                                                    </button>
                                                ) : item.status === 'error' || item.status === 'cancelled' ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => retryItem(item)}
                                                        className="rounded-md px-2 py-0.5 text-[11px] font-semibold"
                                                        style={{
                                                            background: 'var(--surface-elevated)',
                                                            border: '1px solid var(--border)',
                                                            color: 'var(--text)',
                                                        }}
                                                    >
                                                        Retry
                                                    </button>
                                                ) : null}
                                            </div>
                                        </div>

                                        <div
                                            className="h-1.5 overflow-hidden rounded-full"
                                            style={{ background: 'var(--surface-elevated)' }}
                                        >
                                            <div
                                                className="h-full transition-all duration-200"
                                                style={{
                                                    width: `${item.percent}%`,
                                                    background:
                                                        item.status === 'error' || item.status === 'cancelled'
                                                            ? 'var(--danger)'
                                                            : 'var(--accent)',
                                                }}
                                            />
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )
                    ) : history.length === 0 ? (
                        <div
                            className="rounded-xl p-7 text-center text-xs"
                            style={{ border: '1px dashed var(--border)', color: 'var(--text-muted)' }}
                        >
                            No download history yet.
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {history.map((item) => (
                                <div
                                    key={`${item.url}-${item.ts}`}
                                    className="flex items-center justify-between gap-3 rounded-xl p-3.5"
                                    style={{
                                        background: 'var(--surface)',
                                        border: '1px solid var(--border)',
                                    }}
                                >
                                    <div className="min-w-0 flex-1 truncate text-sm font-semibold">{item.title}</div>
                                    <div className="flex shrink-0 items-center gap-2">
                                        <span className="font-mono-code text-xs" style={{ color: 'var(--text-secondary)' }}>
                                            {item.sizeMb ?? '--'} MB
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setUrlInput(item.url);
                                                void analyzeUrl(item.url);
                                            }}
                                            className="rounded-md px-2.5 py-1 text-xs font-semibold"
                                            style={{
                                                background: 'var(--surface-elevated)',
                                                border: '1px solid var(--border)',
                                            }}
                                        >
                                            Load URL
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </>
            ) : (
                /* PDF Tools Section */
                <div className="grid gap-5 lg:grid-cols-2">
                    <section
                        className="rounded-[18px] p-5"
                        style={{
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            boxShadow: 'var(--shadow)',
                        }}
                    >
                        <h2 className="text-lg font-bold">Merge PDFs</h2>
                        <p className="mt-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                            Select multiple PDF files to combine into a single downloadable document.
                        </p>
                        <input
                            type="file"
                            accept=".pdf,application/pdf"
                            multiple
                            onChange={(e) => void mergePdfs(e.target.files)}
                            className="mt-4 block w-full rounded-xl p-3 text-xs"
                            style={{
                                background: 'var(--surface-elevated)',
                                border: '1px solid var(--border)',
                                color: 'var(--text-secondary)',
                            }}
                        />
                        {mergeLoading && (
                            <p className="mt-3 text-xs font-medium" style={{ color: 'var(--accent)' }}>
                                Merging documents...
                            </p>
                        )}
                        {mergeError && (
                            <p className="mt-3 text-xs font-medium" style={{ color: 'var(--danger)' }}>
                                {mergeError}
                            </p>
                        )}
                    </section>

                    <section
                        className="rounded-[18px] p-5"
                        style={{
                            background: 'var(--surface)',
                            border: '1px solid var(--border)',
                            boxShadow: 'var(--shadow)',
                        }}
                    >
                        <h2 className="text-lg font-bold">Extract PDF Text</h2>
                        <p className="mt-1.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                            Read every page of a PDF cleanly and copy the extracted text.
                        </p>
                        <input
                            type="file"
                            accept=".pdf,application/pdf"
                            onChange={(e) => void extractPdfText(e.target.files?.[0])}
                            className="mt-4 block w-full rounded-xl p-3 text-xs"
                            style={{
                                background: 'var(--surface-elevated)',
                                border: '1px solid var(--border)',
                                color: 'var(--text-secondary)',
                            }}
                        />
                        {extractLoading && (
                            <p className="mt-3 text-xs font-medium" style={{ color: 'var(--accent)' }}>
                                Extracting text...
                            </p>
                        )}
                        {extractError && (
                            <p className="mt-3 text-xs font-medium" style={{ color: 'var(--danger)' }}>
                                {extractError}
                            </p>
                        )}
                        {pdfPages.length > 0 && (
                            <>
                                <pre
                                    className="font-mono-code mt-4 max-h-72 overflow-auto rounded-xl p-3.5 text-xs leading-6"
                                    style={{
                                        background: 'var(--surface-elevated)',
                                        border: '1px solid var(--border)',
                                        color: 'var(--text)',
                                    }}
                                >
                                    {extractedText}
                                </pre>
                                <button
                                    type="button"
                                    onClick={() => {
                                        void navigator.clipboard.writeText(extractedText);
                                        showToast('Copied text to clipboard');
                                    }}
                                    className="mt-3 rounded-lg px-3.5 py-2 text-xs font-semibold text-white"
                                    style={{ background: 'var(--accent)' }}
                                >
                                    Copy to Clipboard
                                </button>
                            </>
                        )}
                    </section>
                </div>
            )}

            {toastMsg && (
                <div
                    className="fixed bottom-5 right-5 z-50 rounded-xl px-4 py-2.5 text-xs font-medium"
                    style={{
                        background: 'var(--surface-elevated)',
                        color: 'var(--text)',
                        border: '1px solid var(--border-strong)',
                        boxShadow: 'var(--shadow)',
                    }}
                >
                    {toastMsg}
                </div>
            )}
        </div>
    );
}
