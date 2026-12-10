// 规范化认证令牌，确保以 "Bearer " 开头且只有一个前缀
function normalizeAuthToken(tokenString) {
   if (!tokenString) {
       return '';
   }
   
   const trimmedToken = tokenString.trim();
   const bearerRegex = /^bearer\s+/i;
   
   if (bearerRegex.test(trimmedToken)) {
       const baseToken = trimmedToken.replace(bearerRegex, '').trim();
       return `Bearer ${baseToken}`;
   }
   
   return `Bearer ${trimmedToken}`;
}

// 规范化Blinko API基础URL，确保以 "/api/v1" 结尾
function normalizeBlinkoApiBaseUrl(userInputUrl) {
   if (!userInputUrl) {
       return '';
   }
   
   const trimmedUrl = userInputUrl.trim().replace(/\/+$/, '');
   if (trimmedUrl.includes('/api/v1')) {
       return trimmedUrl.split('/api/v1')[0] + '/api/v1';
   }
   
   return `${trimmedUrl}/api/v1`;
}

// 获取纯净的域名URL，移除末尾的/api/v1路径和所有末尾斜杠
function getCleanDomainUrl(userInputUrl) {
   if (!userInputUrl) {
       return '';
   }
   
   const trimmedUrl = userInputUrl.trim();
   const apiV1Index = trimmedUrl.indexOf('/api/v1');
   let cleanUrl = apiV1Index !== -1 ? trimmedUrl.substring(0, apiV1Index) : trimmedUrl;
   cleanUrl = cleanUrl.replace(/\/+$/, '');
   return cleanUrl;
}

// 获取完整的API URL
function getFullApiUrl(baseUrl, endpoint) {
    try {
        const url = new URL(baseUrl);
        // 检查是否已经包含了完整的API路径
        if (baseUrl.includes('/chat/completions')) {
            return baseUrl;
        }
        // 直接在用户设置的URL后面添加endpoint
        return baseUrl.replace(/\/+$/, '') + endpoint;
    } catch (error) {
        console.error('解析URL时出错:', error);
        throw new Error('URL格式不正确: ' + error.message);
    }
}

// 辅助函数：从URL中提取主机名
function getHostnameFromUrl(url) {
    try {
        return new URL(url).hostname;
    } catch (e) {
        console.warn('无法从URL解析主机名:', url, e);
        return null;
    }
}

// 辅助函数：将域名模式转换为正则表达式
// 支持 *.example.com, example.com, www.example.com
function domainPatternToRegex(pattern) {
    if (typeof pattern !== 'string' || !pattern.trim()) { // 更严格的检查，确保pattern是有效字符串
        console.warn('Invalid domain pattern provided:', pattern);
        return null;
    }
    let regexString = pattern.trim();
    // 转义点号
    regexString = regexString.replace(/\./g, '\\.');
    // 处理通配符 *.
    if (regexString.startsWith('*\\.')) {
        // *.example.com 应该匹配 sub.example.com 或 example.com (如果允许)
        // 为了匹配 sub.example.com 但不匹配 example.com: ^[^.]+(\.[^.]+)*\.(domain\.com)$
        // 为了匹配 sub.example.com 以及 example.com (如果 *.example.com 意味着 example.com 或其任何子域)
        // regexString = `^([^.]+\\.)*?` + regexString.substring(2) + `$`;
        // 更严格的 *.example.com (必须有子域)
        regexString = `^(.+)\\.` + regexString.substring(3) + `$`; // *.example.com -> ^(.+)\.example\.com$
                                                                // 也允许 example.com 匹配 *.example.com (如果子域是可选的)
                                                                // 计划中是 ^.+\.example\.com$ (必须有子域)
                                                                // 我们采用 ^(.+\.)?example\.com$ 这种更灵活的，能匹配 example.com 和 sub.example.com
    } else if (!regexString.startsWith('www\\.')) {
        // example.com 应该匹配 example.com 和 www.example.com
        regexString = `^(www\\.)?` + regexString + `$`;
    } else {
        // www.example.com
        regexString = `^` + regexString + `$`;
    }
    try {
        return new RegExp(regexString, 'i'); // i 表示不区分大小写
    } catch (e) {
        console.error('创建正则表达式失败:', pattern, e);
        return null;
    }
}


