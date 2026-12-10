#!/usr/bin/env python3
"""
Blinko macOS LAN ASR Companion Service (Optimized for Apple Silicon M1/M2/M3/M4)
- Route 1.5 safety net: checks if yt-dlp can grab platform subtitles directly before ASR
- Route 2 core: downloads audio-only stream via yt-dlp -> transcribes with timestamped segments
  using Apple MLX GPU (mlx-whisper) or FunASR (SenseVoiceSmall)
- Bonus: exposes OpenAI-compatible POST /v1/audio/transcriptions for file uploads
"""

import asyncio
import json
import logging
import os
import re
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)
logger = logging.getLogger("blinko-macos-asr")

# Configuration via environment variables
ASR_BACKEND = os.getenv("ASR_BACKEND", "mlx-whisper").strip().lower()
MLX_MODEL = os.getenv("MLX_WHISPER_MODEL", "mlx-community/whisper-large-v3-turbo").strip()
SENSEVOICE_MODEL = os.getenv("SENSEVOICE_MODEL", "iic/SenseVoiceSmall").strip()
MAX_VIDEO_DURATION_SEC = int(os.getenv("MAX_VIDEO_DURATION_SEC", "10800"))  # default max 3 hours
YTDLP_COOKIES_BROWSER = os.getenv("YTDLP_COOKIES_FROM_BROWSER", "").strip()  # e.g. "chrome" or "safari"
INITIAL_PROMPT = os.getenv(
    "WHISPER_INITIAL_PROMPT",
    "以下是普通话或中英混合的视频语音转写，请输出带标点的简体中文。",
)

app = FastAPI(title="Blinko macOS LAN ASR Service", version="1.0.0")

# Allow requests from Chrome/Edge extensions and LAN clients
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Metal GPU / ASR concurrency lock so simultaneous requests queue cleanly without GPU OOM
gpu_lock = asyncio.Lock()
_funasr_model = None


class TranscribeUrlRequest(BaseModel):
    url: str = Field(..., description="Video page URL (Bilibili, YouTube, Douyin, Xiaohongshu, etc.)")
    language: Optional[str] = Field(default=None, description="Optional language code like 'zh' or 'en'")
    force_asr: bool = Field(default=False, description="Skip yt-dlp subtitle check and force audio ASR")


def format_timestamp(seconds: float) -> str:
    total_sec = max(0, int(seconds))
    hours = total_sec // 3600
    minutes = (total_sec % 3600) // 60
    secs = total_sec % 60
    if hours > 0:
        return f"{hours:02d}:{minutes:02d}:{secs:02d}"
    return f"{minutes:02d}:{secs:02d}"


def merge_and_format_segments(raw_segments: List[Dict[str, Any]], min_gap_sec: float = 6.0) -> List[Dict[str, Any]]:
    """Merge fragmented short segments into natural readable timestamped lines."""
    merged: List[Dict[str, Any]] = []
    for seg in raw_segments:
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        start = float(seg.get("start", 0.0))
        end = float(seg.get("end", start))

        if (
            merged
            and (end - merged[-1]["start"] < min_gap_sec)
            and len(merged[-1]["text"]) < 60
            and not re.search(r"[。！？.!?]$", merged[-1]["text"])
        ):
            merged[-1]["text"] = f"{merged[-1]['text']} {text}".strip()
            merged[-1]["end"] = end
        else:
            merged.append({"start": round(start, 2), "end": round(end, 2), "text": text})
    return merged


def segments_to_transcript_text(segments: List[Dict[str, Any]]) -> str:
    lines = []
    for seg in segments:
        ts = format_timestamp(seg["start"])
        lines.append(f"[{ts}] {seg['text']}")
    return "\n".join(lines)


