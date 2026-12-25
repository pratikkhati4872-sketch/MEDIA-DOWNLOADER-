import asyncio
import json
import re
import shutil
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Optional

import yt_dlp
from fastapi import APIRouter, BackgroundTasks, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, StreamingResponse
from pydantic import BaseModel

router = APIRouter()

DOWNLOAD_DIR = Path(tempfile.gettempdir()) / 'omnifetch_downloads'
DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)

EXECUTOR = ThreadPoolExecutor(max_workers=8)
HAS_ARIA2 = shutil.which('aria2c') is not None
HAS_FFMPEG = shutil.which('ffmpeg') is not None

# In-memory TTL Metadata Cache (url -> (timestamp, data))
INFO_CACHE: Dict[str, tuple[float, dict]] = {}
CACHE_TTL = 300
MAX_CACHE_ENTRIES = 120

# Active Download Tasks (task_id -> task state)
TASKS: Dict[str, Dict[str, Any]] = {}
TASK_TTL = 1800


class DownloadCancelled(Exception):
    """Raised inside yt-dlp progress hook when user cancels a task."""


class AnalyzeRequest(BaseModel):
    url: str
    allow_playlist: bool = True


class DownloadRequest(BaseModel):
    url: str
    mode: str = 'video'          # video | audio | mute
    quality: str = '1080'        # 2160 | 1440 | 1080 | 720 | 480 | 320 | 192
    format: str = 'mp4'          # mp4 | mkv | webm | mp3 | m4a | flac | opus
    subtitles: bool = False
    sub_lang: str = 'en'
    embed_meta: bool = True
    sponsorblock: bool = False
    use_aria2: bool = False
    trim_start: Optional[str] = None
    trim_end: Optional[str] = None


def cleanup_task_dir(task_id: str):
    task_dir = DOWNLOAD_DIR / task_id
    if task_dir.exists():
        shutil.rmtree(task_dir, ignore_errors=True)
    TASKS.pop(task_id, None)


async def periodic_cleanup():
    while True:
        await asyncio.sleep(120)
        now = time.time()
        expired_cache = [k for k, (ts, _) in INFO_CACHE.items() if now - ts > CACHE_TTL]
        for k in expired_cache:
            INFO_CACHE.pop(k, None)

        expired_tasks = [
            tid for tid, t in TASKS.items()
            if t.get('status') in ('completed', 'error', 'cancelled')
            and (now - t.get('updated_at', now)) > TASK_TTL
        ]
        for tid in expired_tasks:
            cleanup_task_dir(tid)


def parse_time_to_seconds(t: Optional[str]) -> Optional[float]:
    if not t or not t.strip():
        return None
    parts = [float(p) for p in t.strip().split(':')]
    if len(parts) == 1:
        return parts[0]
    if len(parts) == 2:
        return parts[0] * 60 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600 + parts[1] * 60 + parts[2]
    return None


def format_duration(seconds: Optional[float]) -> str:
    if not seconds:
        return 'Live / Short'
    total = int(seconds)
    mins, secs = divmod(total, 60)
    hrs, mins = divmod(mins, 60)
    return f'{hrs:02d}:{mins:02d}:{secs:02d}' if hrs else f'{mins:02d}:{secs:02d}'


def base_ydl_opts(use_aria2: bool = False) -> dict:
    opts: Dict[str, Any] = {
        'quiet': True,
        'no_warnings': True,
        'noplaylist': True,
        'socket_timeout': 15,
        'retries': 3,
        'fragment_retries': 5,
        'concurrent_fragment_downloads': 16,
        'http_chunk_size': 10485760,
        'cachedir': False,
        'http_headers': {
            'User-Agent': (
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
                'AppleWebKit/537.36 (KHTML, like Gecko) '
                'Chrome/131.0.0.0 Safari/537.36'
            ),
        },
        'extractor_args': {
            'youtube': {'player_client': ['ios', 'android', 'mweb']},
        },
    }
    if use_aria2 and HAS_ARIA2:
        opts['external_downloader'] = 'aria2c'
        opts['external_downloader_args'] = {
            'default': ['-x', '16', '-s', '16', '-k', '1M', '--summary-interval=1']
        }
    return opts


