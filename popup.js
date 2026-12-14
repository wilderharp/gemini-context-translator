// popup.js - Extension popup controller

const DEFAULT_MODEL = 'gemini-4-hydrogen';
const DEFAULT_LANG = 'Korean';
const SUPPORTED_MODELS = new Set([
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite'
]);

const els = {
  statusBadge: document.getElementById('statusBadge'),
  translateBtn: document.getElementById('translateBtn'),
  translateBtnLabel: document.getElementById('translateBtnLabel'),
  rollbackBtn: document.getElementById('rollbackBtn'),
  progressSection: document.getElementById('progressSection'),
  progressBar: document.getElementById('progressBar'),
  progressText: document.getElementById('progressText'),
  alertBox: document.getElementById('alertBox'),
  tooltipToggle: document.getElementById('tooltipToggle'),
  settingsDetails: document.getElementById('settingsDetails'),
  keyIndicator: document.getElementById('keyIndicator'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  toggleKeyBtn: document.getElementById('toggleKeyBtn'),
  modelSelect: document.getElementById('modelSelect'),
  langSelect: document.getElementById('langSelect'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  testKeyBtn: document.getElementById('testKeyBtn')
};

let activeTabId = null;

const BADGE_BASE = 'text-[13px] font-medium px-2 py-0.5 rounded-[4px] shrink-0';
const BADGE_VARIANTS = {
  idle: 'bg-[#f4f4f4] text-[#6b6b6b]',
  translating: 'bg-[#1a4be0]/10 text-[#1a4be0]',
  translated: 'bg-[#111111] text-white',
  error: 'bg-[#fef2f2] text-[#b91c1c]'
};

const ALERT_BASE = 'px-3 py-2 rounded-[4px] text-[13px] break-words border';
const ALERT_VARIANTS = {
  error: 'bg-[#fef2f2] border-[#fecaca] text-[#991b1b]',
  success: 'bg-[#f4f4f4] border-[#111111]/15 text-[#111111]'
};

function showAlert(message, type = 'error') {
  if (!message) {
    els.alertBox.className = `${ALERT_BASE} hidden`;
    els.alertBox.textContent = '';
    return;
  }
  els.alertBox.textContent = message;
  els.alertBox.className = `${ALERT_BASE} ${ALERT_VARIANTS[type] || ALERT_VARIANTS.error}`;
}

function updateKeyIndicator(apiKey) {
  if (apiKey && apiKey.trim().length > 0) {
    els.keyIndicator.textContent = '설정됨';
    els.keyIndicator.className = 'text-[13px] font-medium text-[#111111]';
  } else {
    els.keyIndicator.textContent = '미설정';
    els.keyIndicator.className = 'text-[13px] font-medium text-[#6b6b6b]';
  }
}

function renderStatus(statusObj) {
  if (!statusObj) return;

  const {
    status,
    completedChunks = 0,
    totalChunks = 0,
    translatedSegments = 0,
    totalSegments = 0,
    errorMessage = '',
    tooltipEnabled
  } = statusObj;

  if (typeof tooltipEnabled === 'boolean') {
    els.tooltipToggle.checked = tooltipEnabled;
  }

  // Update badge
  if (status === 'translating') {
    els.statusBadge.className = `${BADGE_BASE} ${BADGE_VARIANTS.translating}`;
    els.statusBadge.textContent = '번역 중';
    els.translateBtn.disabled = true;
    els.translateBtnLabel.textContent = '번역 중...';
    els.rollbackBtn.disabled = false;
  } else if (status === 'translated') {
    els.statusBadge.className = `${BADGE_BASE} ${BADGE_VARIANTS.translated}`;
    els.statusBadge.textContent = '번역됨';
    els.translateBtn.disabled = false;
    els.translateBtnLabel.textContent = '다시 번역';
    els.rollbackBtn.disabled = false;
  } else if (status === 'error') {
    els.statusBadge.className = `${BADGE_BASE} ${BADGE_VARIANTS.error}`;
    els.statusBadge.textContent = '오류';
    els.translateBtn.disabled = false;
    els.translateBtnLabel.textContent = '페이지 번역';
    els.rollbackBtn.disabled = true;
  } else {
    els.statusBadge.className = `${BADGE_BASE} ${BADGE_VARIANTS.idle}`;
    els.statusBadge.textContent = '원문';
    els.translateBtn.disabled = false;
    els.translateBtnLabel.textContent = '페이지 번역';
    els.rollbackBtn.disabled = true;
  }

  // Update progress bar
  if (status === 'translating' && totalChunks > 0) {
    const pct = Math.min(100, Math.round((completedChunks / totalChunks) * 100));
    els.progressSection.classList.remove('hidden');
    els.progressBar.style.width = `${pct}%`;
    els.progressText.textContent = `맥락 분석 및 번역 중... (${completedChunks}/${totalChunks} 청크 · ${translatedSegments}/${totalSegments} 문장)`;
  } else if (status === 'translating') {
    els.progressSection.classList.remove('hidden');
    els.progressBar.style.width = '10%';
    els.progressText.textContent = '페이지 맥락과 본문을 분석하고 있습니다...';
  } else if (status === 'translated' && totalSegments > 0) {
    els.progressSection.classList.remove('hidden');
    els.progressBar.style.width = '100%';
    els.progressText.textContent = `번역 완료 (${translatedSegments}개 문장 · 커서를 올리면 원문 확인)`;
  } else {
    els.progressSection.classList.add('hidden');
  }

  if (errorMessage) {
    showAlert(errorMessage, 'error');
  }
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

function isRestrictedUrl(url) {
  if (!url) return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com')
  );
}

async function sendToTabWithInjection(tab, message) {
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('활성 탭을 찾을 수 없습니다.');
  }
  if (isRestrictedUrl(tab.url)) {
    throw new Error('브라우저 내부 페이지(chrome:// 등)에서는 번역을 실행할 수 없습니다.');
  }

  try {
    return await chrome.tabs.sendMessage(tab.id, message);
  } catch (err) {
    // Content script not injected yet (e.g. tab opened before extension install)
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content/text-protector.js', 'content/tooltip.js', 'content/content.js']
    });
    return await chrome.tabs.sendMessage(tab.id, message);
  }
}

