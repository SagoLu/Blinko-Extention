// 自动采集内容脚本：统计页面实际可见浏览时长，达到阈值后静默采集到 Blinko
(function initAutoCapture() {
    // 仅在顶层窗口且为 http/https 页面时运行，避免 iframe 广告或浏览器内部页误触发
    if (window.top !== window.self) return;
    if (!['http:', 'https:'].includes(window.location.protocol)) return;

    const LEGACY_DEFAULT_EXCLUDE_DOMAINS = [
        'localhost',
        '127.0.0.1',
        'google.com',
        '*.google.com',
        'bing.com',
        '*.bing.com',
        'baidu.com',
        '*.baidu.com'
    ].join('\n');

    const DEFAULT_EXCLUDE_DOMAINS = [
        'localhost',
        '127.0.0.1',
        '192.168.*',
        '10.*',
        'github.com',
        '*.github.com',
        'gitlab.com',
        '*.gitlab.com',
        'gitee.com',
        '*.gitee.com',
        'google.com',
        '*.google.com',
        'bing.com',
        '*.bing.com',
        'baidu.com',
        '*.baidu.com',
        'mail.qq.com',
        'wx.qq.com',
        'outlook.live.com'
    ].join('\n');

    let currentSettings = null;
    let currentNormalizedUrl = '';
    let activeVisibleSeconds = 0;
    let capturedForCurrentUrl = false;
    let captureInFlight = false;
    let tickTimer = null;

    // 规范化 URL 用于去重：移除 hash 锚点和常见追踪参数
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

    // 域名/路径黑名单通配匹配（支持 github.com, *.github.com, 192.168.*, example.com/admin/*, /regex/）
    function matchesHostPattern(urlObj, pattern) {
        const raw = (pattern || '').trim();
        if (!raw || raw.startsWith('#')) return false;

        if (raw.length > 2 && raw.startsWith('/') && raw.endsWith('/')) {
            try {
                return new RegExp(raw.slice(1, -1), 'i').test(urlObj.href);
            } catch (_) {
                return false;
            }
        }

        const trimmed = raw.toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
        if (!trimmed) return false;

        if (trimmed.includes('/')) {
            const hostAndPath = `${urlObj.host}${urlObj.pathname}`.toLowerCase().replace(/\/+$/, '');
            const hostNoWwwAndPath = hostAndPath.replace(/^www\./, '');
            if (trimmed.includes('*')) {
                const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
                const regex = new RegExp(`^${escaped}$`, 'i');
                return regex.test(hostAndPath) || regex.test(hostNoWwwAndPath);
            }
            return hostAndPath === trimmed ||
                hostNoWwwAndPath === trimmed ||
                hostAndPath.startsWith(`${trimmed}/`) ||
                hostNoWwwAndPath.startsWith(`${trimmed}/`);
        }

        const target = trimmed.includes(':')
            ? `${urlObj.hostname}:${urlObj.port}`.toLowerCase()
            : urlObj.hostname.toLowerCase();

        if (trimmed === target) return true;

        // *.example.com 同时匹配 example.com 与 sub.example.com
        if (trimmed.startsWith('*.')) {
            const baseDomain = trimmed.slice(2);
            return target === baseDomain || target.endsWith(`.${baseDomain}`);
        }

        // 通用通配符（例如 192.168.*）
        if (trimmed.includes('*')) {
            const escaped = trimmed.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
            return new RegExp(`^${escaped}$`, 'i').test(target);
        }

        // 普通域名同时匹配裸域和 www 子域
        return target === trimmed || target === `www.${trimmed}`;
    }

    // 检查当前 URL 是否在排除列表中（自动排除用户自己的 Blinko 服务地址）
    function isUrlExcluded(rawUrl, settings) {
        try {
            const urlObj = new URL(rawUrl);

            // 自动跳过 Blinko 自身站点，防止浏览笔记库时递归采集自己
            if (settings.targetUrl) {
                try {
                    const blinkoUrl = new URL(settings.targetUrl.trim());
                    if (blinkoUrl.host.toLowerCase() === urlObj.host.toLowerCase()) {
                        return true;
                    }
                } catch (_) {
                    // 忽略无效的 targetUrl
                }
            }

            const rawPatterns = (settings.autoCaptureExcludeDomains !== undefined &&
                settings.autoCaptureExcludeDomains !== LEGACY_DEFAULT_EXCLUDE_DOMAINS)
                ? settings.autoCaptureExcludeDomains
                : DEFAULT_EXCLUDE_DOMAINS;

            const patterns = String(rawPatterns)
                .split(/[\n,;]+/)
                .map(s => s.trim())
                .filter(Boolean);

            return patterns.some(pattern => matchesHostPattern(urlObj, pattern));
        } catch (e) {
            return true;
        }
    }

    function resetForCurrentPage() {
        currentNormalizedUrl = normalizeUrlForDedup(window.location.href);
        activeVisibleSeconds = 0;
        capturedForCurrentUrl = false;
        captureInFlight = false;
    }

    async function refreshSettings() {
        try {
            const result = await chrome.storage.sync.get('settings');
            currentSettings = result.settings || {};
        } catch (error) {
            currentSettings = {};
        }
    }

    async function triggerAutoCapture() {
        if (captureInFlight || capturedForCurrentUrl || !currentSettings) return;

        const minLength = Math.max(0, parseInt(currentSettings.autoCaptureMinLength, 10) || 200);
        const readableContent = typeof window.extractReadableContent === 'function'
            ? window.extractReadableContent()
            : (typeof window.extractPageContent === 'function' ? window.extractPageContent() : document.body?.innerText || '');

        // 正文字数未达标时不采集（可能为空白页、登录框或懒加载尚未渲染完）
        if (!readableContent || readableContent.trim().length < minLength) {
            return;
        }

        const rawContent = typeof window.extractPageContent === 'function'
            ? window.extractPageContent()
            : readableContent;

        captureInFlight = true;
        const targetNormalizedUrl = currentNormalizedUrl;

        try {
            const response = await chrome.runtime.sendMessage({
                action: 'autoCapturePage',
                url: window.location.href,
                normalizedUrl: targetNormalizedUrl,
                title: document.title || window.location.hostname,
                content: readableContent,
                rawContent: rawContent
            });

            // 如果成功采集或后台判定已采集过（skippedDuplicate），标记当前 URL 已完成
            if (response && (response.success || response.skippedDuplicate)) {
                if (currentNormalizedUrl === targetNormalizedUrl) {
                    capturedForCurrentUrl = true;
                }
            }
        } catch (error) {
            // 扩展重载或后台未就绪时静默忽略
            console.debug('[Blinko AutoCapture] 发送自动采集请求失败:', error);
        } finally {
            captureInFlight = false;
        }
    }

    function startTickLoop() {
        if (tickTimer) clearInterval(tickTimer);

        tickTimer = setInterval(() => {
            // 检测 SPA 单页应用的 URL 变化
            const latestNormalized = normalizeUrlForDedup(window.location.href);
            if (latestNormalized !== currentNormalizedUrl) {
                resetForCurrentPage();
            }

            if (!currentSettings) return;
            // 默认启用状态跟随设置（未显式关闭且已配置 Blinko 连接时生效）
            const enabled = currentSettings.enableAutoCapture !== false;
            if (!enabled || !currentSettings.targetUrl || !currentSettings.authKey) {
                return;
            }

            if (capturedForCurrentUrl || captureInFlight) {
                return;
            }

            // 仅在标签页处于可见状态时累计浏览时长
            if (document.visibilityState !== 'visible') {
                return;
            }

            if (isUrlExcluded(window.location.href, currentSettings)) {
                capturedForCurrentUrl = true;
                return;
            }

            activeVisibleSeconds += 1;

            const delaySeconds = Math.max(3, parseInt(currentSettings.autoCaptureDelay, 10) || 30);
            if (activeVisibleSeconds >= delaySeconds) {
                triggerAutoCapture();
            }
        }, 1000);
    }

    // 监听设置实时变更（例如用户在弹窗一键把当前网站加入/移出黑名单）
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'sync' && changes.settings) {
            currentSettings = changes.settings.newValue || {};
            // 如果刚从黑名单移出，允许当前未采集过的页面恢复计时
            if (!isUrlExcluded(window.location.href, currentSettings) && activeVisibleSeconds === 0) {
                capturedForCurrentUrl = false;
            }
        }
    });

    resetForCurrentPage();
    refreshSettings().then(() => {
        startTickLoop();
    });
})();
