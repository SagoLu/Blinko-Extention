#!/usr/bin/env bash
set -e

cd "$(dirname "$0")"

echo "=================================================="
echo "  Blinko macOS Apple Silicon 本地 ASR 服务启动脚本"
echo "=================================================="

# 默认使用国内 HuggingFace 镜像加速首次模型权重下载（约 1.5GB）
export HF_ENDPOINT="${HF_ENDPOINT:-https://hf-mirror.com}"
export HOST="${HOST:-0.0.0.0}"
export PORT="${PORT:-8765}"
export ASR_BACKEND="${ASR_BACKEND:-mlx-whisper}"
export MLX_WHISPER_MODEL="${MLX_WHISPER_MODEL:-mlx-community/whisper-large-v3-turbo}"

# 1. 检查 ffmpeg 与 yt-dlp
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "⚙️ 未检测到 ffmpeg，正在通过 Homebrew 安装..."
  brew install ffmpeg
fi

if ! command -v yt-dlp >/dev/null 2>&1; then
  echo "⚙️ 未检测到 yt-dlp，正在通过 Homebrew 安装..."
  brew install yt-dlp
fi

# 2. 创建并激活 Python 虚拟环境
if [ ! -d ".venv" ]; then
  echo "🐍 正在创建 Python 虚拟环境 (.venv)..."
  python3 -m venv .venv
fi

source .venv/bin/activate

# 3. 安装依赖
echo "📦 检查并安装 Python 依赖..."
pip install --upgrade pip -q
pip install -r requirements.txt -q

if [ "$ASR_BACKEND" = "sensevoice" ]; then
  echo "📦 正在检查 FunASR (SenseVoice) 依赖..."
  pip install funasr modelscope torch torchaudio -q
fi

# 获取本机局域网 IP 方便复制到浏览器扩展设置
LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo "127.0.0.1")

echo ""
echo "✅ 启动就绪！请将以下地址填入 Blinko 浏览器扩展的「macOS ASR 服务地址」："
echo "👉 http://${LAN_IP}:${PORT}"
echo "   (同时兼容 OpenAI 语音接口: http://${LAN_IP}:${PORT}/v1/audio/transcriptions)"
echo "=================================================="
echo ""

exec uvicorn server:app --host "$HOST" --port "$PORT"
