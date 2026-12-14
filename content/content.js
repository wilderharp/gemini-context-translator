// content/content.js
// Context-aware DOM extractor, progressive Gemini translator, tooltip binder, and lossless rollback.

(function () {
  'use strict';

  if (window.__GT_ContentInitialized) return;
  window.__GT_ContentInitialized = true;

  const TP = window.__GT_TextProtector;
  const Tooltip = window.__GT_Tooltip;

  const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'CAPTION', 'DD', 'DETAILS',
    'DIALOG', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER',
    'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR',
    'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'SUMMARY', 'TABLE',
    'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL'
  ]);

  const state = {
    status: 'idle', // 'idle' | 'translating' | 'translated' | 'error'
    completedChunks: 0,
    totalChunks: 0,
    translatedSegments: 0,
    totalSegments: 0,
    errorMessage: '',
    tooltipEnabled: true,
    runId: 0
  };

  // Stack of rollback records to restore the DOM 100% identically
  // Each record: { type: 'block' | 'textNode', ... }
  let rollbackRecords = [];

  function notifyStatus() {
    try {
      chrome.runtime.sendMessage({
        type: 'TAB_STATUS_UPDATE',
        status: getPublicStatus()
      }).catch(() => {});
    } catch (_) {
      // Popup may not be open; ignore
    }
  }

  function getPublicStatus() {
    return {
      status: state.status,
      completedChunks: state.completedChunks,
      totalChunks: state.totalChunks,
      translatedSegments: state.translatedSegments,
      totalSegments: state.totalSegments,
      errorMessage: state.errorMessage,
      tooltipEnabled: state.tooltipEnabled
    };
  }

  function isElementVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hidden) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    const style = window.getComputedStyle(el);
    if (!style) return true;
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    return true;
  }

  function extractPageContext() {
    const descMeta =
      document.querySelector('meta[name="description"]') ||
      document.querySelector('meta[property="og:description"]');
    const headings = [];
    const headingEls = document.querySelectorAll('h1, h2');
    for (const h of headingEls) {
      if (headings.length >= 8) break;
      if (!isElementVisible(h) || TP.isSkippedElement(h)) continue;
      const t = (h.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length >= 2) {
        headings.push(t.slice(0, 120));
      }
    }

    return {
      title: (document.title || '').trim().slice(0, 200),
      url: `${location.origin}${location.pathname}`.slice(0, 240),
      description: descMeta ? (descMeta.getAttribute('content') || '').trim().slice(0, 300) : '',
      lang: (document.documentElement.lang || '').trim(),
      headings
    };
  }

  function hasBlockDescendant(el) {
    for (const child of el.children) {
      const tag = child.tagName.toUpperCase();
      if (BLOCK_TAGS.has(tag)) return true;
      if (hasBlockDescendant(child)) return true;
    }
    return false;
  }

  function hasNonInlineComplexChild(el) {
    for (const child of el.children) {
      const tag = child.tagName.toUpperCase();
      if (tag === 'BR') continue;
      if (TP.isInlineProtectedElement(child)) continue;
      if (TP.isSkippedElement(child)) return true;
      if (!TP.INLINE_FORMATTING_TAGS.has(tag)) return true;
      if (hasNonInlineComplexChild(child)) return true;
    }
    return false;
  }

  /**
   * Serializes a rich inline block's children into a single prompt string with:
   * - ⟦BT_n⟧ for backtick spans
   * - ⟦NODE_n⟧ for protected inline elements (<code>, <kbd>, <br>, complex nodes)
   * - ⟦En⟧...⟦/En⟧ for translatable inline formatting elements (<a>, <strong>, <em>, etc.)
   */
  function serializeRichBlock(el) {
    const backtickTokens = [];
    const atomicNodes = []; // index -> Node
    const inlineWrappers = []; // index -> { el, originalChildren }
    let btIdx = 0;

    function walk(parent) {
      let out = '';
      for (const child of parent.childNodes) {
        if (child.nodeType === 3) {
          const protectedRes = TP.protectBackticks(child.nodeValue || '', btIdx);
          btIdx = protectedRes.nextIndex;
          for (const tok of protectedRes.tokens) {
            backtickTokens.push(tok);
          }
          out += protectedRes.text;
        } else if (child.nodeType === 1) {
          const tag = child.tagName.toUpperCase();
          if (
            tag === 'BR' ||
            TP.isInlineProtectedElement(child) ||
            TP.isSkippedElement(child) ||
            !TP.INLINE_FORMATTING_TAGS.has(tag) ||
            hasNonInlineComplexChild(child)
          ) {
            const nodeIdx = atomicNodes.length;
            atomicNodes.push(child);
            out += `⟦NODE_${nodeIdx}⟧`;
          } else {
            const wrapIdx = inlineWrappers.length;
            inlineWrappers.push({
              el: child,
              originalChildren: Array.from(child.childNodes)
            });
            const inner = walk(child);
            out += `⟦E${wrapIdx}⟧${inner}⟦/E${wrapIdx}⟧`;
          }
        }
      }
      return out;
    }

    const promptText = walk(el);
    return { promptText, backtickTokens, atomicNodes, inlineWrappers };
  }

  /**
   * Parses translated text containing ⟦NODE_n⟧ and ⟦En⟧...⟦/En⟧ tokens back into DOM nodes
   * using ONLY createTextNode (never innerHTML) so source code is never interpreted as HTML.
   */
  function buildTranslatedRichFragment(translatedText, backtickTokens, atomicNodes, inlineWrappers) {
    const restored = TP.restoreBackticks(translatedText, backtickTokens);

    // Tokenize ⟦NODE_n⟧, ⟦En⟧, ⟦/En⟧
    const tokenRegex = /⟦\s*(?:(NODE)_(\d+)|(\/)?E(\d+))\s*⟧/g;
    const rootFrag = document.createDocumentFragment();
    const stack = [{ container: rootFrag, wrapIdx: -1 }];
    const usedAtomic = new Set();
    const usedWrappers = new Set();

    // Clear wrapper children before repopulating (originals are already saved in rollbackRecords)
    for (const w of inlineWrappers) {
      w.el.textContent = '';
    }

    let lastIndex = 0;
    let match;
    while ((match = tokenRegex.exec(restored)) !== null) {
      if (match.index > lastIndex) {
        const textChunk = restored.slice(lastIndex, match.index);
        stack[stack.length - 1].container.appendChild(document.createTextNode(textChunk));
      }

      if (match[1] === 'NODE') {
        const idx = Number(match[2]);
        if (idx >= 0 && idx < atomicNodes.length && !usedAtomic.has(idx)) {
          usedAtomic.add(idx);
          stack[stack.length - 1].container.appendChild(atomicNodes[idx]);
        }
      } else if (match[3] === '/') {
        const idx = Number(match[4]);
        // Pop back to matching wrapper if open
        for (let s = stack.length - 1; s >= 1; s--) {
          if (stack[s].wrapIdx === idx) {
            stack.length = s;
            break;
          }
        }
      } else {
        const idx = Number(match[4]);
        if (idx >= 0 && idx < inlineWrappers.length && !usedWrappers.has(idx)) {
          usedWrappers.add(idx);
          const wrapperEl = inlineWrappers[idx].el;
          stack[stack.length - 1].container.appendChild(wrapperEl);
          stack.push({ container: wrapperEl, wrapIdx: idx });
        }
      }

      lastIndex = tokenRegex.lastIndex;
    }

    if (lastIndex < restored.length) {
      const tail = restored.slice(lastIndex);
      stack[stack.length - 1].container.appendChild(document.createTextNode(tail));
    }

    // Safety net: if the LLM dropped any atomic <code>/<br> node, keep it rather than losing code
    if (usedAtomic.size < atomicNodes.length) {
      return null; // Signal caller to fall back cleanly without breaking code nodes
    }

    return rootFrag;
  }

  /**
   * Collects all translatable units from document.body.
   * Returns an array of unit descriptors and flat prompt items for Gemini.
   */
  function collectTranslationUnits() {
    const units = [];
    const items = [];
    let itemIdCounter = 0;

    function addPlainTextUnit(el, isStandaloneTextNode, textNode) {
      const rawText = isStandaloneTextNode ? textNode.nodeValue : el.textContent;
      if (!rawText || TP.isLikelyNonTranslatable(rawText)) return;

      const protectedRes = TP.protectBackticks(rawText, 0);
      if (TP.isLikelyNonTranslatable(protectedRes.text)) return;

      const sentences = TP.splitIntoSentences(protectedRes.text);
      const sentenceEntries = [];

      for (const seg of sentences) {
        const leadMatch = seg.match(/^(\s*)/);
        const trailMatch = seg.match(/(\s*)$/);
        const leading = leadMatch ? leadMatch[1] : '';
        const trailing = trailMatch ? trailMatch[1] : '';
        const core = seg.slice(leading.length, seg.length - trailing.length);

        const origSeg = TP.restoreBackticks(core, protectedRes.tokens);
        if (!core || TP.isLikelyNonTranslatable(core)) {
          sentenceEntries.push({
            translatable: false,
            raw: TP.restoreBackticks(seg, protectedRes.tokens)
          });
        } else {
          const id = String(itemIdCounter++);
          items.push({ id, text: core });
          sentenceEntries.push({
            translatable: true,
            id,
            leading,
            trailing,
            origCore: origSeg,
            protectedCore: core
          });
        }
      }

      if (!sentenceEntries.some((s) => s.translatable)) return;

      units.push({
        kind: isStandaloneTextNode ? 'textNode' : 'plainBlock',
        el: isStandaloneTextNode ? textNode.parentNode : el,
        textNode: isStandaloneTextNode ? textNode : null,
        originalText: rawText,
        backtickTokens: protectedRes.tokens,
        sentences: sentenceEntries
      });
    }

    function addRichBlockUnit(el) {
      const origPlainText = (el.textContent || '').trim();
      if (!origPlainText || TP.isLikelyNonTranslatable(origPlainText)) return;

      const serialized = serializeRichBlock(el);
      if (TP.isLikelyNonTranslatable(serialized.promptText)) return;

      const id = String(itemIdCounter++);
      items.push({ id, text: serialized.promptText });

      units.push({
        kind: 'richBlock',
        el,
        id,
        originalPlainText: origPlainText,
        backtickTokens: serialized.backtickTokens,
        atomicNodes: serialized.atomicNodes,
        inlineWrappers: serialized.inlineWrappers
      });
    }

    function walkElement(el) {
      if (!el || el.nodeType !== 1) return;
      if (TP.isSkippedElement(el)) return;
      if (el.getAttribute('data-gt-translated') === 'true') return;
      if (!isElementVisible(el)) return;

      const tag = el.tagName.toUpperCase();
      const isBlock = BLOCK_TAGS.has(tag) || tag === 'BUTTON' || tag === 'LABEL' || tag === 'A';

      if (isBlock && !hasBlockDescendant(el)) {
        // Check if this leaf block has only text nodes
        const hasElementChildren = el.children.length > 0;
        if (!hasElementChildren) {
          addPlainTextUnit(el, false, null);
          return;
        }
        // Check if all children are inline-friendly (no nested skipped blocks)
        if (!hasNonInlineComplexChild(el)) {
          addRichBlockUnit(el);
          return;
        }
      }

      // Otherwise recurse into children; handle any direct non-empty text nodes too
      const children = Array.from(el.childNodes);
      for (const child of children) {
        if (child.nodeType === 1) {
          walkElement(child);
        } else if (child.nodeType === 3) {
          if (child.nodeValue && child.nodeValue.trim().length > 0) {
            addPlainTextUnit(el, true, child);
          }
        }
      }
    }

    if (document.body) {
      walkElement(document.body);
    }

    return { units, items };
  }

  /**
   * Groups items into API-friendly chunks preserving document order.
   */
  function buildChunks(items, maxItems = 18, maxChars = 2600) {
    const chunks = [];
    let current = [];
    let currentChars = 0;

    for (const item of items) {
      const len = item.text.length;
      if (current.length > 0 && (current.length >= maxItems || currentChars + len > maxChars)) {
        chunks.push(current);
        current = [];
        currentChars = 0;
      }
      current.push(item);
      currentChars += len;
    }

    if (current.length > 0) {
      chunks.push(current);
    }
    return chunks;
  }

  /**
   * Applies translated text for a unit if all its item IDs are available in translationMap.
   */
  function applyUnitTranslation(unit, translationMap) {
    if (unit.applied) return false;

    if (unit.kind === 'plainBlock' || unit.kind === 'textNode') {
      // Ensure every translatable sentence in this unit has arrived
      for (const seg of unit.sentences) {
        if (seg.translatable && !translationMap.has(seg.id)) {
          return false;
        }
      }

      const frag = document.createDocumentFragment();
      const createdSpans = [];

      for (const seg of unit.sentences) {
        if (!seg.translatable) {
          frag.appendChild(document.createTextNode(seg.raw));
          continue;
        }
        const rawTranslated = translationMap.get(seg.id);
        const restoredText = TP.restoreBackticks(rawTranslated, unit.backtickTokens);

        if (seg.leading) {
          frag.appendChild(document.createTextNode(seg.leading));
        }

        const span = document.createElement('span');
        span.className = 'gt-translated-seg';
        span.setAttribute('data-gt-translated', 'true');
        span.setAttribute('data-gt-orig', seg.origCore);
        span.textContent = restoredText;
        frag.appendChild(span);
        createdSpans.push(span);

        if (seg.trailing) {
          frag.appendChild(document.createTextNode(seg.trailing));
        }
      }

      if (unit.kind === 'plainBlock') {
        const originalChildren = Array.from(unit.el.childNodes);
        rollbackRecords.push({
          type: 'plainBlock',
          el: unit.el,
          originalChildren
        });
        unit.el.replaceChildren(frag);
      } else {
        // Standalone textNode inside a mixed container
        if (!unit.textNode.parentNode) return false;
        const parent = unit.textNode.parentNode;
        const wrapper = document.createElement('span');
        wrapper.className = 'gt-textnode-wrap';
        wrapper.appendChild(frag);
        rollbackRecords.push({
          type: 'textNode',
          parent,
          wrapper,
          originalTextNode: unit.textNode
        });
        parent.replaceChild(wrapper, unit.textNode);
      }

      unit.applied = true;
      return true;
    }

    if (unit.kind === 'richBlock') {
      if (!translationMap.has(unit.id)) return false;

      const rawTranslated = translationMap.get(unit.id);
      const originalBlockChildren = Array.from(unit.el.childNodes);
      const wrapperSnapshots = unit.inlineWrappers.map((w) => ({
        el: w.el,
        originalChildren: w.originalChildren.slice()
      }));

      const frag = buildTranslatedRichFragment(
        rawTranslated,
        unit.backtickTokens,
        unit.atomicNodes,
        unit.inlineWrappers
      );

      if (!frag) {
        // Restore wrappers if fallback triggered so DOM stays untouched
        for (const snap of wrapperSnapshots) {
          snap.el.replaceChildren(...snap.originalChildren);
        }
        unit.applied = true;
        return false;
      }

      rollbackRecords.push({
        type: 'richBlock',
        el: unit.el,
        originalBlockChildren,
        wrapperSnapshots
      });

      unit.el.replaceChildren(frag);
      unit.el.setAttribute('data-gt-translated', 'true');
      unit.el.setAttribute('data-gt-orig', unit.originalPlainText);
      unit.applied = true;
      return true;
    }

    return false;
  }

  function rollbackTranslation() {
    state.runId++;

    // Tell background service worker to abort any in-flight Gemini requests for this tab
    try {
      chrome.runtime.sendMessage({ type: 'ABORT_TAB_TRANSLATION' }).catch(() => {});
    } catch (_) {
      // ignore
    }

    Tooltip.hide();

    // Restore DOM in reverse order
    for (let i = rollbackRecords.length - 1; i >= 0; i--) {
      const rec = rollbackRecords[i];
      try {
        if (rec.type === 'plainBlock') {
          if (rec.el && rec.el.isConnected) {
            rec.el.replaceChildren(...rec.originalChildren);
          }
        } else if (rec.type === 'textNode') {
          if (rec.wrapper && rec.wrapper.parentNode) {
            rec.wrapper.parentNode.replaceChild(rec.originalTextNode, rec.wrapper);
          }
        } else if (rec.type === 'richBlock') {
          if (rec.el && rec.el.isConnected) {
            // First restore inner inline wrappers
            for (const snap of rec.wrapperSnapshots) {
              snap.el.replaceChildren(...snap.originalChildren);
            }
            rec.el.replaceChildren(...rec.originalBlockChildren);
            rec.el.removeAttribute('data-gt-translated');
            rec.el.removeAttribute('data-gt-orig');
            rec.el.classList.remove('gt-hover-active');
          }
        }
      } catch (_) {
        // Ignore nodes removed by host SPA
      }
    }

    rollbackRecords = [];
    Tooltip.destroy();

    state.status = 'idle';
    state.completedChunks = 0;
    state.totalChunks = 0;
    state.translatedSegments = 0;
    state.totalSegments = 0;
    state.errorMessage = '';
    notifyStatus();
  }

  async function startTranslation(options = {}) {
    // If already translated, rollback first so we always translate cleanly from originals
    if (rollbackRecords.length > 0 || state.status === 'translating') {
      rollbackTranslation();
    }

    const currentRunId = ++state.runId;
    state.status = 'translating';
    state.errorMessage = '';
    state.completedChunks = 0;
    state.translatedSegments = 0;

    if (typeof options.tooltipEnabled === 'boolean') {
      state.tooltipEnabled = options.tooltipEnabled;
    }

    Tooltip.attach();
    Tooltip.setEnabled(state.tooltipEnabled);

    const pageContext = extractPageContext();
    const { units, items } = collectTranslationUnits();

    if (items.length === 0) {
      state.status = 'idle';
      state.errorMessage = '번역할 본문 텍스트를 찾지 못했습니다.';
      notifyStatus();
      return { ok: false, error: state.errorMessage };
    }

    const chunks = buildChunks(items);
    state.totalChunks = chunks.length;
    state.totalSegments = items.length;
    notifyStatus();

    const translationMap = new Map();
    const CONCURRENCY = 2;
    let nextChunkIdx = 0;
    let fatalError = null;

    async function worker() {
      while (nextChunkIdx < chunks.length) {
        if (state.runId !== currentRunId || fatalError) return;
        const chunkIdx = nextChunkIdx++;
        const chunkItems = chunks[chunkIdx];

        const response = await new Promise((resolve) => {
          chrome.runtime.sendMessage(
            {
              type: 'TRANSLATE_CHUNK',
              pageContext,
              items: chunkItems,
              apiKey: options.apiKey,
              model: options.model,
              targetLang: options.targetLang
            },
            (res) => {
              if (chrome.runtime.lastError) {
                resolve({ ok: false, error: chrome.runtime.lastError.message });
              } else {
                resolve(res || { ok: false, error: '백그라운드 응답이 없습니다.' });
              }
            }
          );
        });

        if (state.runId !== currentRunId) return;

        if (!response.ok) {
          if (response.aborted) return;
          fatalError = response.error || '번역 중 오류가 발생했습니다.';
          return;
        }

        for (const tr of response.translations) {
          if (tr && tr.id !== undefined && typeof tr.text === 'string') {
            translationMap.set(String(tr.id), tr.text);
          }
        }

        // Apply any units whose items are now all ready
        for (const unit of units) {
          if (!unit.applied) {
            applyUnitTranslation(unit, translationMap);
          }
        }

        state.completedChunks++;
        state.translatedSegments = translationMap.size;
        notifyStatus();
      }
    }

    const workers = [];
    for (let w = 0; w < Math.min(CONCURRENCY, chunks.length); w++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    if (state.runId !== currentRunId) {
      return { ok: false, aborted: true };
    }

    if (fatalError) {
      state.status = rollbackRecords.length > 0 ? 'translated' : 'error';
      state.errorMessage = fatalError;
      notifyStatus();
      return { ok: false, error: fatalError };
    }

    state.status = 'translated';
    state.errorMessage = '';
    notifyStatus();
    return { ok: true, translatedSegments: state.translatedSegments };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'GET_STATUS') {
      sendResponse({ ok: true, status: getPublicStatus() });
      return false;
    }

    if (message.type === 'START_TRANSLATION') {
      startTranslation(message.options || {}).then((res) => sendResponse(res));
      return true;
    }

    if (message.type === 'ROLLBACK_TRANSLATION') {
      rollbackTranslation();
      sendResponse({ ok: true, status: getPublicStatus() });
      return false;
    }

    if (message.type === 'SET_TOOLTIP_ENABLED') {
      state.tooltipEnabled = Boolean(message.enabled);
      Tooltip.setEnabled(state.tooltipEnabled);
      sendResponse({ ok: true, status: getPublicStatus() });
      return false;
    }

    return false;
  });
})();
