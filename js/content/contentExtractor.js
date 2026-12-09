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

// 提取更具可读性的正文内容（保留段落与标题结构，跳过导航/页脚/悬浮球）
function extractReadableContent(maxLength = 20000) {
    try {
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

        let root = null;
        for (const selector of candidates) {
            const el = document.querySelector(selector);
            if (el && el.innerText && el.innerText.trim().length >= 200) {
                root = el;
                break;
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
window.getPageMetadata = getPageMetadata;
window.getSelectedText = getSelectedText;
window.getImageInfo = getImageInfo; 