def summarize_formats(formats: List[dict]) -> List[dict]:
    by_height: Dict[int, dict] = {}
    for f in formats or []:
        height = f.get('height')
        vcodec = f.get('vcodec')
        if not height or not vcodec or vcodec == 'none':
            continue
        fps = int(f.get('fps') or 0)
        size = f.get('filesize') or f.get('filesize_approx') or 0
        existing = by_height.get(height)
        if not existing or size > existing['size_bytes'] or fps > existing['fps']:
            by_height[height] = {
                'height': height,
                'label': f'{height}p' + (' (4K)' if height >= 2160 else ' (2K)' if height >= 1440 else ''),
                'fps': fps,
                'size_bytes': size,
                'size_mb': round(size / (1024 * 1024), 1) if size else None,
                'ext': f.get('ext') or 'mp4',
            }
    return sorted(by_height.values(), key=lambda x: x['height'], reverse=True)


def extract_metadata_sync(url: str, allow_playlist: bool = True) -> dict:
    cache_key = f'{url}|pl={allow_playlist}'
    now = time.time()
    cached = INFO_CACHE.get(cache_key)
    if cached and (now - cached[0]) < CACHE_TTL:
        return cached[1]

    opts = base_ydl_opts(use_aria2=False)
    opts['skip_download'] = True
    opts['noplaylist'] = not allow_playlist
    opts['extract_flat'] = 'in_playlist'

    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
        if not info:
            raise ValueError('Could not extract media metadata.')

        if info.get('_type') == 'playlist' or 'entries' in info:
            entries = [e for e in (info.get('entries') or []) if e]
            items = []
            for idx, entry in enumerate(entries[:100], start=1):
                entry_url = entry.get('url') or entry.get('webpage_url') or ''
                if entry_url and not entry_url.startswith('http') and entry.get('id'):
                    if 'youtube' in (info.get('extractor_key') or '').lower():
                        entry_url = f"https://www.youtube.com/watch?v={entry['id']}"
                items.append({
                    'index': idx,
                    'id': entry.get('id'),
                    'title': entry.get('title') or f'Track {idx}',
                    'duration_str': format_duration(entry.get('duration')),
                    'url': entry_url,
                    'thumbnail': entry.get('thumbnail') or (
                        entry.get('thumbnails', [{}])[-1].get('url') if entry.get('thumbnails') else None
                    ),
                })
            result = {
                'is_playlist': True,
                'id': info.get('id'),
                'title': info.get('title') or 'Untitled Playlist',
                'uploader': info.get('uploader') or info.get('channel') or 'Unknown Creator',
                'platform': info.get('extractor_key') or 'Web',
                'count': len(entries),
                'entries': items,
            }
        else:
            filesize = info.get('filesize') or info.get('filesize_approx') or 0
            if not filesize and info.get('formats'):
                filesize = max(
                    (f.get('filesize') or f.get('filesize_approx') or 0 for f in info['formats']),
                    default=0,
                )

            duration = info.get('duration') or 0
            result = {
                'is_playlist': False,
                'id': info.get('id'),
                'title': info.get('title') or 'Untitled Media',
                'uploader': info.get('uploader') or info.get('channel') or 'Unknown Creator',
                'platform': info.get('extractor_key') or 'Web',
                'thumbnail': info.get('thumbnail'),
                'duration': duration,
                'duration_str': format_duration(duration),
                'view_count': info.get('view_count'),
                'filesize_mb': round(filesize / (1024 * 1024), 1) if filesize else None,
                'direct_url': info.get('url'),
                'ext': info.get('ext'),
                'available_qualities': summarize_formats(info.get('formats') or []),
            }

        if len(INFO_CACHE) >= MAX_CACHE_ENTRIES:
            oldest_key = min(INFO_CACHE, key=lambda k: INFO_CACHE[k][0])
            INFO_CACHE.pop(oldest_key, None)

        INFO_CACHE[cache_key] = (now, result)
        return result


@router.get('/health')
async def health():
    active_count = sum(
        1 for t in TASKS.values() if t.get('status') in ('queued', 'starting', 'downloading', 'processing')
    )
    return {
        'status': 'ok',
        'version': '4.0',
        'yt_dlp_version': yt_dlp.version.__version__,
        'aria2c_accelerated': HAS_ARIA2,
        'ffmpeg_available': HAS_FFMPEG,
        'active_tasks': active_count,
    }


@router.post('/info')
async def get_info(req: AnalyzeRequest):
    url = req.url.strip()
    if not url:
        raise HTTPException(status_code=400, detail='URL is required')
    loop = asyncio.get_running_loop()
    try:
        return await loop.run_in_executor(EXECUTOR, extract_metadata_sync, url, req.allow_playlist)
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