// 获取有效的提示词内容，考虑域名特定规则
function getEffectivePromptContent(pageUrl, settings) {
    const fallbackPromptContent = "请总结以下内容：{content}"; // 系统级最终回退

    if (!settings || !settings.promptTemplates || settings.promptTemplates.length === 0) {
        console.warn('未找到提示词模板设置或模板列表为空，使用最终回退提示词。');
        return fallbackPromptContent;
    }

    const hostname = getHostnameFromUrl(pageUrl);
    let effectiveTemplateId = settings.activePromptTemplateId; // 默认为全局设置的激活模板

    if (hostname && settings.domainPromptMappings && settings.domainPromptMappings.length > 0) {
        for (const mapping of settings.domainPromptMappings) {
            if (mapping.domainPattern && mapping.templateId) {
                const regex = domainPatternToRegex(mapping.domainPattern);
                if (regex && regex.test(hostname)) {
                    // 检查此 templateId 是否仍然有效
                    const mappedTemplate = settings.promptTemplates.find(t => t.id === mapping.templateId);
                    if (mappedTemplate) {
                        effectiveTemplateId = mapping.templateId;
                        console.log(`域名规则匹配: ${hostname} 使用模板ID ${effectiveTemplateId} (来自规则 ${mapping.domainPattern})`);
                        break; // 找到第一个匹配的规则即停止
                    } else {
                        console.warn(`域名规则 ${mapping.domainPattern} 指向的模板ID ${mapping.templateId} 不存在，继续查找。`);
                    }
                }
            }
        }
    }

    const finalTemplate = settings.promptTemplates.find(t => t.id === effectiveTemplateId);
    if (finalTemplate && finalTemplate.content) {
        return finalTemplate.content;
    } else {
        // 如果选中的模板（无论是域名特定还是全局默认）无效或内容为空，尝试用列表中的第一个有效模板
        if (settings.promptTemplates.length > 0 && settings.promptTemplates[0].content) {
            console.warn(`选定的模板ID ${effectiveTemplateId} 无效或内容为空，回退到第一个可用模板。`);
            return settings.promptTemplates[0].content;
        }
    }
    
    console.warn('所有模板均无效或内容为空，使用最终回退提示词。');
    return fallbackPromptContent;
}


// 从 Blinko 服务端自动拉取已配置的 AI 提供商与推理模型（兼容新版 tRPC ai.getAllProviders 与旧版 /api/v1/config/list）
let cachedDiscoveredAiConfig = null;
let cachedDiscoveredAiAt = 0;
const AI_DISCOVERY_CACHE_TTL_MS = 5 * 60 * 1000;

async function fetchAiConfigFromBlinkoServer(targetUrl, authKey) {
    if (!targetUrl || !authKey) {
        throw new Error('请先填写 Blinko API URL 和认证密钥');
    }

    const cleanDomainUrl = getCleanDomainUrl(targetUrl);
    const authHeader = normalizeAuthToken(authKey);

    // 1. 优先尝试新版 Blinko 多提供商接口 /api/trpc/ai.getAllProviders
    try {
        const trpcResp = await fetch(`${cleanDomainUrl}/api/trpc/ai.getAllProviders`, {
            method: 'GET',
            headers: { 'Authorization': authHeader }
        });
        if (trpcResp.ok) {
            const trpcData = await trpcResp.json();
            const providers = trpcData?.result?.data?.json || trpcData?.result?.data || [];
            if (Array.isArray(providers) && providers.length > 0) {
                for (const provider of providers) {
                    const baseURL = (provider.baseURL || '').trim();
                    const apiKey = (provider.apiKey || '').trim();
                    if (!baseURL || !apiKey || apiKey.includes('***')) continue;

                    // 优先挑选已激活的具备 inference 能力的模型
                    const dbModels = Array.isArray(provider.models) ? provider.models : [];
                    const inferModel = dbModels.find(m => m?.capabilities?.inference !== false && m?.modelKey)
                        || dbModels[0]
                        || (Array.isArray(provider.config?.models)
                            ? provider.config.models.find(m => m?.capabilities?.inference !== false && (m?.id || m?.name))
                            : null);

                    const modelName = inferModel?.modelKey || inferModel?.id || inferModel?.name || '';
                    if (modelName) {
                        return {
                            modelUrl: baseURL,
                            apiKey,
                            modelName,
                            providerTitle: provider.title || provider.provider || 'Blinko AI'
                        };
                    }
                }
            }
        }
    } catch (trpcErr) {
        console.warn('[AI Config] 新版 ai.getAllProviders 探测失败，回退旧版 config/list:', trpcErr);
    }

    // 2. 回退旧版 Blinko /api/v1/config/list
    const normalizedBaseUrl = normalizeBlinkoApiBaseUrl(targetUrl);
    const response = await fetch(`${normalizedBaseUrl}/config/list`, {
        method: 'GET',
        headers: { 'Authorization': authHeader }
    });

    if (!response.ok) {
        throw new Error(`获取 Blinko AI 配置失败: HTTP ${response.status}`);
    }

    const config = await response.json();
    if (config?.aiApiEndpoint && config?.aiApiKey && config?.aiModel) {
        return {
            modelUrl: config.aiApiEndpoint,
            apiKey: config.aiApiKey,
            modelName: config.aiModel,
            providerTitle: config.aiModelProvider || 'OpenAI'
        };
    }

    throw new Error('未在 Blinko 服务端找到可用的 AI 模型配置（或当前密钥无权读取 API Key）');
}

