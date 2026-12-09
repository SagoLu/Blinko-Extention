// 提取页面内容
function extractPageContent() {
    try {
        // 获取正文内容
        const content = document.body.innerText
            .replace(/[\n\r]+/g, '\n') // 将多个换行符替换为单个
            .replace(/\s+/g, ' ') // 将多个空格替换为单个
            .replace(/原文链接：\[.*?\]\(.*?\)/g, '') // 移除可能已存在的原文链接
            .trim(); // 移除首尾空白
        
        return content;
    } catch (error) {
        console.error('提取内容时出错:', error);
        throw error;
    }
}

// 获取页面元数据
function getPageMetadata() {
    return {
        url: window.location.href,
        title: document.title
    };
}

// 获取选中的文本
function getSelectedText() {
    return window.getSelection().toString();
}

// 获取图片信息
function getImageInfo(img) {
    return {
        src: img.src,
        alt: img.alt || '',
        title: img.title || ''
    };
}

// 查找当前处于打开状态的详情弹窗（例如小红书、X、Reddit 在瀑布流之上弹出的单篇详情浮层）
function findActiveDetailModal() {
    const modalSelectors = [
        '#noteContainer',
        '.note-detail-mask .note-container',
        '.note-container',
        'dialog[open]',
        '[aria-modal="true"]',
        '[role="dialog"]',
        '[class*="NoteDetail"]',
        '[class*="DetailModal"]',
        '[class*="detail-modal"]',
        '[class*="post-modal"]',
        '.modal.show',
        '.modal.is-active'
    ];

    let bestModal = null;
    let bestTextLen = 0;

    for (const selector of modalSelectors) {
        let elements;
        try {
            elements = document.querySelectorAll(selector);
        } catch (_) {
            continue;
        }

        for (const el of elements) {
            if (!el || el === document.body || el === document.documentElement) continue;
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
                continue;
            }
            const rect = el.getBoundingClientRect();
            if (rect.width < 300 || rect.height < 220) continue;
            // 确保弹窗在当前视口可见区域内
            if (rect.bottom <= 0 || rect.top >= window.innerHeight) continue;

            const textLen = (el.innerText || '').trim().length;
            if (textLen >= 120 && textLen > bestTextLen) {
                bestModal = el;
                bestTextLen = textLen;
            }
        }
        if (bestModal) break;
    }

    return bestModal;
}

// 提取当前活跃内容的标题（优先读取详情弹窗内的标题，回退至 document.title）
function extractActiveItemTitle() {
    const activeModal = findActiveDetailModal();
    if (activeModal) {
        const titleSelectors = ['#detail-title', 'h1', 'h2', '[class*="title"]'];
        for (const sel of titleSelectors) {
            const titleEl = activeModal.querySelector(sel);
            const text = (titleEl?.innerText || '').trim().replace(/\s+/g, ' ');
            if (text && text.length >= 2 && text.length <= 120) {
                return text;
            }
        }
    }
    return document.title || window.location.hostname;
}

