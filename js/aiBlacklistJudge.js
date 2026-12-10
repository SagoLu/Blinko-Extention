import { callChatCompletion } from './api.js';
import {
    CURRENT_BLACKLIST_PRESET_VERSION,
    resolveEffectiveBlacklistText
} from './blacklist.js';

export const AI_BLACKLIST_RULE_META_KEY = 'aiBlacklistRuleMeta';
export const AI_BLACKLIST_ALLOW_CACHE_KEY = 'aiBlacklistAllowCache';

const ALLOW_DOMAIN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 纯知识/博客域名放行缓存 30 天
const PAGE_DECISION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 单页判定缓存 7 天
const MAX_ALLOW_CACHE_ENTRIES = 1000;
const MAX_RULE_META_ENTRIES = 400;

export const DEFAULT_AI_BLACKLIST_CRITERIA =
    '凡是工具类网站（在线小工具/转换器/计算器/翻译/压缩/画板/网盘/邮箱/AI聊天工作台/服务器或设备管理后台/云控制台等）、商店与交易类网站（无论是实物电商商城，还是游戏/软件/扩展/数字素材/发卡网/API充值/SaaS会员订阅定价与收银结算页等虚拟商店）、登录注册/纯导航页，均应加入黑名单。技术文档、博客教程、资讯报道与深度文章（包括评测或讲解某款工具/商店用法的文章）属于知识内容，允许采集，不加入黑名单。';

const CATEGORY_LABELS = {
    store: '商店类',
    tool: '工具类',
    portal: '功能/登录页',
    other: 'AI识别'
};

// 双段公共后缀（防止将 *.com.cn 等顶级后缀误识别为根域名）
const COMPOUND_PUBLIC_SUFFIXES = new Set([
    'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn', 'ac.cn',
    'com.hk', 'com.tw', 'co.jp', 'co.kr', 'co.uk', 'org.uk', 'ac.uk',
    'com.au', 'com.sg', 'com.my', 'co.nz', 'com.br'
]);

// 多产品线综合集团或托管平台根域名：禁止把整个根域连坐拉黑（仅拉黑当前具体子域名或子路径，以免误杀同集团下的文档/社区子站）
const MULTI_PRODUCT_ROOT_DOMAINS = new Set([
    'google.com', 'apple.com', 'microsoft.com', 'steampowered.com',
    'qq.com', 'baidu.com', '163.com', 'aliyun.com', 'alibabacloud.com',
    'tencent.com', 'cloud.tencent.com', 'huawei.com', 'huaweicloud.com',
    'xiaomi.com', 'amazon.com', 'amazonaws.com', 'cloudflare.com',
    'feishu.cn', 'larksuite.com', 'dingtalk.com', 'wps.cn',
    'notion.so', 'notion.site', 'github.io', 'gitlab.io',
    'vercel.app', 'pages.dev', 'netlify.app', 'workers.dev',
    'bilibili.com', 'zhihu.com', 'xiaohongshu.com', 'weibo.com'
]);

// 提取域名的可注册根域名（例如 item.jd.com -> jd.com，shop.abc.com.cn -> abc.com.cn）
export function extractRegistrableRootDomain(hostname) {
    const clean = String(hostname || '').trim().toLowerCase().replace(/^www\./, '');
    if (!clean || /^\d{1,3}(\.\d{1,3}){3}$/.test(clean) || !clean.includes('.')) {
        return clean;
    }
    const parts = clean.split('.').filter(Boolean);
    if (parts.length <= 2) return clean;

    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (COMPOUND_PUBLIC_SUFFIXES.has(lastTwo)) {
        return parts.length >= 3 ? parts.slice(-3).join('.') : clean;
    }
    return parts.slice(-2).join('.');
}

// 健壮解析大模型输出的 JSON（自动剥离 <think> 思考块与 Markdown 代码围栏）
export function parseAiClassifierJson(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    const fenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fenceMatch ? fenceMatch[1] : withoutThink).trim();

    const firstBrace = candidate.indexOf('{');
    const lastBrace = candidate.lastIndexOf('}');
    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
        return null;
    }

    try {
        return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    } catch (_) {
        return null;
    }
}