def run_download_sync(task_id: str, req: DownloadRequest, loop: asyncio.AbstractEventLoop):
    task = TASKS[task_id]
    queue: asyncio.Queue = task['queue']
    cancel_event: threading.Event = task['cancel_event']
    task_dir = DOWNLOAD_DIR / task_id
    task_dir.mkdir(parents=True, exist_ok=True)

    def push_event(payload: dict):
        task['last_event'] = payload
        task['updated_at'] = time.time()
        loop.call_soon_threadsafe(queue.put_nowait, payload)

    def check_cancelled():
        if cancel_event.is_set():
            raise DownloadCancelled('Download cancelled by user.')

    def progress_hook(d: dict):
        check_cancelled()
        status = d.get('status')
        if status == 'downloading':
            total = d.get('total_bytes') or d.get('total_bytes_estimate') or 0
            downloaded = d.get('downloaded_bytes') or 0
            pct = round((downloaded / total) * 100, 1) if total else 0
            speed = d.get('speed') or 0
            speed_str = f'{speed / (1024 * 1024):.1f} MB/s' if speed else 'calculating...'
            eta = d.get('eta')
            task['status'] = 'downloading'
            push_event({
                'status': 'downloading',
                'percent': min(pct, 99.0),
                'speed': speed_str,
                'eta': f'{eta}s' if eta is not None else '--',
            })
        elif status == 'finished':
            task['status'] = 'processing'
            push_event({
                'status': 'processing',
                'percent': 99.0,
                'speed': 'Merging streams...',
                'eta': '0s',
            })

    def postprocessor_hook(d: dict):
        check_cancelled()
        if d.get('status') == 'started':
            push_event({
                'status': 'processing',
                'percent': 99.5,
                'speed': 'FFmpeg encoding...',
                'eta': '0s',
            })

    start_s = parse_time_to_seconds(req.trim_start)
    end_s = parse_time_to_seconds(req.trim_end)
    is_trimming = start_s is not None or end_s is not None

    opts = base_ydl_opts(use_aria2=(req.use_aria2 and not is_trimming))
    opts['outtmpl'] = str(task_dir / '%(title).100B.%(ext)s')
    opts['progress_hooks'] = [progress_hook]
    opts['postprocessor_hooks'] = [postprocessor_hook]
    opts['postprocessors'] = []

    height_match = re.search(r'\d+', req.quality)
    q_val = height_match.group(0) if height_match else '1080'
    fmt = req.format.lower().split()[0]

    if req.mode == 'audio':
        opts['format'] = 'bestaudio/best'
        opts['postprocessors'].append({
            'key': 'FFmpegExtractAudio',
            'preferredcodec': fmt,
            'preferredquality': q_val if int(q_val) <= 320 else '320',
        })
    elif req.mode == 'mute':
        opts['format'] = f'bestvideo[height<={q_val}]/best[height<={q_val}]'
        if HAS_FFMPEG:
            opts['merge_output_format'] = fmt
    else:
        if HAS_FFMPEG:
            opts['format'] = f'bestvideo[height<={q_val}]+bestaudio/best[height<={q_val}]/best'
            opts['merge_output_format'] = fmt
        else:
            opts['format'] = f'best[height<={q_val}][ext=mp4]/best'

    if req.subtitles:
        opts['writesubtitles'] = True
        opts['writeautomaticsub'] = True
        opts['embedsubtitles'] = True
        lang = (req.sub_lang or 'en').strip()
        opts['subtitleslangs'] = ['all'] if lang == 'all' else [f'{lang}.*', lang]

    if req.embed_meta and HAS_FFMPEG:
        opts['writethumbnail'] = True
        opts['postprocessors'].append({'key': 'FFmpegMetadata'})
        if fmt in ('mp4', 'm4a', 'mp3', 'flac', 'mkv'):
            opts['postprocessors'].append({'key': 'EmbedThumbnail'})

    if req.sponsorblock:
        opts['postprocessors'].append({
            'key': 'SponsorBlock',
            'categories': ['sponsor', 'selfpromo', 'interaction'],
        })
        opts['postprocessors'].append({
            'key': 'ModifyChapters',
            'remove_sponsor_segments': ['sponsor', 'selfpromo', 'interaction'],
        })

    if is_trimming:
        from yt_dlp.utils import download_range_func
        opts['download_ranges'] = download_range_func(None, [(start_s or 0, end_s or float('inf'))])
        opts['force_keyframes_at_cuts'] = True

    try:
        task['status'] = 'starting'
        push_event({'status': 'starting', 'percent': 2, 'speed': 'Connecting...', 'eta': '--'})
        check_cancelled()

        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.download([req.url.strip()])

        check_cancelled()

        files = [
            f for f in task_dir.iterdir()
            if f.is_file() and not f.name.endswith(('.part', '.ytdl', '.webp', '.jpg', '.png', '.vtt', '.srt'))
        ]
        if not files:
            files = [f for f in task_dir.iterdir() if f.is_file()]
        if not files:
            raise RuntimeError('Output file was not generated.')

        final_file = max(files, key=lambda f: f.stat().st_size)
        task['file_path'] = str(final_file)
        task['filename'] = final_file.name
        task['status'] = 'completed'

        push_event({
            'status': 'completed',
            'percent': 100,
            'filename': final_file.name,
            'size_mb': round(final_file.stat().st_size / (1024 * 1024), 2),
        })
    except DownloadCancelled:
        task['status'] = 'cancelled'
        push_event({'status': 'cancelled', 'message': 'Cancelled by user'})
        shutil.rmtree(task_dir, ignore_errors=True)
    except Exception as e:
        task['status'] = 'error'
        push_event({'status': 'error', 'message': str(e)})