// 自动识别当前页面是否为瀑布流 / 列表聚合页（返回 { isWaterfall, score, reasons }）
function detectWaterfallOrListPage(context = {}) {
    const reasons = [];
    let score = 0;

    // 1. 如果当前有打开的详情浮层弹窗（如在瀑布流上点开了某张卡片），直接判定为单篇详情
    const activeModal = findActiveDetailModal();
    if (activeModal) {
        return { isWaterfall: false, score: -5, reasons: ['activeDetailModal'] };
    }

    const pathname = window.location.pathname || '/';

    // 2. 检查 OpenGraph 与 JSON-LD 结构化语义标签
    const ogType = document.querySelector('meta[property="og:type"]')?.getAttribute('content') || '';
    if (/^(article|book|video\.other)$/i.test(ogType.trim())) {
        score -= 4;
        reasons.push('ogTypeArticle');
    }

    const ldScripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of ldScripts) {
        const raw = (script.textContent || '').slice(0, 10000);
        if (/"@type"\s*:\s*"(Article|NewsArticle|BlogPosting|TechArticle|DiscussionForumPosting|QAPage|Question|SocialMediaPosting)"/i.test(raw)) {
            score -= 4;
            reasons.push('jsonLdArticle');
            break;
        }
        if (/"@type"\s*:\s*"(CollectionPage|SearchResultsPage|ItemList)"/i.test(raw)) {
            score += 3;
            reasons.push('jsonLdCollection');
            break;
        }
    }

    // 3. URL 路径特征
    const detailPathRegex = /(\/p\/|\/post\/|\/posts\/|\/article\/|\/articles\/|\/blog\/[^/]+|\/t\/|\/topic\/|\/thread\/|\/question\/\d+|\/answer\/\d+|\/status\/\d+|\/comments\/[a-z0-9]+|\/notes?\/[a-z0-9]+|\/explore\/[0-9a-f]{12,}|\/detail\/|\/view\/|\/wiki\/|\/\d{4}\/\d{2}\/[^/]+|\.html?$)/i;
    const feedPathRegex = /^\/(feed|feeds|explore|discover|search|hot|trending|recommended|following|latest|categories|category|tags?|topics|list|channel|timeline)(\/|$)/i;

    if (detailPathRegex.test(pathname)) {
        score -= 3;
        reasons.push('detailUrlPattern');
    } else if (pathname === '/' || pathname === '') {
        score += 2;
        reasons.push('rootPath');
    } else if (feedPathRegex.test(pathname)) {
        score += 2;
        reasons.push('feedUrlPattern');
    }

    // 4. 主内容区域的链接文本密度（Link Density）与长段落检测
    const mainArea = document.querySelector('main, [role="main"], #content') || document.body;
    if (mainArea) {
        const totalText = (mainArea.innerText || '').trim();
        const totalLen = totalText.length;

        if (totalLen > 200) {
            const links = mainArea.querySelectorAll('a[href]');
            let linkTextLen = 0;
            const distinctTargets = new Set();

            links.forEach(a => {
                // 跳过导航栏/页头/页脚里的链接
                if (a.closest('nav, header, footer, aside, [role="navigation"]')) return;
                const href = a.getAttribute('href') || '';
                if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;

                const txt = (a.innerText || '').trim();
                if (txt.length > 0) {
                    linkTextLen += txt.length;
                    try {
                        const u = new URL(a.href, window.location.origin);
                        distinctTargets.add(u.pathname);
                    } catch (_) {
                        distinctTargets.add(href);
                    }
                }
            });

            const linkDensity = linkTextLen / Math.max(1, totalLen);
            if (linkDensity >= 0.45 && distinctTargets.size >= 12) {
                score += 3;
                reasons.push(`highLinkDensity(${linkDensity.toFixed(2)})`);
            } else if (linkDensity >= 0.34 && distinctTargets.size >= 16) {
                score += 2;
                reasons.push(`mediumLinkDensity(${linkDensity.toFixed(2)})`);
            } else if (linkDensity < 0.18) {
                score -= 2;
                reasons.push(`lowLinkDensity(${linkDensity.toFixed(2)})`);
            }
        }

        // 检查连贯长自然段（非链接占比高的正文段落）
        const paragraphs = mainArea.querySelectorAll('p');
        let longProseCount = 0;
        let longProseChars = 0;
        paragraphs.forEach(p => {
            if (p.closest('nav, header, footer, aside')) return;
            const pText = (p.innerText || '').trim();
            if (pText.length >= 100) {
                let pLinkChars = 0;
                p.querySelectorAll('a').forEach(a => {
                    pLinkChars += (a.innerText || '').trim().length;
                });
                if (pLinkChars / pText.length < 0.25) {
                    longProseCount += 1;
                    longProseChars += pText.length;
                }
            }
        });
        if (longProseCount >= 4 || longProseChars >= 1000) {
            score -= 3;
            reasons.push('longFormProse');
        }
    }

    // 5. 多卡片重复瀑布流结构检测（多个指向不同链接的短摘要卡片并列）
    const cardGroups = [
        'article',
        '[role="article"]',
        '[class*="feed-item"]',
        '[class*="note-item"]',
        '[class*="post-item"]',
        '[class*="topic-list-item"]',
        '[class*="stream-item"]'
    ];
    for (const sel of cardGroups) {
        const cards = Array.from(document.querySelectorAll(sel)).filter(el => el.offsetHeight > 35);
        if (cards.length >= 6) {
            const cardLinkPaths = new Set();
            const lengths = [];
            cards.slice(0, 20).forEach(card => {
                lengths.push((card.innerText || '').trim().length);
                const firstLink = card.querySelector('a[href]');
                if (firstLink && firstLink.href) {
                    try {
                        const u = new URL(firstLink.href, window.location.origin);
                        if (u.pathname !== pathname) {
                            cardLinkPaths.add(u.pathname);
                        }
                    } catch (_) {}
                }
            });
            lengths.sort((a, b) => a - b);
            const medianLen = lengths[Math.floor(lengths.length / 2)] || 0;

            // 典型瀑布流卡片：大部分卡片跳转到不同详情页，且单张卡片文字较短
            if (cardLinkPaths.size >= 5 && medianLen < 350) {
                score += 3;
                reasons.push(`repeatedFeedCards(${cards.length})`);
                break;
            }
        }
    }

    // 6. 无限滚动动态加载高度增长信号
    if ((context.scrollGrowCount || 0) >= 2) {
        score += 3;
        reasons.push(`infiniteScroll(${context.scrollGrowCount})`);
    }

    return {
        isWaterfall: score >= 3,
        score,
        reasons
    };
}

