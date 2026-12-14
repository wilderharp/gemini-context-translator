// content/text-protector.js
// Pure helpers for protecting source code, inline code elements, and backtick spans.
// Works both in browser content scripts (window.__GT_TextProtector) and Node.js (module.exports).

(function (globalScope) {
  'use strict';

  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'PRE',
    'CODE',
    'KBD',
    'SAMP',
    'VAR',
    'TEXTAREA',
    'INPUT',
    'SELECT',
    'OPTION',
    'SVG',
    'MATH',
    'CANVAS',
    'IFRAME',
    'OBJECT',
    'EMBED',
    'TEMPLATE',
    'AUDIO',
    'VIDEO',
    'HEAD',
    'TITLE',
    'META',
    'LINK',
    'BASE',
    'TIME'
  ]);

  const INLINE_PROTECTED_TAGS = new Set(['CODE', 'KBD', 'SAMP', 'VAR']);

  const INLINE_FORMATTING_TAGS = new Set([
    'A',
    'ABBR',
    'B',
    'BDI',
    'BDO',
    'CITE',
    'DATA',
    'DEL',
    'DFN',
    'EM',
    'I',
    'INS',
    'MARK',
    'Q',
    'S',
    'SMALL',
    'SPAN',
    'STRONG',
    'SUB',
    'SUP',
    'U',
    'WBR'
  ]);

  const CODE_CLASS_EXACT = new Set([
    'notranslate',
    'codemirror',
    'cm-editor',
    'cm-content',
    'cm-line',
    'monaco-editor',
    'view-lines',
    'ace_editor',
    'hljs',
    'prism-code',
    'shiki',
    'highlight',
    'code-block',
    'codeblock',
    'blob-code',
    'blob-code-inner',
    'react-code-lines',
    'react-file-line',
    'syntaxhighlighter',
    'prettyprint',
    'enlighter',
    'linenos',
    'line-numbers'
  ]);

  const CODE_CLASS_PREFIXES = ['language-', 'lang-', 'hljs-', 'prism-', 'cm-', 'monaco-'];

  function hasCodeClass(className) {
    if (!className || typeof className !== 'string') return false;
    const classes = className.toLowerCase().trim().split(/\s+/);
    for (const cls of classes) {
      if (!cls) continue;
      if (CODE_CLASS_EXACT.has(cls)) return true;
      for (const prefix of CODE_CLASS_PREFIXES) {
        if (cls.startsWith(prefix)) return true;
      }
    }
    return false;
  }

  function isSkippedElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (SKIP_TAGS.has(tag)) return true;

    if (typeof el.getAttribute === 'function') {
      const translateAttr = el.getAttribute('translate');
      if (translateAttr && translateAttr.toLowerCase() === 'no') return true;

      const editable = el.getAttribute('contenteditable');
      if (editable === '' || (editable && editable.toLowerCase() === 'true')) return true;

      const role = el.getAttribute('role');
      if (role && role.toLowerCase() === 'code') return true;

      if (el.hasAttribute('data-code') || el.hasAttribute('data-gt-ignore')) return true;
    }

    const classStr = typeof el.className === 'string'
      ? el.className
      : (el.getAttribute ? el.getAttribute('class') || '' : '');
    if (hasCodeClass(classStr)) return true;

    return false;
  }

  function isInlineProtectedElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (INLINE_PROTECTED_TAGS.has(tag)) return true;
    if (typeof el.getAttribute === 'function') {
      const translateAttr = el.getAttribute('translate');
      if (translateAttr && translateAttr.toLowerCase() === 'no') return true;
    }
    const classStr = typeof el.className === 'string'
      ? el.className
      : (el.getAttribute ? el.getAttribute('class') || '' : '');
    if (hasCodeClass(classStr)) return true;
    return false;
  }

  /**
   * Replaces backtick-enclosed spans (`ClassName`, ``foo `bar` ``) with immutable tokens ⟦BT_n⟧.
   * Uses a character scanner to avoid regex backtracking and handle multi-backtick spans safely.
   */
  function protectBackticks(text, startIndex) {
    const tokens = [];
    let nextIdx = typeof startIndex === 'number' ? startIndex : 0;
    if (!text || !text.includes('`')) {
      return { text: text || '', tokens, nextIndex: nextIdx };
    }

    let result = '';
    let i = 0;
    const len = text.length;

    while (i < len) {
      // Check for unescaped backtick
      if (text[i] === '`' && (i === 0 || text[i - 1] !== '\\')) {
        // Count opening backticks
        let tickCount = 0;
        while (i + tickCount < len && text[i + tickCount] === '`') {
          tickCount++;
        }

        // Find matching closing run of exact same length
        let searchPos = i + tickCount;
        let closeStart = -1;
        while (searchPos < len) {
          const found = text.indexOf('`', searchPos);
          if (found === -1) break;

          // Count consecutive backticks at `found`
          let run = 0;
          while (found + run < len && text[found + run] === '`') {
            run++;
          }
          if (run === tickCount) {
            closeStart = found;
            break;
          }
          searchPos = found + run;
        }

        if (closeStart !== -1 && closeStart > i + tickCount) {
          const endPos = closeStart + tickCount;
          const original = text.slice(i, endPos);
          // Avoid capturing huge multi-paragraph accidental spans unless fenced
          if (tickCount >= 3 || !original.includes('\n\n')) {
            const token = `⟦BT_${nextIdx}⟧`;
            tokens.push({ token, index: nextIdx, original });
            nextIdx++;
            result += token;
            i = endPos;
            continue;
          }
        }

        // No matching closer: emit backticks literally
        result += text.slice(i, i + tickCount);
        i += tickCount;
      } else {
        result += text[i];
        i++;
      }
    }

    return { text: result, tokens, nextIndex: nextIdx };
  }

  /**
   * Restores ⟦BT_n⟧ tokens back to their exact original backtick strings.
   * Tolerates accidental whitespace injected inside brackets by an LLM.
   */
  function restoreBackticks(text, tokens) {
    if (!text || !Array.isArray(tokens) || tokens.length === 0) return text;
    let out = text;
    for (const item of tokens) {
      const pattern = new RegExp(`⟦\\s*BT_${item.index}\\s*⟧`, 'g');
      out = out.replace(pattern, () => item.original);
    }
    return out;
  }

  /**
   * Heuristic to detect text that is purely code, URLs, numbers, or non-translatable symbols.
   */
  function isLikelyNonTranslatable(text) {
    if (!text || typeof text !== 'string') return true;

    // Strip our own placeholders before judging natural language content
    const stripped = text
      .replace(/⟦(?:BT|NODE)_\d+⟧/g, ' ')
      .replace(/⟦\/?E\d+⟧/g, ' ')
      .trim();

    if (!stripped) return true;

    // Pure numbers, punctuation, symbols, or single characters
    if (!/[\p{L}]/u.test(stripped)) return true;
    if (stripped.length <= 1) return true;

    // Pure URL or email or file path
    if (/^(https?:\/\/|www\.|mailto:|\/[\w./-]+|[A-Za-z]:\\[\w.\\/-]+)$/i.test(stripped)) {
      return true;
    }

    // Pure single code identifier (camelCase, snake_case, kebab-case with symbols, dot.notation)
    if (!/\s/.test(stripped)) {
      if (/[_.\/\\:$@<>()[\]{}=]/.test(stripped)) return true;
      // camelCase or PascalCase identifier like MyComponentName or fetchUserData
      if (/^[a-z]+[A-Z][A-Za-z0-9]*$/.test(stripped)) return true;
      if (/^[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*$/.test(stripped)) return true;
      // ALL_CAPS_CONST
      if (/^[A-Z0-9_]{3,}$/.test(stripped) && stripped.includes('_')) return true;
    }

    // Strong source-code statement patterns
    const codePatterns = [
      /^\s*(?:const|let|var|function|class|interface|type|enum|export|return|async|await)\s+[\w{*]/m,
      /^\s*import\s+(?:[\w*{]|\(\s*['"`])/m,
      /^\s*(?:public|private|protected|static|final)\s+(?:class|void|int|string|boolean|async)/m,
      /^\s*(?:def|elif|from\s+\w+\s+import)\s+/m,
      /^\s*#(?:include|define|ifdef|pragma)\b/m,
      /^\s*<([a-zA-Z][\w:-]*)(?:\s+[^>]*)?>[\s\S]*<\/\1>\s*$/,
      /^\s*<\/?[a-zA-Z][\w:-]*(?:\s+[^>]*)?\/?>\s*$/,
      /^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE)\b[\s\S]*\b(?:FROM|INTO|SET|VALUES)\b/i
    ];
    for (const rx of codePatterns) {
      if (rx.test(stripped)) return true;
    }

    // High code-syntax symbol density (e.g. minified code or inline snippets outside <code>)
    const codeSymbols = (stripped.match(/[{}();=<>[\]|&\\]/g) || []).length;
    if (codeSymbols >= 4 && codeSymbols / stripped.length > 0.14) {
      return true;
    }

    return false;
  }

  const COMMON_ABBREVS = /(?:^|\s)(?:e\.g|i\.e|etc|vs|Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|Fig|No|Vol|approx|min|max|v\d+)\.$/i;

  /**
   * Splits plain text into sentences while preserving exact leading/trailing whitespace
   * so concatenating returned segments equals the original text.
   */
  function splitIntoSentences(text) {
    if (!text || typeof text !== 'string') return [];

    let rawSegments = [];
    if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
      const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
      for (const part of segmenter.segment(text)) {
        rawSegments.push(part.segment);
      }
    } else {
      // Fallback sentence splitter
      rawSegments = text.match(/[^.!?。！？]+(?:[.!?。！？]+["')\]”’]*\s*|\s*$)/g) || [text];
    }

    // Merge segments that were split after common abbreviations
    const merged = [];
    for (const seg of rawSegments) {
      if (merged.length > 0) {
        const prev = merged[merged.length - 1];
        if (COMMON_ABBREVS.test(prev.trimEnd())) {
          merged[merged.length - 1] = prev + seg;
          continue;
        }
      }
      merged.push(seg);
    }

    return merged;
  }

  const api = {
    SKIP_TAGS,
    INLINE_PROTECTED_TAGS,
    INLINE_FORMATTING_TAGS,
    hasCodeClass,
    isSkippedElement,
    isInlineProtectedElement,
    protectBackticks,
    restoreBackticks,
    isLikelyNonTranslatable,
    splitIntoSentences
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    globalScope.__GT_TextProtector = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
