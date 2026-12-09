// 自动采集黑名单默认列表与匹配工具

export const LEGACY_DEFAULT_BLACKLIST = [
    'localhost',
    '127.0.0.1',
    'google.com',
    '*.google.com',
    'bing.com',
    '*.bing.com',
    'baidu.com',
    '*.baidu.com'
].join('\n');

export const DEFAULT_AUTO_CAPTURE_BLACKLIST = [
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

// 解析黑名单配置文本为规则数组
export function parseBlacklistPatterns(rawText) {
    const source = (rawText === undefined || rawText === null)
        ? DEFAULT_AUTO_CAPTURE_BLACKLIST
        : String(rawText);
    return source
        .split(/[\n,;]+/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#'));
}

// 判断单个 URL 对象是否命中某条黑名单规则
// 支持：github.com, *.github.com, 192.168.*, localhost:3000, example.com/admin/*, /regex/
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

    const trimmed = raw.toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    if (!trimmed) return false;

    // 含路径规则（如 github.com/settings* 或 example.com/login）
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

// 判断 URL 是否在自动采集黑名单中（同时自动排除用户配置的 Blinko 服务端地址）
export function isUrlBlacklisted(rawUrl, settings = {}) {
    try {
        const urlObj = new URL(rawUrl);
        if (!['http:', 'https:'].includes(urlObj.protocol)) {
            return { blacklisted: true, reason: 'protocol', matchedRule: urlObj.protocol };
        }

        if (settings?.targetUrl) {
            try {
                const blinkoUrl = new URL(settings.targetUrl.trim());
                if (blinkoUrl.host.toLowerCase() === urlObj.host.toLowerCase()) {
                    return { blacklisted: true, reason: 'blinkoSelf', matchedRule: blinkoUrl.host };
                }
            } catch (_) {
                // ignore invalid targetUrl
            }
        }

        let rawList = settings?.autoCaptureExcludeDomains;
        if (rawList === undefined || rawList === LEGACY_DEFAULT_BLACKLIST) {
            rawList = DEFAULT_AUTO_CAPTURE_BLACKLIST;
        }

        const patterns = parseBlacklistPatterns(rawList);
        for (const pattern of patterns) {
            if (matchesBlacklistPattern(urlObj, pattern)) {
                return { blacklisted: true, reason: 'rule', matchedRule: pattern };
            }
        }
        return { blacklisted: false, reason: null, matchedRule: null };
    } catch (_) {
        return { blacklisted: true, reason: 'invalidUrl', matchedRule: null };
    }
}

// 获取用于一键加黑/移出黑名单的规范域名（去除开头的 www.）
export function getCanonicalDomainForBlacklist(rawUrl) {
    try {
        const urlObj = new URL(rawUrl);
        if (!['http:', 'https:'].includes(urlObj.protocol)) return '';
        return urlObj.hostname.toLowerCase().replace(/^www\./, '');
    } catch (_) {
        return '';
    }
}

// 切换某个域名在黑名单中的状态，返回 { added, domain, updatedText }
export function toggleDomainInBlacklist(rawUrl, currentExcludeText) {
    const domain = getCanonicalDomainForBlacklist(rawUrl);
    if (!domain) {
        throw new Error('当前页面不支持加入域名黑名单');
    }

    let urlObj;
    try {
        urlObj = new URL(rawUrl);
    } catch (_) {
        throw new Error('无效的页面URL');
    }

    const baseText = (currentExcludeText === undefined || currentExcludeText === LEGACY_DEFAULT_BLACKLIST)
        ? DEFAULT_AUTO_CAPTURE_BLACKLIST
        : String(currentExcludeText || '');

    const lines = baseText
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);

    // 检查现有行中是否有匹配当前域名的规则
    const matchingIndices = [];
    lines.forEach((line, idx) => {
        if (!line.startsWith('#') && matchesBlacklistPattern(urlObj, line)) {
            matchingIndices.push(idx);
        }
    });

    if (matchingIndices.length > 0) {
        // 从黑名单移除匹配的规则
        const remaining = lines.filter((_, idx) => !matchingIndices.includes(idx));
        return {
            added: false,
            domain,
            updatedText: remaining.join('\n')
        };
    } else {
        // 加入黑名单（同时添加 domain 和 *.domain 以覆盖所有子域名，除非是 IP）
        const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(domain) || domain === 'localhost';
        lines.push(domain);
        if (!isIp && domain.includes('.') && !lines.includes(`*.${domain}`)) {
            lines.push(`*.${domain}`);
        }
        return {
            added: true,
            domain,
            updatedText: lines.join('\n')
        };
    }
}