async function saveSettings(silent = false) {
  const apiKey = els.apiKeyInput.value.trim();
  const model = els.modelSelect.value || DEFAULT_MODEL;
  const targetLang = els.langSelect.value || DEFAULT_LANG;
  const tooltipEnabled = els.tooltipToggle.checked;

  await chrome.storage.local.set({ apiKey, model, targetLang, tooltipEnabled });
  updateKeyIndicator(apiKey);
  if (!silent) {
    showAlert('설정이 저장되었습니다.', 'success');
    setTimeout(() => showAlert(''), 2000);
  }
  return { apiKey, model, targetLang, tooltipEnabled };
}

async function init() {
  const stored = await chrome.storage.local.get([
    'apiKey',
    'model',
    'targetLang',
    'tooltipEnabled'
  ]);

  if (stored.apiKey) {
    els.apiKeyInput.value = stored.apiKey;
    els.settingsDetails.open = false;
  } else {
    els.settingsDetails.open = true;
  }
  updateKeyIndicator(stored.apiKey);

  const resolvedModel = SUPPORTED_MODELS.has(stored.model) ? stored.model : DEFAULT_MODEL;
  els.modelSelect.value = resolvedModel;
  if (stored.model && stored.model !== resolvedModel) {
    await chrome.storage.local.set({ model: resolvedModel });
  }
  els.langSelect.value = stored.targetLang || DEFAULT_LANG;
  els.tooltipToggle.checked = stored.tooltipEnabled !== false;

  const tab = await getActiveTab();
  if (!tab) return;
  activeTabId = tab.id;

  if (isRestrictedUrl(tab.url)) {
    els.translateBtn.disabled = true;
    showAlert('이 페이지에서는 확장 프로그램을 실행할 수 없습니다.', 'error');
    return;
  }

  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: 'GET_STATUS' });
    if (res?.ok && res.status) {
      renderStatus(res.status);
    }
  } catch (_) {
    // Content script not injected yet; will inject when user clicks Translate
  }
}