// 提取更具可读性的正文内容（优先聚焦详情弹窗，保留段落与标题结构，跳过导航/页脚/悬浮球）
function extractReadableContent(maxLength = 20000) {
    try {
        // 若存在打开的详情浮层弹窗，只提取弹窗内部内容，避免把底下被遮挡的瀑布流背景抓进去
        let root = findActiveDetailModal();

        if (!root) {
            const candidates = [
                'article',
                'main',
                '[role="main"]',
                '.article-content',
                '.post-content',
                '.entry-content',
                '.markdown-body',
                '#content'
            ];

            // 若页面存在多个并列 <article>（如论坛帖子楼层），优先取包含它们的 main 容器而非只取第一层
            for (const selector of candidates) {
                const matches = document.querySelectorAll(selector);
                if (selector === 'article' && matches.length > 3) {
                    continue;
                }
                const el = matches[0];
                if (el && el.innerText && el.innerText.trim().length >= 200) {
                    root = el;
                    break;
                }
            }
        }
        if (!root) {
            root = document.body;
        }
        if (!root) {
            return '';
        }

        const clone = root.cloneNode(true);
        const noiseSelectors = [
            'script', 'style', 'noscript', 'svg', 'canvas', 'iframe',
            'nav', 'footer', 'header', 'aside',
            '[role="navigation"]', '[role="banner"]', '[role="contentinfo"]',
            '#blinko-floating-ball', '.ad', '.ads', '.advertisement'
        ];
        noiseSelectors.forEach(sel => {
            clone.querySelectorAll(sel).forEach(node => node.remove());
        });

        // 转换常见标题层级以提升在 Blinko 中的阅读体验
        clone.querySelectorAll('h1, h2, h3, h4').forEach(heading => {
            const level = parseInt(heading.tagName.substring(1), 10) || 2;
            const prefix = '#'.repeat(Math.min(level + 1, 4));
            const text = (heading.textContent || '').trim();
            if (text) {
                heading.textContent = `\n\n${prefix} ${text}\n\n`;
            }
        });

        const rawText = clone.innerText || clone.textContent || '';
        let cleaned = rawText
            .replace(/\r\n/g, '\n')
            .replace(/[ \t\f\v]+/g, ' ')
            .replace(/\n[ \t]+/g, '\n')
            .replace(/\n{3,}/g, '\n\n')
            .replace(/原文链接：\[.*?\]\(.*?\)/g, '')
            .trim();

        if (maxLength > 0 && cleaned.length > maxLength) {
            cleaned = cleaned.slice(0, maxLength) + '\n\n...(内容过长已截断)';
        }
        return cleaned;
    } catch (error) {
        console.error('提取可读正文时出错:', error);
        return extractPageContent();
    }
}

// 将函数暴露到全局作用域
window.extractPageContent = extractPageContent;
window.extractReadableContent = extractReadableContent;
window.extractActiveItemTitle = extractActiveItemTitle;
window.detectWaterfallOrListPage = detectWaterfallOrListPage;
window.findActiveDetailModal = findActiveDetailModal;
window.getPageMetadata = getPageMetadata;
window.getSelectedText = getSelectedText;
window.getImageInfo = getImageInfo; 