// 解析当前有效的 AI 调用参数：若扩展本地未填，自动复用 Blinko 服务端已接入的 AI 配置并回填缓存
async function resolveEffectiveAiConfig(settings = {}) {
    if (settings?.modelUrl && settings?.apiKey && settings?.modelName) {
        return {
            modelUrl: settings.modelUrl.trim(),
            apiKey: settings.apiKey.trim(),
            modelName: settings.modelName.trim()
        };
    }

    const now = Date.now();
    if (cachedDiscoveredAiConfig && (now - cachedDiscoveredAiAt < AI_DISCOVERY_CACHE_TTL_MS)) {
        return cachedDiscoveredAiConfig;
    }

    if (!settings?.targetUrl || !settings?.authKey) {
        throw new Error('尚未配置 AI 模型参数，且未配置 Blinko 连接');
    }

    const discovered = await fetchAiConfigFromBlinkoServer(settings.targetUrl, settings.authKey);
    cachedDiscoveredAiConfig = discovered;
    cachedDiscoveredAiAt = now;

    // 静默回填到 settings，方便用户在设置页直观看到并避免重复请求
    try {
        const stored = await chrome.storage.sync.get('settings');
        if (stored?.settings && (!stored.settings.modelUrl || !stored.settings.apiKey)) {
            const updated = {
                ...stored.settings,
                modelUrl: stored.settings.modelUrl || discovered.modelUrl,
                apiKey: stored.settings.apiKey || discovered.apiKey,
                modelName: stored.settings.modelName || discovered.modelName
            };
            await chrome.storage.sync.set({ settings: updated });
        }
    } catch (_) {}

    return discovered;
}

// 通用大模型 Chat Completions 调用封装（兼容 OpenCode Zen x-opencode-session 头与超时控制）
async function callChatCompletion(messages, settings = {}, options = {}) {
    const aiConfig = await resolveEffectiveAiConfig(settings);
    const fullUrl = getFullApiUrl(aiConfig.modelUrl, '/chat/completions');

    const headers = {
        'Content-Type': 'application/json',
        'Authorization': normalizeAuthToken(aiConfig.apiKey)
    };

    // OpenCode Zen 网关要求携带 x-opencode-session 头用于路由
    if (fullUrl.toLowerCase().includes('opencode.ai')) {
        headers['x-opencode-session'] = options.sessionId || 'blinko-ext-ai-router';
    }

    const temperature = options.temperature !== undefined
        ? options.temperature
        : (typeof settings?.temperature === 'number' ? settings.temperature : parseFloat(settings?.temperature) || 0.5);

    const payload = {
        model: aiConfig.modelName,
        messages,
        temperature
    };
    if (options.maxTokens) {
        payload.max_tokens = options.maxTokens;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutMs = options.timeoutMs || 45000;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
        const response = await fetch(fullUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            ...(controller ? { signal: controller.signal } : {})
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(`AI API请求失败: ${response.status} ${errorData.error?.message || response.statusText}`);
        }

        const data = await response.json();
        if (!data.choices || !data.choices[0] || !data.choices[0].message) {
            throw new Error('AI API返回格式错误');
        }

        return data.choices[0].message.content.trim();
    } finally {
        if (timer) clearTimeout(timer);
    }
}

// 从模型获取总结
async function getSummaryFromModel(content, pageUrl, settings) {
    try {
        const effectivePromptString = getEffectivePromptContent(pageUrl, settings);
        const prompt = effectivePromptString.replace('{content}', content);
        return await callChatCompletion([{ role: 'user', content: prompt }], settings, {
            timeoutMs: 60000
        });
    } catch (error) {
        console.error('获取总结时出错:', error);
        throw error;
    }
}

