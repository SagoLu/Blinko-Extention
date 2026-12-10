# Blinko macOS 局域网 ASR 语音转写服务（Apple Silicon 加速）

配合 Blinko 浏览器扩展实现**「路线 1（浏览器直接提平台字幕）+ 路线 2（无字幕视频自动走局域网 macOS ASR 转文字）」**混合视频采集。

## 特性
- **专为 Apple Silicon (M1/M2/M3/M4) 优化**：默认采用苹果官方 MLX 框架驱动 `whisper-large-v3-turbo`（Metal GPU 加速，10 分钟视频通常仅需数秒完成转写并输出 `[MM:SS]` 时间轴），同时支持一键切换阿里 `SenseVoiceSmall`。
- **仅拉取极小纯音频流**：通过 `yt-dlp` 仅下载纯音频（不下载几百 MB 的视频画面），转写完自动清理临时文件。
- **一机多用**：除供扩展调用的 `/api/transcribe` 外，同时额外暴露了兼容 OpenAI 标准的 `/v1/audio/transcriptions` 接口，可直接填到 Cherry Studio、Blinko 服务端、Dify 等任何支持 OpenAI Whisper 接口的工具中使用。

## 一键启动（在你的 macOS 上执行）

```bash
git clone https://github.com/SagoLu/Blinko-Extention.git
cd Blinko-Extention/macos-asr-service
chmod +x start.sh
./start.sh
```

启动成功后终端会直接打印出本机局域网地址（例如 `http://192.168.1.50:8765`），将其粘贴到浏览器扩展设置页的 **「局域网 macOS ASR 服务地址」** 并点击 **「测试 ASR 连接」** 即可。

## 可选环境变量配置

```bash
# 如需下载会员/登录态受限视频的音频，可指定复用 Mac 本地浏览器 Cookie（safari / chrome / edge）
YTDLP_COOKIES_FROM_BROWSER=chrome ./start.sh

# 如需切换为阿里 FunASR SenseVoiceSmall 模型
ASR_BACKEND=sensevoice ./start.sh

# 自定义端口（默认 8765）
PORT=8765 ./start.sh
```