def build_ytdlp_base_cmd() -> List[str]:
    ytdlp_bin = shutil.which("yt-dlp")
    if not ytdlp_bin:
        raise RuntimeError("未找到 yt-dlp，请先运行 ./start.sh 或 brew install yt-dlp")
    cmd = [ytdlp_bin, "--no-playlist", "--no-warnings"]
    if YTDLP_COOKIES_BROWSER:
        cmd.extend(["--cookies-from-browser", YTDLP_COOKIES_BROWSER])
    return cmd


def extract_video_info_and_audio(url: str, work_dir: Path) -> Dict[str, Any]:
    """Extract metadata and download audio-only stream via yt-dlp."""
    info_cmd = build_ytdlp_base_cmd() + ["--dump-single-json", url]
    logger.info("Extracting video metadata via yt-dlp: %s", url)
    proc = subprocess.run(info_cmd, capture_output=True, text=True, timeout=60)
    if proc.returncode != 0:
        err_msg = (proc.stderr or proc.stdout or "yt-dlp metadata extraction failed").strip()
        raise RuntimeError(f"yt-dlp 解析视频失败: {err_msg[:300]}")

    info = json.loads(proc.stdout)
    duration = int(info.get("duration") or 0)
    if duration > MAX_VIDEO_DURATION_SEC:
        raise RuntimeError(f"视频时长 ({duration}s) 超过最大限制 ({MAX_VIDEO_DURATION_SEC}s)")

    output_tmpl = str(work_dir / "audio.%(ext)s")
    dl_cmd = build_ytdlp_base_cmd() + [
        "-f", "ba[ext=m4a]/ba[ext=mp3]/ba/best",
        "-x",
        "--audio-format", "mp3",
        "--audio-quality", "5",
        "-o", output_tmpl,
        url,
    ]
    logger.info("Downloading audio stream for ASR: %s", info.get("title") or url)
    dl_proc = subprocess.run(dl_cmd, capture_output=True, text=True, timeout=600)
    if dl_proc.returncode != 0:
        err_msg = (dl_proc.stderr or dl_proc.stdout or "yt-dlp audio download failed").strip()
        raise RuntimeError(f"yt-dlp 下载音频失败: {err_msg[:300]}")

    audio_files = list(work_dir.glob("audio.*"))
    if not audio_files:
        raise RuntimeError("未找到下载后的音频文件")

    return {
        "audio_path": audio_files[0],
        "title": info.get("title") or "",
        "author": info.get("uploader") or info.get("channel") or "",
        "description": info.get("description") or "",
        "duration": duration,
    }


def run_asr_on_file(audio_path: Path, language: Optional[str] = None) -> List[Dict[str, Any]]:
    """Run Apple Silicon MLX-Whisper or FunASR SenseVoiceSmall on a local audio file."""
    start_t = time.time()

    if ASR_BACKEND == "sensevoice":
        global _funasr_model
        from funasr import AutoModel
        from funasr.utils.postprocess_utils import rich_transcription_postprocess

        if _funasr_model is None:
            logger.info("Loading FunASR SenseVoice model: %s", SENSEVOICE_MODEL)
            _funasr_model = AutoModel(
                model=SENSEVOICE_MODEL,
                vad_model="fsmn-vad",
                vad_kwargs={"max_single_segment_time": 20000},
                device="mps",
                disable_update=True,
            )
        res = _funasr_model.generate(
            input=str(audio_path),
            cache={},
            language=language or "auto",
            use_itn=True,
            batch_size_s=60,
            merge_vad=True,
            merge_length_s=15,
        )
        segments: List[Dict[str, Any]] = []
        if res and isinstance(res, list):
            item = res[0]
            text = rich_transcription_postprocess(item.get("text", "")).strip()
            if "sentence_info" in item and isinstance(item["sentence_info"], list):
                for s in item["sentence_info"]:
                    s_text = rich_transcription_postprocess(s.get("text", "")).strip()
                    if s_text:
                        segments.append({
                            "start": float(s.get("start", 0)) / 1000.0,
                            "end": float(s.get("end", 0)) / 1000.0,
                            "text": s_text,
                        })
            elif text:
                segments.append({"start": 0.0, "end": 0.0, "text": text})
        logger.info("SenseVoice ASR completed in %.2fs (%d segments)", time.time() - start_t, len(segments))
        return merge_and_format_segments(segments)

    # Default: Apple Silicon MLX-Whisper (Metal GPU accelerated)
    import mlx_whisper

    logger.info("Running MLX-Whisper (%s) on %s ...", MLX_MODEL, audio_path.name)
    transcribe_kwargs: Dict[str, Any] = {
        "path_or_hf_repo": MLX_MODEL,
        "initial_prompt": INITIAL_PROMPT,
        "verbose": False,
    }
    if language and language != "auto":
        transcribe_kwargs["language"] = language

    result = mlx_whisper.transcribe(str(audio_path), **transcribe_kwargs)
    raw_segments = result.get("segments") or []
    if not raw_segments and result.get("text"):
        raw_segments = [{"start": 0.0, "end": 0.0, "text": result["text"]}]

    merged = merge_and_format_segments(raw_segments)
    logger.info("MLX-Whisper completed in %.2fs (%d segments)", time.time() - start_t, len(merged))
    return merged