// Listen for real-time progress updates from the content script
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type === 'TAB_STATUS_UPDATE' && message.status) {
    if (!activeTabId || sender?.tab?.id === activeTabId) {
      renderStatus(message.status);
    }
  }
});

els.toggleKeyBtn.addEventListener('click', () => {
  const isPassword = els.apiKeyInput.type === 'password';
  els.apiKeyInput.type = isPassword ? 'text' : 'password';
  els.toggleKeyBtn.textContent = isPassword ? '숨김' : '보기';
});

els.saveSettingsBtn.addEventListener('click', async () => {
  await saveSettings(false);
});

els.testKeyBtn.addEventListener('click', async () => {
  const apiKey = els.apiKeyInput.value.trim();
  const model = els.modelSelect.value || DEFAULT_MODEL;
  if (!apiKey) {
    showAlert('테스트할 Gemini API 키를 먼저 입력하세요.', 'error');
    return;
  }
  els.testKeyBtn.disabled = true;
  els.testKeyBtn.textContent = '테스트 중...';
  showAlert('');
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'TEST_API_KEY',
      apiKey,
      model
    });
    if (res?.ok) {
      await saveSettings(true);
      showAlert(`연결 성공! (${model})`, 'success');
    } else {
      showAlert(`연결 실패: ${res?.error || '알 수 없는 오류'}`, 'error');
    }
  } catch (err) {
    showAlert(`연결 테스트 오류: ${err.message}`, 'error');
  } finally {
    els.testKeyBtn.disabled = false;
    els.testKeyBtn.textContent = '연결 테스트';
  }
});

els.translateBtn.addEventListener('click', async () => {
  showAlert('');
  const settings = await saveSettings(true);
  if (!settings.apiKey) {
    els.settingsDetails.open = true;
    els.apiKeyInput.focus();
    showAlert('먼저 Gemini API 키를 입력해 주세요.', 'error');
    return;
  }

  const tab = await getActiveTab();
  if (!tab) return;

  renderStatus({
    status: 'translating',
    completedChunks: 0,
    totalChunks: 0,
    translatedSegments: 0,
    totalSegments: 0,
    tooltipEnabled: settings.tooltipEnabled
  });

  try {
    const res = await sendToTabWithInjection(tab, {
      type: 'START_TRANSLATION',
      options: settings
    });
    if (res && !res.ok && !res.aborted && res.error) {
      showAlert(res.error, 'error');
    }
  } catch (err) {
    renderStatus({ status: 'error', errorMessage: err.message });
  }
});

els.rollbackBtn.addEventListener('click', async () => {
  showAlert('');
  const tab = await getActiveTab();
  if (!tab) return;
  try {
    const res = await sendToTabWithInjection(tab, { type: 'ROLLBACK_TRANSLATION' });
    if (res?.ok && res.status) {
      renderStatus(res.status);
    }
  } catch (err) {
    showAlert(`롤백 오류: ${err.message}`, 'error');
  }
});

els.tooltipToggle.addEventListener('change', async () => {
  const enabled = els.tooltipToggle.checked;
  await chrome.storage.local.set({ tooltipEnabled: enabled });
  const tab = await getActiveTab();
  if (!tab || isRestrictedUrl(tab.url)) return;
  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: 'SET_TOOLTIP_ENABLED',
      enabled
    });
  } catch (_) {
    // Content script not injected yet; preference is stored and applied on next translate
  }
});

init();
