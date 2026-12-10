// 自动采集黑名单/白名单穿透规则与匹配工具

export const LEGACY_DEFAULT_BLACKLIST_V1 = [
    'localhost',
    '127.0.0.1',
    'google.com',
    '*.google.com',
    'bing.com',
    '*.bing.com',
    'baidu.com',
    '*.baidu.com'
].join('\n');

export const LEGACY_DEFAULT_BLACKLIST_V2 = [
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

export const CURRENT_BLACKLIST_PRESET_VERSION = 4;

export const VIDEO_PLATFORM_BLACKLIST_RULES = [
    'bilibili.com',
    '*.bilibili.com',
    'youtube.com',
    '*.youtube.com',
    'youtu.be',
    'douyin.com',
    '*.douyin.com',
    'tiktok.com',
    '*.tiktok.com',
    'v.qq.com',
    'iqiyi.com',
    '*.iqiyi.com',
    'youku.com',
    '*.youku.com',
    'mgtv.com',
    '*.mgtv.com',
    'acfun.cn',
    '*.acfun.cn',
    'twitch.tv',
    '*.twitch.tv',
    'netflix.com',
    '*.netflix.com'
];

export const LEGACY_DEFAULT_BLACKLIST_V3 = [
    '# 本地与内网',
    'localhost',
    '127.0.0.1',
    '192.168.*',
    '10.*',
    '',
    '# 代码托管与搜索引擎',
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
    '',
    '# 邮箱与即时通讯',
    'mail.qq.com',
    'wx.qq.com',
    'outlook.live.com',
    '',
    '# 常见瀑布流/列表页（仅屏蔽列表路径，进入单篇详情页自动放行）',
    'zhihu.com/',
    'zhihu.com/hot',
    'zhihu.com/follow',
    'zhihu.com/search*',
    'xiaohongshu.com/',
    'xiaohongshu.com/explore',
    'xiaohongshu.com/search_result*',
    'x.com/home',
    'x.com/explore',
    'x.com/search*',
    'twitter.com/home',
    'twitter.com/explore',
    'weibo.com/',
    'weibo.com/hot*',
    'juejin.cn/',
    'juejin.cn/recommended',
    'juejin.cn/following',
    'juejin.cn/search*',
    'sspai.com/',
    'v2ex.com/',
    'v2ex.com/go/*',
    'linux.do/',
    'linux.do/latest*',
    'linux.do/top*',
    'linux.do/categories*',
    'linux.do/c/*',
    'reddit.com/',
    'reddit.com/r/*',
    '!reddit.com/r/*/comments/*',
    'bilibili.com/'
].join('\n');

export const LEGACY_DEFAULT_BLACKLISTS = [
    LEGACY_DEFAULT_BLACKLIST_V1,
    LEGACY_DEFAULT_BLACKLIST_V2,
    LEGACY_DEFAULT_BLACKLIST_V3
];

export const DEFAULT_AUTO_CAPTURE_BLACKLIST = [
    '# 本地与内网',
    'localhost',
    '127.0.0.1',
    '192.168.*',
    '10.*',
    '',
    '# 代码托管与搜索引擎',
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
    '',
    '# 邮箱与即时通讯',
    'mail.qq.com',
    'wx.qq.com',
    'outlook.live.com',
    '',
    '# 视频与直播平台（整站不自动采集文字）',
    ...VIDEO_PLATFORM_BLACKLIST_RULES,
    '',
    '# 常见瀑布流/列表页（仅屏蔽列表路径，进入单篇详情页自动放行）',
    'zhihu.com/',
    'zhihu.com/hot',
    'zhihu.com/follow',
    'zhihu.com/search*',
    'xiaohongshu.com/',
    'xiaohongshu.com/explore',
    'xiaohongshu.com/search_result*',
    'x.com/home',
    'x.com/explore',
    'x.com/search*',
    'twitter.com/home',
    'twitter.com/explore',
    'weibo.com/',
    'weibo.com/hot*',
    'juejin.cn/',
    'juejin.cn/recommended',
    'juejin.cn/following',
    'juejin.cn/search*',
    'sspai.com/',
    'v2ex.com/',
    'v2ex.com/go/*',
    'linux.do/',
    'linux.do/latest*',
    'linux.do/top*',
    'linux.do/categories*',
    'linux.do/c/*',
    'reddit.com/',
    'reddit.com/r/*',
    '!reddit.com/r/*/comments/*'
].join('\n');

export function resolveEffectiveBlacklistText(rawText, presetVersion) {
    if (rawText === undefined || rawText === null || LEGACY_DEFAULT_BLACKLISTS.includes(rawText)) {
        return DEFAULT_AUTO_CAPTURE_BLACKLIST;
    }
    let text = String(rawText);
    // 将旧版仅屏蔽 B站首页 (bilibili.com/) 的配置平滑升级为整站视频平台黑名单
    if (!presetVersion || presetVersion < CURRENT_BLACKLIST_PRESET_VERSION) {
        const lines = text.split(/\r?\n/).filter(l => l.trim().toLowerCase() !== 'bilibili.com/');
        const existingLower = new Set(lines.map(l => l.trim().toLowerCase()));
        const missingVideoRules = VIDEO_PLATFORM_BLACKLIST_RULES.filter(r => !existingLower.has(r.toLowerCase()));
        if (missingVideoRules.length > 0) {
            lines.push('', '# 视频与直播平台（整站不自动采集文字）', ...missingVideoRules);
        }
        text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    }
    return text;
}

// 解析配置文本为规则数组（保留开头的 ! 白名单标记）
export function parseBlacklistPatterns(rawText, presetVersion) {
    const source = resolveEffectiveBlacklistText(rawText, presetVersion);
    return source
        .split(/[\n,;]+/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#'));
}

// 判断单个 URL 对象是否命中某条规则（不含开头的 !）
// 支持：
// 1. 整站域名：github.com, *.github.com, 192.168.*, localhost:3000
// 2. 仅根首页：zhihu.com/ （末尾带 / 且无 *，只匹配网站根路径 /，不拦截子页面）
// 3. 精确列表路径：xiaohongshu.com/explore （无 *，只匹配 /explore，不拦截 /explore/675xxx 详情页）
// 4. 通配路径：reddit.com/r/* 或 !reddit.com/r/*/comments/* （含 * 通配匹配）
// 5. 正则表达式：/regex/
export function matchesBlacklistPattern(urlObj, pattern) {
    const raw = (pattern || '').trim();
    if (!raw || raw.startsWith('#')) return false;

    // 支持 /正则/ 语法
    if (raw.length > 2 && raw.startsWith('/') && raw.endsWith('/')) {
        try {
            return new RegExp(raw.slice(1, -1), 'i').test(urlObj.href);
        } catch (_) {
            return false;
        }
    }

    const withoutProto = raw.toLowerCase().replace(/^https?:\/\//, '');
    if (!withoutProto) return false;

    // 含路径规则（包含 /）
    if (withoutProto.includes('/')) {
        const slashIdx = withoutProto.indexOf('/');
        const patternHost = withoutProto.slice(0, slashIdx);
        const patternPathRaw = withoutProto.slice(slashIdx); // 以 / 开头

        // 先校验域名部分是否匹配
        if (!matchesHostOnly(urlObj, patternHost)) {
            return false;
        }

        const actualPath = (urlObj.pathname || '/').toLowerCase().replace(/\/+$/, '') || '/';

        // 如果规则包含 * 通配符（如 /r/* 或 /search*）
        if (patternPathRaw.includes('*')) {
            const normalizedPatternPath = patternPathRaw.length > 1
                ? patternPathRaw.replace(/\/+$/, '')
                : '/';
            const escaped = normalizedPatternPath
                .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
                .replace(/\*/g, '.*');
            // 同时对原始 pathname 和去尾斜杠 pathname 测试，确保 /r/*/comments/* 能匹配各种结尾
            const rawActualPath = (urlObj.pathname || '/').toLowerCase();
            const regex = new RegExp(`^${escaped}$`, 'i');
            return regex.test(actualPath) || regex.test(rawActualPath);
        }

        // 不含 * 通配符：严格精确匹配该路径本身（例如 / 仅匹配首页，/explore 仅匹配发现页，放行 /explore/675xxx）
        const expectedPath = patternPathRaw.replace(/\/+$/, '') || '/';
        return actualPath === expectedPath;
    }

    // 纯域名/端口匹配
    return matchesHostOnly(urlObj, withoutProto);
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

// 判断 URL 是否在自动采集黑名单中
// 返回 { blacklisted: boolean, explicitlyAllowed: boolean, reason: string|null, matchedRule: string|null }
export function isUrlBlacklisted(rawUrl, settings = {}) {
    try {
        const urlObj = new URL(rawUrl);
        if (!['http:', 'https:'].includes(urlObj.protocol)) {
            return { blacklisted: true, explicitlyAllowed: false, reason: 'protocol', matchedRule: urlObj.protocol };
        }

        if (settings?.targetUrl) {
            try {
                const blinkoUrl = new URL(settings.targetUrl.trim());
                if (blinkoUrl.host.toLowerCase() === urlObj.host.toLowerCase()) {
                    return { blacklisted: true, explicitlyAllowed: false, reason: 'blinkoSelf', matchedRule: blinkoUrl.host };
                }
            } catch (_) {
                // ignore invalid targetUrl
            }
        }

        const patterns = parseBlacklistPatterns(
            settings?.autoCaptureExcludeDomains,
            settings?.blacklistPresetVersion
        );

        // 先分离 ! 白名单放行规则与普通黑名单规则；! 规则优先级更高（允许从通配黑名单中穿透放行详情页）
        const allowRules = [];
        const blockRules = [];
        for (const p of patterns) {
            if (p.startsWith('!') && p.length > 1) {
                allowRules.push(p);
            } else {
                blockRules.push(p);
            }
        }

        for (const allowRule of allowRules) {
            const innerPattern = allowRule.slice(1).trim();
            if (innerPattern && matchesBlacklistPattern(urlObj, innerPattern)) {
                return {
                    blacklisted: false,
                    explicitlyAllowed: true,
                    reason: 'allowRule',
                    matchedRule: allowRule
                };
            }
        }

        for (const blockRule of blockRules) {
            if (matchesBlacklistPattern(urlObj, blockRule)) {
                return {
                    blacklisted: true,
                    explicitlyAllowed: false,
                    reason: 'rule',
                    matchedRule: blockRule
                };
            }
        }

        return { blacklisted: false, explicitlyAllowed: false, reason: null, matchedRule: null };
    } catch (_) {
        return { blacklisted: true, explicitlyAllowed: false, reason: 'invalidUrl', matchedRule: null };
    }
}

export function getCanonicalDomainForBlacklist(rawUrl) {
    try {
        const urlObj = new URL(rawUrl);
        if (!['http:', 'https:'].includes(urlObj.protocol)) return '';
        return urlObj.hostname.toLowerCase().replace(/^www\./, '');
    } catch (_) {
        return '';
    }
}

// 获取当前页面的精确路径规则（例如 zhihu.com/ 或 xiaohongshu.com/explore）
export function getExactPathRuleForUrl(rawUrl) {
    try {
        const urlObj = new URL(rawUrl);
        if (!['http:', 'https:'].includes(urlObj.protocol)) return '';
        const domain = urlObj.hostname.toLowerCase().replace(/^www\./, '');
        const cleanPath = (urlObj.pathname || '/').replace(/\/+$/, '');
        return cleanPath ? `${domain}${cleanPath}` : `${domain}/`;
    } catch (_) {
        return '';
    }
}

// 切换整站域名黑名单
export function toggleDomainInBlacklist(rawUrl, currentExcludeText, presetVersion) {
    const domain = getCanonicalDomainForBlacklist(rawUrl);
    if (!domain) {
        throw new Error('当前页面不支持加入域名黑名单');
    }

    const baseText = resolveEffectiveBlacklistText(currentExcludeText, presetVersion);
    const lines = baseText.split(/\r?\n/);

    // 检查是否存在针对整个域名的黑名单行（不含路径 / 且非 ! 开头）
    const domainTargets = new Set([domain, `*.${domain}`, `www.${domain}`]);
    const hasWholeDomainRule = lines.some(l => {
        const t = l.trim().toLowerCase();
        return domainTargets.has(t);
    });

    if (hasWholeDomainRule) {
        const remaining = lines.filter(l => !domainTargets.has(l.trim().toLowerCase()));
        return {
            added: false,
            domain,
            updatedText: remaining.join('\n').replace(/\n{3,}/g, '\n\n').trim()
        };
    } else {
        const trimmedLines = lines.map(l => l.trimEnd());
        const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(domain) || domain === 'localhost';
        trimmedLines.push(domain);
        if (!isIp && domain.includes('.')) {
            trimmedLines.push(`*.${domain}`);
        }
        return {
            added: true,
            domain,
            updatedText: trimmedLines.join('\n').trim()
        };
    }
}

// 切换“仅屏蔽当前列表路径（放行子详情页）”规则
export function toggleExactPathInBlacklist(rawUrl, currentExcludeText, presetVersion) {
    const pathRule = getExactPathRuleForUrl(rawUrl);
    if (!pathRule) {
        throw new Error('当前页面不支持路径规则');
    }

    const baseText = resolveEffectiveBlacklistText(currentExcludeText, presetVersion);
    const lines = baseText.split(/\r?\n/);
    const lowerRule = pathRule.toLowerCase();

    const exists = lines.some(l => l.trim().toLowerCase() === lowerRule);
    if (exists) {
        const remaining = lines.filter(l => l.trim().toLowerCase() !== lowerRule);
        return {
            added: false,
            pathRule,
            updatedText: remaining.join('\n').replace(/\n{3,}/g, '\n\n').trim()
        };
    } else {
        const trimmedLines = lines.map(l => l.trimEnd());
        trimmedLines.push(pathRule);
        return {
            added: true,
            pathRule,
            updatedText: trimmedLines.join('\n').trim()
        };
    }
}