// 上传图片文件到Blinko
async function uploadFile(file, settings) {
    try {
        if (!settings.targetUrl || !settings.authKey) {
            throw new Error('请先配置Blinko API URL和认证密钥');
        }

        // 构建上传URL - 文件上传接口使用 /api/file/upload 路径
        const cleanBaseUrl = getCleanDomainUrl(settings.targetUrl);
        const uploadUrl = `${cleanBaseUrl}/api/file/upload`;

        // 创建FormData对象
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch(uploadUrl, {
            method: 'POST',
            headers: {
                'Authorization': normalizeAuthToken(settings.authKey)
            },
            body: formData
        });

        if (!response.ok) {
            throw new Error(`上传图片失败: ${response.status}`);
        }

        const data = await response.json();
        if (data.status !== 200 || !data.filePath) {
            throw new Error('上传图片响应格式错误');
        }

        return {
            name: data.fileName,
            path: data.filePath,
            size: data.size,
            type: data.type
        };
    } catch (error) {
        console.error('上传图片失败:', error);
        throw error;
    }
}

// 发送内容到Blinko
async function sendToBlinko(content, url, title, imageAttachment = null, type = 'summary') {
    try {
        // 获取设置
        const result = await chrome.storage.sync.get('settings');
        const settings = result.settings;
        
        if (!settings || !settings.targetUrl || !settings.authKey) {
            throw new Error('请先配置Blinko API URL和认证密钥');
        }

        // 构建请求URL，确保不重复添加v1
        const normalizedBaseUrl = normalizeBlinkoApiBaseUrl(settings.targetUrl);
        const requestUrl = `${normalizedBaseUrl}/note/upsert`;

        // 根据不同类型添加不同的标签和URL
        let finalContent = content;
        
        // 根据设置和类型决定是否添加URL
        if (url && (
            (type === 'summary' && settings.includeSummaryUrl) ||
            (type === 'extract' && settings.includeSelectionUrl) ||
            (type === 'autoCapture' && settings.includeAutoCaptureUrl !== false) ||
            (type === 'videoCapture' && settings.includeAutoCaptureUrl !== false) ||
            (type === 'image' && settings.includeImageUrl) ||
            // 对于快捷记录，只有在内容中没有链接时才添加
            (type === 'quickNote' && settings.includeQuickNoteUrl && 
             !finalContent.includes(`原文链接：[${title || url}](${url})`))
        )) {
            // 对于图片类型，使用不同的链接格式
            if (type === 'image') {
                finalContent = finalContent || '';  // 确保finalContent不是undefined
                finalContent = `${finalContent}${finalContent ? '\n\n' : ''}> 来源：[${title || url}](${url})`;
            } else {
                finalContent = `${finalContent}\n\n原文链接：[${title || url}](${url})`;
            }
        }

        // 添加标签
        if (type === 'summary' && settings.summaryTag) {
            finalContent = `${finalContent}\n\n${settings.summaryTag}`;
        } else if (type === 'extract' && settings.extractTag) {
            finalContent = `${finalContent}\n\n${settings.extractTag}`;
        } else if (type === 'autoCapture' && settings.autoCaptureTag) {
            finalContent = `${finalContent}\n\n${settings.autoCaptureTag}`;
        } else if (type === 'videoCapture' && (settings.videoCaptureTag || '#视频/自动采集')) {
            finalContent = `${finalContent}\n\n${settings.videoCaptureTag || '#视频/自动采集'}`;
        } else if (type === 'image' && settings.imageTag) {
            finalContent = finalContent ? `${finalContent}\n\n${settings.imageTag}` : settings.imageTag;
        }

        // 构建请求体
        const requestBody = {
            content: finalContent,
            type: 0
        };

        // 处理附件
        if (Array.isArray(imageAttachment)) {
            // 如果是数组，直接使用
            requestBody.attachments = imageAttachment;
        } else if (imageAttachment) {
            // 如果是单个附件，转换为数组
            requestBody.attachments = [imageAttachment];
        }

        // 发送请求
        const response = await fetch(requestUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': normalizeAuthToken(settings.authKey)
            },
            body: JSON.stringify(requestBody)
        });

        const data = await response.json();

        // 检查HTTP状态码
        if (!response.ok) {
            throw new Error(`HTTP错误: ${response.status} ${data.message || response.statusText}`);
        }

        // 如果能解析响应数据，就认为请求成功了
        // Blinko API 在成功时可能不会返回特定的状态字段
        return { success: true, data };
    } catch (error) {
        console.error('发送到Blinko失败:', error);
        return { success: false, error: error.message };
    }
}

export {
    getFullApiUrl,
    fetchAiConfigFromBlinkoServer,
    resolveEffectiveAiConfig,
    callChatCompletion,
    getSummaryFromModel,
    sendToBlinko,
    uploadFile,
    normalizeAuthToken,
    normalizeBlinkoApiBaseUrl,
    getCleanDomainUrl
};
