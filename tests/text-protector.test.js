'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const TP = require('../content/text-protector.js');

test('protectBackticks & restoreBackticks preserve single backtick class names verbatim', () => {
  const input = 'Instantiate `UserAuthService` and call `validateToken()` before routing.';
  const { text, tokens } = TP.protectBackticks(input);

  assert.equal(tokens.length, 2);
  assert.equal(text, 'Instantiate ⟦BT_0⟧ and call ⟦BT_1⟧ before routing.');
  assert.equal(tokens[0].original, '`UserAuthService`');
  assert.equal(tokens[1].original, '`validateToken()`');

  // Simulate Gemini translating into Korean while keeping placeholders
  const translated = '라우팅 전에 ⟦BT_0⟧를 인스턴스화하고 ⟦BT_1⟧를 호출하세요.';
  const restored = TP.restoreBackticks(translated, tokens);
  assert.equal(restored, '라우팅 전에 `UserAuthService`를 인스턴스화하고 `validateToken()`를 호출하세요.');
});

test('protectBackticks handles multi-backtick spans and tolerates LLM spaces inside tokens', () => {
  const input = 'Wrap inline code with `` `backticks` `` in Markdown.';
  const { text, tokens } = TP.protectBackticks(input);

  assert.equal(tokens.length, 1);
  assert.equal(text, 'Wrap inline code with ⟦BT_0⟧ in Markdown.');
  assert.equal(tokens[0].original, '`` `backticks` ``');

  const restored = TP.restoreBackticks('마크다운에서 인라인 코드는 ⟦ BT_0 ⟧로 감쌉니다.', tokens);
  assert.equal(restored, '마크다운에서 인라인 코드는 `` `backticks` ``로 감쌉니다.');
});

test('protectBackticks leaves unclosed backtick untouched', () => {
  const input = 'This has one stray ` backtick.';
  const { text, tokens } = TP.protectBackticks(input);

  assert.equal(tokens.length, 0);
  assert.equal(text, input);
});

test('isSkippedElement skips code blocks, syntax highlighters, editors, and notranslate elements', () => {
  const makeEl = (tagName, className = '', attrs = {}) => ({
    nodeType: 1,
    tagName,
    className,
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    hasAttribute: (name) => name in attrs
  });

  assert.equal(TP.isSkippedElement(makeEl('PRE')), true);
  assert.equal(TP.isSkippedElement(makeEl('CODE')), true);
  assert.equal(TP.isSkippedElement(makeEl('SCRIPT')), true);
  assert.equal(TP.isSkippedElement(makeEl('DIV', 'language-typescript')), true);
  assert.equal(TP.isSkippedElement(makeEl('DIV', 'hljs javascript')), true);
  assert.equal(TP.isSkippedElement(makeEl('DIV', 'monaco-editor')), true);
  assert.equal(TP.isSkippedElement(makeEl('DIV', 'CodeMirror')), true);
  assert.equal(TP.isSkippedElement(makeEl('SPAN', 'notranslate')), true);
  assert.equal(TP.isSkippedElement(makeEl('P', '', { translate: 'no' })), true);
  assert.equal(TP.isSkippedElement(makeEl('DIV', '', { contenteditable: 'true' })), true);

  // Normal elements should NOT be skipped
  assert.equal(TP.isSkippedElement(makeEl('P', 'article-body')), false);
  assert.equal(TP.isSkippedElement(makeEl('DIV', 'post-content')), false);
});

test('isLikelyNonTranslatable filters raw source code and identifiers but allows natural prose', () => {
  assert.equal(TP.isLikelyNonTranslatable('const app = createApp(Root);'), true);
  assert.equal(TP.isLikelyNonTranslatable('import { useState } from "react";'), true);
  assert.equal(TP.isLikelyNonTranslatable('<div>Hello</div>'), true);
  assert.equal(TP.isLikelyNonTranslatable('MyCustomClassName'), true);
  assert.equal(TP.isLikelyNonTranslatable('https://example.com/docs/api'), true);
  assert.equal(TP.isLikelyNonTranslatable('12345'), true);

  // Real sentences with protected backticks MUST be translatable
  const protectedSentence = TP.protectBackticks('Use `MyCustomClassName` to configure the client.').text;
  assert.equal(TP.isLikelyNonTranslatable(protectedSentence), false);
});

test('splitIntoSentences splits paragraphs cleanly and preserves abbreviations and whitespace', () => {
  const input = 'React uses a virtual DOM. For example, e.g. components update fast. It is declarative!';
  const sentences = TP.splitIntoSentences(input);

  assert.equal(sentences.join(''), input);
  assert.equal(sentences.length, 3);
  assert.equal(sentences[0].trim(), 'React uses a virtual DOM.');
  assert.equal(sentences[1].trim(), 'For example, e.g. components update fast.');
  assert.equal(sentences[2].trim(), 'It is declarative!');
});
