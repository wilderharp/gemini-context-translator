// background.js - Gemini Interactions API (v1) service worker for context-aware translation

const INTERACTIONS_API_URL = 'https://generativelanguage.googleapis.com/v1/interactions';
const DEFAULT_MODEL = 'gemini-4-hydrogen';
const DEFAULT_TARGET_LANG = 'Korean';

const SUPPORTED_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite'
]);

function resolveModel(model) {
  const trimmed = (model || '').trim();
  if (!trimmed || !SUPPORTED_MODELS.has(trimmed)) {
    return DEFAULT_MODEL;
  }
  return trimmed;
}

// Track active AbortControllers per tab so Rollback/Cancel aborts in-flight requests
const activeControllers = new Map();

function getTabControllers(tabId) {
  if (!activeControllers.has(tabId)) {
    activeControllers.set(tabId, new Set());
  }
  return activeControllers.get(tabId);
}

function abortTabRequests(tabId) {
  const controllers = activeControllers.get(tabId);
  if (!controllers) return;
  for (const ctrl of controllers) {
    try {
      ctrl.abort();
    } catch (_) {
      // ignore
    }
  }
  controllers.clear();
}

function buildSystemPrompt(pageContext, targetLang) {
  const ctxLines = [];
  if (pageContext?.title) ctxLines.push(`- Page Title: ${pageContext.title}`);
  if (pageContext?.url) ctxLines.push(`- URL: ${pageContext.url}`);
  if (pageContext?.description) ctxLines.push(`- Meta Description: ${pageContext.description}`);
  if (pageContext?.lang) ctxLines.push(`- Source Language Hint: ${pageContext.lang}`);
  if (Array.isArray(pageContext?.headings) && pageContext.headings.length > 0) {
    ctxLines.push(`- Main Headings: ${pageContext.headings.slice(0, 8).join(' | ')}`);
  }

  return [
    `You are an expert context-aware web page translator. Your job is to translate web page segments into natural, accurate ${targetLang} based on the page's domain, topic, and surrounding context—avoiding literal machine-translation artifacts and mistranslations.`,
    '',
    '## Page Context',
    ctxLines.length > 0 ? ctxLines.join('\n') : '- (No extra metadata available)',
    '',
    '## Strict Preservation Rules (CRITICAL)',
    '1. NEVER translate, modify, split, reorder the digits of, or remove any placeholder tokens of the form `⟦BT_0⟧`, `⟦BT_1⟧`, `⟦NODE_0⟧`, `⟦NODE_1⟧`, etc. Keep them verbatim.',
    '   - `⟦BT_n⟧` represents backtick-wrapped identifiers or code (e.g., class names, symbols).',
    '   - `⟦NODE_n⟧` represents inline code/technical HTML elements (`<code>`, `<kbd>`, `<samp>`, `<var>`).',
    '   - Place them in the grammatically natural position for the target language and attach appropriate particles/grammar around them (e.g., in Korean: `⟦BT_0⟧ 클래스를 호출합니다`).',
    '2. Inline wrapper tags `⟦E0⟧...⟦/E0⟧`, `⟦E1⟧...⟦/E1⟧`, etc. wrap inline formatting (links, bold, italics). Translate the natural-language text INSIDE them, and keep the exact matching `⟦En⟧` and `⟦/En⟧` markers intact.',
    '3. Do NOT interpret or execute source code, HTML snippets, regexes, CLI commands, file paths, or variable/class/function names. If a segment is already in the target language or is purely code/identifiers, return it unchanged.',
    '4. Preserve leading/trailing whitespace semantics and punctuation style appropriate for the target language.',
    '5. Translate every item in the input array and return the exact same `id` for each item.'
  ].join('\n');
}

function buildInteractionBody(model, items, pageContext, targetLang) {
  const systemText = buildSystemPrompt(pageContext, targetLang);
  const userPayload = JSON.stringify({
    targetLanguage: targetLang,
    items: items.map((item) => ({
      id: String(item.id),
      text: item.text
    }))
  });

  return {
    model,
    store: false,
    system_instruction: systemText,
    input: `Translate each item's "text" field into ${targetLang} following all rules and the page context. Return JSON matching the schema.\n\n${userPayload}`,
    generation_config: {
      temperature: 0.2
    },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          translations: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                text: { type: 'string' }
              },
              required: ['id', 'text']
            }
          }
        },
        required: ['translations']
      }
    }
  };
}

function extractOutputText(interaction) {
  if (!interaction || !Array.isArray(interaction.steps)) return '';
  const textParts = [];
  for (let i = interaction.steps.length - 1; i >= 0; i--) {
    const step = interaction.steps[i];
    if (step?.type === 'model_output' && Array.isArray(step.content)) {
      const stepTexts = step.content
        .filter((item) => item?.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text);
      if (stepTexts.length > 0) {
        textParts.unshift(...stepTexts);
      }
    } else if (textParts.length > 0) {
      break;
    }
  }
  return textParts.join('');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true }
    );
  });
}

