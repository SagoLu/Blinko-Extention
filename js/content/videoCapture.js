// 视频自动采集内容脚本：
// 1. 仅在真实单视频播放页生效，按 <video> 实际播放秒数触发（暂停挂机或刷首页瀑布流不触发）
// 2. 路线 1：直接携带当前浏览器登录态提取 B站（含 AI 小助手字幕 / CC 字幕 + 章节）与 YouTube 内置字幕轨
// 3. 路线 2：若无内置字幕，自动交由后台调用局域网 macOS ASR 服务拉取纯音频流并语音转文字
(function initVideoCapture() {
    if (window.top !== window.self) return;
    if (!['http:', 'https:'].includes(window.location.protocol)) return;

    let currentSettings = null;
    let currentNormalizedVideoUrl = '';
    let playedSeconds = 0;
    let capturedForCurrentVideo = false;
    let captureInFlight = false;
    let tickTimer = null;

    // 识别当前页面是否为具体的“单视频观看页”（排除视频网站首页、分区列表、搜索页）
    function isVideoWatchPage(rawUrl = window.location.href) {
        try {
            const u = new URL(rawUrl);
            const host = u.hostname.toLowerCase().replace(/^www\./, '');
            const path = u.pathname || '/';

            // Bilibili 视频 / 番剧 / 课程播放页
            if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
                return /^\/(video\/(BV[a-zA-Z0-9]+|av\d+)|bangumi\/play\/(ep|ss)\d+|cheese\/play\/ep\d+)/i.test(path);
            }

            // YouTube 视频 / Shorts / 直播回放页
            if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
                return (path === '/watch' && u.searchParams.has('v')) ||
                    /^\/(shorts|live)\/[a-zA-Z0-9_-]+/.test(path);
            }
            if (host === 'youtu.be') {
                return path.length > 1;
            }

            // 抖音单视频页或弹窗视频流 (?modal_id=xxx)
            if (host === 'douyin.com' || host.endsWith('.douyin.com')) {
                return /^\/video\/\d+/.test(path) || u.searchParams.has('modal_id');
            }

            // TikTok 单视频页
            if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
                return /^\/@[^/]+\/video\/\d+/.test(path);
            }

            // 小红书视频笔记详情页（路径为 /explore/<id> 且详情容器内存在可见 <video>）
            if (host === 'xiaohongshu.com' || host.endsWith('.xiaohongshu.com')) {
                if (/^\/explore\/[0-9a-f]{12,}/i.test(path)) {
                    const detailVideo = document.querySelector('#noteContainer video, .note-container video');
                    return !!detailVideo;
                }
                return false;
            }

            // 其他主流视频播放页
            if (host === 'vimeo.com') return /^\/\d+/.test(path);
            if (host === 'acfun.cn' || host.endsWith('.acfun.cn')) return /^\/v\/ac\d+/i.test(path);
            if (host === 'v.qq.com') return /^\/x\/(cover|page)\//i.test(path);
            if (host.endsWith('iqiyi.com')) return /^\/v_/i.test(path);
            if (host.endsWith('youku.com')) return /^\/v_show\//i.test(path);

            return false;
        } catch (_) {
            return false;
        }
    }

    // 暴露给文本自动采集脚本，避免小红书视频笔记等被文本+视频重复采集
    window.__blinkoIsVideoWatchPage = isVideoWatchPage;

    // 规范化视频 URL（保留分P参数 p、YouTube 视频 v、抖音 modal_id；剔除追踪参数与进度跳转参数 t）
    function normalizeVideoUrl(rawUrl = window.location.href) {
        try {
            const u = new URL(rawUrl);
            const host = u.hostname.toLowerCase().replace(/^www\./, '');
            u.hash = '';

            if (host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
                const p = u.searchParams.get('p');
                u.search = '';
                if (p && p !== '1') {
                    u.searchParams.set('p', p);
                }
                return u.toString().replace(/\/+$/, '');
            }

            if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
                if (u.pathname === '/watch') {
                    const v = u.searchParams.get('v');
                    u.search = '';
                    if (v) u.searchParams.set('v', v);
                } else {
                    u.search = '';
                }
                return u.toString().replace(/\/+$/, '');
            }

            if (host === 'douyin.com' || host.endsWith('.douyin.com')) {
                const modalId = u.searchParams.get('modal_id');
                if (modalId && !/^\/video\/\d+/.test(u.pathname)) {
                    return `https://www.douyin.com/video/${modalId}`;
                }
                u.search = '';
                return u.toString().replace(/\/+$/, '');
            }

            const dropParams = ['utm_', 'spm', 'vd_source', 'from_source', 'fbclid', 'gclid', 't', 'start'];
            for (const key of Array.from(u.searchParams.keys())) {
                const lk = key.toLowerCase();
                if (dropParams.some(prefix => lk === prefix || lk.startsWith(prefix))) {
                    u.searchParams.delete(key);
                }
            }
            return u.toString().replace(/\/+$/, '');
        } catch (_) {
            return rawUrl.split('#')[0];
        }
    }

    // 查找页面当前的主视频元素
    function findPrimaryVideoElement() {
        const videos = Array.from(document.querySelectorAll('video'));
        if (videos.length === 0) return null;

        let best = null;
        let bestArea = 0;
        for (const v of videos) {
            const rect = v.getBoundingClientRect();
            const area = rect.width * rect.height;
            if (rect.width >= 200 && rect.height >= 150 && area > bestArea) {
                best = v;
                bestArea = area;
            }
        }
        return best || videos[0];
    }

    function normalizeHttpsUrl(u) {
        if (!u) return '';
        if (u.startsWith('//')) return `https:${u}`;
        if (u.startsWith('http://')) return u.replace(/^http:\/\//i, 'https://');
        return u;
    }

    // ==================== 路线 1A：提取 B 站元数据与内置 AI / CC 字幕 ====================
    async function extractBilibiliVideoData() {
        const u = new URL(window.location.href);
        const bvMatch = u.pathname.match(/\/video\/(BV[a-zA-Z0-9]+)/i);
        const avMatch = u.pathname.match(/\/video\/av(\d+)/i);
        if (!bvMatch && !avMatch) {
            return {
                platform: 'bilibili',
                title: document.title.replace(/_哔哩哔哩_bilibili$/i, '').trim(),
                url: normalizeVideoUrl(window.location.href)
            };
        }

        const pageNum = Math.max(1, parseInt(u.searchParams.get('p') || '1', 10) || 1);
        const queryParam = bvMatch ? `bvid=${bvMatch[1]}` : `aid=${avMatch[1]}`;

        const viewResp = await fetch(`https://api.bilibili.com/x/web-interface/view?${queryParam}`, {
            credentials: 'include'
        });
        const viewJson = await viewResp.json();
        if (viewJson.code !== 0 || !viewJson.data) {
            throw new Error(viewJson.message || '获取 B 站视频信息失败');
        }

        const vData = viewJson.data;
        const aid = vData.aid;
        const bvid = vData.bvid;
        const pages = Array.isArray(vData.pages) ? vData.pages : [];
        const pageObj = pages[pageNum - 1] || pages[0];
        const cid = pageObj?.cid || vData.cid;

        const fullTitle = (pages.length > 1 && pageObj?.part)
            ? `${vData.title} (P${pageNum}: ${pageObj.part})`
            : vData.title;

        // 请求播放器信息接口（携带当前浏览器登录 Cookie 以获取 AI 字幕）
        let playerData = null;
        for (const ep of [
            `https://api.bilibili.com/x/player/wbi/v2?aid=${aid}&cid=${cid}&bvid=${bvid}`,
            `https://api.bilibili.com/x/player/v2?aid=${aid}&cid=${cid}&bvid=${bvid}`
        ]) {
            try {
                const pResp = await fetch(ep, { credentials: 'include' });
                const pJson = await pResp.json();
                if (pJson.code === 0 && pJson.data) {
                    playerData = pJson.data;
                    if (playerData.subtitle?.subtitles?.length) break;
                }
            } catch (_) {}
        }

        const subtitles = playerData?.subtitle?.subtitles || [];
        // 优先人工中文字幕 -> AI 中文字幕 -> 人工其他语言 -> 第一条可用字幕
        const chosenTrack =
            subtitles.find(s => !s.lan?.startsWith('ai-') && s.lan?.startsWith('zh') && s.subtitle_url) ||
            subtitles.find(s => s.lan === 'ai-zh' && s.subtitle_url) ||
            subtitles.find(s => !s.lan?.startsWith('ai-') && s.subtitle_url) ||
            subtitles.find(s => s.subtitle_url) ||
            null;

        const chapters = (playerData?.view_points || [])
            .filter(vp => vp && vp.content)
            .map(vp => ({
                start: Number(vp.from) || 0,
                end: Number(vp.to) || 0,
                title: String(vp.content).trim()
            }));

        return {
            platform: 'bilibili',
            url: normalizeVideoUrl(window.location.href),
            title: fullTitle,
            author: vData.owner?.name || '',
            description: (vData.desc || '').trim(),
            duration: Number(pageObj?.duration || vData.duration || 0),
            chapters,
            subtitleUrl: chosenTrack ? normalizeHttpsUrl(chosenTrack.subtitle_url) : '',
            subtitleLang: chosenTrack ? (chosenTrack.lan_doc || chosenTrack.lan || '') : ''
        };
    }

    // 从 HTML 源码中安全提取平衡大括号 JSON 对象（用于解析 ytInitialPlayerResponse）
    function extractBalancedJsonObject(sourceText, marker) {
        const idx = sourceText.indexOf(marker);
        if (idx === -1) return null;
        const braceStart = sourceText.indexOf('{', idx + marker.length);
        if (braceStart === -1) return null;

        let depth = 0;
        let inString = false;
        let escaped = false;

        for (let i = braceStart; i < sourceText.length; i++) {
            const ch = sourceText[i];
            if (inString) {
                if (escaped) {
                    escaped = false;
                } else if (ch === '\\') {
                    escaped = true;
                } else if (ch === '"') {
                    inString = false;
                }
                continue;
            }
            if (ch === '"') {
                inString = true;
            } else if (ch === '{') {
                depth += 1;
            } else if (ch === '}') {
                depth -= 1;
                if (depth === 0) {
                    try {
                        return JSON.parse(sourceText.slice(braceStart, i + 1));
                    } catch (_) {
                        return null;
                    }
                }
            }
        }
        return null;
    }

    // ==================== 路线 1B：提取 YouTube 元数据与内置字幕轨 ====================
    async function extractYoutubeVideoData() {
        const u = new URL(window.location.href);
        let videoId = u.searchParams.get('v');
        if (!videoId) {
            const m = u.pathname.match(/^\/(?:shorts|live)\/([a-zA-Z0-9_-]+)/);
            if (m) videoId = m[1];
        }
        if (!videoId) {
            throw new Error('未能解析 YouTube 视频 ID');
        }

        const watchHtmlResp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
            credentials: 'include'
        });
        const html = await watchHtmlResp.text();
        const playerResp =
            extractBalancedJsonObject(html, 'var ytInitialPlayerResponse =') ||
            extractBalancedJsonObject(html, 'ytInitialPlayerResponse =');

        const details = playerResp?.videoDetails || {};
        const tracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

        const chosenTrack =
            tracks.find(t => t.languageCode?.startsWith('zh') && t.kind !== 'asr' && t.baseUrl) ||
            tracks.find(t => t.languageCode?.startsWith('zh') && t.baseUrl) ||
            tracks.find(t => t.kind !== 'asr' && t.baseUrl) ||
            tracks.find(t => t.languageCode?.startsWith('en') && t.baseUrl) ||
            tracks.find(t => t.baseUrl) ||
            null;

        let segments = [];
        if (chosenTrack && chosenTrack.baseUrl) {
            try {
                const subUrl = `${chosenTrack.baseUrl}${chosenTrack.baseUrl.includes('?') ? '&' : '?'}fmt=json3`;
                const subResp = await fetch(subUrl, { credentials: 'include' });
                const subJson = await subResp.json();
                const events = subJson?.events || [];
                for (const ev of events) {
                    if (!Array.isArray(ev.segs)) continue;
                    const text = ev.segs.map(s => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
                    if (!text) continue;
                    const startSec = (Number(ev.tStartMs) || 0) / 1000;
                    const endSec = startSec + ((Number(ev.dDurationMs) || 2000) / 1000);
                    segments.push({ start: startSec, end: endSec, text });
                }
            } catch (subErr) {
                console.warn('[Blinko VideoCapture] YouTube 字幕拉取失败，准备回退 ASR:', subErr);
            }
        }

        return {
            platform: 'youtube',
            url: `https://www.youtube.com/watch?v=${videoId}`,
            title: details.title || document.title.replace(/\s*-\s*YouTube$/i, '').trim(),
            author: details.author || '',
            description: (details.shortDescription || '').trim(),
            duration: parseInt(details.lengthSeconds || '0', 10) || 0,
            segments,
            subtitleLang: chosenTrack ? (chosenTrack.name?.simpleText || chosenTrack.languageCode || '') : ''
        };
    }

    // 通用视频页元数据收集（用于抖音、小红书视频等无公开外挂字幕轨站点，直接走路线 2 macOS ASR）
    async function extractCurrentVideoPayload() {
        const host = window.location.hostname.toLowerCase();
        if (host.includes('bilibili.com')) {
            try {
                return await extractBilibiliVideoData();
            } catch (err) {
                console.warn('[Blinko VideoCapture] B站接口解析异常，回退通用元数据:', err);
            }
        } else if (host.includes('youtube.com') || host.includes('youtu.be')) {
            try {
                return await extractYoutubeVideoData();
            } catch (err) {
                console.warn('[Blinko VideoCapture] YouTube接口解析异常，回退通用元数据:', err);
            }
        }

        const videoEl = findPrimaryVideoElement();
        const duration = (videoEl && Number.isFinite(videoEl.duration)) ? Math.round(videoEl.duration) : 0;
        const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';

        return {
            platform: 'generic',
            url: normalizeVideoUrl(window.location.href),
            title: (typeof window.extractActiveItemTitle === 'function' ? window.extractActiveItemTitle() : document.title) || window.location.hostname,
            author: '',
            description: metaDesc.trim(),
            duration,
            segments: [],
            subtitleUrl: ''
        };
    }

    async function executeVideoCapture(isManual = false) {
        if (captureInFlight) {
            return { success: false, error: '当前视频正在采集中，请稍候...' };
        }
        captureInFlight = true;
        const targetNormalized = normalizeVideoUrl(window.location.href);

        try {
            const payload = await extractCurrentVideoPayload();
            const response = await chrome.runtime.sendMessage({
                action: 'captureVideoContent',
                isManual,
                normalizedUrl: targetNormalized,
                pageUrl: window.location.href,
                ...payload
            });

            if (response && (response.success || response.skippedDuplicate)) {
                if (normalizeVideoUrl(window.location.href) === targetNormalized) {
                    capturedForCurrentVideo = true;
                }
            }
            return response || { success: false, error: '后台未返回结果' };
        } catch (error) {
            console.debug('[Blinko VideoCapture] 视频采集请求异常:', error);
            return { success: false, error: error.message };
        } finally {
            captureInFlight = false;
        }
    }

    function resetForCurrentVideo() {
        currentNormalizedVideoUrl = normalizeVideoUrl(window.location.href);
        playedSeconds = 0;
        capturedForCurrentVideo = false;
        captureInFlight = false;
    }

    async function refreshSettings() {
        try {
            const result = await chrome.storage.sync.get('settings');
            currentSettings = result.settings || {};
        } catch (_) {
            currentSettings = {};
        }
    }

    function startVideoTickLoop() {
        if (tickTimer) clearInterval(tickTimer);

        tickTimer = setInterval(() => {
            const latestNormalized = normalizeVideoUrl(window.location.href);
            if (latestNormalized !== currentNormalizedVideoUrl) {
                resetForCurrentVideo();
            }

            if (!currentSettings) return;
            if (currentSettings.enableVideoAutoCapture === false) return;
            if (!currentSettings.targetUrl || !currentSettings.authKey) return;
            if (capturedForCurrentVideo || captureInFlight) return;
            if (!isVideoWatchPage()) return;

            const videoEl = findPrimaryVideoElement();
            if (!videoEl) return;

            // 仅当视频正在实际播放（非暂停、非结束、缓冲就绪）时累计播放秒数
            const isActivelyPlaying = !videoEl.paused && !videoEl.ended && videoEl.readyState >= 2;
            if (!isActivelyPlaying) return;

            playedSeconds += 1;

            const configuredDelay = Math.max(5, parseInt(currentSettings.videoCaptureDelay, 10) || 45);
            // 若是几十秒的短视频，播放满其总时长的 70%（最低 10 秒）即可触发采集
            let effectiveThreshold = configuredDelay;
            if (Number.isFinite(videoEl.duration) && videoEl.duration >= 12 && videoEl.duration < configuredDelay) {
                effectiveThreshold = Math.max(10, Math.floor(videoEl.duration * 0.7));
            }

            if (playedSeconds >= effectiveThreshold) {
                executeVideoCapture(false);
            }
        }, 1000);
    }

    // 响应弹窗中“立即采集当前视频”按钮的手动调用
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
        if (request && request.action === 'triggerManualVideoCapture') {
            executeVideoCapture(true).then(res => {
                sendResponse(res);
            }).catch(err => {
                sendResponse({ success: false, error: err.message });
            });
            return true;
        }
        if (request && request.action === 'checkIsVideoPage') {
            sendResponse({
                isVideoPage: isVideoWatchPage() || !!findPrimaryVideoElement()
            });
            return false;
        }
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'sync' && changes.settings) {
            currentSettings = changes.settings.newValue || {};
        }
    });

    resetForCurrentVideo();
    refreshSettings().then(() => {
        startVideoTickLoop();
    });
})();