// 严格基于当前真实访问 URL 生成安全、合法的黑名单规则行（杜绝模型幻觉出 `*` 或无关域名）
export function buildValidatedRulesFromVerdict(verdict, rawUrl) {
    if (!verdict || !verdict.shouldBlacklist) return [];

    let urlObj;
    try {
        urlObj = new URL(rawUrl);
    } catch (_) {
        return [];
    }
    if (!['http:', 'https:'].includes(urlObj.protocol)) return [];

    const actualHost = urlObj.hostname.toLowerCase().replace(/^www\./, '');
    if (!actualHost) return [];

    const isIpOrLocal = /^\d{1,3}(\.\d{1,3}){3}$/.test(actualHost) || actualHost === 'localhost';
    const hostWithPort = (isIpOrLocal && urlObj.port) ? `${actualHost}:${urlObj.port}` : actualHost;
    const scope = String(verdict.scope || 'domain').toLowerCase();

    if (scope === 'page_only') {
        // 仅跳过当前单页，不写入持久域名/路径黑名单
        return [];
    }

    if (scope === 'path') {
        let prefix = String(verdict.suggestedPathPrefix || '').trim();
        // 若模型附带了域名部分，剥离只取路径段
        if (prefix && !prefix.startsWith('/')) {
            const slashIdx = prefix.indexOf('/');
            prefix = slashIdx !== -1 ? prefix.slice(slashIdx) : `/${prefix}`;
        }
        prefix = prefix.split(/[?#]/)[0].trim();

        // 校验建议路径前缀是否真能覆盖当前 URL 路径，且不能是过于宽泛的根通配 /*
        const actualPath = urlObj.pathname || '/';
        const firstSeg = actualPath.split('/').filter(Boolean)[0];
        if (!prefix || prefix === '/' || prefix === '/*') {
            if (firstSeg) {
                prefix = `/${firstSeg}/*`;
            } else {
                return isIpOrLocal ? [hostWithPort] : [actualHost, `*.${actualHost}`];
            }
        } else {
            const barePrefix = prefix.replace(/\*+$/, '').replace(/\/+$/, '');
            if (!barePrefix || !actualPath.toLowerCase().startsWith(barePrefix.toLowerCase())) {
                // 若模型给的前缀与真实 URL 路径不一致，回退为真实首段目录/*
                prefix = firstSeg ? `/${firstSeg}/*` : '';
            } else if (!prefix.includes('*')) {
                prefix = `${barePrefix}/*`;
            }
        }

        if (prefix) {
            return [`${hostWithPort}${prefix}`];
        }
    }

    // 默认整站/子站级屏蔽（scope === 'domain'）
    if (isIpOrLocal || !actualHost.includes('.')) {
        return [hostWithPort];
    }

    const rootDomain = extractRegistrableRootDomain(actualHost);
    const canExpandToRoot = Boolean(verdict.rootDomainAlsoTarget) &&
        rootDomain &&
        rootDomain.includes('.') &&
        !MULTI_PRODUCT_ROOT_DOMAINS.has(rootDomain);

    const targetDomain = canExpandToRoot ? rootDomain : actualHost;
    return [targetDomain, `*.${targetDomain}`];
}

// 构建发送给大模型的紧凑网页特征提示词
function buildClassifierPrompt(request, settings) {
    const criteria = (settings?.aiBlacklistCustomPrompt || '').trim() || DEFAULT_AI_BLACKLIST_CRITERIA;
    const signals = request.pageSignals || {};
    const contentPreview = String(request.content || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 1000);

    return `你是浏览器自动笔记采集扩展的「智能黑名单守卫」。请根据页面 URL、标题、结构特征与正文片段，判断该网页是否应该被拦截并加入自动采集黑名单。

【核心拉黑准则】
${criteria}

【精细度要求】
1. 若整个网站/子域名本身就是商店（实物电商、Steam/AppStore/插件市场/发卡网等虚拟商店）或工具应用（在线小工具、SaaS工作台、网盘、管理控制台等）：
   - shouldBlacklist: true, scope: "domain"
   - 若该品牌的整个主域名（如 jd.com, taobao.com, tinypng.com）都是商店或工具，设 rootDomainAlsoTarget: true；若仅当前子域名是商店/工具而兄弟子域名可能是技术文档或社区（如 store.steampowered.com, apps.apple.com, pan.baidu.com），设 rootDomainAlsoTarget: false。
2. 若主域名下同时有高价值文档/博客，仅当前目录路径属于商城/购买定价页/在线工具台（如 example.com/shop/*, example.com/pricing/*, example.com/tools/*）：
   - shouldBlacklist: true, scope: "path", suggestedPathPrefix: "/对应目录/*"
3. 若仅当前单页是临时登录框、404报错页、收银结算跳转页，不宜封禁整个域名：
   - shouldBlacklist: true, scope: "page_only"
4. 若页面本身是值得保存的知识/阅读内容（技术文档、博客文章、教程指南、新闻深度报道、评测某款工具/游戏的文章）：
   - shouldBlacklist: false
   - 若该域名是纯粹的博客/技术文档站（以后访问同域名其他文章也无需再检查），设 scope: "allow_domain"；若属于综合性UGC社区/门户网站，设 scope: "allow_page"。

【待评估网页信息】
- URL: ${request.url}
- 标题: ${request.title || ''}
- Meta描述: ${signals.metaDescription || '无'}
- OpenGraph/Schema类型: ${[signals.ogType, ...(signals.schemaTypes || [])].filter(Boolean).join(', ') || '无'}
- DOM结构信号: 交互控件数=${signals.interactiveCount ?? '未知'}, 电商购买按钮特征=${signals.commerceHints?.join('/') || '无'}, 包含<article>标签=${Boolean(signals.hasArticleTag)}, 段落数=${signals.paragraphCount ?? '未知'}
- 页面可见正文前1000字:
${contentPreview}

请仅输出严格合法的 JSON（不要输出任何额外解释文字）：
{"shouldBlacklist":boolean,"scope":"domain"|"path"|"page_only"|"allow_domain"|"allow_page","rootDomainAlsoTarget":boolean,"suggestedPathPrefix":"","category":"store"|"tool"|"portal"|"knowledge","reason":"15字以内简短中文原因"}`;
}

export async function getAiBlacklistRuleMeta() {
    try {
        const res = await chrome.storage.local.get(AI_BLACKLIST_RULE_META_KEY);
        return res[AI_BLACKLIST_RULE_META_KEY] || {};
    } catch (_) {
        return {};
    }
}

export async function clearAiBlacklistCache() {
    await chrome.storage.local.remove(AI_BLACKLIST_ALLOW_CACHE_KEY);
    return { success: true };
}

// 写入由 AI 自动识别出的黑名单规则到 settings.autoCaptureExcludeDomains，并保存分类原因元数据供 UI 展示徽章
async function persistAiBlacklistRules(newRules, metaRecord) {
    if (!Array.isArray(newRules) || newRules.length === 0) return [];

    const syncRes = await chrome.storage.sync.get('settings');
    const settings = syncRes.settings || {};
    const currentText = resolveEffectiveBlacklistText(
        settings.autoCaptureExcludeDomains,
        settings.blacklistPresetVersion
    );

    const lines = currentText.split(/\r?\n/).map(l => l.trimEnd());
    const existingLower = new Set(lines.map(l => l.trim().toLowerCase()));
    const actuallyAdded = [];

    for (const rule of newRules) {
        const clean = rule.trim();
        if (clean && !existingLower.has(clean.toLowerCase())) {
            actuallyAdded.push(clean);
            existingLower.add(clean.toLowerCase());
        }
    }

    if (actuallyAdded.length > 0) {
        const aiHeader = '# 🤖 AI 自动识别黑名单（工具类 / 商店类）';
        if (!lines.some(l => l.trim().startsWith('# 🤖 AI 自动识别黑名单'))) {
            lines.push('', aiHeader);
        }
        lines.push(...actuallyAdded);

        const updatedSettings = {
            ...settings,
            blacklistPresetVersion: CURRENT_BLACKLIST_PRESET_VERSION,
            autoCaptureExcludeDomains: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
        };
        await chrome.storage.sync.set({ settings: updatedSettings });
    }

    // 记录 AI 识别原因，供黑名单可视化界面显示「🤖 AI · 商店类/工具类」标签
    const metaMap = await getAiBlacklistRuleMeta();
    const now = Date.now();
    for (const rule of newRules) {
        metaMap[rule.trim().toLowerCase()] = {
            ...metaRecord,
            addedAt: now
        };
    }

    const metaEntries = Object.entries(metaMap);
    if (metaEntries.length > MAX_RULE_META_ENTRIES) {
        metaEntries.sort((a, b) => (b[1]?.addedAt || 0) - (a[1]?.addedAt || 0));
        metaEntries.length = MAX_RULE_META_ENTRIES;
    }
    await chrome.storage.local.set({
        [AI_BLACKLIST_RULE_META_KEY]: Object.fromEntries(metaEntries)
    });

    return actuallyAdded;
}

/**
 * 在自动采集入库前调用 AI 判定当前网页是否应被拉黑
 * 返回 { blocked: boolean, aiAddedRules?: string[], category?: string, categoryLabel?: string, reason?: string, fromCache?: boolean }
 */
export async function evaluateAndApplyAiBlacklist(request, settings) {
    if (!request?.url || settings?.enableAiAutoBlacklist === false) {
        return { blocked: false };
    }

    let urlObj;
    try {
        urlObj = new URL(request.url);
    } catch (_) {
        return { blocked: false };
    }

    const hostKey = `domain::${urlObj.hostname.toLowerCase().replace(/^www\./, '')}`;
    const pageKey = `page::${request.normalizedUrl || request.url}`;
    const now = Date.now();

    // 1. 先查本地 AI 判定缓存，避免同一知识博客或同一单页重复消耗 Token
    const cacheRes = await chrome.storage.local.get(AI_BLACKLIST_ALLOW_CACHE_KEY);
    const cache = cacheRes[AI_BLACKLIST_ALLOW_CACHE_KEY] || {};

    const domainCached = cache[hostKey];
    if (domainCached && (now - domainCached.ts < ALLOW_DOMAIN_TTL_MS)) {
        if (domainCached.decision === 'allow_domain') {
            return { blocked: false, fromCache: true, reason: domainCached.reason };
        }
    }

    const pageCached = cache[pageKey];
    if (pageCached && (now - pageCached.ts < PAGE_DECISION_TTL_MS)) {
        if (pageCached.decision === 'skip_once') {
            return { blocked: true, aiAddedRules: [], fromCache: true, reason: pageCached.reason };
        }
        if (pageCached.decision === 'allow_page') {
            return { blocked: false, fromCache: true, reason: pageCached.reason };
        }
    }

    // 2. 调用大模型进行分类判定
    const prompt = buildClassifierPrompt(request, settings);
    const rawReply = await callChatCompletion(
        [{ role: 'user', content: prompt }],
        settings,
        {
            temperature: 0.1,
            maxTokens: 280,
            timeoutMs: 15000,
            sessionId: 'blinko-ext-ai-blacklist-guard'
        }
    );

    const verdict = parseAiClassifierJson(rawReply);
    if (!verdict || typeof verdict.shouldBlacklist !== 'boolean') {
        console.warn('[AI Blacklist] 模型返回无法解析为有效判定 JSON，默认放行:', rawReply);
        return { blocked: false };
    }

    const reason = String(verdict.reason || '').trim().slice(0, 40);
    const category = String(verdict.category || 'other').toLowerCase();
    const categoryLabel = CATEGORY_LABELS[category] || CATEGORY_LABELS.other;

    // 3. 若判定应拉黑：写入黑名单规则并跳过本次采集
    if (verdict.shouldBlacklist) {
        const validatedRules = buildValidatedRulesFromVerdict(verdict, request.url);
        if (validatedRules.length > 0) {
            const addedRules = await persistAiBlacklistRules(validatedRules, {
                category,
                categoryLabel,
                reason: reason || `${categoryLabel}自动拦截`,
                sourceUrl: request.url,
                title: (request.title || '').slice(0, 80)
            });
            console.info('[AI Blacklist] 已自动识别并加入黑名单:', {
                url: request.url,
                addedRules,
                categoryLabel,
                reason
            });
            return {
                blocked: true,
                aiAddedRules: addedRules.length > 0 ? addedRules : validatedRules,
                category,
                categoryLabel,
                reason
            };
        }

        // page_only：仅缓存跳过当前单页，不写全局域名黑名单
        cache[pageKey] = { decision: 'skip_once', reason, ts: now };
        await saveTrimmedDecisionCache(cache, now);
        return {
            blocked: true,
            aiAddedRules: [],
            category,
            categoryLabel,
            reason
        };
    }

    // 4. 若判定为有价值知识内容：写入放行缓存
    const scope = String(verdict.scope || 'allow_page').toLowerCase();
    if (scope === 'allow_domain') {
        cache[hostKey] = { decision: 'allow_domain', reason, ts: now };
    } else {
        cache[pageKey] = { decision: 'allow_page', reason, ts: now };
    }
    await saveTrimmedDecisionCache(cache, now);

    return {
        blocked: false,
        category: 'knowledge',
        reason
    };
}

async function saveTrimmedDecisionCache(cacheObj, now) {
    const entries = Object.entries(cacheObj).filter(([key, val]) => {
        if (!val?.ts) return false;
        const ttl = key.startsWith('domain::') ? ALLOW_DOMAIN_TTL_MS : PAGE_DECISION_TTL_MS;
        return (now - val.ts) < ttl;
    });
    if (entries.length > MAX_ALLOW_CACHE_ENTRIES) {
        entries.sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0));
        entries.length = MAX_ALLOW_CACHE_ENTRIES;
    }
    await chrome.storage.local.set({
        [AI_BLACKLIST_ALLOW_CACHE_KEY]: Object.fromEntries(entries)
    });
}
