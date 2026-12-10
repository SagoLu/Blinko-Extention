// 自动采集内容脚本：统计页面实际可见浏览时长，自动跳过瀑布流/列表页并在进入单项详情页后静默采集到 Blinko
(function initAutoCapture() {
    if (window.top !== window.self) return;
    if (!['http:', 'https:'].includes(window.location.protocol)) return;

    const LEGACY_DEFAULT_V1 = [
        'localhost', '127.0.0.1', 'google.com', '*.google.com',
        'bing.com', '*.bing.com', 'baidu.com', '*.baidu.com'
    ].join('\n');

    const LEGACY_DEFAULT_V2 = [
        'localhost', '127.0.0.1', '192.168.*', '10.*',
        'github.com', '*.github.com', 'gitlab.com', '*.gitlab.com',
        'gitee.com', '*.gitee.com', 'google.com', '*.google.com',
        'bing.com', '*.bing.com', 'baidu.com', '*.baidu.com',
        'mail.qq.com', 'wx.qq.com', 'outlook.live.com'
    ].join('\n');

    const VIDEO_PLATFORM_RULES = [
        'bilibili.com', '*.bilibili.com',
        'youtube.com', '*.youtube.com', 'youtu.be',
        'douyin.com', '*.douyin.com',
        'tiktok.com', '*.tiktok.com',
        'v.qq.com',
        'iqiyi.com', '*.iqiyi.com',
        'youku.com', '*.youku.com',
        'mgtv.com', '*.mgtv.com',
        'acfun.cn', '*.acfun.cn',
        'twitch.tv', '*.twitch.tv',
        'netflix.com', '*.netflix.com'
    ];

    const DEFAULT_EXCLUDE_DOMAINS = [
        'localhost', '127.0.0.1', '192.168.*', '10.*',
        'github.com', '*.github.com', 'gitlab.com', '*.gitlab.com',
        'gitee.com', '*.gitee.com', 'google.com', '*.google.com',
        'bing.com', '*.bing.com', 'baidu.com', '*.baidu.com',
        'mail.qq.com', 'wx.qq.com', 'outlook.live.com',
        ...VIDEO_PLATFORM_RULES,
        'zhihu.com/', 'zhihu.com/hot', 'zhihu.com/follow', 'zhihu.com/search*',
        'xiaohongshu.com/', 'xiaohongshu.com/explore', 'xiaohongshu.com/search_result*',
        'x.com/home', 'x.com/explore', 'x.com/search*',
        'twitter.com/home', 'twitter.com/explore',
        'weibo.com/', 'weibo.com/hot*',
        'juejin.cn/', 'juejin.cn/recommended', 'juejin.cn/following', 'juejin.cn/search*',
        'sspai.com/',
        'v2ex.com/', 'v2ex.com/go/*',
        'linux.do/', 'linux.do/latest*', 'linux.do/top*', 'linux.do/categories*', 'linux.do/c/*',
        'reddit.com/', 'reddit.com/r/*', '!reddit.com/r/*/comments/*'
    ].join('\n');

    let currentSettings = null;
    let currentNormalizedUrl = '';
    let activeVisibleSeconds = 0;
    let capturedForCurrentUrl = false;
    let captureInFlight = false;
    let tickTimer = null;

    // 用于检测瀑布流无限滚动（Infinite Scroll）页面高度连续暴涨次数
    let baselineScrollHeight = 0;
    let scrollGrowCount = 0;

    // 规范化 URL 用于去重：移除 hash 锚点与常见追踪参数（包括小红书临时 xsec_token 之外的追踪后缀）
    function normalizeUrlForDedup(rawUrl) {
        try {
            const parsed = new URL(rawUrl);
            parsed.hash = '';
            const trackingPrefixes = ['utm_', 'spm', 'from_source', 'vd_source', 'fbclid', 'gclid'];
            for (const key of Array.from(parsed.searchParams.keys())) {
                const lowerKey = key.toLowerCase();
                if (trackingPrefixes.some(p => lowerKey === p || lowerKey.startsWith(p))) {
                    parsed.searchParams.delete(key);
                }
            }
            return parsed.toString().replace(/\/+$/, '');
        } catch (e) {
            return rawUrl.split('#')[0];
        }
    }

    function matchesHostOnly(urlObj, hostPattern) {
        const trimmed = hostPattern.trim().toLowerCase();
        if (!trimmed) return false;

        const target = trimmed.includes(':')
            ? `${urlObj.hostname}:${urlObj.port}`.toLowerCase()
            : urlObj.hostname.toLowerCase();

        if (trimmed === target) return true;
        if (trimmed.startsWith('*.')) {
            const baseDomain = trimmed.slice(2);
            return target === baseDomain || target.endsWith(`.${baseDomain}`);
        }
        if (trimmed.includes('*')) {
            const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
            return new RegExp(`^${escaped}$`, 'i').test(target);
        }
        return target === trimmed || target === `www.${trimmed}`;
    }

    // 支持精确列表路径（如 xiaohongshu.com/explore 仅拦截列表，放行 /explore/675xxx）、通配符 * 与 /正则/
    function matchesPattern(urlObj, pattern) {
        const raw = (pattern || '').trim();
        if (!raw || raw.startsWith('#')) return false;

        if (raw.length > 2 && raw.startsWith('/') && raw.endsWith('/')) {
            try {
                return new RegExp(raw.slice(1, -1), 'i').test(urlObj.href);
            } catch (_) {
                return false;
            }
        }

        const withoutProto = raw.toLowerCase().replace(/^https?:\/\//, '');
        if (!withoutProto) return false;

        if (withoutProto.includes('/')) {
            const slashIdx = withoutProto.indexOf('/');
            const patternHost = withoutProto.slice(0, slashIdx);
            const patternPathRaw = withoutProto.slice(slashIdx);

            if (!matchesHostOnly(urlObj, patternHost)) return false;

            const actualPath = (urlObj.pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';
            if (patternPathRaw.includes('*')) {
                const normalizedPatternPath = patternPathRaw.length > 1
                    ? patternPathRaw.replace(/\/+$/, '')
                    : '/';
                const escaped = normalizedPatternPath
                    .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
                    .replace(/\*/g, '.*');
                const rawActualPath = (urlObj.pathname || '/').toLowerCase();
                const regex = new RegExp(`^${escaped}$`, 'i');
                return regex.test(actualPath) || regex.test(rawActualPath);
            }

            const expectedPath = patternPathRaw.replace(/\/+$/, '') || '/';
            return actualPath === expectedPath;
        }

        return matchesHostOnly(urlObj, withoutProto);
    }

    // 检查黑名单与 ! 白名单穿透规则
    function evaluateUrlRules(rawUrl, settings) {
        try {
            const urlObj = new URL(rawUrl);

            if (settings.targetUrl) {
                try {
                    const blinkoUrl = new URL(settings.targetUrl.trim());
                    if (blinkoUrl.host.toLowerCase() === urlObj.host.toLowerCase()) {
                        return { excluded: true, explicitlyAllowed: false };
                    }
                } catch (_) {}
            }

            const savedText = settings.autoCaptureExcludeDomains;
            let rawPatterns = (savedText !== undefined &&
                savedText !== LEGACY_DEFAULT_V1 &&
                savedText !== LEGACY_DEFAULT_V2)
                ? String(savedText)
                : DEFAULT_EXCLUDE_DOMAINS;

            // 若旧存储尚未升级到预设 v4（以前仅写了 bilibili.com/），自动补齐整站视频黑名单
            if (!settings.blacklistPresetVersion || settings.blacklistPresetVersion < 4) {
                rawPatterns = `${rawPatterns}\n${VIDEO_PLATFORM_RULES.join('\n')}`;
            }

            const patterns = String(rawPatterns)
                .split(/[\n,;]+/)
                .map(s => s.trim())
                .filter(s => s && !s.startsWith('#'));

            const allowRules = patterns.filter(p => p.startsWith('!') && p.length > 1);
            const blockRules = patterns.filter(p => !p.startsWith('!'));

            // ! 白名单规则优先穿透放行
            for (const allowRule of allowRules) {
                if (matchesPattern(urlObj, allowRule.slice(1).trim())) {
                    return { excluded: false, explicitlyAllowed: true };
                }
            }

            for (const blockRule of blockRules) {
                if (matchesPattern(urlObj, blockRule)) {
                    return { excluded: true, explicitlyAllowed: false };
                }
            }

            return { excluded: false, explicitlyAllowed: false };
        } catch (e) {
            return { excluded: true, explicitlyAllowed: false };
        }
    }

    function resetForCurrentPage() {
        currentNormalizedUrl = normalizeUrlForDedup(window.location.href);
        activeVisibleSeconds = 0;
        capturedForCurrentUrl = false;
        captureInFlight = false;
        baselineScrollHeight = document.documentElement?.scrollHeight || 0;
        scrollGrowCount = 0;
    }

    async function refreshSettings() {
        try {
            const result = await chrome.storage.sync.get('settings');
            currentSettings = result.settings || {};
        } catch (error) {
            currentSettings = {};
        }
    }

    // 采集轻量级页面结构信号，辅助后台 AI 精准识别工具类网站与实物/虚拟商店
    function collectPageClassificationSignals() {
        try {
            const metaDescription = (
                document.querySelector('meta[name="description"]')?.getAttribute('content') ||
                document.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
                ''
            ).trim().slice(0, 240);

            const ogType = (document.querySelector('meta[property="og:type"]')?.getAttribute('content') || '').trim();
            const schemaTypes = [];
            const ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
            for (let i = 0; i < Math.min(ldScripts.length, 4); i++) {
                try {
                    const parsed = JSON.parse(ldScripts[i].textContent || '{}');
                    const items = Array.isArray(parsed) ? parsed : (parsed['@graph'] || [parsed]);
                    for (const item of items) {
                        if (item && item['@type']) {
                            const t = Array.isArray(item['@type']) ? item['@type'].join(',') : String(item['@type']);
                            if (t && !schemaTypes.includes(t)) schemaTypes.push(t);
                        }
                    }
                } catch (_) {}
            }

            const interactiveCount = document.querySelectorAll(
                'input:not([type="hidden"]), textarea, select, canvas, [role="application"], [contenteditable="true"]'
            ).length;

            const commerceRegex = /加入购物车|立即购买|领券购买|立即下单|立即充值|购买套餐|订阅方案|add to cart|buy now|checkout|purchase|pricing/i;
            const commerceHints = [];
            const actionEls = document.querySelectorAll('button, a[role="button"], input[type="submit"], [class*="cart"], [class*="buy"]');
            for (let i = 0; i < Math.min(actionEls.length, 60); i++) {
                const txt = (actionEls[i].textContent || actionEls[i].value || '').replace(/\s+/g, ' ').trim();
                if (txt && txt.length <= 24 && commerceRegex.test(txt)) {
                    if (!commerceHints.includes(txt)) commerceHints.push(txt);
                    if (commerceHints.length >= 4) break;
                }
            }

            return {
                metaDescription,
                ogType,
                schemaTypes: schemaTypes.slice(0, 5),
                interactiveCount,
                commerceHints,
                hasArticleTag: Boolean(document.querySelector('article')),
                paragraphCount: document.querySelectorAll('p').length
            };
        } catch (_) {
            return {};
        }
    }

    async function triggerAutoCapture(ruleEval) {
        if (captureInFlight || capturedForCurrentUrl || !currentSettings) return;

        // 若未被 ! 白名单显式强制放行，且启用了“自动跳过瀑布流/列表页”开关，则检测页面结构
        if (!ruleEval.explicitlyAllowed && currentSettings.skipWaterfallPages !== false) {
            if (typeof window.detectWaterfallOrListPage === 'function') {
                const detection = window.detectWaterfallOrListPage({ scrollGrowCount });
                if (detection.isWaterfall) {
                    console.debug('[Blinko AutoCapture] 识别为瀑布流/列表页，跳过采集:', window.location.href, detection);
                    capturedForCurrentUrl = true;
                    return;
                }
            }
        }

        const minLength = Math.max(0, parseInt(currentSettings.autoCaptureMinLength, 10) || 200);
        const readableContent = typeof window.extractReadableContent === 'function'
            ? window.extractReadableContent()
            : (typeof window.extractPageContent === 'function' ? window.extractPageContent() : document.body?.innerText || '');

        if (!readableContent || readableContent.trim().length < minLength) {
            return;
        }

        const itemTitle = typeof window.extractActiveItemTitle === 'function'
            ? window.extractActiveItemTitle()
            : (document.title || window.location.hostname);

        captureInFlight = true;
        const targetNormalizedUrl = currentNormalizedUrl;

        try {
            const response = await chrome.runtime.sendMessage({
                action: 'autoCapturePage',
                url: window.location.href,
                normalizedUrl: targetNormalizedUrl,
                title: itemTitle,
                content: readableContent,
                // 使用聚焦后的 readableContent 作为 AI 摘要输入，防止详情弹窗模式下把底层背景喂给 AI
                rawContent: readableContent,
                pageSignals: collectPageClassificationSignals()
            });

            if (response && (response.success || response.skippedDuplicate)) {
                if (currentNormalizedUrl === targetNormalizedUrl) {
                    capturedForCurrentUrl = true;
                }
            }
        } catch (error) {
            console.debug('[Blinko AutoCapture] 发送自动采集请求失败:', error);
        } finally {
            captureInFlight = false;
        }
    }

    function trackInfiniteScrollGrowth() {
        const currentHeight = document.documentElement?.scrollHeight || 0;
        if (baselineScrollHeight <= 0) {
            baselineScrollHeight = currentHeight;
            return;
        }
        // 页面高度因向下滚动动态加载新增超过 700px 时记一次无限滚动增长
        if (currentHeight - baselineScrollHeight > 700) {
            scrollGrowCount += 1;
            baselineScrollHeight = currentHeight;
        }
    }

    function startTickLoop() {
        if (tickTimer) clearInterval(tickTimer);

        tickTimer = setInterval(() => {
            // 检测 SPA 路由变化（例如在瀑布流点击某个帖子进入详情页或弹出详情浮层）
            const latestNormalized = normalizeUrlForDedup(window.location.href);
            if (latestNormalized !== currentNormalizedUrl) {
                resetForCurrentPage();
            }

            if (!currentSettings) return;
            const enabled = currentSettings.enableAutoCapture !== false;
            if (!enabled || !currentSettings.targetUrl || !currentSettings.authKey) {
                return;
            }

            if (capturedForCurrentUrl || captureInFlight) {
                return;
            }

            if (document.visibilityState !== 'visible') {
                return;
            }

            // 若当前页面为单视频播放页且已开启视频专用自动采集，则交由 videoCapture.js 处理，避免重复抓取网页文字
            if (currentSettings.enableVideoAutoCapture !== false &&
                typeof window.__blinkoIsVideoWatchPage === 'function' &&
                window.__blinkoIsVideoWatchPage()) {
                return;
            }

            trackInfiniteScrollGrowth();

            const ruleEval = evaluateUrlRules(window.location.href, currentSettings);
            if (ruleEval.excluded) {
                capturedForCurrentUrl = true;
                return;
            }

            activeVisibleSeconds += 1;

            const delaySeconds = Math.max(3, parseInt(currentSettings.autoCaptureDelay, 10) || 30);
            if (activeVisibleSeconds >= delaySeconds) {
                triggerAutoCapture(ruleEval);
            }
        }, 1000);
    }

    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'sync' && changes.settings) {
            currentSettings = changes.settings.newValue || {};
            const ruleEval = evaluateUrlRules(window.location.href, currentSettings);
            if (!ruleEval.excluded && activeVisibleSeconds === 0) {
                capturedForCurrentUrl = false;
            }
        }
    });

    resetForCurrentPage();
    refreshSettings().then(() => {
        startTickLoop();
    });
})();
