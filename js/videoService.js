import { getFullApiUrl, normalizeAuthToken } from './api.js';

export function formatVideoTimestamp(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = n => String(n).padStart(2, '0');
    if (hrs > 0) {
        return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
    }
    return `${pad(mins)}:${pad(secs)}`;
}

// 合并过于零碎的口语字幕片段（例如每秒一条的短词），保留清晰可读的时间轴段落
export function mergeAndFormatVideoSegments(rawSegments) {
    if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
        return '';
    }

    const merged = [];
    for (const item of rawSegments) {
        const text = String(item.text ?? item.content ?? '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const start = Number(item.start ?? item.from ?? 0) || 0;
        const end = Number(item.end ?? item.to ?? start) || start;

        const prev = merged[merged.length - 1];
        if (
            prev &&
            (end - prev.start < 10) &&
            prev.text.length < 55 &&
            !/[。！？.!?]$/.test(prev.text)
        ) {
            // 中文之间用逗号或空格自然衔接，英文用空格
            const joiner = /[\u4e00-\u9fa5]$/.test(prev.text) && /^[\u4e00-\u9fa5]/.test(text) ? '，' : ' ';
            prev.text = `${prev.text}${joiner}${text}`;
            prev.end = end;
        } else {
            merged.push({ start, end, text });
        }
    }

    return merged
        .map(seg => `[${formatVideoTimestamp(seg.start)}] ${seg.text}`)
        .join('\n');
}

// 路线 1 后台拉取 B 站字幕 JSON（在 background worker 中请求以避免页面 CORS 限制）
export async function fetchBilibiliSubtitleJson(subtitleUrl) {
    if (!subtitleUrl) return [];
    const normalized = subtitleUrl.startsWith('//')
        ? `https:${subtitleUrl}`
        : subtitleUrl.replace(/^http:\/\//i, 'https://');

    const resp = await fetch(normalized, { credentials: 'omit' });
    if (!resp.ok) {
        throw new Error(`拉取 B 站字幕文件失败: HTTP ${resp.status}`);
    }
    const data = await resp.json();
    if (!Array.isArray(data?.body)) {
        return [];
    }
    return data.body.map(item => ({
        start: Number(item.from) || 0,
        end: Number(item.to) || 0,
        text: String(item.content || '').trim()
    })).filter(s => s.text);
}

export function normalizeAsrBaseUrl(rawUrl) {
    if (!rawUrl) return '';
    return rawUrl.trim()
        .replace(/\/+$/, '')
        .replace(/\/api\/transcribe$/i, '')
        .replace(/\/health$/i, '');
}

// 路线 2：调用局域网 macOS Qwen3-ASR 服务拉取音频并结合视频标题/简介上下文热词转写为带时间戳文本
export async function transcribeVideoViaMacosAsr(videoUrl, asrServerUrl, contextMeta = {}) {
    const baseUrl = normalizeAsrBaseUrl(asrServerUrl || 'http://192.168.31.88:8788');
    if (!baseUrl) {
        throw new Error('该视频无平台内置字幕，且尚未配置局域网 macOS ASR 服务地址');
    }

    const contextHint = [contextMeta.title, contextMeta.author, (contextMeta.description || '').slice(0, 300)]
        .filter(Boolean)
        .join(' | ');

    const resp = await fetch(`${baseUrl}/api/transcribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            url: videoUrl,
            context: contextHint
        })
    });

    if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        throw new Error(`macOS ASR 服务响应错误 (${resp.status}): ${errText.slice(0, 200)}`);
    }

    const data = await resp.json();
    if (!data.success || !data.transcript) {
        throw new Error(data.error || 'macOS ASR 服务未能提取到有效语音内容');
    }
    return data;
}

// 调用已配置的大模型生成结构化视频要点总结 + 关键时间点导览
export async function generateVideoAiSummary(transcript, metadata, settings) {
    if (!settings?.modelUrl || !settings?.apiKey || !settings?.modelName) {
        return '';
    }

    const maxInputChars = 24000;
    const clippedTranscript = transcript.length > maxInputChars
        ? `${transcript.slice(0, maxInputChars)}\n...(后续字幕过长已截断)`
        : transcript;

    const prompt = `请你根据以下视频的元信息与带时间戳字幕/语音转写稿，用简体中文输出一份结构清晰的视频精华总结。

要求：
1. **一句话核心结论**：精炼概括视频核心主旨或最终结论。
2. **核心要点与干货**：分点提炼视频讲授的关键论点、方法、数据或步骤，不遗漏重要信息。
3. **关键时间轴导览**：挑选 3~8 个关键节点，保留 \`[MM:SS]\` 时间戳并简述该处核心内容，方便日后快速回跳定位。
4. 保持客观准确，修正语音转写中明显的同音错别字，不要编造原文没有的内容。

视频标题：${metadata.title || '未知'}
作者/UP主：${metadata.author || '未知'}
视频简介：${(metadata.description || '').slice(0, 600)}

带时间戳字幕/逐字稿：
${clippedTranscript}`;

    const fullUrl = getFullApiUrl(settings.modelUrl, '/chat/completions');
    const response = await fetch(fullUrl, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': normalizeAuthToken(settings.apiKey)
        },
        body: JSON.stringify({
            model: settings.modelName,
            messages: [{ role: 'user', content: prompt }],
            temperature: typeof settings.temperature === 'number' ? settings.temperature : 0.4
        })
    });

    if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(`AI 视频总结请求失败: ${response.status} ${errData.error?.message || response.statusText}`);
    }

    const data = await response.json();
    return data?.choices?.[0]?.message?.content?.trim() || '';
}

// 组装最终写入 Blinko 的笔记 Markdown（同时保留 AI 要点总结 + 带时间戳完整逐字稿）
export function buildVideoNoteMarkdown({
    title,
    author,
    duration,
    sourceLabel,
    chapters,
    description,
    aiSummary,
    transcript
}) {
    const parts = [];
    parts.push(`# 🎬 ${title || '未命名视频'}`);

    const metaItems = [];
    if (author) metaItems.push(`**作者**：${author}`);
    if (duration > 0) metaItems.push(`**时长**：${formatVideoTimestamp(duration)}`);
    if (sourceLabel) metaItems.push(`**采集方式**：${sourceLabel}`);
    if (metaItems.length > 0) {
        parts.push(`> ${metaItems.join(' | ')}`);
    }

    if (aiSummary) {
        parts.push(`## 💡 AI 视频要点总结\n\n${aiSummary}`);
    }

    if (Array.isArray(chapters) && chapters.length > 0) {
        const chapterLines = chapters
            .map(c => `- \`[${formatVideoTimestamp(c.start)}]\` ${c.title}`)
            .join('\n');
        parts.push(`## 🧭 视频原章节\n\n${chapterLines}`);
    }

    const cleanDesc = (description || '').trim();
    if (cleanDesc && cleanDesc !== '-') {
        const clippedDesc = cleanDesc.length > 1000 ? `${cleanDesc.slice(0, 1000)}...` : cleanDesc;
        parts.push(`## 📝 视频简介\n\n${clippedDesc}`);
    }

    const clippedTranscript = transcript.length > 40000
        ? `${transcript.slice(0, 40000)}\n\n...(逐字稿超长已截断)`
        : transcript;
    parts.push(`## 📜 带时间戳完整字幕 / 逐字稿\n\n${clippedTranscript}`);

    return parts.join('\n\n');
}