@router.post('/download')
async def start_download(req: DownloadRequest):
    task_id = uuid.uuid4().hex[:12]
    loop = asyncio.get_running_loop()
    TASKS[task_id] = {
        'status': 'queued',
        'queue': asyncio.Queue(),
        'cancel_event': threading.Event(),
        'last_event': None,
        'updated_at': time.time(),
        'file_path': None,
        'filename': None,
    }
    loop.run_in_executor(EXECUTOR, run_download_sync, task_id, req, loop)
    return {'task_id': task_id}


# Backwards compatibility for GET /api/download?url=...
@router.get('/download')
async def legacy_download_media(url: str):
    try:
        loop = asyncio.get_running_loop()
        info = await loop.run_in_executor(EXECUTOR, extract_metadata_sync, url.strip(), False)
        return {
            'status': 'success',
            'title': info.get('title'),
            'thumbnail': info.get('thumbnail'),
            'duration': info.get('duration'),
            'download_url': info.get('direct_url'),
            'ext': info.get('ext'),
        }
    except Exception as error:
        return JSONResponse(status_code=500, content={'status': 'error', 'message': str(error)})


@router.post('/cancel/{task_id}')
async def cancel_download(task_id: str):
    task = TASKS.get(task_id)
    if not task:
        raise HTTPException(status_code=404, detail='Task not found')
    task['cancel_event'].set()
    task['status'] = 'cancelled'
    return {'status': 'cancelling', 'task_id': task_id}


@router.get('/progress/{task_id}')
async def stream_progress(task_id: str):
    if task_id not in TASKS:
        raise HTTPException(status_code=404, detail='Task not found')

    task = TASKS[task_id]
    queue: asyncio.Queue = task['queue']

    async def event_generator():
        last = task.get('last_event')
        if last and last.get('status') in ('completed', 'error', 'cancelled'):
            yield f'data: {json.dumps(last)}\n\n'
            return

        while True:
            try:
                data = await asyncio.wait_for(queue.get(), timeout=25.0)
                yield f'data: {json.dumps(data)}\n\n'
                if data.get('status') in ('completed', 'error', 'cancelled'):
                    break
            except asyncio.TimeoutError:
                yield f"data: {json.dumps({'status': 'keepalive'})}\n\n"

    return StreamingResponse(event_generator(), media_type='text/event-stream')


@router.get('/file/{task_id}')
async def fetch_file(task_id: str, background_tasks: BackgroundTasks):
    task = TASKS.get(task_id)
    if not task or not task.get('file_path'):
        raise HTTPException(status_code=404, detail='File not ready or expired')

    file_path = Path(task['file_path'])
    if not file_path.exists():
        raise HTTPException(status_code=404, detail='File missing')

    background_tasks.add_task(cleanup_task_dir, task_id)
    return FileResponse(
        path=file_path,
        filename=task['filename'],
        media_type='application/octet-stream',
    )


@router.get('/direct')
async def direct_redirect(url: str = Query(...)):
    loop = asyncio.get_running_loop()
    info = await loop.run_in_executor(EXECUTOR, extract_metadata_sync, url.strip(), False)
    if info.get('direct_url'):
        return RedirectResponse(info['direct_url'])
    raise HTTPException(status_code=400, detail='Direct stream unavailable; use /api/download')
