import { loadSettings, resetSettings, fetchAiConfig, defaultSettings } from './settings.js';
import { initializeUIListeners, showStatus, hideStatus } from './ui.js';
import { loadQuickNote, initializeQuickNoteListeners } from './quickNote.js';
import { checkSummaryState, initializeSummaryListeners, handleSummaryResponse } from './summary.js';
import { isUrlBlacklisted, getCanonicalDomainForBlacklist, getExactPathRuleForUrl, toggleDomainInBlacklist, toggleExactPathInBlacklist, resolveEffectiveBlacklistText, CURRENT_BLACKLIST_PRESET_VERSION } from './blacklist.js';
import { mountBlacklistManager } from './blacklistUI.js';

let prefersColorSchemeWatcher = null;

// 应用主题
function applyTheme(theme) {
    document.body.classList.remove('dark-theme', 'light-theme');
    
    if (theme === 'system') {
        if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
            document.body.classList.add('dark-theme');
        } else {
            document.body.classList.add('light-theme');
        }
    } else if (theme === 'dark') {
        document.body.classList.add('dark-theme');
    } else {
        document.body.classList.add('light-theme');
    }
}

// 监听系统主题变化
function watchSystemTheme(currentTheme) {
    if (prefersColorSchemeWatcher) {
        prefersColorSchemeWatcher.removeEventListener('change', handleSystemThemeChange);
    }
    
    if (window.matchMedia) {
        prefersColorSchemeWatcher = window.matchMedia('(prefers-color-scheme: dark)');
        prefersColorSchemeWatcher.addEventListener('change', () => handleSystemThemeChange(currentTheme));
    }
}

function handleSystemThemeChange(currentTheme) {
    if (currentTheme === 'system') {
        applyTheme('system');
    }
}

// 初始化国际化文本
function initializeI18n() {
    document.querySelectorAll('[title]').forEach(element => {
        const messageKey = element.getAttribute('title');
        if (messageKey.startsWith('__MSG_') && messageKey.endsWith('__')) {
            const key = messageKey.slice(6, -2);
            element.setAttribute('title', chrome.i18n.getMessage(key));
        }
    });

    document.querySelectorAll('*').forEach(element => {
        const walker = document.createTreeWalker(
            element,
            NodeFilter.SHOW_TEXT,
            null,
            false
        );

        const textNodes = [];
        let node;
        while (node = walker.nextNode()) {
            textNodes.push(node);
        }

        textNodes.forEach(textNode => {
            const originalText = textNode.textContent;
            if (originalText.includes('__MSG_') && originalText.includes('__')) {
                const translatedText = originalText.replace(/__MSG_(\w+)__/g, (match, key) => {
                    return chrome.i18n.getMessage(key) || match;
                });
                textNode.textContent = translatedText;
            }
        });
    });

    document.querySelectorAll('input[placeholder], textarea[placeholder]').forEach(element => {
        const placeholderKey = element.getAttribute('placeholder');
        if (placeholderKey.startsWith('__MSG_') && placeholderKey.endsWith('__')) {
            const key = placeholderKey.slice(6, -2);
            element.setAttribute('placeholder', chrome.i18n.getMessage(key));
        }
    });
}

document.addEventListener('DOMContentLoaded', async function() {
    try {
        // 初始化国际化文本
        initializeI18n();

        // 加载设置并应用主题
        const settings = await loadSettings();
        const theme = settings.theme || 'system';
        applyTheme(theme);
        watchSystemTheme(theme);

        // 检查是否是通过通知点击打开的
        const urlParams = new URLSearchParams(window.location.search);
        const defaultTab = urlParams.get('tab') || 'common';

        // 隐藏所有标签页内容
        document.querySelectorAll('.tabcontent').forEach(content => {
            content.style.display = 'none';
        });

        // 移除所有标签的激活状态
        document.querySelectorAll('.tablinks').forEach(btn => {
            btn.classList.remove('active');
        });

        // 显示默认标签页并激活对应的标签
        document.getElementById(defaultTab).style.display = 'block';
        const defaultTabButton = document.querySelector(`.tablinks[data-tab="${defaultTab}"]`);
        if (defaultTabButton) {
            defaultTabButton.classList.add('active');
        }

        // 初始化所有事件监听器
        initializeUIListeners();
        initializeQuickNoteListeners();
        initializeSummaryListeners();

        // 绑定提取网页正文按钮事件
        document.getElementById('extractContent').addEventListener('click', async () => {
            try {
                showStatus(chrome.i18n.getMessage('extractingContent'), 'loading');
                const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
                if (!tab) {
                    throw new Error(chrome.i18n.getMessage('cannotGetTab'));
                }

                // 发送消息到content script获取内容
                const response = await chrome.tabs.sendMessage(tab.id, {
                    action: 'getContent'
                });

                if (!response || !response.success) {
                    throw new Error(response?.error || chrome.i18n.getMessage('contentExtractionFailed'));
                }

                // 发送到background处理
                chrome.runtime.sendMessage({
                    action: 'processContent',
                    content: response.content,
                    title: response.title,
                    url: response.url,
                    isExtractOnly: true
                });

            } catch (error) {
                console.error('提取网页内容失败:', error);
                showStatus(chrome.i18n.getMessage('settingsSaveError', [error.message]), 'error');
            }
        });

        // 加载快速笔记
        await loadQuickNote();

        // 初始化当前网站自动采集黑名单快捷按钮与独立「黑名单」管理标签页
        await initializeBlacklistButton(settings);
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        await mountBlacklistManager(document.getElementById('popupBlacklistManagerContainer'), {
            compact: true,
            activeTabUrl: activeTab?.url || '',
            onStatusMessage: (msg, type) => {
                showStatus(msg, type);
                setTimeout(hideStatus, 2200);
            }
        });

        // 初始化视频页面手动一键采集按钮
        await initializeVideoCaptureButton();

        // 检查是否有待显示的摘要
        await checkSummaryState();

    } catch (error) {
        console.error('初始化失败:', error);
        showStatus(chrome.i18n.getMessage('initializationError', [error.message]), 'error');
    }
});