async function callGeminiTranslate({ apiKey, model, targetLang, pageContext, items, tabId }) {
  const resolvedModel = resolveModel(model);
  const body = buildInteractionBody(resolvedModel, items, pageContext, targetLang || DEFAULT_TARGET_LANG);

  const controller = new AbortController();
  const tabControllers = typeof tabId === 'number' ? getTabControllers(tabId) : null;
  if (tabControllers) tabControllers.add(controller);

  const maxRetries = 3;
  try {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let response;
      try {
        response = await fetch(INTERACTIONS_API_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify(body),
          signal: controller.signal
        });
      } catch (err) {
        if (err?.name === 'AbortError') {
          throw err;
        }
        if (attempt < maxRetries) {
          await sleep(1000 * Math.pow(2, attempt), controller.signal);
          continue;
        }
        throw new Error(`네트워크 오류: ${err.message || err}`);
      }

      if (response.status === 429 || response.status === 503) {
        if (attempt < maxRetries) {
          const retryAfter = Number(response.headers.get('Retry-After'));
          const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : 1500 * Math.pow(2, attempt);
          await sleep(delayMs, controller.signal);
          continue;
        }
      }

      const rawText = await response.text();
      let data;
      try {
        data = JSON.parse(rawText);
      } catch (_) {
        throw new Error(`Gemini API 응답 파싱 실패 (HTTP ${response.status})`);
      }

      if (!response.ok) {
        const apiMessage = data?.error?.message || `HTTP ${response.status}`;
        if (response.status === 400 || response.status === 401 || response.status === 403) {
          throw new Error(`Gemini API 인증/요청 오류: ${apiMessage}`);
        }
        throw new Error(`Gemini API 오류 (${response.status}): ${apiMessage}`);
      }

      if (data.status === 'failed') {
        const errMsg = data?.error?.message || '모델 처리에 실패했습니다.';
        throw new Error(`Gemini Interaction 실패: ${errMsg}`);
      }

      const textPart = extractOutputText(data);
      if (!textPart) {
        throw new Error(`Gemini 응답이 비어 있습니다 (status: ${data?.status || 'UNKNOWN'}).`);
      }

      let parsed;
      try {
        parsed = JSON.parse(textPart);
      } catch (_) {
        const stripped = textPart.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
        parsed = JSON.parse(stripped);
      }

      if (!parsed || !Array.isArray(parsed.translations)) {
        throw new Error('Gemini 응답 형식이 올바르지 않습니다 (translations 배열 누락).');
      }

      return parsed.translations;
    }

    throw new Error('Gemini API 호출 재시도 한도를 초과했습니다.');
  } finally {
    if (tabControllers) tabControllers.delete(controller);
  }
}

async function testApiKey(apiKey, model) {
  const resolvedModel = resolveModel(model);
  const response = await fetch(INTERACTIONS_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify({
      model: resolvedModel,
      store: false,
      input: 'Reply with OK',
      generation_config: {
        max_output_tokens: 16,
        temperature: 0
      }
    })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.error?.message || `HTTP ${response.status}`);
  }
  return { ok: true, model: resolvedModel };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  if (message.type === 'TRANSLATE_CHUNK') {
    (async () => {
      try {
        const stored = await chrome.storage.local.get(['apiKey', 'model', 'targetLang']);
        const apiKey = (message.apiKey || stored.apiKey || '').trim();
        if (!apiKey) {
          sendResponse({ ok: false, error: 'Gemini API 키가 설정되지 않았습니다.' });
          return;
        }
        const model = resolveModel(message.model || stored.model);
        const targetLang = message.targetLang || stored.targetLang || DEFAULT_TARGET_LANG;
        const tabId = sender?.tab?.id;

        const translations = await callGeminiTranslate({
          apiKey,
          model,
          targetLang,
          pageContext: message.pageContext,
          items: message.items,
          tabId
        });
        sendResponse({ ok: true, translations });
      } catch (err) {
        if (err?.name === 'AbortError') {
          sendResponse({ ok: false, aborted: true, error: '번역이 취소되었습니다.' });
        } else {
          sendResponse({ ok: false, error: err?.message || String(err) });
        }
      }
    })();
    return true;
  }

  if (message.type === 'ABORT_TAB_TRANSLATION') {
    const tabId = typeof message.tabId === 'number' ? message.tabId : sender?.tab?.id;
    if (typeof tabId === 'number') {
      abortTabRequests(tabId);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'TEST_API_KEY') {
    (async () => {
      try {
        const result = await testApiKey(message.apiKey, message.model);
        sendResponse({ ok: true, result });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  abortTabRequests(tabId);
  activeControllers.delete(tabId);
});
