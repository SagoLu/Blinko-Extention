import {
    DEFAULT_AUTO_CAPTURE_BLACKLIST,
    CURRENT_BLACKLIST_PRESET_VERSION,
    resolveEffectiveBlacklistText,
    isUrlBlacklisted,
    getCanonicalDomainForBlacklist,
    getExactPathRuleForUrl
} from './blacklist.js';
import { defaultSettings } from './settings.js';
import { getAiBlacklistRuleMeta, AI_BLACKLIST_RULE_META_KEY } from './aiBlacklistJudge.js';

/**
 * 将黑名单多行文本解析为结构化可视化规则项（自动合并成对的 domain + *.domain 为单条“整站屏蔽”项）
 */
export function parseTextToVisualRules(rawText, presetVersion = CURRENT_BLACKLIST_PRESET_VERSION) {
    const effective = resolveEffectiveBlacklistText(rawText, presetVersion);
    const lines = effective
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#'));

    const lowerSet = new Set(lines.map(l => l.toLowerCase()));
    const consumedWildcards = new Set();
    const items = [];

    for (const line of lines) {
        const lower = line.toLowerCase();
        if (consumedWildcards.has(lower)) continue;

        // 如果当前是 *.domain.com 且裸域 domain.com 也在列表中，交由裸域合并展示
        if (lower.startsWith('*.') && !lower.includes('/') && lowerSet.has(lower.slice(2))) {
            continue;
        }

        let type = 'domain';
        let displayPattern = line;
        let rawLines = [line];

        if (line.startsWith('!') && line.length > 1) {
            type = 'allow';
            displayPattern = line.slice(1).trim();
        } else if (line.length > 2 && line.startsWith('/') && line.endsWith('/')) {
            type = 'regex';
        } else if (line.includes('/')) {
            type = line.includes('*') ? 'wildcardPath' : 'exactPath';
        } else {
            type = 'domain';
            // 若同时存在 *.domain.com，合并为同一条整站规则
            const wildcardPartner = `*.${lower}`;
            if (!lower.startsWith('*.') && !lower.includes('*') && lowerSet.has(wildcardPartner)) {
                consumedWildcards.add(wildcardPartner);
                rawLines = [line, wildcardPartner];
            }
        }

        items.push({
            id: rawLines.map(r => r.toLowerCase()).join('|'),
            type,
            displayPattern,
            rawLines
        });
    }

    return items;
}

/**
 * 根据用户在可视化表单中选择的规则类型和输入文本（支持直接粘贴完整 URL），生成规范规则行
 */