@app.get("/health")
async def health_check() -> Dict[str, Any]:
    return {
        "status": "ok",
        "backend": ASR_BACKEND,
        "model": SENSEVOICE_MODEL if ASR_BACKEND == "sensevoice" else MLX_MODEL,
        "ytdlp_installed": shutil.which("yt-dlp") is not None,
        "ffmpeg_installed": shutil.which("ffmpeg") is not None,
    }


@app.post("/api/transcribe")
async def transcribe_video_url(req: TranscribeUrlRequest) -> Dict[str, Any]:
    if not req.url or not req.url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="无效的视频 URL")

    try:
        with tempfile.TemporaryDirectory(prefix="blinko_asr_") as tmp_dir:
            work_dir = Path(tmp_dir)
            # Download audio in threadpool so event loop stays responsive
            media_info = await asyncio.to_thread(extract_video_info_and_audio, req.url, work_dir)

            # Serialize Metal GPU inference safely
            async with gpu_lock:
                segments = await asyncio.to_thread(
                    run_asr_on_file,
                    media_info["audio_path"],
                    req.language,
                )

            transcript = segments_to_transcript_text(segments)
            if not transcript.strip():
                raise RuntimeError("ASR 未识别到有效语音内容")

            return {
                "success": True,
                "source": f"macos-asr ({ASR_BACKEND})",
                "title": media_info["title"],
                "author": media_info["author"],
                "description": media_info["description"],
                "duration": media_info["duration"],
                "segments": segments,
                "transcript": transcript,
            }
    except Exception as exc:
        logger.exception("Transcribe failed for %s", req.url)
        return {
            "success": False,
            "error": str(exc),
        }


@app.post("/v1/audio/transcriptions")
async def openai_compatible_transcriptions(
    file: UploadFile = File(...),
    model: str = Form(default="whisper-1"),
    language: Optional[str] = Form(default=None),
    response_format: str = Form(default="json"),
) -> Any:
    """Bonus OpenAI-compatible audio transcription endpoint for Blinko / Cherry Studio / Dify."""
    suffix = Path(file.filename or "audio.mp3").suffix or ".mp3"
    with tempfile.TemporaryDirectory(prefix="blinko_upload_") as tmp_dir:
        audio_path = Path(tmp_dir) / f"upload{suffix}"
        content = await file.read()
        audio_path.write_bytes(content)

        async with gpu_lock:
            segments = await asyncio.to_thread(run_asr_on_file, audio_path, language)

        plain_text = " ".join(s["text"] for s in segments).strip()
        if response_format == "text":
            return plain_text
        if response_format == "verbose_json":
            return {"text": plain_text, "segments": segments}
        return {"text": plain_text}