// 监听来自background的消息
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request && request.action === 'handleSummaryResponse') {
        handleSummaryResponse(request);
        sendResponse({ received: true });
    } else if (request && request.action === 'saveSummaryResponse') {
        if (request.response.success) {
            showStatus('保存成功', 'success');
            setTimeout(hideStatus, 2000);
        } else {
            showStatus('保存失败: ' + request.response.error, 'error');
        }
        sendResponse({ received: true });
    } else if (request && request.action === 'floatingBallResponse') {
        if (request.response.success) {
            showStatus(request.response.isExtractOnly ? '提取成功' : '总结成功', 'success');
            setTimeout(hideStatus, 2000);
        } else {
            showStatus((request.response.isExtractOnly ? '提取' : '总结') + '失败: ' + request.response.error, 'error');
        }
        sendResponse({ received: true });
    } else if (request && request.action === 'clearSummaryResponse') {
        if (request.success) {
            showStatus('清除成功', 'success');
            setTimeout(hideStatus, 2000);
        }
        sendResponse({ received: true });
    }
    return false;  // 不保持消息通道开放
});

// 初始化弹窗中的一键黑名单（整站域名 / 仅当前列表路径）切换按钮
async function initializeBlacklistButton(initialSettings) {
    const btn = document.getElementById('toggleBlacklistBtn');
    const pathBtn = document.getElementById('togglePathBlacklistBtn');
    if (!btn) return;

    let [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.url) {
        btn.disabled = true;
        btn.textContent = chrome.i18n.getMessage('blacklistUnsupportedPage') || '当前页面不支持自动采集';
        return;
    }

    const domain = getCanonicalDomainForBlacklist(tab.url);
    const exactPathRule = getExactPathRuleForUrl(tab.url);
    if (!domain) {
        btn.disabled = true;
        btn.textContent = chrome.i18n.getMessage('blacklistUnsupportedPage') || '当前页面不支持自动采集';
        return;
    }

    function hasWholeDomainBlock(settingsObj) {
        const text = resolveEffectiveBlacklistText(settingsObj?.autoCaptureExcludeDomains, settingsObj?.blacklistPresetVersion);
        const targets = new Set([domain, `*.${domain}`, `www.${domain}`]);
        return text.split(/\r?\n/).some(l => targets.has(l.trim().toLowerCase()));
    }

    function hasExactPathBlock(settingsObj) {
        if (!exactPathRule) return false;
        const text = resolveEffectiveBlacklistText(settingsObj?.autoCaptureExcludeDomains, settingsObj?.blacklistPresetVersion);
        return text.split(/\r?\n/).some(l => l.trim().toLowerCase() === exactPathRule.toLowerCase());
    }

    function refreshBtnUI(currentSettings) {
        const check = isUrlBlacklisted(tab.url, currentSettings);
        if (check.blacklisted && check.reason === 'blinkoSelf') {
            btn.disabled = true;
            btn.textContent = chrome.i18n.getMessage('blacklistBlinkoSelfState', [domain]) || `已自动排除 Blinko 自身站点 (${domain})`;
            if (pathBtn) pathBtn.style.display = 'none';
            return;
        }

        const wholeDomainBlocked = hasWholeDomainBlock(currentSettings);
        const exactPathBlocked = hasExactPathBlock(currentSettings);

        btn.disabled = false;
        if (wholeDomainBlocked) {
            btn.textContent = chrome.i18n.getMessage('removeFromBlacklistButton', [domain]) || `🚫 ${domain} 整站已在黑名单（点击恢复）`;
            if (pathBtn) pathBtn.style.display = 'none';
        } else {
            btn.textContent = chrome.i18n.getMessage('addToBlacklistButton', [domain]) || `➕ 将 ${domain} 整站加入黑名单`;
            if (pathBtn && exactPathRule) {
                pathBtn.style.display = 'block';
                const shortDisplay = exactPathRule.length > 34 ? exactPathRule.slice(0, 34) + '…' : exactPathRule;
                if (exactPathBlocked) {
                    pathBtn.textContent = chrome.i18n.getMessage('removePathFromBlacklistButton', [shortDisplay]) || `📑 当前列表路径已屏蔽 (${shortDisplay}) — 点击恢复`;
                } else {
                    pathBtn.textContent = chrome.i18n.getMessage('addPathToBlacklistButton', [shortDisplay]) || `📑 仅屏蔽当前列表路径 (${shortDisplay}，放行详情页)`;
                }
            }
        }
    }

    let currentSettings = initialSettings;
    refreshBtnUI(currentSettings);

    btn.addEventListener('click', async () => {
        try {
            const latest = await chrome.storage.sync.get('settings');
            const prevVer = latest.settings?.blacklistPresetVersion;
            const merged = { ...JSON.parse(JSON.stringify(defaultSettings)), ...(latest.settings || {}) };
            const res = toggleDomainInBlacklist(tab.url, merged.autoCaptureExcludeDomains, prevVer);
            merged.autoCaptureExcludeDomains = res.updatedText;
            merged.blacklistPresetVersion = CURRENT_BLACKLIST_PRESET_VERSION;
            await chrome.storage.sync.set({ settings: merged });
            currentSettings = merged;
            refreshBtnUI(currentSettings);

            const msg = res.added
                ? (chrome.i18n.getMessage('blacklistAddedToast', [res.domain]) || `已将 ${res.domain} 整站加入黑名单`)
                : (chrome.i18n.getMessage('blacklistRemovedToast', [res.domain]) || `已将 ${res.domain} 移出整站黑名单`);
            showStatus(msg, 'success');
            setTimeout(hideStatus, 2000);
        } catch (err) {
            showStatus(err.message, 'error');
        }
    });

    if (pathBtn) {
        pathBtn.addEventListener('click', async () => {
            try {
                const latest = await chrome.storage.sync.get('settings');
                const prevVer = latest.settings?.blacklistPresetVersion;
                const merged = { ...JSON.parse(JSON.stringify(defaultSettings)), ...(latest.settings || {}) };
                const res = toggleExactPathInBlacklist(tab.url, merged.autoCaptureExcludeDomains, prevVer);
                merged.autoCaptureExcludeDomains = res.updatedText;
                merged.blacklistPresetVersion = CURRENT_BLACKLIST_PRESET_VERSION;
                await chrome.storage.sync.set({ settings: merged });
                currentSettings = merged;
                refreshBtnUI(currentSettings);

                const msg = res.added
                    ? (chrome.i18n.getMessage('pathBlacklistAddedToast', [res.pathRule]) || `已屏蔽列表路径 ${res.pathRule}（子详情页仍可正常采集）`)
                    : (chrome.i18n.getMessage('pathBlacklistRemovedToast', [res.pathRule]) || `已恢复路径 ${res.pathRule} 的自动采集`);
                showStatus(msg, 'success');
                setTimeout(hideStatus, 2200);
            } catch (err) {
                showStatus(err.message, 'error');
            }
        });
    }
}