export function normalizeUserRuleInput(ruleType, rawInput) {
    let val = (rawInput || '').trim();
    if (!val) {
        throw new Error('请输入域名或网址路径');
    }

    if (ruleType === 'regex') {
        if (!val.startsWith('/')) val = `/${val}`;
        if (!val.endsWith('/') || val.length <= 2) val = `${val}/`;
        return [val];
    }

    // 剥离可能的 ! 前缀和协议头
    val = val.replace(/^!+/, '').trim();

    let host = '';
    let pathname = '';
    if (/^https?:\/\//i.test(val)) {
        try {
            const u = new URL(val);
            host = u.host.toLowerCase().replace(/^www\./, '');
            pathname = u.pathname || '/';
        } catch (_) {
            throw new Error('输入的网址格式不正确');
        }
    } else {
        const noProto = val.replace(/^[a-z]+:\/\//i, '').split(/[?#]/)[0];
        const slashIdx = noProto.indexOf('/');
        if (slashIdx !== -1) {
            host = noProto.slice(0, slashIdx).toLowerCase().replace(/^www\./, '');
            pathname = noProto.slice(slashIdx);
        } else {
            host = noProto.toLowerCase().replace(/^www\./, '');
            pathname = '';
        }
    }

    if (!host) {
        throw new Error('未能识别有效的域名');
    }

    if (ruleType === 'domain') {
        const cleanDomain = host.replace(/^\*\./, '');
        const isIpOrLocal = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(cleanDomain) ||
            cleanDomain.startsWith('localhost') ||
            cleanDomain.includes('*');
        if (isIpOrLocal || !cleanDomain.includes('.')) {
            return [cleanDomain];
        }
        return [cleanDomain, `*.${cleanDomain}`];
    }

    if (ruleType === 'exactPath') {
        const cleanPath = (pathname || '/').replace(/\*+/g, '').replace(/\/+$/, '');
        return [cleanPath ? `${host}${cleanPath}` : `${host}/`];
    }

    if (ruleType === 'wildcardPath') {
        let cleanPath = pathname || '/*';
        if (!cleanPath.includes('*')) {
            cleanPath = `${cleanPath.replace(/\/+$/, '')}/*`;
        }
        return [`${host}${cleanPath}`];
    }

    if (ruleType === 'allow') {
        let target = pathname ? `${host}${pathname}` : `${host}/*`;
        return [`!${target}`];
    }

    return [host];
}

const TYPE_BADGE_MAP = {
    domain: { label: '整站屏蔽', color: '#dc3545', bg: 'rgba(220, 53, 69, 0.12)' },
    exactPath: { label: '仅列表页', color: '#d97706', bg: 'rgba(217, 119, 6, 0.14)' },
    wildcardPath: { label: '通配路径', color: '#9333ea', bg: 'rgba(147, 51, 234, 0.13)' },
    allow: { label: '白名单放行', color: '#16a34a', bg: 'rgba(22, 163, 74, 0.14)' },
    regex: { label: '正则规则', color: '#2563eb', bg: 'rgba(37, 99, 235, 0.13)' }
};

const TYPE_PLACEHOLDERS = {
    domain: '输入域名或直接粘贴网址，如 bilibili.com',
    exactPath: '仅屏蔽该列表路径，如 xiaohongshu.com/explore',
    wildcardPath: '屏蔽某目录下所有页，如 example.com/tag/*',
    allow: '从已屏蔽站点中例外放行，如 bilibili.com/read/*',
    regex: '输入正则表达式，如 /^https:\\/\\/.*\\.gov\\.cn/'
};

/**
 * 在指定容器中挂载可视化黑名单配置界面（支持 Popup 与 Settings 双端复用并实时双向同步）
 */
export async function mountBlacklistManager(container, options = {}) {
    if (!container) return;
    const {
        compact = false,
        activeTabUrl = '',
        onStatusMessage = () => {},
        onTextUpdated = () => {}
    } = options;

    let filterCategory = 'all';
    let searchKeyword = '';
    let rawModeOpen = false;

    // 注入组件局部样式（只注入一次）
    if (!document.getElementById('blinko-blacklist-manager-style')) {
        const style = document.createElement('style');
        style.id = 'blinko-blacklist-manager-style';
        style.textContent = `
            .bl-mgr-wrap { display: flex; flex-direction: column; gap: 10px; }
            .bl-current-card {
                padding: 10px 12px;
                border-radius: 10px;
                border: 1px solid var(--input-border-color, #dee2e6);
                background: var(--attachment-list-bg, #f8f9fa);
                font-size: 13px;
            }
            .bl-current-header {
                display: flex; align-items: center; justify-content: space-between;
                gap: 8px; margin-bottom: 8px; word-break: break-all;
            }
            .bl-status-pill {
                display: inline-flex; align-items: center; gap: 4px;
                padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; white-space: nowrap;
            }
            .bl-quick-actions { display: flex; gap: 6px; flex-wrap: wrap; }
            .bl-quick-btn {
                flex: 1; min-width: 120px; padding: 6px 10px; border-radius: 8px;
                border: 1px solid var(--input-border-color, #dee2e6);
                background: var(--input-bg, #fff); color: var(--text-color-primary, #212529);
                font-size: 12px; font-weight: 500; cursor: pointer; transition: all 0.15s ease;
            }
            .bl-quick-btn:hover { border-color: #C35AF7; }
            .bl-quick-btn.primary {
                background: var(--button-primary-bg, #FFCC00); color: #000; border-color: transparent;
            }
            .bl-add-box {
                display: flex; flex-direction: column; gap: 8px;
                padding: 10px 12px; border-radius: 10px;
                border: 1px solid var(--input-border-color, #dee2e6);
                background: var(--setting-group-bg, #fff);
            }
            .bl-add-row { display: flex; gap: 6px; align-items: center; }
            .bl-select, .bl-input {
                padding: 8px 10px; border-radius: 8px;
                border: 1px solid var(--input-border-color, #dee2e6);
                background: var(--input-bg, #fff); color: var(--input-text-color, #333);
                font-size: 13px; box-sizing: border-box;
            }
            .bl-select:focus, .bl-input:focus {
                outline: none; border-color: #C35AF7;
            }
            .bl-add-btn {
                padding: 8px 14px; border-radius: 8px; border: none;
                background: var(--button-primary-bg, #FFCC00); color: #000;
                font-size: 13px; font-weight: 600; cursor: pointer; white-space: nowrap;
            }
            .bl-add-btn:hover { background: var(--button-primary-hover-bg, #E6B800); }
            .bl-toolbar {
                display: flex; gap: 6px; align-items: center; justify-content: space-between; flex-wrap: wrap;
            }
            .bl-pills { display: flex; gap: 4px; flex-wrap: wrap; }
            .bl-pill {
                padding: 4px 9px; border-radius: 999px; border: 1px solid var(--input-border-color, #dee2e6);
                background: var(--button-secondary-bg, #f1f3f5); color: var(--text-color-secondary, #495057);
                font-size: 12px; cursor: pointer;
            }
            .bl-pill.active {
                background: #C35AF7; color: #fff; border-color: #C35AF7; font-weight: 500;
            }
            .bl-list {
                max-height: ${compact ? '210px' : '300px'};
                overflow-y: auto;
                border: 1px solid var(--input-border-color, #dee2e6);
                border-radius: 10px;
                padding: 6px;
                background: var(--domain-rule-list-bg, #f9f9f9);
                display: flex; flex-direction: column; gap: 5px;
            }
            .bl-item {
                display: flex; align-items: center; justify-content: space-between; gap: 8px;
                padding: 7px 10px; border-radius: 8px;
                background: var(--attachment-item-bg, #fff);
                border: 1px solid var(--domain-rule-item-border, #eee);
            }
            .bl-item-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
            .bl-badge {
                padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 600; white-space: nowrap;
            }
            .bl-pattern {
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
                font-size: 12.5px; color: var(--text-color-primary, #212529);
                overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
            }
            .bl-ai-tag {
                display: inline-flex; align-items: center; gap: 3px;
                padding: 1px 6px; border-radius: 5px; font-size: 11px; font-weight: 600;
                color: #7c3aed; background: rgba(124, 58, 237, 0.12); white-space: nowrap;
            }
            .bl-ai-reason {
                font-size: 11px; color: var(--text-color-tertiary, #777);
                overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
            }
            .bl-del-btn {
                border: none; background: transparent; color: var(--text-color-tertiary, #888);
                font-size: 16px; line-height: 1; padding: 2px 6px; border-radius: 6px; cursor: pointer;
            }
            .bl-del-btn:hover { background: rgba(220, 53, 69, 0.15); color: #dc3545; }
            .bl-footer-actions { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
            .bl-link-btn {
                padding: 5px 10px; border-radius: 6px; border: 1px solid var(--input-border-color, #dee2e6);
                background: var(--button-secondary-bg, #f1f3f5); color: var(--text-color-secondary, #495057);
                font-size: 12px; cursor: pointer;
            }
            .bl-link-btn:hover { background: var(--button-secondary-hover-bg, #e9ecef); }
        `;
        document.head.appendChild(style);
    }

    container.innerHTML = `
        <div class="bl-mgr-wrap">
            <div class="bl-current-card" id="blCurrentSiteCard" style="display: none;"></div>

            <div class="bl-add-box">
                <div class="bl-add-row">
                    <select class="bl-select" id="blRuleTypeSelect" style="width: ${compact ? '135px' : '185px'};">
                        <option value="domain">🚫 整站屏蔽</option>
                        <option value="exactPath">📑 仅列表页路径</option>
                        <option value="wildcardPath">🔀 通配路径 (*)</option>
                        <option value="allow">✅ 白名单放行 (!)</option>
                        <option value="regex">🧩 正则规则</option>
                    </select>
                    <input type="text" class="bl-input" id="blRuleInput" style="flex: 1;" placeholder="${TYPE_PLACEHOLDERS.domain}">
                    <button type="button" class="bl-add-btn" id="blAddRuleBtn">添加</button>
                </div>
            </div>

            <div class="bl-toolbar">
                <div class="bl-pills" id="blCategoryPills">
                    <button type="button" class="bl-pill active" data-cat="all">全部 <span id="blCountAll"></span></button>
                    <button type="button" class="bl-pill" data-cat="ai">🤖 AI识别 <span id="blCountAi"></span></button>
                    <button type="button" class="bl-pill" data-cat="domain">整站</button>
                    <button type="button" class="bl-pill" data-cat="path">路径</button>
                    <button type="button" class="bl-pill" data-cat="allow">放行</button>
                </div>
                <input type="text" class="bl-input" id="blSearchInput" style="width: ${compact ? '135px' : '200px'}; padding: 5px 9px; font-size: 12px;" placeholder="🔍 搜索已配置域名...">
            </div>

            <div class="bl-list" id="blVisualList"></div>

            <div id="blRawEditorWrap" style="display: none;">
                <textarea class="bl-input" id="blRawTextarea" style="width: 100%; min-height: 140px; font-family: monospace; font-size: 12px;" placeholder="每行一条规则"></textarea>
                <div style="display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px;">
                    <button type="button" class="bl-add-btn" id="blSaveRawBtn">保存批量修改</button>
                </div>
            </div>

            <div class="bl-footer-actions">
                <button type="button" class="bl-link-btn" id="blToggleRawBtn">📝 批量文本编辑</button>
                <button type="button" class="bl-link-btn" id="blRestoreDefaultBtn">↺ 恢复默认预设</button>
            </div>
        </div>
    `;

    const currentCard = container.querySelector('#blCurrentSiteCard');
    const typeSelect = container.querySelector('#blRuleTypeSelect');
    const ruleInput = container.querySelector('#blRuleInput');
    const addBtn = container.querySelector('#blAddRuleBtn');
    const pillsWrap = container.querySelector('#blCategoryPills');
    const countAllEl = container.querySelector('#blCountAll');
    const countAiEl = container.querySelector('#blCountAi');
    const searchInput = container.querySelector('#blSearchInput');
    const listEl = container.querySelector('#blVisualList');
    const rawWrap = container.querySelector('#blRawEditorWrap');
    const rawTextarea = container.querySelector('#blRawTextarea');
    const saveRawBtn = container.querySelector('#blSaveRawBtn');
    const toggleRawBtn = container.querySelector('#blToggleRawBtn');
    const restoreDefaultBtn = container.querySelector('#blRestoreDefaultBtn');

    async function getMergedSettings() {
        const res = await chrome.storage.sync.get('settings');
        const merged = { ...JSON.parse(JSON.stringify(defaultSettings)), ...(res.settings || {}) };
        merged.autoCaptureExcludeDomains = resolveEffectiveBlacklistText(
            merged.autoCaptureExcludeDomains,
            res.settings?.blacklistPresetVersion
        );
        merged.blacklistPresetVersion = CURRENT_BLACKLIST_PRESET_VERSION;
        return merged;
    }

    async function persistBlacklistText(newText, toastMsg) {
        const merged = await getMergedSettings();
        merged.autoCaptureExcludeDomains = newText.trim();
        merged.blacklistPresetVersion = CURRENT_BLACKLIST_PRESET_VERSION;
        await chrome.storage.sync.set({ settings: merged });
        onTextUpdated(merged.autoCaptureExcludeDomains);
        if (toastMsg) {
            onStatusMessage(toastMsg, 'success');
        }
        await renderAll(merged);
    }

    async function addRuleLines(newLines, toastMsg) {
        const merged = await getMergedSettings();
        const existingLines = merged.autoCaptureExcludeDomains
            .split(/\r?\n/)
            .map(l => l.trimEnd());
        const existingLower = new Set(existingLines.map(l => l.trim().toLowerCase()));

        let addedCount = 0;
        for (const nl of newLines) {
            if (!existingLower.has(nl.toLowerCase())) {
                existingLines.push(nl);
                existingLower.add(nl.toLowerCase());
                addedCount++;
            }
        }
        if (addedCount === 0) {
            onStatusMessage('该规则已在列表中，无需重复添加', 'error');
            return;
        }
        await persistBlacklistText(existingLines.join('\n'), toastMsg || `已添加规则: ${newLines[0]}`);
    }

    async function removeRuleLines(linesToRemove, labelForToast) {
        const removeLower = new Set(linesToRemove.map(l => l.trim().toLowerCase()));
        const merged = await getMergedSettings();
        const remaining = merged.autoCaptureExcludeDomains
            .split(/\r?\n/)
            .filter(line => !removeLower.has(line.trim().toLowerCase()));
        await persistBlacklistText(
            remaining.join('\n').replace(/\n{3,}/g, '\n\n'),
            `已移除规则: ${labelForToast}`
        );
    }

    function renderCurrentSiteBanner(settingsObj, aiMetaMap = {}) {
        if (!activeTabUrl || !/^https?:\/\//i.test(activeTabUrl)) {
            currentCard.style.display = 'none';
            return;
        }
        const domain = getCanonicalDomainForBlacklist(activeTabUrl);
        const exactPath = getExactPathRuleForUrl(activeTabUrl);
        if (!domain) {
            currentCard.style.display = 'none';
            return;
        }

        currentCard.style.display = 'block';
        const check = isUrlBlacklisted(activeTabUrl, settingsObj);

        if (check.blacklisted && check.reason === 'blinkoSelf') {
            currentCard.innerHTML = `
                <div class="bl-current-header" style="margin-bottom: 0;">
                    <span>当前站点：<strong>${domain}</strong></span>
                    <span class="bl-status-pill" style="background: rgba(108,117,125,0.15); color: #6c757d;">系统自动排除 (Blinko自身)</span>
                </div>
            `;
            return;
        }

        if (check.blacklisted) {
            const matched = check.matchedRule || domain;
            const aiMeta = aiMetaMap?.[matched.toLowerCase()];
            const aiReasonHtml = aiMeta
                ? `<div style="font-size: 11.5px; color: #7c3aed; margin-bottom: 7px;">🤖 AI自动拉黑 (${aiMeta.categoryLabel || 'AI识别'})：${aiMeta.reason || ''}</div>`
                : '';
            currentCard.innerHTML = `
                <div class="bl-current-header" style="${aiMeta ? 'margin-bottom: 4px;' : ''}">
                    <span>当前页命中规则：<code>${matched}</code></span>
                    <span class="bl-status-pill" style="background: rgba(220,53,69,0.14); color: #dc3545;">🚫 不自动采集</span>
                </div>
                ${aiReasonHtml}
                <div class="bl-quick-actions">
                    <button type="button" class="bl-quick-btn" id="blQuickUnblockMatched">移除规则 (${matched})</button>
                    <button type="button" class="bl-quick-btn" id="blQuickAllowCurrentPath">✅ 例外放行此路径 (!)</button>
                </div>
            `;
            currentCard.querySelector('#blQuickUnblockMatched')?.addEventListener('click', () => {
                const toRemove = matched.startsWith('*.')
                    ? [matched, matched.slice(2)]
                    : [matched, `*.${matched}`];
                removeRuleLines(toRemove, matched);
            });
            currentCard.querySelector('#blQuickAllowCurrentPath')?.addEventListener('click', () => {
                addRuleLines([`!${exactPath}`], `已添加白名单例外放行: !${exactPath}`);
            });
        } else {
            const statusBadge = check.explicitlyAllowed
                ? `<span class="bl-status-pill" style="background: rgba(22,163,74,0.15); color: #16a34a;">✅ 白名单放行 (${check.matchedRule})</span>`
                : `<span class="bl-status-pill" style="background: rgba(22,163,74,0.15); color: #16a34a;">🟢 允许自动采集</span>`;

            const shortPath = exactPath.length > 28 ? `${exactPath.slice(0, 28)}…` : exactPath;
            currentCard.innerHTML = `
                <div class="bl-current-header">
                    <span>当前站点：<strong>${domain}</strong></span>
                    ${statusBadge}
                </div>
                <div class="bl-quick-actions">
                    <button type="button" class="bl-quick-btn" id="blQuickBlockDomain">🚫 拉黑整站 (${domain})</button>
                    <button type="button" class="bl-quick-btn" id="blQuickBlockExactPath">📑 仅屏蔽此列表页 (${shortPath})</button>
                </div>
            `;
            currentCard.querySelector('#blQuickBlockDomain')?.addEventListener('click', () => {
                const lines = normalizeUserRuleInput('domain', domain);
                addRuleLines(lines, `已将 ${domain} 整站加入黑名单`);
            });
            currentCard.querySelector('#blQuickBlockExactPath')?.addEventListener('click', () => {
                addRuleLines([exactPath], `已仅屏蔽列表路径 ${exactPath}（子详情页仍可采集）`);
            });
        }
    }

    async function renderAll(preloadedSettings = null) {
        const [settingsObj, aiMetaMap] = await Promise.all([
            preloadedSettings ? Promise.resolve(preloadedSettings) : getMergedSettings(),
            getAiBlacklistRuleMeta()
        ]);
        renderCurrentSiteBanner(settingsObj, aiMetaMap);

        const allRules = parseTextToVisualRules(
            settingsObj.autoCaptureExcludeDomains,
            settingsObj.blacklistPresetVersion
        ).map(item => {
            const matchedMeta = item.rawLines
                .map(r => aiMetaMap[r.trim().toLowerCase()])
                .find(Boolean) || null;
            return { ...item, aiMeta: matchedMeta };
        });

        const aiCount = allRules.filter(r => Boolean(r.aiMeta)).length;
        countAllEl.textContent = `(${allRules.length})`;
        if (countAiEl) {
            countAiEl.textContent = aiCount > 0 ? `(${aiCount})` : '';
        }
        rawTextarea.value = settingsObj.autoCaptureExcludeDomains;

        const kw = searchKeyword.trim().toLowerCase();
        const filtered = allRules.filter(item => {
            if (filterCategory === 'ai' && !item.aiMeta) return false;
            if (filterCategory === 'domain' && item.type !== 'domain') return false;
            if (filterCategory === 'path' && item.type !== 'exactPath' && item.type !== 'wildcardPath') return false;
            if (filterCategory === 'allow' && item.type !== 'allow') return false;
            if (kw) {
                const inPattern = item.displayPattern.toLowerCase().includes(kw);
                const inReason = (item.aiMeta?.reason || '').toLowerCase().includes(kw) ||
                    (item.aiMeta?.categoryLabel || '').toLowerCase().includes(kw);
                if (!inPattern && !inReason) return false;
            }
            return true;
        });

        listEl.innerHTML = '';
        if (filtered.length === 0) {
            const empty = document.createElement('div');
            empty.style.cssText = 'padding: 18px; text-align: center; color: var(--text-color-tertiary, #888); font-size: 13px;';
            empty.textContent = kw
                ? `未找到包含 "${searchKeyword}" 的规则`
                : (filterCategory === 'ai' ? '暂无 AI 自动加入的规则（浏览工具/商店网站时将自动识别并加入）' : '暂无匹配规则');
            listEl.appendChild(empty);
            return;
        }

        for (const item of filtered) {
            const badgeInfo = TYPE_BADGE_MAP[item.type] || TYPE_BADGE_MAP.domain;
            const aiBadgeHtml = item.aiMeta
                ? `<span class="bl-ai-tag" title="由 AI 自动识别加入：${item.aiMeta.reason || ''}">🤖 ${item.aiMeta.categoryLabel || 'AI'}</span>`
                : '';
            const aiReasonSpan = (item.aiMeta?.reason && !compact)
                ? `<span class="bl-ai-reason" title="${item.aiMeta.reason}">— ${item.aiMeta.reason}</span>`
                : '';
            const tooltip = item.aiMeta
                ? `${item.rawLines.join(' , ')} | AI判定(${item.aiMeta.categoryLabel}): ${item.aiMeta.reason || ''}`
                : item.rawLines.join(' , ');

            const row = document.createElement('div');
            row.className = 'bl-item';
            row.innerHTML = `
                <div class="bl-item-left" title="${tooltip}">
                    <span class="bl-badge" style="color: ${badgeInfo.color}; background: ${badgeInfo.bg};">${badgeInfo.label}</span>
                    ${aiBadgeHtml}
                    <span class="bl-pattern">${item.displayPattern}</span>
                    ${aiReasonSpan}
                </div>
                <button type="button" class="bl-del-btn" title="删除此规则">×</button>
            `;
            row.querySelector('.bl-del-btn').addEventListener('click', () => {
                removeRuleLines(item.rawLines, item.displayPattern);
            });
            listEl.appendChild(row);
        }
    }

    // 事件绑定
    typeSelect.addEventListener('change', () => {
        ruleInput.placeholder = TYPE_PLACEHOLDERS[typeSelect.value] || TYPE_PLACEHOLDERS.domain;
        ruleInput.focus();
    });

    const handleAddSubmit = async () => {
        try {
            const lines = normalizeUserRuleInput(typeSelect.value, ruleInput.value);
            ruleInput.value = '';
            await addRuleLines(lines);
        } catch (err) {
            onStatusMessage(err.message, 'error');
        }
    };

    addBtn.addEventListener('click', handleAddSubmit);
    ruleInput.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleAddSubmit();
        }
    });

    pillsWrap.querySelectorAll('.bl-pill').forEach(btn => {
        btn.addEventListener('click', () => {
            pillsWrap.querySelectorAll('.bl-pill').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            filterCategory = btn.getAttribute('data-cat') || 'all';
            renderAll();
        });
    });

    searchInput.addEventListener('input', () => {
        searchKeyword = searchInput.value;
        renderAll();
    });

    toggleRawBtn.addEventListener('click', () => {
        rawModeOpen = !rawModeOpen;
        rawWrap.style.display = rawModeOpen ? 'block' : 'none';
        listEl.style.display = rawModeOpen ? 'none' : 'flex';
        toggleRawBtn.textContent = rawModeOpen ? '📋 返回可视化列表' : '📝 批量文本编辑';
    });

    saveRawBtn.addEventListener('click', async () => {
        await persistBlacklistText(rawTextarea.value, '已保存批量黑名单规则');
        rawModeOpen = false;
        rawWrap.style.display = 'none';
        listEl.style.display = 'flex';
        toggleRawBtn.textContent = '📝 批量文本编辑';
    });

    restoreDefaultBtn.addEventListener('click', async () => {
        if (window.confirm('确定恢复默认黑名单预设吗？（将还原内置的代码站、视频站及主流瀑布流规则）')) {
            await persistBlacklistText(DEFAULT_AUTO_CAPTURE_BLACKLIST, '已恢复默认黑名单预设');
        }
    });

    // 监听其他窗口（例如右键菜单、设置页或后台 AI 自动拉黑）修改黑名单时自动刷新列表
    chrome.storage.onChanged.addListener((changes, area) => {
        if ((area === 'sync' && changes.settings) || (area === 'local' && changes[AI_BLACKLIST_RULE_META_KEY])) {
            renderAll();
        }
    });

    await renderAll();
}