// 初始化视频页“立即采集当前视频（字幕优先 / ASR 兜底）”按钮
async function initializeVideoCaptureButton() {
    const section = document.getElementById('videoCapturePopupSection');
    const btn = document.getElementById('captureVideoNowBtn');
    if (!section || !btn) return;

    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab || !tab.id || !tab.url || !/^https?:\/\//i.test(tab.url)) return;

        const checkResp = await chrome.tabs.sendMessage(tab.id, { action: 'checkIsVideoPage' }).catch(() => null);
        if (!checkResp || !checkResp.isVideoPage) {
            return;
        }

        section.style.display = 'block';
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            showStatus(chrome.i18n.getMessage('videoCapturingStatus') || '正在采集视频（优先提取字幕，无字幕将调用 macOS ASR）...', 'loading');
            try {
                const res = await chrome.tabs.sendMessage(tab.id, { action: 'triggerManualVideoCapture' });
                if (res && res.success) {
                    showStatus(`✅ 视频采集完成 (${res.source || '已存入 Blinko'})`, 'success');
                    setTimeout(hideStatus, 3000);
                } else {
                    throw new Error(res?.error || '采集失败');
                }
            } catch (err) {
                showStatus(`视频采集失败: ${err.message}`, 'error');
            } finally {
                btn.disabled = false;
            }
        });
    } catch (_) {
        // 非普通网页静默跳过
    }
}

// 在popup关闭时通知background
window.addEventListener('unload', async () => {
    try {
        // 如果summaryPreview是隐藏的，说明用户已经取消或保存了内容，这时我们需要清理存储
        const summaryPreview = document.getElementById('summaryPreview');
        if (summaryPreview && summaryPreview.style.display === 'none') {
            await chrome.storage.local.remove('currentSummary');
        }
        
        chrome.runtime.sendMessage({ action: "popupClosed" }).catch(() => {
            // 忽略错误，popup关闭时可能会出现连接错误
        });

        // 清理主题监听器
        if (prefersColorSchemeWatcher) {
            prefersColorSchemeWatcher.removeEventListener('change', handleSystemThemeChange);
        }
    } catch (error) {
        // 忽略错误
    }
});