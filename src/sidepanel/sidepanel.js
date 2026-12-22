/**
 * ChartPilot AI — 繁體中文側邊欄主應用控制器
 */

import {
  PROVIDER_PRESETS,
  getApiConfig,
  saveApiConfig,
  getActiveEndpoint,
  isEndpointConfigured,
  getTheme,
  setTheme,
  getPreferences,
  savePreferences,
  TEMPLATE_CATEGORIES,
  PINE_TEMPLATE_CATEGORIES,
  getTemplates,
  saveTemplates,
  restoreDefaultTemplates,
  getSessions,
  upsertSession,
  deleteSession,
  clearAllSessions,
  getLocalDrawingsForSymbol,
  saveLocalDrawingsForSymbol,
} from '../lib/storage.js';
import { resolveApiEndpointUrl, testEndpointConnection } from '../lib/llm.js';
import { runAgentTurn } from '../lib/agent.js';
import { buildTranscriptToPinePrompt } from '../lib/prompts.js';
import { renderMarkdown, escapeHtml } from '../lib/markdown.js';

// ── 訊息操作列圖示（S3 存成範本 / C1 複製 / R1 重新生成）──────
const ICON_MSG_SAVE = `<svg viewBox="0 0 24 24" fill="none" width="14" height="14" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M14 2v6h6M12 11v6M9 14h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
const ICON_MSG_COPY = `<svg viewBox="0 0 24 24" fill="none" width="14" height="14" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
const ICON_MSG_REGEN = `<svg viewBox="0 0 24 24" fill="none" width="14" height="14" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M21 3v5h-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_MSG_CHECK = `<svg viewBox="0 0 24 24" fill="none" width="14" height="14" aria-hidden="true"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// ── 應用全域狀態 ─────────────────────────────────────────────
let apiConfig = null;
let draftApiConfig = null;
let draftPersonal = null;
let obDraft = null;
let activeSettingsTab = 'api';
let prefs = {
  confirmDestructive: true,
  autoVerifyPine: true,
  defaultMode: 'copilot',
  chatFontSize: 13,
  uiFontSize: 12,
  accentColor: '#2962ff',
  onboardingDone: false,
  minimalMode: false,
  userName: '',
  userAvatar: { type: 'initial', value: '', color: '#2962ff' },
};
let activeMode = 'copilot';
let sessionId = createId();
let sessionLastSymbol = '';
let uiMessages = []; // [{ id, role: 'user'|'ai', text, image?, pasted?, streaming?, phase?, thinking?, tools?, showDetails?, elapsedMs?, failed? }]
let llmHistory = []; // 傳給 LLM 的標準對話歷史
let isGenerating = false;
let activeAbortController = null;

let chartState = { connected: false, symbol: '', interval: '', charts: [], activeIndex: 0 };
let attachedImage = null;
let attachedText = null;
let transcriptMode = false;
let editingTemplateId = null;
let draggingTemplateId = null;
let activeTemplateCategory = 'pinned';
let templateSearchQuery = '';
let historySearchQuery = '';
let historySymbolFilter = 'all';
let currentWindowId = null;

// 語音辨識狀態
let speechRec = null;
let isListening = false;

function createId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function formatDuration(ms) {
  const sec = (ms / 1000).toFixed(1);
  return ms < 60000 ? `${sec} 秒` : `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`;
}

// ── DOM 元素參照 ─────────────────────────────────────────────
const el = {
  apiPillBtn: document.getElementById('cp-api-pill-btn'),
  apiPillText: document.getElementById('cp-api-pill-text'),
  profileBtn: document.getElementById('cp-profile-btn'),
  headerAvatar: document.getElementById('cp-header-avatar'),
  minimalToggleBtn: document.getElementById('cp-minimal-toggle-btn'),
  themeToggleBtn: document.getElementById('cp-theme-toggle-btn'),
  iconSun: document.getElementById('cp-icon-sun'),
  iconMoon: document.getElementById('cp-icon-moon'),
  openSettingsBtn: document.getElementById('cp-open-settings-btn'),
  historyBtn: document.getElementById('cp-history-btn'),
  newChatBtn: document.getElementById('cp-new-chat-btn'),

  tabCopilot: document.getElementById('cp-tab-copilot'),
  tabPine: document.getElementById('cp-tab-pine'),

  mainScroll: document.getElementById('cp-main-scroll'),
  welcome: document.getElementById('cp-welcome'),
  setupCallout: document.getElementById('cp-setup-callout'),
  calloutOpenApi: document.getElementById('cp-callout-open-api'),
  messages: document.getElementById('cp-messages'),

  confirmCard: document.getElementById('cp-confirm-card'),
  confirmTitle: document.getElementById('cp-confirm-title'),
  confirmParams: document.getElementById('cp-confirm-params'),
  confirmCancel: document.getElementById('cp-confirm-cancel'),
  confirmApprove: document.getElementById('cp-confirm-approve'),

  chartbar: document.getElementById('cp-chartbar'),
  chartStatusWrap: document.getElementById('cp-chart-status-wrap'),
  chartDot: document.getElementById('cp-chart-dot'),
  chartPickerBtn: document.getElementById('cp-chart-picker-btn'),
  chartLabel: document.getElementById('cp-chart-label'),
  chartCaret: document.getElementById('cp-chart-caret'),
  reconnectBtn: document.getElementById('cp-reconnect-btn'),
  chartMenu: document.getElementById('cp-chart-menu'),
  captureBtn: document.getElementById('cp-capture-btn'),
  transcriptBtn: document.getElementById('cp-transcript-btn'),

  // AI 繪圖工具列
  drawbar: document.getElementById('cp-drawbar'),
  saveTvBtn: document.getElementById('cp-save-tv-btn'),
  saveLocalBtn: document.getElementById('cp-save-local-btn'),
  loadLocalBtn: document.getElementById('cp-load-local-btn'),
  loadLocalText: document.getElementById('cp-load-local-text'),
  clearAiBtn: document.getElementById('cp-clear-ai-btn'),
  drawToast: document.getElementById('cp-draw-toast'),

  transcriptBanner: document.getElementById('cp-transcript-banner'),
  transcriptExit: document.getElementById('cp-transcript-exit'),
  attachmentBar: document.getElementById('cp-attachment-bar'),
  composerAlert: document.getElementById('cp-composer-alert'),
  fileInput: document.getElementById('cp-file-input'),
  attachBtn: document.getElementById('cp-attach-btn'),
  voiceBtn: document.getElementById('cp-voice-btn'),
  promptInput: document.getElementById('cp-prompt-input'),
  sendBtn: document.getElementById('cp-send-btn'),
  sendIcon: document.getElementById('cp-send-icon'),
  stopIcon: document.getElementById('cp-stop-icon'),

  // 設定彈窗（API 連線 ＋ 外觀與個人設定）
  settingsModal: document.getElementById('cp-settings-modal'),
  settingsCloseBtn: document.getElementById('cp-settings-close-btn'),
  settingsTabs: document.getElementById('cp-settings-tabs'),
  stabApi: document.getElementById('cp-stab-api'),
  stabPersonal: document.getElementById('cp-stab-personal'),
  settingsPaneApi: document.getElementById('cp-settings-pane-api'),
  settingsPanePersonal: document.getElementById('cp-settings-pane-personal'),
  providerTabs: document.getElementById('cp-provider-tabs'),
  providerHint: document.getElementById('cp-provider-hint'),
  protocolSelect: document.getElementById('cp-protocol-select'),
  baseUrlInput: document.getElementById('cp-base-url-input'),
  resetUrlBtn: document.getElementById('cp-reset-url-btn'),
  resolvedUrl: document.getElementById('cp-resolved-url'),
  apiKeyInput: document.getElementById('cp-api-key-input'),
  toggleKeyVis: document.getElementById('cp-toggle-key-vis'),
  modelInput: document.getElementById('cp-model-input'),
  modelChips: document.getElementById('cp-model-chips'),
  testResult: document.getElementById('cp-test-result'),
  prefConfirm: document.getElementById('cp-pref-confirm'),
  prefVerifyPine: document.getElementById('cp-pref-verify-pine'),
  tempSlider: document.getElementById('cp-temp-slider'),
  tempVal: document.getElementById('cp-temp-val'),
  chatFontPresets: document.getElementById('cp-chat-font-presets'),
  chatFontSlider: document.getElementById('cp-chat-font-slider'),
  chatFontVal: document.getElementById('cp-chat-font-val'),
  uiFontPresets: document.getElementById('cp-ui-font-presets'),
  uiFontSlider: document.getElementById('cp-ui-font-slider'),
  uiFontVal: document.getElementById('cp-ui-font-val'),
  accentColors: document.getElementById('cp-accent-colors'),
  accentCustom: document.getElementById('cp-accent-custom'),
  accentHexLabel: document.getElementById('cp-accent-hex-label'),
  accentResetBtn: document.getElementById('cp-accent-reset-btn'),
  replayOnboardingBtn: document.getElementById('cp-replay-onboarding-btn'),
  userNameInput: document.getElementById('cp-user-name-input'),
  avatarPreview: document.getElementById('cp-avatar-preview'),
  avatarPreviewName: document.getElementById('cp-avatar-preview-name'),
  avatarFileInput: document.getElementById('cp-avatar-file-input'),
  avatarUploadBtn: document.getElementById('cp-avatar-upload-btn'),
  avatarResetBtn: document.getElementById('cp-avatar-reset-btn'),
  avatarColors: document.getElementById('cp-avatar-colors'),
  avatarColorCustom: document.getElementById('cp-avatar-color-custom'),
  avatarHexLabel: document.getElementById('cp-avatar-hex-label'),
  avatarEmojis: document.getElementById('cp-avatar-emojis'),
  testApiBtn: document.getElementById('cp-test-api-btn'),
  saveApiBtn: document.getElementById('cp-save-api-btn'),

  // 新手引導精靈
  obModal: document.getElementById('cp-onboarding-modal'),
  obPill1: document.getElementById('cp-ob-pill-1'),
  obPill2: document.getElementById('cp-ob-pill-2'),
  obStep1: document.getElementById('cp-ob-step-1'),
  obStep2: document.getElementById('cp-ob-step-2'),
  obFooter1: document.getElementById('cp-ob-footer-1'),
  obFooter2: document.getElementById('cp-ob-footer-2'),
  obNameInput: document.getElementById('cp-ob-name-input'),
  obChatFontVal: document.getElementById('cp-ob-chat-font-val'),
  obChatFontPresets: document.getElementById('cp-ob-chat-font-presets'),
  obUiFontVal: document.getElementById('cp-ob-ui-font-val'),
  obUiFontPresets: document.getElementById('cp-ob-ui-font-presets'),
  obAccentColors: document.getElementById('cp-ob-accent-colors'),
  obAvatarEmojis: document.getElementById('cp-ob-avatar-emojis'),
  obStep2Intro: document.getElementById('cp-ob-step2-intro'),
  obProviderTabs: document.getElementById('cp-ob-provider-tabs'),
  obProviderHint: document.getElementById('cp-ob-provider-hint'),
  obProtocolSelect: document.getElementById('cp-ob-protocol-select'),
  obBaseUrlInput: document.getElementById('cp-ob-base-url-input'),
  obApiKeyInput: document.getElementById('cp-ob-api-key-input'),
  obToggleKeyVis: document.getElementById('cp-ob-toggle-key-vis'),
  obModelInput: document.getElementById('cp-ob-model-input'),
  obModelChips: document.getElementById('cp-ob-model-chips'),
  obTestBtn: document.getElementById('cp-ob-test-btn'),
  obTestResult: document.getElementById('cp-ob-test-result'),
  obSkipBtn: document.getElementById('cp-ob-skip-btn'),
  obNextBtn: document.getElementById('cp-ob-next-btn'),
  obBackBtn: document.getElementById('cp-ob-back-btn'),
  obLaterBtn: document.getElementById('cp-ob-later-btn'),
  obFinishBtn: document.getElementById('cp-ob-finish-btn'),

  // 內嵌範本與歷史抽屜
  settingsVersion: document.getElementById('cp-settings-version'),
  pinnedBar: document.getElementById('cp-pinned-bar'),
  resetTplBtn: document.getElementById('cp-reset-tpl-btn'),
  addTplBtn: document.getElementById('cp-add-tpl-btn'),
  tplTabs: document.getElementById('cp-tpl-tabs'),
  tplSearchInput: document.getElementById('cp-tpl-search-input'),
  tplSearchClear: document.getElementById('cp-tpl-search-clear'),
  tplEditor: document.getElementById('cp-tpl-editor'),
  tplNameInput: document.getElementById('cp-tpl-name-input'),
  tplCategorySelect: document.getElementById('cp-tpl-category-select'),
  tplBodyInput: document.getElementById('cp-tpl-body-input'),
  tplOpts: document.getElementById('cp-tpl-opts'),
  tplOptClear: document.getElementById('cp-tpl-opt-clear'),
  tplOptCapture: document.getElementById('cp-tpl-opt-capture'),
  tplOptSave: document.getElementById('cp-tpl-opt-save'),
  tplCancelBtn: document.getElementById('cp-tpl-cancel-btn'),
  tplSaveBtn: document.getElementById('cp-tpl-save-btn'),
  tplList: document.getElementById('cp-tpl-list'),

  historyDrawer: document.getElementById('cp-history-drawer'),
  clearHistoryBtn: document.getElementById('cp-clear-history-btn'),
  closeHistoryBtn: document.getElementById('cp-close-history-btn'),
  historySymChips: document.getElementById('cp-history-sym-chips'),
  historySearchInput: document.getElementById('cp-history-search-input'),
  historySearchClear: document.getElementById('cp-history-search-clear'),
  historyList: document.getElementById('cp-history-list'),
};

// ── 1. 亮色／暗色主題切換 ────────────────────────────────────
function applyThemeToDom(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const isLight = theme === 'light';
  el.iconSun.hidden = isLight;
  el.iconMoon.hidden = !isLight;
  el.themeToggleBtn.title = isLight ? '切換為暗色主題' : '切換為亮色主題';
  // 依亮／暗色調整主色柔化底色與邊框透明度
  applyAccentColorToDom(draftPersonal?.accentColor || obDraft?.accentColor || prefs.accentColor);
}

async function handleToggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  const next = await setTheme(current === 'dark' ? 'light' : 'dark');
  applyThemeToDom(next);
}

// ── 1a. 極簡模式切換（小螢幕專注閱讀） ────────────────────────
function applyMinimalModeToDom(enabled) {
  const on = Boolean(enabled);
  document.documentElement.setAttribute('data-minimal', on ? 'true' : 'false');
  if (el.minimalToggleBtn) {
    el.minimalToggleBtn.classList.toggle('active', on);
    el.minimalToggleBtn.setAttribute('aria-pressed', String(on));
    el.minimalToggleBtn.title = on ? '退出極簡模式（還原完整介面）' : '切換為極簡模式（適合小螢幕）';
  }
  if (el.chartStatusWrap && el.saveLocalBtn && el.chartbar) {
    if (on) {
      el.saveLocalBtn.insertAdjacentElement('afterend', el.chartStatusWrap);
    } else {
      el.chartbar.prepend(el.chartStatusWrap);
    }
  }
  updatePromptPlaceholder();
  autoResizePrompt();
}

async function handleToggleMinimalMode() {
  const next = !prefs.minimalMode;
  prefs = await savePreferences({ minimalMode: next });
  applyMinimalModeToDom(prefs.minimalMode);
}

// ── 1b. 字體大小、主色、使用者稱呼與頭像套用 ───────────────────
function applyFontSizesToDom(chatSize = prefs.chatFontSize, uiSize = prefs.uiFontSize) {
  const cNum = Number(chatSize);
  const uNum = Number(uiSize);
  const clampedChat = Number.isFinite(cNum) ? Math.min(22, Math.max(11, Math.round(cNum))) : 13;
  const clampedUi = Number.isFinite(uNum) ? Math.min(18, Math.max(10, Math.round(uNum))) : 12;
  document.documentElement.style.setProperty('--cp-chat-font-size', `${clampedChat}px`);
  document.documentElement.style.setProperty('--cp-ui-font-size', `${clampedUi}px`);
}

function applyAccentColorToDom(hex = prefs.accentColor) {
  const clean = /^#[0-9a-f]{6}$/i.test(String(hex || '').trim())
    ? String(hex).trim().toLowerCase()
    : '#2962ff';
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  const darken = (v) => Math.max(0, Math.round(v * 0.85));
  const hoverHex = `#${[darken(r), darken(g), darken(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const contrast = luminance > 0.68 ? '#0f172a' : '#ffffff';

  const root = document.documentElement.style;
  root.setProperty('--cp-primary', clean);
  root.setProperty('--cp-primary-hover', hoverHex);
  root.setProperty('--cp-primary-soft', `rgba(${r}, ${g}, ${b}, ${isDark ? 0.16 : 0.1})`);
  root.setProperty('--cp-primary-border', `rgba(${r}, ${g}, ${b}, ${isDark ? 0.42 : 0.34})`);
  root.setProperty('--cp-primary-contrast', contrast);
}

function getUserDisplayName(name = prefs.userName) {
  const t = typeof name === 'string' ? name.trim() : '';
  return t || '您';
}

function getUserInitial(name = prefs.userName) {
  const t = typeof name === 'string' ? name.trim() : '';
  if (!t) return '我';
  return Array.from(t)[0].toUpperCase();
}

function safeAvatarColor(color) {
  return /^#[0-9a-f]{6}$/i.test(String(color || '')) ? color : '#2962ff';
}

function renderAvatarIntoElement(node, avatar = prefs.userAvatar, userName = prefs.userName) {
  if (!node) return;
  const av = avatar || { type: 'initial', value: '', color: '#2962ff' };
  const bg = safeAvatarColor(av.color);
  node.classList.remove('emoji');
  node.innerHTML = '';

  if (av.type === 'image' && typeof av.value === 'string' && (av.value.startsWith('data:image/') || av.value.startsWith('icons/'))) {
    node.style.background = 'transparent';
    const img = document.createElement('img');
    img.src = av.value;
    img.alt = getUserDisplayName(userName);
    node.appendChild(img);
    return;
  }

  node.style.background = bg;
  if (av.type === 'emoji' && av.value) {
    node.classList.add('emoji');
    node.textContent = av.value;
  } else {
    node.textContent = getUserInitial(userName);
  }
}

function buildUserAvatarHtml(avatar = prefs.userAvatar, userName = prefs.userName) {
  const av = avatar || { type: 'initial', value: '', color: '#2962ff' };
  const bg = safeAvatarColor(av.color);
  if (av.type === 'image' && typeof av.value === 'string' && (av.value.startsWith('data:image/') || av.value.startsWith('icons/'))) {
    return `<span class="cp-msg-avatar user" style="background:transparent"><img src="${av.value}" alt="${escapeHtml(getUserDisplayName(userName))}" /></span>`;
  }
  if (av.type === 'emoji' && av.value) {
    return `<span class="cp-msg-avatar user emoji" style="background:${bg}">${escapeHtml(av.value)}</span>`;
  }
  return `<span class="cp-msg-avatar user" style="background:${bg}">${escapeHtml(getUserInitial(userName))}</span>`;
}

function cropAvatarImageToDataUrl(dataUrl, size = 128) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height);
      const sx = Math.floor((img.width - side) / 2);
      const sy = Math.floor((img.height - side) / 2);
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      canvas.getContext('2d').drawImage(img, sx, sy, side, side, 0, 0, size, size);
      resolve(canvas.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function applyProfileToUi() {
  renderAvatarIntoElement(el.headerAvatar, prefs.userAvatar, prefs.userName);
  const displayName = getUserDisplayName(prefs.userName);
  el.profileBtn.title = `${displayName} — 外觀與個人設定（字體、稱呼、頭像）`;
  renderWelcomeAndMode();
  if (uiMessages.length > 0) {
    renderMessages();
  }
}

// ── 2. 圖表連線與指令橋接 ────────────────────────────────────
async function execOnChart(tool, params = {}) {
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'PANEL_EXEC',
      tool,
      params,
    });
    if (!res || res.ok === false) {
      return {
        status: 'error',
        result: {
          error: res?.result?.error || res?.error || '無法連線至 TradingView 圖表。',
        },
      };
    }
    return { status: res.status || 'ok', result: res.result };
  } catch (err) {
    return { status: 'error', result: { error: err?.message || String(err) } };
  }
}

async function refreshChartContext() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'PANEL_CONTEXT' });
    if (res?.ok && res.result?.symbol) {
      chartState.connected = true;
      chartState.symbol = res.result.symbol;
      chartState.interval = res.result.interval || '';
      const all = await execOnChart('get_all_charts', {});
      if (all.status === 'ok' && Array.isArray(all.result?.charts)) {
        chartState.charts = all.result.charts;
        chartState.activeIndex = all.result.activeIndex ?? 0;
      }
    } else {
      chartState.connected = false;
      chartState.symbol = '';
      chartState.interval = '';
      chartState.charts = [];
    }
  } catch (_) {
    chartState.connected = false;
  }
  renderChartBar();
  void maybeAutoLoadLocalDrawings();
}

// ── 自動載入本機繪圖：切換商品或 TradingView 重新整理後，若本機有存檔就直接畫回圖表 ──
// 以「頁面工作階段 ID + 商品」為單位只自動載入一次，使用者按「清除 AI 繪圖」後不會又被自動畫回來。
const autoLoadedKeys = new Set();
let autoLoadInFlight = false;

async function maybeAutoLoadLocalDrawings() {
  if (autoLoadInFlight || drawBusy || isGenerating) return;
  if (!chartState.connected || !chartState.symbol) return;
  autoLoadInFlight = true;
  try {
    const saved = await getLocalDrawingsForSymbol(chartState.symbol);
    if (!saved?.specs?.length) return;

    const cur = await execOnChart('get_ai_drawings', {});
    if (cur.status !== 'ok') return;
    const key = `${cur.result?.bridgeSession || 'na'}|${cur.result?.symbol || chartState.symbol}`;
    if (autoLoadedKeys.has(key)) return;
    autoLoadedKeys.add(key);

    // 圖上已經有本擴充功能的 AI 繪圖（例如剛請 AI 畫好）就不覆蓋
    if ((cur.result?.count || 0) > 0) return;

    const res = await execOnChart('restore_ai_drawings', { specs: saved.specs, replaceExisting: false });
    if (res.status === 'ok' && (res.result?.restoredCount || 0) > 0) {
      showDrawToast(
        `✓ 已自動載入本機存檔：${res.result.restoredCount} 個 AI 繪圖（${shortSymbol(chartState.symbol)}）`,
        res.result.errors?.length ? 'warn' : 'ok'
      );
    }
  } catch (_) {
    // 自動載入失敗不打擾使用者，仍可手動按「載入本機」
  } finally {
    autoLoadInFlight = false;
  }
}

function renderChartBar() {
  if (chartState.connected && chartState.symbol) {
    el.chartDot.className = 'cp-chart-dot connected';
    const shortSym = chartState.symbol.includes(':')
      ? chartState.symbol.split(':').pop()
      : chartState.symbol;
    el.chartLabel.textContent = `${shortSym}${chartState.interval ? ` · ${chartState.interval}` : ''}`;
    el.chartLabel.title = chartState.symbol;
    el.reconnectBtn.hidden = true;
    el.chartCaret.hidden = chartState.charts.length <= 1;
  } else {
    el.chartDot.className = 'cp-chart-dot disconnected';
    el.chartLabel.textContent = '未偵測到圖表';
    el.chartCaret.hidden = true;
    el.reconnectBtn.hidden = false;
  }
  void refreshDrawBarState();
}

// ── 2b. AI 繪圖工具列（存到 TV 雲端／存到本機／載入本機／清除 AI 繪圖）──
const DRAWING_TOOL_NAMES = new Set([
  'draw_batch', 'draw_hline', 'create_shape', 'create_multipoint_shape',
  'draw_fib', 'draw_position', 'clear_ai_drawings', 'remove_drawing', 'remove_all_drawings',
]);
let drawToastTimer = null;
let drawBusy = false;

function shortSymbol(sym) {
  if (!sym) return '目前商品';
  return sym.includes(':') ? sym.split(':').pop() : sym;
}

function showDrawToast(msg, type = 'ok') {
  if (!el.drawToast) return;
  el.drawToast.textContent = msg;
  el.drawToast.className = `cp-draw-toast${type === 'ok' ? '' : ` ${type}`}`;
  el.drawToast.hidden = false;
  clearTimeout(drawToastTimer);
  drawToastTimer = setTimeout(() => {
    el.drawToast.hidden = true;
  }, type === 'err' ? 7000 : 4500);
}

async function refreshDrawBarState() {
  if (!el.drawbar) return;
  const connected = !!(chartState.connected && chartState.symbol);
  [el.saveTvBtn, el.saveLocalBtn, el.clearAiBtn].forEach((b) => {
    if (b) b.disabled = !connected || drawBusy;
  });
  try {
    const saved = connected ? await getLocalDrawingsForSymbol(chartState.symbol) : null;
    const n = saved?.specs?.length || 0;
    el.loadLocalBtn.hidden = n === 0;
    el.loadLocalBtn.disabled = drawBusy;
    el.loadLocalText.textContent = n > 0 ? `載入本機 (${n})` : '載入本機';
  } catch (_) {
    el.loadLocalBtn.hidden = true;
  }
}

async function runDrawAction(btn, fn) {
  if (drawBusy) return;
  if (!chartState.connected) await refreshChartContext();
  if (!chartState.connected) {
    showDrawToast('尚未偵測到 TradingView 圖表，請先開啟圖表分頁後再試一次。', 'err');
    return;
  }
  drawBusy = true;
  btn?.classList.add('busy');
  await refreshDrawBarState();
  try {
    await fn();
  } catch (err) {
    showDrawToast(`操作失敗：${err?.message || String(err)}`, 'err');
  } finally {
    drawBusy = false;
    btn?.classList.remove('busy');
    await refreshDrawBarState();
  }
}

async function handleSaveToTvCloud() {
  await runDrawAction(el.saveTvBtn, async () => {
    const res = await execOnChart('save_ai_drawings_to_tv_cloud', {});
    if (res.status !== 'ok') {
      showDrawToast(res.result?.error || '儲存至 TradingView 雲端失敗。', 'err');
      return;
    }
    const r = res.result || {};
    if (r.savedCount > 0) {
      showDrawToast(`✓ ${r.note || `已儲存 ${r.savedCount} 個繪圖至 TradingView`}`, r.cloudSaved ? 'ok' : 'warn');
    } else {
      showDrawToast(r.error || '目前圖表上沒有可儲存的 AI 繪圖。', 'warn');
    }
  });
}

async function handleSaveToLocal() {
  await runDrawAction(el.saveLocalBtn, async () => {
    const res = await execOnChart('get_ai_drawings', {});
    if (res.status !== 'ok') {
      showDrawToast(res.result?.error || '讀取 AI 繪圖失敗。', 'err');
      return;
    }
    const specs = res.result?.specs || [];
    if (!specs.length) {
      showDrawToast('目前圖表上沒有由本擴充功能畫出的圖形可儲存。', 'warn');
      return;
    }
    const sym = res.result.symbol || chartState.symbol;
    await saveLocalDrawingsForSymbol(sym, specs);
    showDrawToast(`✓ 已將 ${specs.length} 個 AI 繪圖儲存在本機擴充功能（${shortSymbol(sym)}）`, 'ok');
  });
}

async function handleLoadFromLocal() {
  await runDrawAction(el.loadLocalBtn, async () => {
    const saved = await getLocalDrawingsForSymbol(chartState.symbol);
    if (!saved?.specs?.length) {
      showDrawToast(`本機沒有 ${shortSymbol(chartState.symbol)} 的已存 AI 繪圖。`, 'warn');
      return;
    }
    const res = await execOnChart('restore_ai_drawings', { specs: saved.specs, replaceExisting: true });
    if (res.status !== 'ok') {
      showDrawToast(res.result?.error || '還原本機繪圖失敗。', 'err');
      return;
    }
    const r = res.result || {};
    const failed = r.errors?.length || 0;
    showDrawToast(
      `✓ 已從本機還原 ${r.restoredCount || 0} 個 AI 繪圖至圖表${failed ? `（${failed} 個失敗）` : ''}`,
      failed ? 'warn' : 'ok'
    );
  });
}

async function handleClearAiDrawings() {
  await runDrawAction(el.clearAiBtn, async () => {
    const res = await execOnChart('clear_ai_drawings', {});
    if (res.status !== 'ok') {
      showDrawToast(res.result?.error || '清除 AI 繪圖失敗。', 'err');
      return;
    }
    const n = res.result?.removedDrawings || 0;
    if (n > 0) {
      showDrawToast(`✓ 已清除 ${n} 個 AI 繪圖（保留您原本在 TradingView 的所有繪圖）`, 'ok');
    } else {
      showDrawToast('目前圖表上沒有本擴充功能畫出的暫存繪圖。', 'warn');
    }
  });
}

// ── 3. API 設定彈窗邏輯（支援預設集與完全自訂 API 地址/Key）───
function updateHeaderApiStatus() {
  const ep = getActiveEndpoint(apiConfig);
  const configured = isEndpointConfigured(ep);
  el.apiPillBtn.classList.toggle('unconfigured', !configured);
  el.apiPillText.textContent = configured ? ep.model : '未設定 API';
  el.setupCallout.hidden = configured;
}

function syncCurrentProviderDraftFromInputs() {
  if (!draftApiConfig) return;
  const pid = draftApiConfig.activeProvider;
  draftApiConfig.profiles[pid] = {
    protocol: el.protocolSelect.value,
    baseUrl: el.baseUrlInput.value.trim(),
    apiKey: el.apiKeyInput.value.trim(),
    model: el.modelInput.value.trim(),
  };
  draftApiConfig.temperature = parseFloat(el.tempSlider.value) || 0.2;
}

function renderSettingsModalProvider(providerId) {
  draftApiConfig.activeProvider = providerId;
  const preset = PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.custom;
  const prof = draftApiConfig.profiles[providerId] || {
    protocol: preset.protocol,
    baseUrl: preset.defaultBaseUrl,
    apiKey: '',
    model: preset.defaultModel,
  };

  el.providerTabs.querySelectorAll('.cp-provider-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.provider === providerId);
  });

  el.providerHint.textContent = preset.hint;
  el.protocolSelect.value = prof.protocol || preset.protocol;
  el.baseUrlInput.value = prof.baseUrl || preset.defaultBaseUrl;
  el.baseUrlInput.placeholder = preset.placeholderUrl;
  el.apiKeyInput.value = prof.apiKey || '';
  el.apiKeyInput.placeholder = preset.placeholderKey;
  el.modelInput.value = prof.model || preset.defaultModel;

  // 渲染推薦模型快捷標籤
  el.modelChips.innerHTML = '';
  for (const m of preset.suggestedModels || []) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `cp-model-chip${m === el.modelInput.value.trim() ? ' active' : ''}`;
    chip.textContent = m;
    chip.addEventListener('click', () => {
      el.modelInput.value = m;
      updateResolvedUrlPreview();
      el.modelChips.querySelectorAll('.cp-model-chip').forEach((c) => {
        c.classList.toggle('active', c.textContent === m);
      });
    });
    el.modelChips.appendChild(chip);
  }

  el.testResult.hidden = true;
  updateResolvedUrlPreview();
}

function updateResolvedUrlPreview() {
  const url = resolveApiEndpointUrl(
    el.protocolSelect.value,
    el.baseUrlInput.value,
    el.modelInput.value,
    true
  );
  el.resolvedUrl.textContent = url ? `實際請求端點：${url}` : '請輸入有效的 API 地址';
}

function switchSettingsTab(tab = 'api') {
  activeSettingsTab = tab === 'personal' ? 'personal' : 'api';
  const isPersonal = activeSettingsTab === 'personal';
  el.stabApi.classList.toggle('active', !isPersonal);
  el.stabApi.setAttribute('aria-selected', String(!isPersonal));
  el.stabPersonal.classList.toggle('active', isPersonal);
  el.stabPersonal.setAttribute('aria-selected', String(isPersonal));
  el.settingsPaneApi.hidden = isPersonal;
  el.settingsPanePersonal.hidden = !isPersonal;
  el.testApiBtn.hidden = isPersonal;
}

function renderPersonalSettingsDraft() {
  if (!draftPersonal) return;
  const chatSz = draftPersonal.chatFontSize;
  const uiSz = draftPersonal.uiFontSize;
  const accent = safeAvatarColor(draftPersonal.accentColor);

  el.chatFontSlider.value = String(chatSz);
  el.chatFontVal.textContent = String(chatSz);
  el.uiFontSlider.value = String(uiSz);
  el.uiFontVal.textContent = String(uiSz);
  applyFontSizesToDom(chatSz, uiSz);
  applyAccentColorToDom(accent);

  el.chatFontPresets.querySelectorAll('.cp-font-preset-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.size) === chatSz);
  });
  el.uiFontPresets.querySelectorAll('.cp-font-preset-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.size) === uiSz);
  });

  el.accentCustom.value = accent;
  el.accentHexLabel.textContent = accent.toUpperCase();
  el.accentColors.querySelectorAll('.cp-color-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.accent?.toLowerCase() === accent.toLowerCase());
  });

  el.userNameInput.value = draftPersonal.userName || '';
  el.avatarPreviewName.textContent = getUserDisplayName(draftPersonal.userName);
  renderAvatarIntoElement(el.avatarPreview, draftPersonal.userAvatar, draftPersonal.userName);

  const curColor = safeAvatarColor(draftPersonal.userAvatar?.color);
  el.avatarColors.querySelectorAll('.cp-color-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.color?.toLowerCase() === curColor.toLowerCase());
  });
  if (el.avatarColorCustom) el.avatarColorCustom.value = curColor;
  if (el.avatarHexLabel) el.avatarHexLabel.textContent = curColor.toUpperCase();

  const av = draftPersonal.userAvatar || { type: 'initial', value: '' };
  el.avatarEmojis.querySelectorAll('.cp-emoji-btn').forEach((btn) => {
    const isMatch =
      (btn.dataset.avatarType === 'initial' && av.type === 'initial') ||
      (btn.dataset.avatarType === 'emoji' && av.type === 'emoji' && btn.dataset.emoji === av.value) ||
      (btn.dataset.avatarType === 'image' && av.type === 'image' && btn.dataset.avatarSrc === av.value);
    btn.classList.toggle('active', isMatch);
  });
}

function openSettingsModal(initialTab = 'api') {
  draftApiConfig = JSON.parse(JSON.stringify(apiConfig));
  draftPersonal = {
    chatFontSize: prefs.chatFontSize ?? 13,
    uiFontSize: prefs.uiFontSize ?? 12,
    accentColor: prefs.accentColor || '#2962ff',
    userName: prefs.userName || '',
    userAvatar: { ...(prefs.userAvatar || { type: 'initial', value: '', color: '#2962ff' }) },
  };
  el.prefConfirm.checked = prefs.confirmDestructive;
  el.prefVerifyPine.checked = prefs.autoVerifyPine;
  el.tempSlider.value = String(draftApiConfig.temperature ?? 0.2);
  el.tempVal.textContent = Number(draftApiConfig.temperature ?? 0.2).toFixed(1);
  el.apiKeyInput.type = 'password';
  el.toggleKeyVis.textContent = '顯示';
  renderSettingsModalProvider(draftApiConfig.activeProvider);
  renderPersonalSettingsDraft();
  switchSettingsTab(typeof initialTab === 'string' ? initialTab : 'api');
  el.settingsModal.hidden = false;
}

function closeSettingsModal() {
  // 取消關閉時還原為已儲存的字體大小與主色
  applyFontSizesToDom(prefs.chatFontSize, prefs.uiFontSize);
  applyAccentColorToDom(prefs.accentColor);
  draftPersonal = null;
  el.settingsModal.hidden = true;
}

async function handleTestApi() {
  syncCurrentProviderDraftFromInputs();
  const ep = getActiveEndpoint(draftApiConfig);
  if (!ep.baseUrl || !ep.model) {
    el.testResult.hidden = false;
    el.testResult.className = 'cp-test-result err';
    el.testResult.textContent = '請先填寫 API 地址與模型名稱。';
    return;
  }

  el.testApiBtn.disabled = true;
  el.testApiBtn.textContent = '連線測試中…';
  el.testResult.hidden = true;

  const res = await testEndpointConnection(ep);
  el.testApiBtn.disabled = false;
  el.testApiBtn.textContent = '⚡ 測試連線';
  el.testResult.hidden = false;

  if (res.ok) {
    el.testResult.className = 'cp-test-result ok';
    el.testResult.textContent = `✓ 連線成功（耗時 ${res.latencyMs} ms）— 模型回應：「${res.reply}」`;
  } else {
    el.testResult.className = 'cp-test-result err';
    el.testResult.textContent = `✗ ${res.error}`;
  }
}

async function handleSaveApi() {
  syncCurrentProviderDraftFromInputs();
  apiConfig = draftApiConfig;
  await saveApiConfig(apiConfig);
  prefs = await savePreferences({
    confirmDestructive: el.prefConfirm.checked,
    autoVerifyPine: el.prefVerifyPine.checked,
    chatFontSize: draftPersonal ? draftPersonal.chatFontSize : prefs.chatFontSize,
    uiFontSize: draftPersonal ? draftPersonal.uiFontSize : prefs.uiFontSize,
    accentColor: draftPersonal ? draftPersonal.accentColor : prefs.accentColor,
    userName: draftPersonal ? draftPersonal.userName : prefs.userName,
    userAvatar: draftPersonal ? draftPersonal.userAvatar : prefs.userAvatar,
  });
  applyFontSizesToDom(prefs.chatFontSize, prefs.uiFontSize);
  applyAccentColorToDom(prefs.accentColor);
  applyProfileToUi();
  updateHeaderApiStatus();
  draftPersonal = null;
  el.settingsModal.hidden = true;
}

// ── 3b. 全新使用者 2 步驟引導精靈（先稱呼與字體 → 再設定 API）──
function renderOnboardingStep1() {
  if (!obDraft) return;
  el.obNameInput.value = obDraft.userName || '';
  el.obChatFontVal.textContent = String(obDraft.chatFontSize);
  el.obUiFontVal.textContent = String(obDraft.uiFontSize);
  applyFontSizesToDom(obDraft.chatFontSize, obDraft.uiFontSize);
  applyAccentColorToDom(obDraft.accentColor);

  el.obChatFontPresets.querySelectorAll('.cp-font-preset-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.size) === obDraft.chatFontSize);
  });
  el.obUiFontPresets.querySelectorAll('.cp-font-preset-btn').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.size) === obDraft.uiFontSize);
  });
  el.obAccentColors.querySelectorAll('.cp-color-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.accent?.toLowerCase() === obDraft.accentColor.toLowerCase());
  });
  if (el.obAvatarEmojis) {
    const av = obDraft.userAvatar || { type: 'initial', value: '', color: '#2962ff' };
    el.obAvatarEmojis.querySelectorAll('.cp-emoji-btn').forEach((btn) => {
      const isInit = btn.dataset.avatarType === 'initial' && av.type === 'initial';
      const isEmo = btn.dataset.avatarType === 'emoji' && av.type === 'emoji' && btn.dataset.emoji === av.value;
      const isImg = btn.dataset.avatarType === 'image' && av.type === 'image' && btn.dataset.avatarSrc === av.value;
      btn.classList.toggle('active', isInit || isEmo || isImg);
    });
  }
}

function syncOnboardingApiDraft() {
  if (!obDraft) return;
  const pid = obDraft.api.activeProvider;
  obDraft.api.profiles[pid] = {
    protocol: el.obProtocolSelect.value,
    baseUrl: el.obBaseUrlInput.value.trim(),
    apiKey: el.obApiKeyInput.value.trim(),
    model: el.obModelInput.value.trim(),
  };
}

function renderOnboardingProvider(providerId) {
  if (!obDraft) return;
  obDraft.api.activeProvider = providerId;
  const preset = PROVIDER_PRESETS[providerId] || PROVIDER_PRESETS.custom;
  const prof = obDraft.api.profiles[providerId] || {
    protocol: preset.protocol,
    baseUrl: preset.defaultBaseUrl,
    apiKey: '',
    model: preset.defaultModel,
  };

  el.obProviderTabs.querySelectorAll('.cp-provider-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.provider === providerId);
  });
  el.obProviderHint.textContent = preset.hint;
  el.obProtocolSelect.value = prof.protocol || preset.protocol;
  el.obBaseUrlInput.value = prof.baseUrl || preset.defaultBaseUrl;
  el.obBaseUrlInput.placeholder = preset.placeholderUrl;
  el.obApiKeyInput.value = prof.apiKey || '';
  el.obApiKeyInput.placeholder = preset.placeholderKey;
  el.obModelInput.value = prof.model || preset.defaultModel;

  el.obModelChips.innerHTML = '';
  for (const m of preset.suggestedModels || []) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = `cp-model-chip${m === el.obModelInput.value.trim() ? ' active' : ''}`;
    chip.textContent = m;
    chip.addEventListener('click', () => {
      el.obModelInput.value = m;
      el.obModelChips.querySelectorAll('.cp-model-chip').forEach((c) => {
        c.classList.toggle('active', c.textContent === m);
      });
    });
    el.obModelChips.appendChild(chip);
  }
  el.obTestResult.hidden = true;
}

function setOnboardingStep(step) {
  const isStep2 = step === 2;
  el.obStep1.hidden = isStep2;
  el.obStep2.hidden = !isStep2;
  el.obFooter1.hidden = isStep2;
  el.obFooter2.hidden = !isStep2;

  el.obPill1.classList.toggle('active', !isStep2);
  el.obPill1.classList.toggle('done', isStep2);
  el.obPill2.classList.toggle('active', isStep2);

  if (isStep2) {
    const nick = (obDraft?.userName || '').trim();
    el.obStep2Intro.textContent = nick
      ? `太好了，${nick}！最後一步：填入您的 AI API 金鑰即可開始秒讀 K 線與畫圖。所有金鑰僅儲存在您的瀏覽器本機。`
      : '最後一步！填入您的 AI API 金鑰即可開始秒讀 K 線與畫圖。所有金鑰僅儲存在您的瀏覽器本機。';
  }
}

function openOnboarding() {
  obDraft = {
    userName: prefs.userName || '',
    chatFontSize: prefs.chatFontSize ?? 13,
    uiFontSize: prefs.uiFontSize ?? 12,
    accentColor: prefs.accentColor || '#2962ff',
    userAvatar: { ...(prefs.userAvatar || { type: 'initial', value: '', color: '#2962ff' }) },
    avatarTouched: false,
    api: JSON.parse(JSON.stringify(apiConfig)),
  };
  el.obApiKeyInput.type = 'password';
  el.obToggleKeyVis.textContent = '顯示';
  renderOnboardingStep1();
  renderOnboardingProvider(obDraft.api.activeProvider);
  setOnboardingStep(1);
  el.obModal.hidden = false;
}

function resolveOnboardingIdentity(draft, isSkip = false) {
  const defaultLeekAvatar = { type: 'image', value: 'icons/leek.png', color: '#2962ff' };
  if (isSkip) {
    return { userName: '韭菜', userAvatar: defaultLeekAvatar };
  }

  const rawName = (el.obNameInput.value || '').trim().slice(0, 30);
  const hasName = rawName.length > 0;
  const touchedAvatar = Boolean(draft.avatarTouched);
  const av = draft.userAvatar || { type: 'initial', value: '', color: '#2962ff' };
  const isLeek = av.type === 'image' && av.value === 'icons/leek.png';

  // 1. 什麼都沒填也沒選頭像 → 韭菜 + leek.png
  if (!hasName && !touchedAvatar) {
    return { userName: '韭菜', userAvatar: defaultLeekAvatar };
  }
  // 2. 只設定稱呼 → 該稱呼 + 稱呼首字
  if (hasName && !touchedAvatar) {
    return { userName: rawName, userAvatar: { type: 'initial', value: '', color: av.color || '#2962ff' } };
  }
  // 3. 只設定頭像（選到 leek.png）→ 韭菜 + leek.png
  if (!hasName && touchedAvatar && isLeek) {
    return { userName: '韭菜', userAvatar: av };
  }
  // 4. 只設定頭像（leek.png 以外）→ 使用者 + 所選頭像
  if (!hasName && touchedAvatar) {
    return { userName: '使用者', userAvatar: av };
  }
  // 5. 稱呼與頭像皆有設定
  return { userName: rawName, userAvatar: av };
}

async function handleOnboardingNext() {
  if (!obDraft) return;
  const { userName, userAvatar } = resolveOnboardingIdentity(obDraft, false);
  obDraft.userName = userName;
  obDraft.userAvatar = userAvatar;
  prefs = await savePreferences({
    userName,
    chatFontSize: obDraft.chatFontSize,
    uiFontSize: obDraft.uiFontSize,
    accentColor: obDraft.accentColor,
    userAvatar,
  });
  applyFontSizesToDom(prefs.chatFontSize, prefs.uiFontSize);
  applyAccentColorToDom(prefs.accentColor);
  applyProfileToUi();
  setOnboardingStep(2);
}

async function handleOnboardingTestApi() {
  syncOnboardingApiDraft();
  const ep = getActiveEndpoint(obDraft.api);
  if (!ep.baseUrl || !ep.model) {
    el.obTestResult.hidden = false;
    el.obTestResult.className = 'cp-test-result err';
    el.obTestResult.textContent = '請先填寫 API 地址與模型名稱。';
    return;
  }
  el.obTestBtn.disabled = true;
  el.obTestBtn.textContent = '連線測試中…';
  el.obTestResult.hidden = true;

  const res = await testEndpointConnection(ep);
  el.obTestBtn.disabled = false;
  el.obTestBtn.textContent = '⚡ 測試連線';
  el.obTestResult.hidden = false;
  if (res.ok) {
    el.obTestResult.className = 'cp-test-result ok';
    el.obTestResult.textContent = `✓ 連線成功（耗時 ${res.latencyMs} ms）— 模型回應：「${res.reply}」`;
  } else {
    el.obTestResult.className = 'cp-test-result err';
    el.obTestResult.textContent = `✗ ${res.error}`;
  }
}

async function handleOnboardingFinish() {
  if (!obDraft) return;
  syncOnboardingApiDraft();
  const { userName, userAvatar } = resolveOnboardingIdentity(obDraft, false);
  apiConfig = obDraft.api;
  await saveApiConfig(apiConfig);
  prefs = await savePreferences({
    userName,
    chatFontSize: obDraft.chatFontSize,
    uiFontSize: obDraft.uiFontSize,
    accentColor: obDraft.accentColor,
    userAvatar,
    onboardingDone: true,
  });
  applyFontSizesToDom(prefs.chatFontSize, prefs.uiFontSize);
  applyAccentColorToDom(prefs.accentColor);
  applyProfileToUi();
  updateHeaderApiStatus();
  obDraft = null;
  el.obModal.hidden = true;
}

async function handleOnboardingSkip() {
  const patch = { onboardingDone: true };
  if (obDraft) {
    const { userName, userAvatar } = resolveOnboardingIdentity(obDraft, false);
    patch.userName = userName;
    patch.chatFontSize = obDraft.chatFontSize;
    patch.uiFontSize = obDraft.uiFontSize;
    patch.accentColor = obDraft.accentColor;
    patch.userAvatar = userAvatar;
  } else {
    patch.userName = '韭菜';
    patch.userAvatar = { type: 'image', value: 'icons/leek.png', color: '#2962ff' };
  }
  prefs = await savePreferences(patch);
  applyFontSizesToDom(prefs.chatFontSize, prefs.uiFontSize);
  applyAccentColorToDom(prefs.accentColor);
  applyProfileToUi();
  updateHeaderApiStatus();
  obDraft = null;
  el.obModal.hidden = true;
}

// ── 4. 模式切換與新對話範本首頁 ──────────────────────────────
function updatePromptPlaceholder() {
  const isPine = activeMode === 'pine';
  const isMinimal = Boolean(prefs.minimalMode);
  if (transcriptMode) {
    el.promptInput.placeholder = isMinimal
      ? '貼上交易影片逐字稿…'
      : '貼上 YouTube 交易影片逐字稿（或輸入補充條件）…';
  } else if (isPine) {
    el.promptInput.placeholder = isMinimal
      ? '輸入 Pine Script v6 需求…'
      : '描述想寫或修改的 Pine Script v6 策略／指標…';
  } else {
    el.promptInput.placeholder = isMinimal
      ? '輸入盤面問題或畫線指令…'
      : '詢問盤面或下達畫線指令，例如：「標出支撐壓力區並畫做多規劃」…';
  }
}

function renderWelcomeAndMode() {
  const isPine = activeMode === 'pine';
  el.tabCopilot.classList.toggle('active', !isPine);
  el.tabCopilot.setAttribute('aria-selected', String(!isPine));
  el.tabPine.classList.toggle('active', isPine);
  el.tabPine.setAttribute('aria-selected', String(isPine));

  el.captureBtn.hidden = isPine;
  el.transcriptBtn.hidden = !isPine;
  if (!isPine && transcriptMode) {
    setTranscriptMode(false);
  }

  updatePromptPlaceholder();
  void renderTemplatesList();
}

function setTranscriptMode(on) {
  transcriptMode = !!on;
  el.transcriptBtn.classList.toggle('active', transcriptMode);
  el.transcriptBanner.hidden = !transcriptMode;
  renderWelcomeAndMode();
}

// ── 5. 附件處理（截圖、圖片上傳、長文收折）────────────────────
function compressImageDataUrl(dataUrl, maxDim = 1280) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.round(width * scale);
        height = Math.round(height * scale);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', 0.84));
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function renderAttachmentBar() {
  if (!attachedImage && !attachedText) {
    el.attachmentBar.hidden = true;
    el.attachmentBar.innerHTML = '';
    updateSendButtonState();
    return;
  }

  el.attachmentBar.hidden = false;
  el.attachmentBar.innerHTML = '';

  if (attachedImage) {
    const thumb = document.createElement('img');
    thumb.src = attachedImage;
    thumb.className = 'cp-attach-thumb';
    thumb.alt = '附加圖片預覽';
    const info = document.createElement('span');
    info.className = 'cp-attach-info';
    info.textContent = '已附加圖表畫面（將連同問題傳送給視覺模型）';
    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'cp-icon-btn';
    rmBtn.textContent = '✕';
    rmBtn.addEventListener('click', () => {
      attachedImage = null;
      renderAttachmentBar();
    });
    el.attachmentBar.append(thumb, info, rmBtn);
  } else if (attachedText) {
    const info = document.createElement('span');
    info.className = 'cp-attach-info';
    info.textContent = `${transcriptMode ? '📄 已貼上逐字稿' : '📋 已貼上長文內容'}（共 ${attachedText.length.toLocaleString()} 字）`;
    const rmBtn = document.createElement('button');
    rmBtn.type = 'button';
    rmBtn.className = 'cp-icon-btn';
    rmBtn.textContent = '✕';
    rmBtn.addEventListener('click', () => {
      attachedText = null;
      renderAttachmentBar();
    });
    el.attachmentBar.append(info, rmBtn);
  }
  updateSendButtonState();
}

function showComposerAlert(text) {
  if (!text) {
    el.composerAlert.hidden = true;
    el.composerAlert.textContent = '';
    return;
  }
  el.composerAlert.hidden = false;
  el.composerAlert.textContent = text;
}

// ── 6. 訊息串流渲染與破壞性確認框 ────────────────────────────
function scrollToBottom(force = false) {
  const sc = el.mainScroll;
  const nearBottom = sc.scrollHeight - sc.scrollTop - sc.clientHeight < 110;
  if (force || nearBottom) {
    requestAnimationFrame(() => {
      sc.scrollTop = sc.scrollHeight;
    });
  }
}

function renderMessages() {
  if (uiMessages.length === 0) {
    el.welcome.hidden = false;
    el.messages.hidden = true;
    el.messages.innerHTML = '';
    void renderPinnedBar();
    return;
  }

  el.welcome.hidden = true;
  el.messages.hidden = false;
  void renderPinnedBar();

  el.messages.innerHTML = uiMessages
    .map((m) => {
      if (m.role === 'user') {
        const hasText = Boolean(m.text && m.text.trim());
        const userActsHtml = `
          <div class="cp-msg-acts">
            ${hasText ? `<button type="button" class="cp-msg-act-btn" data-save-msg-tpl="${m.id}" title="存成常用範本" aria-label="存成常用範本">${ICON_MSG_SAVE}</button>` : ''}
            ${hasText ? `<button type="button" class="cp-msg-act-btn" data-copy-msg="${m.id}" title="複製訊息" aria-label="複製訊息">${ICON_MSG_COPY}</button>` : ''}
            <button type="button" class="cp-msg-act-btn" data-regen-msg="${m.id}" ${isGenerating ? 'disabled' : ''} title="重新生成回覆" aria-label="重新生成回覆">${ICON_MSG_REGEN}</button>
          </div>
        `;
        return `
          <article class="cp-msg" data-id="${m.id}">
            <div class="cp-msg-head">
              ${buildUserAvatarHtml(prefs.userAvatar, prefs.userName)}
              <span class="cp-msg-who">${escapeHtml(getUserDisplayName(prefs.userName))}</span>
              ${userActsHtml}
            </div>
            ${m.image ? `<img src="${m.image}" class="cp-msg-img" alt="附圖" />` : ''}
            ${
              m.pasted
                ? `<div class="cp-pasted-badge"><span>${escapeHtml(m.pasted.label)}</span><span>${m.pasted.chars.toLocaleString()} 字</span></div>`
                : ''
            }
            ${m.text ? `<div class="cp-msg-user-bubble">${escapeHtml(m.text)}</div>` : ''}
          </article>
        `;
      }

      const tools = m.tools || [];
      const hasDetails = tools.length > 0 || (m.thinking && m.thinking.trim().length > 0);
      const errCount = tools.filter((t) => t.status === 'error').length;
      const detailsLabel = [
        m.showDetails ? '收合執行細節' : '展開執行細節',
        tools.length ? `${tools.length} 個步驟` : '',
        errCount ? `${errCount} 個失敗` : '',
        m.elapsedMs ? formatDuration(m.elapsedMs) : '',
      ]
        .filter(Boolean)
        .join(' · ');

      const liveBar = m.streaming
        ? `<div class="cp-live-status">
             <span class="cp-pulse-dot"></span>
             <span>${escapeHtml(
               tools.length && tools[tools.length - 1].status === 'running'
                 ? tools[tools.length - 1].label
                 : m.phase || '思考生成中…'
             )}</span>
           </div>`
        : '';

      const detailsHtml =
        !m.streaming && hasDetails
          ? `<div class="cp-details-box">
               <button type="button" class="cp-details-toggle" data-toggle-details="${m.id}">
                 <span>${m.showDetails ? '▾' : '▸'}</span>
                 <span>✓ ${escapeHtml(detailsLabel)}</span>
               </button>
               ${
                 m.showDetails
                   ? `<div class="cp-details-body">
                        ${
                          m.thinking?.trim()
                            ? `<div class="cp-details-label">AI 思考過程</div>
                               <pre class="cp-thinking-pre">${escapeHtml(m.thinking)}</pre>`
                            : ''
                        }
                        ${
                          tools.length
                            ? `<div class="cp-details-label">已執行的圖表／程式碼工具</div>
                               <div class="cp-tool-list">
                                 ${tools
                                   .map(
                                     (t) => `<div class="cp-tool-item">
                                       <span class="cp-tool-icon ${t.status}">${
                                         t.status === 'ok' ? '✓' : t.status === 'error' ? '✗' : '○'
                                       }</span>
                                       <span>${escapeHtml(t.label)}${
                                         t.detail ? ` <small style="opacity:0.75">(${escapeHtml(t.detail)})</small>` : ''
                                       }</span>
                                     </div>`
                                   )
                                   .join('')}
                               </div>`
                            : ''
                        }
                      </div>`
                   : ''
               }
             </div>`
          : '';

      const bodyHtml = m.failed
        ? `<div class="cp-msg-error">${escapeHtml(m.text || '請求失敗')}</div>`
        : m.text
          ? `<div class="cp-ai-body">${renderMarkdown(m.text)}</div>`
          : '';

      const aiCopyHtml = !m.streaming && m.text && m.text.trim()
        ? `<div class="cp-msg-acts">
             <button type="button" class="cp-msg-act-btn" data-copy-msg="${m.id}" title="複製整則回覆" aria-label="複製整則回覆">${ICON_MSG_COPY}</button>
           </div>`
        : '';

      return `
        <article class="cp-msg" data-id="${m.id}">
          <div class="cp-msg-head">
            <img src="icons/logo.png" class="cp-msg-avatar" width="20" height="20" alt="" />
            <span class="cp-msg-who">ChartPilot</span>
            ${aiCopyHtml}
          </div>
          ${liveBar}
          ${bodyHtml}
          ${detailsHtml}
        </article>
      `;
    })
    .join('');
}

function askUserDestructiveConfirm(label, params) {
  return new Promise((resolve) => {
    el.confirmTitle.textContent = `確認執行：${label}`;
    if (params && Object.keys(params).length > 0) {
      el.confirmParams.hidden = false;
      el.confirmParams.textContent = JSON.stringify(params, null, 2);
    } else {
      el.confirmParams.hidden = true;
    }
    el.confirmCard.hidden = false;
    scrollToBottom(true);

    const cleanup = (ans) => {
      el.confirmCard.hidden = true;
      el.confirmApprove.onclick = null;
      el.confirmCancel.onclick = null;
      resolve(ans);
    };
    el.confirmApprove.onclick = () => cleanup(true);
    el.confirmCancel.onclick = () => cleanup(false);
  });
}

// ── 7. 發送對話與執行多輪 Agent ──────────────────────────────
function updateSendButtonState() {
  const hasContent =
    el.promptInput.value.trim().length > 0 || !!attachedImage || !!attachedText;
  el.sendIcon.toggleAttribute('hidden', isGenerating);
  el.stopIcon.toggleAttribute('hidden', !isGenerating);
  el.sendBtn.classList.toggle('stopping', isGenerating);
  el.sendBtn.disabled = !isGenerating && !hasContent;
  el.sendBtn.title = isGenerating ? '停止生成' : '送出訊息 (Enter)';
  el.sendBtn.setAttribute('aria-label', isGenerating ? '停止生成' : '送出');
  if (el.pinnedBar) {
    for (const chip of el.pinnedBar.querySelectorAll('.cp-pinned-chip')) {
      chip.disabled = isGenerating;
    }
  }
}

function autoResizePrompt() {
  if (!el.promptInput.value) {
    el.promptInput.style.height = '';
    updateSendButtonState();
    return;
  }
  const maxHeight = prefs.minimalMode ? 65 : 130;
  el.promptInput.style.height = 'auto';
  el.promptInput.style.height = `${Math.min(el.promptInput.scrollHeight, maxHeight)}px`;
  updateSendButtonState();
}

async function persistCurrentSession() {
  const finishedMsgs = uiMessages.filter((m) => !m.streaming);
  if (finishedMsgs.length === 0) return;
  if (chartState.symbol) {
    sessionLastSymbol = chartState.symbol;
  }
  const firstUser = finishedMsgs.find((m) => m.role === 'user');
  const title = (firstUser?.text || '圖表對話').slice(0, 48);
  await upsertSession({
    id: sessionId,
    title,
    mode: activeMode,
    lastSymbol: sessionLastSymbol || '',
    updatedAt: Date.now(),
    uiMessages: finishedMsgs.map((m) => ({ ...m, streaming: false })),
    llmHistory: llmHistory.slice(-24),
  });
}

async function sendUserMessage(overrideText = null, options = {}) {
  if (isGenerating) return;
  showComposerAlert('');

  const endpoint = getActiveEndpoint(apiConfig);
  if (!isEndpointConfigured(endpoint)) {
    openSettingsModal();
    return;
  }

  const typed = (overrideText !== null ? overrideText : el.promptInput.value).trim();
  const img = options?.overrideImage ?? (overrideText !== null ? null : attachedImage);
  const pasted = overrideText !== null ? null : attachedText;
  if (!typed && !img && !pasted) return;

  await refreshChartContext();

  // 清除輸入欄與暫存附件
  if (overrideText === null) {
    el.promptInput.value = '';
    attachedImage = null;
    attachedText = null;
    renderAttachmentBar();
    autoResizePrompt();
  }

  let actualPromptForLlm = typed;
  let pastedMeta = null;

  if (pasted) {
    if (transcriptMode && activeMode === 'pine') {
      actualPromptForLlm = buildTranscriptToPinePrompt(pasted.slice(0, 32000), typed);
      pastedMeta = { label: '📄 影片逐字稿／策略文章', chars: pasted.length };
      setTranscriptMode(false);
    } else {
      actualPromptForLlm = typed ? `${pasted}\n\n${typed}` : pasted;
      pastedMeta = { label: '📋 已貼上長文內容', chars: pasted.length };
    }
  }

  const userMsg = {
    id: createId(),
    role: 'user',
    text: typed || (transcriptMode ? '請將此逐字稿轉換為 Pine Script v6' : '請分析附加內容'),
    image: img || undefined,
    pasted: pastedMeta || undefined,
  };

  const aiMsg = {
    id: createId(),
    role: 'ai',
    text: '',
    thinking: '',
    phase: '思考規劃中…',
    tools: [],
    streaming: true,
    showDetails: false,
  };

  uiMessages.push(userMsg, aiMsg);
  llmHistory.push({
    role: 'user',
    text: actualPromptForLlm,
    image: img || undefined,
  });

  isGenerating = true;
  const startedAt = Date.now();
  activeAbortController = new AbortController();
  updateSendButtonState();
  renderMessages();
  scrollToBottom(true);

  try {
    const out = await runAgentTurn({
      endpoint,
      mode: activeMode,
      chartContext: {
        symbol: chartState.symbol,
        interval: chartState.interval,
      },
      conversationHistory: llmHistory,
      confirmDestructive: prefs.confirmDestructive,
      autoVerifyPine: prefs.autoVerifyPine,
      signal: activeAbortController.signal,
      execOnChart,
      onPhase: (ph) => {
        aiMsg.phase = ph;
        renderMessages();
      },
      onThinkingDelta: (delta) => {
        aiMsg.thinking = (aiMsg.thinking || '') + delta;
      },
      onTextDelta: (delta) => {
        aiMsg.text = (aiMsg.text || '') + delta;
        renderMessages();
        scrollToBottom(false);
      },
      onReplaceText: (newFullText) => {
        aiMsg.text = newFullText;
        renderMessages();
      },
      onToolStart: (toolInfo) => {
        aiMsg.tools.push({
          id: toolInfo.id,
          name: toolInfo.name,
          label: toolInfo.label,
          status: 'running',
        });
        renderMessages();
        scrollToBottom(false);
      },
      onToolEnd: (toolInfo) => {
        const found = aiMsg.tools.find((t) => t.id === toolInfo.id);
        if (found) {
          found.status = toolInfo.status;
          if (toolInfo.status === 'error' && toolInfo.result?.error) {
            found.detail = String(toolInfo.result.error).slice(0, 120);
          } else if (toolInfo.status === 'ok' && toolInfo.result?.drawnCount != null) {
            found.detail = `已繪製 ${toolInfo.result.drawnCount} 個物件`;
          }
        }
        if (toolInfo.name === 'change_symbol' || toolInfo.name === 'set_resolution') {
          void refreshChartContext();
        } else if (DRAWING_TOOL_NAMES.has(toolInfo.name)) {
          void refreshDrawBarState();
        }
        renderMessages();
      },
      onRequestConfirm: askUserDestructiveConfirm,
    });

    aiMsg.streaming = false;
    aiMsg.elapsedMs = Date.now() - startedAt;
    if (!aiMsg.text.trim()) {
      const anyOk = aiMsg.tools.some((t) => t.status === 'ok');
      const firstErr = aiMsg.tools.find((t) => t.status === 'error' && t.detail)?.detail;
      if (anyOk) {
        aiMsg.text = '已完成圖表操作。';
      } else if (firstErr) {
        aiMsg.failed = true;
        aiMsg.text = `圖表工具執行失敗：${firstErr}`;
      } else {
        aiMsg.text = '（模型未回傳文字內容）';
      }
    }
    llmHistory.push({ role: 'assistant', text: out.text || aiMsg.text });
  } catch (err) {
    aiMsg.streaming = false;
    aiMsg.elapsedMs = Date.now() - startedAt;
    if (err?.name === 'AbortError') {
      aiMsg.text = aiMsg.text ? `${aiMsg.text}\n\n*(已手動停止生成)*` : '*(已停止生成)*';
      llmHistory.push({ role: 'assistant', text: aiMsg.text });
    } else {
      aiMsg.failed = true;
      aiMsg.text = err?.message || String(err);
    }
  } finally {
    isGenerating = false;
    activeAbortController = null;
    updateSendButtonState();
    renderMessages();
    scrollToBottom(false);
    await persistCurrentSession();
  }
}

function stopGeneration() {
  if (activeAbortController) {
    activeAbortController.abort();
  }
}

async function regenerateFromUserMessage(msgId) {
  if (isGenerating) return;
  const idx = uiMessages.findIndex((m) => m.id === msgId && m.role === 'user');
  if (idx < 0) return;
  const target = uiMessages[idx];
  const promptText = target.text || '';
  const promptImage = target.image || null;
  if (!promptText && !promptImage) return;

  // 截斷該則提問與其後的回覆，並重建對齊的 llmHistory
  const priorMsgs = uiMessages.slice(0, idx);
  uiMessages = priorMsgs;
  llmHistory = [];
  for (const m of priorMsgs) {
    if (m.role === 'user') {
      llmHistory.push({
        role: 'user',
        text: m.text || '',
        image: m.image || undefined,
      });
    } else if (m.role === 'ai' && !m.failed && m.text) {
      llmHistory.push({
        role: 'assistant',
        text: m.text,
      });
    }
  }
  await sendUserMessage(promptText, promptImage ? { overrideImage: promptImage } : {});
}

function startNewChat() {
  if (isGenerating) stopGeneration();
  sessionId = createId();
  sessionLastSymbol = '';
  uiMessages = [];
  llmHistory = [];
  attachedImage = null;
  attachedText = null;
  editingTemplateId = null;
  activeTemplateCategory = 'pinned';
  templateSearchQuery = '';
  el.tplEditor.hidden = true;
  el.tplSearchInput.value = '';
  el.tplSearchClear.hidden = true;
  showComposerAlert('');
  renderAttachmentBar();
  renderMessages();
  void renderTemplatesList();
}

// ── 8. 內嵌常用範本與歷史紀錄抽屜 ────────────────────────────
function getCategoryMap(mode = activeMode) {
  return mode === 'pine' ? PINE_TEMPLATE_CATEGORIES : TEMPLATE_CATEGORIES;
}

function syncTemplateTabsUi() {
  const isPine = activeMode === 'pine';
  const catMap = getCategoryMap();
  const validTabs = new Set(['pinned', 'all', ...Object.keys(catMap).filter((k) => k !== 'custom')]);
  if (!validTabs.has(activeTemplateCategory)) {
    activeTemplateCategory = 'pinned';
  }

  // 動態同步上方「新增範本」分類下拉選單
  if (el.tplCategorySelect) {
    el.tplCategorySelect.hidden = false;
    const prevVal = el.tplCategorySelect.value;
    const desiredKeys = Object.keys(catMap);
    const curKeys = Array.from(el.tplCategorySelect.options).map((o) => o.value);
    if (desiredKeys.join(',') !== curKeys.join(',')) {
      el.tplCategorySelect.innerHTML = desiredKeys
        .map((k) => `<option value="${k}">${escapeHtml(catMap[k])}</option>`)
        .join('');
    }
    el.tplCategorySelect.value = catMap[prevVal] ? prevVal : 'custom';
  }

  if (el.tplOpts) {
    el.tplOpts.hidden = isPine;
  }
  for (const btn of el.tplTabs.querySelectorAll('.cp-tpl-tab')) {
    const cat = btn.dataset.tplCat;
    const tabMode = btn.dataset.tplMode || 'both';
    btn.hidden = tabMode !== 'both' && tabMode !== activeMode;
    const isActive = cat === activeTemplateCategory;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  }
}

function fillTemplateIntoInput(tpl) {
  el.tplEditor.hidden = true;
  el.promptInput.value = tpl.body;
  autoResizePrompt();
  el.promptInput.focus();
  const len = el.promptInput.value.length;
  el.promptInput.setSelectionRange(len, len);
}

async function executeTemplate(tpl) {
  if (isGenerating) return;
  el.tplEditor.hidden = true;
  const isCopilot = activeMode === 'copilot';

  // F3 前置動作 1：畫圖前先清除舊 AI 繪圖（只刪 AI 圖，不動使用者原圖）
  if (isCopilot && tpl.clearAiBefore && chartState.connected) {
    await execOnChart('clear_ai_drawings', {}).catch(() => {});
  }

  // F3 前置動作 2：執行前自動擷取圖表截圖
  let overrideImage = null;
  if (isCopilot && tpl.autoCapture) {
    showComposerAlert('');
    const res = await chrome.runtime.sendMessage({ type: 'CAPTURE_CHART' });
    if (!res?.ok || !res.dataUrl) {
      showComposerAlert(res?.error || '無法擷取圖表畫面，請確認 TradingView 圖表分頁已打開。');
      return;
    }
    overrideImage = await compressImageDataUrl(res.dataUrl);
  }

  await sendUserMessage(tpl.body, overrideImage ? { overrideImage } : {});

  // F3 後置動作 3：執行完畢後自動將 AI 繪圖存到本機
  if (isCopilot && tpl.autoSaveLocal && chartState.connected) {
    const res = await execOnChart('get_ai_drawings', {}).catch(() => null);
    const specs = res?.status === 'ok' ? (res.result?.specs || []) : [];
    if (specs.length > 0) {
      const sym = res.result.symbol || chartState.symbol;
      await saveLocalDrawingsForSymbol(sym, specs);
      await refreshLocalSavedDrawingsBadge();
      showDrawToast(`✓ 已自動將 ${specs.length} 個 AI 繪圖存到本機（${shortSymbol(sym)}）`, 'ok');
    }
  }
}

// F4：對話進行中於輸入框上方顯示釘選範本快捷列
async function renderPinnedBar() {
  if (!el.pinnedBar) return;
  if (uiMessages.length === 0) {
    el.pinnedBar.hidden = true;
    el.pinnedBar.innerHTML = '';
    return;
  }
  const list = await getTemplates(activeMode);
  const pinned = list.filter((t) => t.pinned);
  if (pinned.length === 0) {
    el.pinnedBar.hidden = true;
    el.pinnedBar.innerHTML = '';
    return;
  }

  el.pinnedBar.innerHTML = '';
  for (const tpl of pinned) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'cp-pinned-chip';
    chip.disabled = isGenerating;
    chip.title = tpl.body;
    chip.innerHTML = `<span class="cp-pinned-chip-star">★</span><span>${escapeHtml(tpl.name)}</span>`;
    chip.addEventListener('click', () => {
      void executeTemplate(tpl);
    });
    el.pinnedBar.appendChild(chip);
  }
  el.pinnedBar.hidden = false;
}

async function renderTemplatesList() {
  syncTemplateTabsUi();
  const list = await getTemplates(activeMode);
  const query = templateSearchQuery.trim().toLowerCase();
  const isPine = activeMode === 'pine';
  const catMap = getCategoryMap();

  const filtered = list.filter((tpl) => {
    if (activeTemplateCategory === 'pinned') {
      if (!tpl.pinned) return false;
    } else if (activeTemplateCategory !== 'all') {
      if (tpl.category !== activeTemplateCategory) return false;
    }
    if (!query) return true;
    const catLabel = catMap[tpl.category] || '';
    return (
      tpl.name.toLowerCase().includes(query) ||
      tpl.body.toLowerCase().includes(query) ||
      catLabel.toLowerCase().includes(query)
    );
  });

  el.tplList.innerHTML = '';
  if (list.length === 0) {
    el.tplList.innerHTML = '<div class="cp-empty-note">尚無範本，點擊右上角「+ 新增範本」建立專屬指令。</div>';
    void renderPinnedBar();
    return;
  }
  if (filtered.length === 0) {
    const emptyMsg = activeTemplateCategory === 'pinned' && !query
      ? '尚未釘選任何範本，可點擊範本旁的「☆」加入常用釘選。'
      : '找不到符合條件的範本，請調整分類頁籤或搜尋關鍵字。';
    el.tplList.innerHTML = `<div class="cp-empty-note">${emptyMsg}</div>`;
    void renderPinnedBar();
    return;
  }

  for (const tpl of filtered) {
    const item = document.createElement('div');
    item.className = 'cp-drawer-item cp-tpl-card';
    item.dataset.tplId = tpl.id;

    // 原地編輯模式：直接在該張卡片位置展開編輯輸入框
    if (editingTemplateId === tpl.id) {
      item.classList.remove('cp-tpl-card');
      const curCat = catMap[tpl.category] ? tpl.category : 'custom';
      const catOptionsHtml = Object.entries(catMap)
        .map(([k, label]) => `<option value="${k}" ${curCat === k ? 'selected' : ''}>${escapeHtml(label)}</option>`)
        .join('');
      const catSelectHtml = `<select class="cp-input cp-tpl-cat-select" data-ie-cat aria-label="範本分類">${catOptionsHtml}</select>`;
      const optsHtml = !isPine
        ? `<div class="cp-tpl-opts">
             <label class="cp-tpl-opt-check">
               <input type="checkbox" data-ie-clear ${tpl.clearAiBefore ? 'checked' : ''} />
               <span>執行前先清除舊 AI 繪圖</span>
             </label>
             <label class="cp-tpl-opt-check">
               <input type="checkbox" data-ie-capture ${tpl.autoCapture ? 'checked' : ''} />
               <span>執行前自動擷取圖表截圖</span>
             </label>
             <label class="cp-tpl-opt-check">
               <input type="checkbox" data-ie-save ${tpl.autoSaveLocal ? 'checked' : ''} />
               <span>執行後自動將 AI 繪圖存到本機</span>
             </label>
           </div>`
        : '';
      item.innerHTML = `
        <div class="cp-tpl-inline-edit">
          <div class="cp-tpl-editor-row">
            <input type="text" class="cp-input" data-ie-name value="${escapeHtml(tpl.name)}" placeholder="範本標題" />
            ${catSelectHtml}
          </div>
          <textarea class="cp-textarea" rows="4" data-ie-body placeholder="輸入要傳給 AI 的完整指令內容…">${escapeHtml(tpl.body)}</textarea>
          ${optsHtml}
          <div class="cp-tpl-editor-btns">
            <button type="button" class="cp-btn-ghost cp-btn-sm" data-ie-cancel>取消</button>
            <button type="button" class="cp-btn-primary cp-btn-sm" data-ie-submit>儲存變更</button>
          </div>
        </div>
      `;
      item.querySelector('[data-ie-cancel]').addEventListener('click', () => {
        editingTemplateId = null;
        void renderTemplatesList();
      });
      item.querySelector('[data-ie-submit]').addEventListener('click', async () => {
        const name = item.querySelector('[data-ie-name]').value.trim() || '自訂指令範本';
        const body = item.querySelector('[data-ie-body]').value.trim();
        if (!body) return;
        const catEl = item.querySelector('[data-ie-cat]');
        const category = catEl && catMap[catEl.value] ? catEl.value : 'custom';
        const clearAiBefore = !isPine && Boolean(item.querySelector('[data-ie-clear]')?.checked);
        const autoCapture = !isPine && Boolean(item.querySelector('[data-ie-capture]')?.checked);
        const autoSaveLocal = !isPine && Boolean(item.querySelector('[data-ie-save]')?.checked);
        const next = list.map((t) => (t.id === tpl.id
          ? { ...t, name, body, category, clearAiBefore, autoCapture, autoSaveLocal }
          : t));
        editingTemplateId = null;
        await saveTemplates(activeMode, next);
        await renderTemplatesList();
      });
      el.tplList.appendChild(item);
      requestAnimationFrame(() => {
        item.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        const nameInput = item.querySelector('[data-ie-name]');
        if (nameInput) nameInput.focus();
      });
      continue;
    }

    const catLabel = catMap[tpl.category] || '自訂';
    const badgeHtml = `<span class="cp-tpl-badge">${escapeHtml(catLabel)}</span>`;
    const optBadges = !isPine
      ? [
          tpl.clearAiBefore ? '<span class="cp-tpl-badge cp-tpl-badge-cap" title="執行前先清除舊 AI 繪圖">🧹 清舊圖</span>' : '',
          tpl.autoCapture ? '<span class="cp-tpl-badge cp-tpl-badge-cap" title="執行前自動擷取圖表畫面">📷 截圖</span>' : '',
          tpl.autoSaveLocal ? '<span class="cp-tpl-badge cp-tpl-badge-cap" title="執行後自動將 AI 繪圖存到本機">💾 存本機</span>' : '',
        ].join('')
      : '';
    item.innerHTML = `
      <div class="cp-tpl-drag-handle" title="拖曳調整排序" aria-label="拖曳調整排序">
        <svg viewBox="0 0 12 20" fill="currentColor" width="10" height="16" aria-hidden="true">
          <circle cx="3.5" cy="4" r="1.3"/><circle cx="8.5" cy="4" r="1.3"/>
          <circle cx="3.5" cy="10" r="1.3"/><circle cx="8.5" cy="10" r="1.3"/>
          <circle cx="3.5" cy="16" r="1.3"/><circle cx="8.5" cy="16" r="1.3"/>
        </svg>
      </div>
      <div class="cp-tpl-card-main">
        <div class="cp-drawer-item-top">
          <div class="cp-drawer-item-heading">
            <button type="button" class="cp-icon-btn cp-tpl-pin-btn ${tpl.pinned ? 'pinned' : ''}" data-pin-tpl="${tpl.id}" title="${tpl.pinned ? '取消釘選' : '釘選範本'}" aria-label="${tpl.pinned ? '取消釘選' : '釘選範本'}">${tpl.pinned ? '★' : '☆'}</button>
            <button type="button" class="cp-drawer-item-title cp-tpl-title-btn" data-run-tpl="${tpl.id}" title="${escapeHtml(tpl.name)}">${escapeHtml(tpl.name)}</button>
          </div>
          <div class="cp-drawer-item-acts">
            ${badgeHtml}${optBadges}
            <button type="button" class="cp-icon-btn" data-fill-tpl="${tpl.id}" title="填入輸入框微調" aria-label="填入輸入框微調">
              <svg viewBox="0 0 24 24" fill="none" width="14" height="14" aria-hidden="true">
                <path d="M12 3v11m0 0l-4-4m4 4l4-4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
                <path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            <button type="button" class="cp-icon-btn" data-edit-tpl="${tpl.id}" title="編輯範本" aria-label="編輯範本">
              <svg viewBox="0 0 24 24" fill="none" width="14" height="14" aria-hidden="true">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            <button type="button" class="cp-icon-btn" data-dup-tpl="${tpl.id}" title="複製範本" aria-label="複製範本">
              <svg viewBox="0 0 24 24" fill="none" width="14" height="14" aria-hidden="true">
                <rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.8"/>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
              </svg>
            </button>
            <button type="button" class="cp-icon-btn cp-icon-btn-danger" data-del-tpl="${tpl.id}" title="刪除範本" aria-label="刪除範本">
              <svg viewBox="0 0 24 24" fill="none" width="14" height="14" aria-hidden="true">
                <path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6h14z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
          </div>
        </div>
        <div class="cp-drawer-item-body">${escapeHtml(tpl.body)}</div>
      </div>
    `;

    // F9：左側垂直置中拖曳手把排序
    const handle = item.querySelector('.cp-tpl-drag-handle');
    handle.addEventListener('mousedown', () => { item.draggable = true; });
    handle.addEventListener('mouseup', () => { item.draggable = false; });
    item.addEventListener('dragstart', (e) => {
      draggingTemplateId = tpl.id;
      item.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', tpl.id);
      }
    });
    item.addEventListener('dragend', () => {
      item.draggable = false;
      draggingTemplateId = null;
      item.classList.remove('dragging');
      for (const elCard of el.tplList.querySelectorAll('.cp-tpl-card')) {
        elCard.classList.remove('cp-drag-over-top', 'cp-drag-over-bottom');
      }
    });
    item.addEventListener('dragover', (e) => {
      if (!draggingTemplateId || draggingTemplateId === tpl.id) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const rect = item.getBoundingClientRect();
      const isTopHalf = e.clientY < rect.top + rect.height / 2;
      item.classList.toggle('cp-drag-over-top', isTopHalf);
      item.classList.toggle('cp-drag-over-bottom', !isTopHalf);
    });
    item.addEventListener('dragleave', () => {
      item.classList.remove('cp-drag-over-top', 'cp-drag-over-bottom');
    });
    item.addEventListener('drop', async (e) => {
      e.preventDefault();
      const placeBefore = item.classList.contains('cp-drag-over-top');
      item.classList.remove('cp-drag-over-top', 'cp-drag-over-bottom');
      const sourceId = draggingTemplateId || e.dataTransfer?.getData('text/plain');
      if (!sourceId || sourceId === tpl.id) return;
      const fromIdx = list.findIndex((x) => x.id === sourceId);
      const targetIdx = list.findIndex((x) => x.id === tpl.id);
      if (fromIdx < 0 || targetIdx < 0) return;
      const next = [...list];
      const [moved] = next.splice(fromIdx, 1);
      let insertIdx = next.findIndex((x) => x.id === tpl.id);
      if (!placeBefore) insertIdx += 1;
      next.splice(insertIdx, 0, moved);
      await saveTemplates(activeMode, next);
      await renderTemplatesList();
    });

    item.querySelector(`[data-pin-tpl="${tpl.id}"]`).addEventListener('click', async () => {
      const next = list.map((x) => (x.id === tpl.id ? { ...x, pinned: !x.pinned } : x));
      await saveTemplates(activeMode, next);
      await renderTemplatesList();
    });
    item.querySelector(`[data-run-tpl="${tpl.id}"]`).addEventListener('click', () => {
      void executeTemplate(tpl);
    });
    item.querySelector(`[data-fill-tpl="${tpl.id}"]`).addEventListener('click', () => {
      fillTemplateIntoInput(tpl);
    });
    item.querySelector(`[data-edit-tpl="${tpl.id}"]`).addEventListener('click', () => {
      el.tplEditor.hidden = true;
      editingTemplateId = tpl.id;
      void renderTemplatesList();
    });
    item.querySelector(`[data-dup-tpl="${tpl.id}"]`).addEventListener('click', async () => {
      const copy = {
        ...tpl,
        id: `tpl_${createId()}`,
        name: `${tpl.name} (副本)`,
      };
      const idx = list.findIndex((x) => x.id === tpl.id);
      const next = [...list];
      next.splice(idx + 1, 0, copy);
      el.tplEditor.hidden = true;
      editingTemplateId = copy.id;
      await saveTemplates(activeMode, next);
      await renderTemplatesList();
    });
    item.querySelector(`[data-del-tpl="${tpl.id}"]`).addEventListener('click', async () => {
      const next = list.filter((x) => x.id !== tpl.id);
      await saveTemplates(activeMode, next);
      await renderTemplatesList();
    });
    el.tplList.appendChild(item);
  }
  void renderPinnedBar();
}

function inferSessionLastSymbol(s) {
  if (s?.lastSymbol) return String(s.lastSymbol).trim();
  const msgs = Array.isArray(s?.uiMessages) ? s.uiMessages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const tools = Array.isArray(msgs[i]?.tools) ? msgs[i].tools : [];
    for (let j = tools.length - 1; j >= 0; j -= 1) {
      const t = tools[j];
      const sym = t?.args?.symbol || t?.result?.symbol || t?.result?.newSymbol;
      if (typeof sym === 'string' && sym.trim()) return sym.trim();
    }
  }
  return '';
}

async function openHistoryDrawer() {
  historySearchQuery = '';
  historySymbolFilter = 'all';
  if (el.historySearchInput) el.historySearchInput.value = '';
  if (el.historySearchClear) el.historySearchClear.hidden = true;
  await renderHistoryList();
  el.historyDrawer.hidden = false;
}

async function renderHistoryList() {
  const sessions = await getSessions();
  const enriched = sessions.map((s) => {
    const lastSym = inferSessionLastSymbol(s);
    const shortSym = lastSym ? shortSymbol(lastSym) : '';
    return { s, lastSym, shortSym };
  });

  // 動態產生商品篩選膠囊（全部 + 各不重複商品）
  const uniqueSyms = [];
  const seenSyms = new Set();
  for (const item of enriched) {
    if (item.shortSym && !seenSyms.has(item.shortSym)) {
      seenSyms.add(item.shortSym);
      uniqueSyms.push(item.shortSym);
    }
  }
  if (historySymbolFilter !== 'all' && !seenSyms.has(historySymbolFilter)) {
    historySymbolFilter = 'all';
  }
  if (el.historySymChips) {
    if (uniqueSyms.length > 0) {
      el.historySymChips.hidden = false;
      el.historySymChips.innerHTML = [
        `<button type="button" class="cp-tpl-tab ${historySymbolFilter === 'all' ? 'active' : ''}" data-his-sym="all" role="tab" aria-selected="${historySymbolFilter === 'all'}">全部</button>`,
        ...uniqueSyms.map((sym) => {
          const active = historySymbolFilter === sym;
          return `<button type="button" class="cp-tpl-tab ${active ? 'active' : ''}" data-his-sym="${escapeHtml(sym)}" role="tab" aria-selected="${active}">${escapeHtml(sym)}</button>`;
        }),
      ].join('');
    } else {
      el.historySymChips.hidden = true;
      el.historySymChips.innerHTML = '';
    }
  }

  const query = historySearchQuery.trim().toLowerCase();
  const filtered = enriched.filter(({ s, lastSym, shortSym }) => {
    if (historySymbolFilter !== 'all' && shortSym !== historySymbolFilter) return false;
    if (!query) return true;
    const titleMatch = (s.title || '').toLowerCase().includes(query);
    const symMatch = lastSym.toLowerCase().includes(query) || shortSym.toLowerCase().includes(query);
    const modeMatch = (s.mode === 'pine' ? 'pine 工作室' : '圖表 copilot').includes(query);
    const msgMatch = Array.isArray(s.uiMessages) && s.uiMessages.some((m) => (m?.text || '').toLowerCase().includes(query));
    return titleMatch || symMatch || modeMatch || msgMatch;
  });

  el.historyList.innerHTML = '';
  if (sessions.length === 0) {
    el.historyList.innerHTML = '<div class="cp-empty-note">目前尚無儲存的對話紀錄。</div>';
    return;
  }
  if (filtered.length === 0) {
    el.historyList.innerHTML = '<div class="cp-empty-note">找不到符合條件的歷史對話，請調整商品篩選或搜尋關鍵字。</div>';
    return;
  }

  for (const { s, lastSym, shortSym } of filtered) {
    const item = document.createElement('div');
    item.className = 'cp-drawer-item';
    const dateStr = s.updatedAt ? new Date(s.updatedAt).toLocaleString('zh-TW', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    const symMeta = shortSym ? ` · ${escapeHtml(shortSym)}` : '';
    item.innerHTML = `
      <div class="cp-drawer-item-top">
        <span class="cp-drawer-item-title">${escapeHtml(s.title || '未命名對話')}</span>
        <div class="cp-drawer-item-acts">
          <button type="button" class="cp-btn-ghost cp-btn-sm" data-load-ses="${s.id}">開啟</button>
          <button type="button" class="cp-icon-btn" data-del-ses="${s.id}" title="刪除">🗑</button>
        </div>
      </div>
      <div class="cp-drawer-item-body">${s.mode === 'pine' ? 'Pine 工作室' : '圖表 Copilot'}${symMeta} · ${escapeHtml(dateStr)}</div>
    `;
    item.querySelector(`[data-load-ses="${s.id}"]`).addEventListener('click', async () => {
      if (isGenerating) stopGeneration();
      sessionId = s.id;
      sessionLastSymbol = lastSym;
      activeMode = s.mode === 'pine' ? 'pine' : 'copilot';
      uiMessages = Array.isArray(s.uiMessages) ? s.uiMessages : [];
      llmHistory = Array.isArray(s.llmHistory) ? s.llmHistory : [];
      el.historyDrawer.hidden = true;
      renderWelcomeAndMode();
      renderMessages();
      scrollToBottom(true);

      // 自動切換回該歷史對話最後使用的商品
      if (lastSym) {
        await refreshChartContext();
        if (chartState.connected && chartState.symbol !== lastSym) {
          const res = await execOnChart('change_symbol', { symbol: lastSym }).catch(() => null);
          if (res?.status === 'ok') {
            await refreshChartContext();
            showDrawToast(`✓ 已自動切換回該對話最後商品：${shortSymbol(lastSym)}`, 'ok');
          }
        }
      }
    });
    item.querySelector(`[data-del-ses="${s.id}"]`).addEventListener('click', async () => {
      await deleteSession(s.id);
      if (s.id === sessionId) startNewChat();
      await renderHistoryList();
    });
    el.historyList.appendChild(item);
  }
}

// ── 9. 中文語音輸入 (Web Speech API) ─────────────────────────
function toggleVoiceInput() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    showComposerAlert('此瀏覽器環境不支援原生語音辨識。');
    return;
  }
  if (isListening && speechRec) {
    speechRec.stop();
    return;
  }

  showComposerAlert('');
  speechRec = new SpeechRecognition();
  speechRec.lang = 'zh-TW';
  speechRec.interimResults = true;
  speechRec.continuous = false;

  const baseText = el.promptInput.value.trim();

  speechRec.onstart = () => {
    isListening = true;
    el.voiceBtn.classList.add('listening');
    el.voiceBtn.title = '正在聆聽…點擊即可停止';
  };

  speechRec.onresult = (event) => {
    let transcript = '';
    for (let i = 0; i < event.results.length; i++) {
      transcript += event.results[i][0].transcript;
    }
    el.promptInput.value = baseText ? `${baseText} ${transcript}` : transcript;
    autoResizePrompt();
  };

  speechRec.onerror = (event) => {
    if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
      showComposerAlert('需要麥克風權限，正在為您開啟授權頁面…');
      chrome.runtime.sendMessage({ type: 'OPEN_MIC_PERMISSION' }).catch(() => {});
    } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
      showComposerAlert(`語音辨識錯誤：${event.error}`);
    }
  };

  speechRec.onend = () => {
    isListening = false;
    el.voiceBtn.classList.remove('listening');
    el.voiceBtn.title = '中文語音輸入';
  };

  try {
    speechRec.start();
  } catch (_) {}
}

// ── 10. 事件綁定與初始化 ─────────────────────────────────────
function bindEvents() {
  // 極簡模式與主題切換
  el.minimalToggleBtn?.addEventListener('click', () => void handleToggleMinimalMode());
  el.themeToggleBtn.addEventListener('click', () => void handleToggleTheme());

  // AI 繪圖工具列
  el.saveTvBtn.addEventListener('click', () => void handleSaveToTvCloud());
  el.saveLocalBtn.addEventListener('click', () => void handleSaveToLocal());
  el.loadLocalBtn.addEventListener('click', () => void handleLoadFromLocal());
  el.clearAiBtn.addEventListener('click', () => void handleClearAiDrawings());
  el.drawToast.addEventListener('click', () => {
    el.drawToast.hidden = true;
  });

  // 設定彈窗（API 連線 ＋ 外觀與個人設定）
  el.apiPillBtn.addEventListener('click', () => openSettingsModal('api'));
  el.openSettingsBtn.addEventListener('click', () => openSettingsModal('api'));
  el.calloutOpenApi.addEventListener('click', () => openSettingsModal('api'));
  el.profileBtn.addEventListener('click', () => openSettingsModal('personal'));
  el.settingsCloseBtn.addEventListener('click', closeSettingsModal);
  el.settingsModal.addEventListener('click', (e) => {
    if (e.target === el.settingsModal) closeSettingsModal();
  });

  el.stabApi.addEventListener('click', () => switchSettingsTab('api'));
  el.stabPersonal.addEventListener('click', () => switchSettingsTab('personal'));

  // 對話框字體大小即時預覽
  el.chatFontPresets.querySelectorAll('.cp-font-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!draftPersonal) return;
      draftPersonal.chatFontSize = Number(btn.dataset.size) || 13;
      renderPersonalSettingsDraft();
    });
  });

  el.chatFontSlider.addEventListener('input', () => {
    if (!draftPersonal) return;
    draftPersonal.chatFontSize = Number(el.chatFontSlider.value) || 13;
    renderPersonalSettingsDraft();
  });

  // 介面字體大小即時預覽
  el.uiFontPresets.querySelectorAll('.cp-font-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!draftPersonal) return;
      draftPersonal.uiFontSize = Number(btn.dataset.size) || 12;
      renderPersonalSettingsDraft();
    });
  });

  el.uiFontSlider.addEventListener('input', () => {
    if (!draftPersonal) return;
    draftPersonal.uiFontSize = Number(el.uiFontSlider.value) || 12;
    renderPersonalSettingsDraft();
  });

  // 主色切換（預設色塊／自訂調色盤／還原預設藍）
  el.accentColors.querySelectorAll('.cp-color-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!draftPersonal) return;
      draftPersonal.accentColor = safeAvatarColor(btn.dataset.accent);
      renderPersonalSettingsDraft();
    });
  });

  el.accentCustom.addEventListener('input', () => {
    if (!draftPersonal) return;
    draftPersonal.accentColor = safeAvatarColor(el.accentCustom.value);
    renderPersonalSettingsDraft();
  });

  el.accentResetBtn.addEventListener('click', () => {
    if (!draftPersonal) return;
    draftPersonal.accentColor = '#2962ff';
    renderPersonalSettingsDraft();
  });

  // 重新開啟新手引導精靈
  el.replayOnboardingBtn.addEventListener('click', () => {
    closeSettingsModal();
    openOnboarding();
  });

  // 新手引導精靈事件
  el.obNameInput.addEventListener('input', () => {
    if (!obDraft) return;
    obDraft.userName = el.obNameInput.value.slice(0, 30);
  });

  el.obChatFontPresets.querySelectorAll('.cp-font-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!obDraft) return;
      obDraft.chatFontSize = Number(btn.dataset.size) || 13;
      renderOnboardingStep1();
    });
  });

  el.obUiFontPresets.querySelectorAll('.cp-font-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!obDraft) return;
      obDraft.uiFontSize = Number(btn.dataset.size) || 12;
      renderOnboardingStep1();
    });
  });

  el.obAccentColors.querySelectorAll('.cp-color-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!obDraft) return;
      obDraft.accentColor = safeAvatarColor(btn.dataset.accent);
      renderOnboardingStep1();
    });
  });
  if (el.obAvatarEmojis) {
    el.obAvatarEmojis.querySelectorAll('.cp-emoji-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!obDraft) return;
        obDraft.avatarTouched = true;
        const type = btn.dataset.avatarType;
        if (type === 'image' && btn.dataset.avatarSrc) {
          obDraft.userAvatar = { type: 'image', value: btn.dataset.avatarSrc, color: obDraft.userAvatar?.color || '#2962ff' };
        } else if (type === 'emoji') {
          obDraft.userAvatar = { type: 'emoji', value: btn.dataset.emoji || '📈', color: obDraft.userAvatar?.color || '#2962ff' };
        } else {
          obDraft.userAvatar = { type: 'initial', value: '', color: obDraft.userAvatar?.color || '#2962ff' };
        }
        renderOnboardingStep1();
      });
    });
  }

  el.obProviderTabs.querySelectorAll('.cp-provider-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncOnboardingApiDraft();
      renderOnboardingProvider(btn.dataset.provider);
    });
  });

  el.obToggleKeyVis.addEventListener('click', () => {
    const isPwd = el.obApiKeyInput.type === 'password';
    el.obApiKeyInput.type = isPwd ? 'text' : 'password';
    el.obToggleKeyVis.textContent = isPwd ? '隱藏' : '顯示';
  });

  el.obNextBtn.addEventListener('click', () => void handleOnboardingNext());
  el.obBackBtn.addEventListener('click', () => {
    syncOnboardingApiDraft();
    renderOnboardingStep1();
    setOnboardingStep(1);
  });
  el.obTestBtn.addEventListener('click', () => void handleOnboardingTestApi());
  el.obFinishBtn.addEventListener('click', () => void handleOnboardingFinish());
  el.obSkipBtn.addEventListener('click', () => void handleOnboardingSkip());
  el.obLaterBtn.addEventListener('click', () => void handleOnboardingSkip());

  // 使用者稱呼即時預覽
  el.userNameInput.addEventListener('input', () => {
    if (!draftPersonal) return;
    draftPersonal.userName = el.userNameInput.value.slice(0, 30);
    el.avatarPreviewName.textContent = getUserDisplayName(draftPersonal.userName);
    renderAvatarIntoElement(el.avatarPreview, draftPersonal.userAvatar, draftPersonal.userName);
  });

  // 頭像底色切換
  el.avatarColors.querySelectorAll('.cp-color-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!draftPersonal) return;
      const color = safeAvatarColor(btn.dataset.color);
      if (draftPersonal.userAvatar.type === 'image') {
        draftPersonal.userAvatar = { type: 'initial', value: '', color };
      } else {
        draftPersonal.userAvatar = { ...draftPersonal.userAvatar, color };
      }
      renderPersonalSettingsDraft();
    });
  });

  // 文字縮寫／內建 Emoji 頭像切換
  if (el.avatarColorCustom) {
    el.avatarColorCustom.addEventListener('input', () => {
      if (!draftPersonal) return;
      draftPersonal.userAvatar = {
        ...(draftPersonal.userAvatar || { type: 'initial', value: '' }),
        color: safeAvatarColor(el.avatarColorCustom.value),
      };
      renderPersonalSettingsDraft();
    });
  }

  el.avatarEmojis.querySelectorAll('.cp-emoji-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!draftPersonal) return;
      const color = safeAvatarColor(draftPersonal.userAvatar?.color);
      if (btn.dataset.avatarType === 'image' && btn.dataset.avatarSrc) {
        draftPersonal.userAvatar = { type: 'image', value: btn.dataset.avatarSrc, color };
      } else if (btn.dataset.avatarType === 'emoji' && btn.dataset.emoji) {
        draftPersonal.userAvatar = { type: 'emoji', value: btn.dataset.emoji, color };
      } else {
        draftPersonal.userAvatar = { type: 'initial', value: '', color };
      }
      renderPersonalSettingsDraft();
    });
  });

  // 自訂上傳頭像圖片（自動裁切置中壓縮至 128x128）
  el.avatarUploadBtn.addEventListener('click', () => el.avatarFileInput.click());
  el.avatarFileInput.addEventListener('change', () => {
    const file = el.avatarFileInput.files?.[0];
    el.avatarFileInput.value = '';
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = async () => {
      if (!draftPersonal || typeof reader.result !== 'string') return;
      const cropped = await cropAvatarImageToDataUrl(reader.result, 128);
      draftPersonal.userAvatar = {
        type: 'image',
        value: cropped,
        color: safeAvatarColor(draftPersonal.userAvatar?.color),
      };
      renderPersonalSettingsDraft();
    };
    reader.readAsDataURL(file);
  });

  // 還原預設頭像
  el.avatarResetBtn.addEventListener('click', () => {
    if (!draftPersonal) return;
    draftPersonal.userAvatar = { type: 'initial', value: '', color: '#2962ff' };
    renderPersonalSettingsDraft();
  });

  el.providerTabs.querySelectorAll('.cp-provider-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      syncCurrentProviderDraftFromInputs();
      renderSettingsModalProvider(btn.dataset.provider);
    });
  });

  el.protocolSelect.addEventListener('change', updateResolvedUrlPreview);
  el.baseUrlInput.addEventListener('input', updateResolvedUrlPreview);
  el.modelInput.addEventListener('input', updateResolvedUrlPreview);

  el.resetUrlBtn.addEventListener('click', () => {
    const preset = PROVIDER_PRESETS[draftApiConfig?.activeProvider] || PROVIDER_PRESETS.custom;
    el.baseUrlInput.value = preset.defaultBaseUrl;
    el.protocolSelect.value = preset.protocol;
    updateResolvedUrlPreview();
  });

  el.toggleKeyVis.addEventListener('click', () => {
    const isPwd = el.apiKeyInput.type === 'password';
    el.apiKeyInput.type = isPwd ? 'text' : 'password';
    el.toggleKeyVis.textContent = isPwd ? '隱藏' : '顯示';
  });

  el.tempSlider.addEventListener('input', () => {
    el.tempVal.textContent = Number(el.tempSlider.value).toFixed(1);
  });

  el.testApiBtn.addEventListener('click', () => void handleTestApi());
  el.saveApiBtn.addEventListener('click', () => void handleSaveApi());

  // 模式切換（若目前已有對話，點擊任一模式頁籤皆如同開啟新對話並顯示範本首頁）
  function switchModeTab(mode) {
    const modeChanged = activeMode !== mode;
    const inConversation = uiMessages.length > 0 || isGenerating;
    if (!modeChanged && !inConversation) return;

    if (modeChanged) {
      activeMode = mode;
      void savePreferences({ defaultMode: mode });
    }
    if (inConversation) {
      startNewChat();
    }
    if (modeChanged) {
      renderWelcomeAndMode();
    }
  }
  el.tabCopilot.addEventListener('click', () => switchModeTab('copilot'));
  el.tabPine.addEventListener('click', () => switchModeTab('pine'));

  // 新對話、範本、歷史紀錄
  el.newChatBtn.addEventListener('click', startNewChat);
  el.tplTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.cp-tpl-tab');
    if (!btn) return;
    activeTemplateCategory = btn.dataset.tplCat || 'all';
    void renderTemplatesList();
  });
  el.tplSearchInput.addEventListener('input', () => {
    templateSearchQuery = el.tplSearchInput.value;
    el.tplSearchClear.hidden = !templateSearchQuery;
    void renderTemplatesList();
  });
  el.tplSearchClear.addEventListener('click', () => {
    templateSearchQuery = '';
    el.tplSearchInput.value = '';
    el.tplSearchClear.hidden = true;
    el.tplSearchInput.focus();
    void renderTemplatesList();
  });
  el.resetTplBtn.addEventListener('click', async () => {
    const modeLabel = activeMode === 'pine' ? 'Pine 工作室' : '圖表 Copilot';
    if (!confirm(`確定要還原「${modeLabel}」的內建預設範本嗎？（您自訂新增的範本會保留）`)) return;
    await restoreDefaultTemplates(activeMode);
    await renderTemplatesList();
    showDrawToast('✓ 已還原內建預設範本（已保留自訂項目）', 'ok');
  });
  el.addTplBtn.addEventListener('click', () => {
    const hadInlineEdit = Boolean(editingTemplateId);
    editingTemplateId = null;
    if (hadInlineEdit) void renderTemplatesList();
    syncTemplateTabsUi();
    const catMap = getCategoryMap();
    el.tplNameInput.value = '';
    el.tplCategorySelect.value = catMap[activeTemplateCategory] && activeTemplateCategory !== 'custom'
      ? activeTemplateCategory
      : 'custom';
    el.tplBodyInput.value = el.promptInput.value.trim();
    el.tplOptClear.checked = false;
    el.tplOptCapture.checked = false;
    el.tplOptSave.checked = false;
    el.tplEditor.hidden = false;
    el.tplNameInput.focus();
  });
  el.tplCancelBtn.addEventListener('click', () => { el.tplEditor.hidden = true; });
  el.tplSaveBtn.addEventListener('click', async () => {
    const name = el.tplNameInput.value.trim() || '自訂指令範本';
    const body = el.tplBodyInput.value.trim();
    const isPine = activeMode === 'pine';
    const catMap = getCategoryMap();
    const category = catMap[el.tplCategorySelect.value] ? el.tplCategorySelect.value : 'custom';
    const clearAiBefore = !isPine && el.tplOptClear.checked;
    const autoCapture = !isPine && el.tplOptCapture.checked;
    const autoSaveLocal = !isPine && el.tplOptSave.checked;
    if (!body) return;
    const list = await getTemplates(activeMode);
    let next;
    if (editingTemplateId) {
      next = list.map((t) => (t.id === editingTemplateId
        ? { ...t, name, body, category, clearAiBefore, autoCapture, autoSaveLocal }
        : t));
    } else {
      next = [{
        id: `tpl_${createId()}`,
        name,
        body,
        category,
        pinned: false,
        clearAiBefore,
        autoCapture,
        autoSaveLocal,
      }, ...list];
    }
    await saveTemplates(activeMode, next);
    el.tplEditor.hidden = true;
    await renderTemplatesList();
  });

  el.historyBtn.addEventListener('click', () => void openHistoryDrawer());
  el.closeHistoryBtn.addEventListener('click', () => { el.historyDrawer.hidden = true; });
  if (el.historySymChips) {
    el.historySymChips.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-his-sym]');
      if (!btn) return;
      historySymbolFilter = btn.getAttribute('data-his-sym') || 'all';
      void renderHistoryList();
    });
  }
  if (el.historySearchInput) {
    el.historySearchInput.addEventListener('input', () => {
      historySearchQuery = el.historySearchInput.value;
      if (el.historySearchClear) el.historySearchClear.hidden = !historySearchQuery;
      void renderHistoryList();
    });
  }
  if (el.historySearchClear) {
    el.historySearchClear.addEventListener('click', () => {
      historySearchQuery = '';
      if (el.historySearchInput) {
        el.historySearchInput.value = '';
        el.historySearchInput.focus();
      }
      el.historySearchClear.hidden = true;
      void renderHistoryList();
    });
  }
  el.clearHistoryBtn.addEventListener('click', async () => {
    if (confirm('確定要清空所有本機歷史對話紀錄嗎？')) {
      await clearAllSessions();
      startNewChat();
      await renderHistoryList();
    }
  });

  // 圖表狀態列與多圖表切換
  el.reconnectBtn.addEventListener('click', async () => {
    el.chartLabel.textContent = '正在重新連線…';
    await chrome.runtime.sendMessage({ type: 'PANEL_RECONNECT' });
    setTimeout(() => void refreshChartContext(), 1800);
  });

  el.chartPickerBtn.addEventListener('click', () => {
    if (chartState.charts.length <= 1) return;
    const willOpen = el.chartMenu.hidden;
    if (!willOpen) {
      el.chartMenu.hidden = true;
      return;
    }
    el.chartMenu.innerHTML = chartState.charts
      .map(
        (c) => `
          <button type="button" class="cp-chart-menu-item${c.is_active ? ' active' : ''}" data-pane-idx="${c.index}">
            <span>${escapeHtml(c.symbol || `圖表 ${c.index + 1}`)}</span>
            <span>${escapeHtml(c.interval || '')}</span>
          </button>
        `
      )
      .join('');
    el.chartMenu.querySelectorAll('[data-pane-idx]').forEach((b) => {
      b.addEventListener('click', async () => {
        const idx = Number(b.dataset.paneIdx);
        el.chartMenu.hidden = true;
        await execOnChart('set_active_chart', { index: idx });
        await refreshChartContext();
      });
    });
    el.chartMenu.hidden = false;
  });

  // 擷取圖表視覺分析與逐字稿模式
  el.captureBtn.addEventListener('click', async () => {
    showComposerAlert('');
    el.captureBtn.disabled = true;
    const res = await chrome.runtime.sendMessage({ type: 'CAPTURE_CHART' });
    el.captureBtn.disabled = false;
    if (!res?.ok || !res.dataUrl) {
      showComposerAlert(res?.error || '無法擷取圖表畫面，請確認 TradingView 圖表分頁已打開。');
      return;
    }
    attachedImage = await compressImageDataUrl(res.dataUrl);
    renderAttachmentBar();
    if (!el.promptInput.value.trim()) {
      el.promptInput.value = '請結合這張圖表截圖與 K 線數據，分析目前的趨勢結構、關鍵支撐壓力位與交易規劃。';
      autoResizePrompt();
    }
    el.promptInput.focus();
  });

  el.transcriptBtn.addEventListener('click', () => setTranscriptMode(!transcriptMode));
  el.transcriptExit.addEventListener('click', () => setTranscriptMode(false));

  // 附加檔案、剪貼簿貼圖／長文與語音輸入
  el.attachBtn.addEventListener('click', () => el.fileInput.click());
  el.fileInput.addEventListener('change', async () => {
    const file = el.fileInput.files?.[0];
    el.fileInput.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      showComposerAlert('請選擇圖片檔案。');
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      attachedImage = await compressImageDataUrl(String(reader.result));
      renderAttachmentBar();
    };
    reader.readAsDataURL(file);
  });

  el.voiceBtn.addEventListener('click', toggleVoiceInput);

  el.promptInput.addEventListener('input', autoResizePrompt);
  el.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!isGenerating) void sendUserMessage();
    }
  });

  el.promptInput.addEventListener('paste', (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imgItem = items.find((it) => it.type.startsWith('image/'));
    if (imgItem) {
      const file = imgItem.getAsFile();
      if (file) {
        e.preventDefault();
        const reader = new FileReader();
        reader.onload = async () => {
          attachedImage = await compressImageDataUrl(String(reader.result));
          renderAttachmentBar();
        };
        reader.readAsDataURL(file);
        return;
      }
    }

    const text = e.clipboardData?.getData('text') || '';
    if (transcriptMode && text.trim().length >= 160) {
      e.preventDefault();
      attachedText = text.trim();
      renderAttachmentBar();
      return;
    }
    if (!attachedText && text.length > 1200) {
      e.preventDefault();
      attachedText = text;
      renderAttachmentBar();
    }
  });

  el.sendBtn.addEventListener('click', () => {
    if (isGenerating) stopGeneration();
    else void sendUserMessage();
  });

  // 訊息區委派點擊：存成範本、複製整則訊息、重新生成、複製程式碼、載入至編輯器、展開／收合執行細節
  el.messages.addEventListener('click', async (e) => {
    const symLink = e.target.closest('[data-tv-symbol]');
    if (symLink) {
      e.preventDefault();
      const symbol = symLink.getAttribute('data-tv-symbol');
      const res = await execOnChart('change_symbol', { symbol });
      if (res.status === 'error') {
        showDrawToast(`切換失敗：${res.result?.error || symbol}`, 'warn');
      } else {
        showDrawToast(`已切換到 ${symLink.textContent}`, 'ok');
        void refreshChartContext();
      }
      return;
    }
    const saveMsgTplBtn = e.target.closest('[data-save-msg-tpl]');
    if (saveMsgTplBtn) {
      const id = saveMsgTplBtn.getAttribute('data-save-msg-tpl');
      const msg = uiMessages.find((m) => m.id === id);
      const body = (msg?.text || '').trim();
      if (!body) return;
      const list = await getTemplates(activeMode);
      const exists = list.find((t) => t.body.trim() === body);
      if (exists) {
        saveMsgTplBtn.innerHTML = ICON_MSG_CHECK;
        saveMsgTplBtn.classList.add('done');
        showDrawToast(`此指令已存在於範本：「${exists.name}」`, 'warn');
        setTimeout(() => {
          saveMsgTplBtn.innerHTML = ICON_MSG_SAVE;
          saveMsgTplBtn.classList.remove('done');
        }, 1500);
        return;
      }
      const firstLine = body.split(/\r?\n/)[0].trim();
      const autoTitle = firstLine.length > 20 ? `${firstLine.slice(0, 20)}…` : firstLine;
      const next = [{
        id: `tpl_${createId()}`,
        name: autoTitle || '自訂指令範本',
        body,
        category: 'custom',
        pinned: false,
      }, ...list];
      await saveTemplates(activeMode, next);
      await renderTemplatesList();
      saveMsgTplBtn.innerHTML = ICON_MSG_CHECK;
      saveMsgTplBtn.classList.add('done');
      showDrawToast(`✓ 已存成常用範本：「${autoTitle}」`, 'ok');
      setTimeout(() => {
        saveMsgTplBtn.innerHTML = ICON_MSG_SAVE;
        saveMsgTplBtn.classList.remove('done');
      }, 1500);
      return;
    }

    const copyMsgBtn = e.target.closest('[data-copy-msg]');
    if (copyMsgBtn) {
      const id = copyMsgBtn.getAttribute('data-copy-msg');
      const msg = uiMessages.find((m) => m.id === id);
      const text = (msg?.text || '').trim();
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        copyMsgBtn.innerHTML = ICON_MSG_CHECK;
        copyMsgBtn.classList.add('done');
        setTimeout(() => {
          copyMsgBtn.innerHTML = ICON_MSG_COPY;
          copyMsgBtn.classList.remove('done');
        }, 1500);
      } catch {
        showDrawToast('無法存取剪貼簿，請手動選取複製。', 'err');
      }
      return;
    }

    const regenMsgBtn = e.target.closest('[data-regen-msg]');
    if (regenMsgBtn) {
      const id = regenMsgBtn.getAttribute('data-regen-msg');
      if (id) void regenerateFromUserMessage(id);
      return;
    }

    const toggleBtn = e.target.closest('[data-toggle-details]');
    if (toggleBtn) {
      const id = toggleBtn.getAttribute('data-toggle-details');
      const msg = uiMessages.find((m) => m.id === id);
      if (msg) {
        msg.showDetails = !msg.showDetails;
        renderMessages();
      }
      return;
    }

    const copyBtn = e.target.closest('.cp-copy-code-btn');
    if (copyBtn) {
      const code = decodeURIComponent(copyBtn.getAttribute('data-code') || '');
      try {
        await navigator.clipboard.writeText(code);
        const orig = copyBtn.textContent;
        copyBtn.textContent = '✓ 已複製';
        setTimeout(() => { copyBtn.textContent = orig; }, 1600);
      } catch (_) {}
      return;
    }

    const loadBtn = e.target.closest('.cp-load-pine-btn');
    if (loadBtn) {
      const code = decodeURIComponent(loadBtn.getAttribute('data-code') || '');
      const card = loadBtn.closest('.cp-pine-card');
      const statusBox = card?.querySelector('.cp-pine-status');
      loadBtn.disabled = true;
      loadBtn.textContent = '載入中…';
      if (statusBox) {
        statusBox.className = 'cp-pine-status';
        statusBox.textContent = '正在開啟新的 Pine 腳本並載入程式碼…';
      }

      const res = await execOnChart('load_pine', { code });
      loadBtn.disabled = false;
      if (res.status === 'ok' && res.result?.loaded) {
        loadBtn.textContent = '✓ 已載入';
        const errs = res.result?.errors || [];
        if (statusBox) {
          if (errs.length > 0) {
            statusBox.className = 'cp-pine-status err';
            statusBox.textContent = `已載入至新腳本，但偵測到 ${errs.length} 個語法紅字（第 ${errs[0].line} 行：${errs[0].message}）。`;
          } else {
            statusBox.className = 'cp-pine-status ok';
            statusBox.textContent =
              `✓ ${res.result?.note || '已開啟新的 Pine 腳本並載入程式碼！請按 Ctrl+S 命名儲存或點擊「加入圖表」。'}`;
          }
        }
        setTimeout(() => { loadBtn.textContent = '載入編輯器'; }, 2000);
      } else {
        loadBtn.textContent = '載入編輯器';
        if (statusBox) {
          statusBox.className = 'cp-pine-status err';
          statusBox.textContent = res.result?.error || '載入失敗，請確認已開啟 TradingView 圖表。';
        }
      }
    }
  });

  // 接收來自背景腳本的訊息（關閉面板、開啟 API 設定、麥克風授權完成）
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'SHOW_API_SETTINGS') {
      openSettingsModal();
    } else if (msg.type === 'MIC_PERMISSION_GRANTED') {
      showComposerAlert('');
      toggleVoiceInput();
    } else if (msg.type === 'CLOSE_SIDE_PANEL') {
      if (msg.windowId == null || msg.windowId === currentWindowId) {
        window.close();
      }
    }
  });

  chrome.tabs?.onActivated?.addListener(() => void refreshChartContext());
}

async function init() {
  const [savedTheme, savedApiCfg, savedPrefs, savedSessions] = await Promise.all([
    getTheme(),
    getApiConfig(),
    getPreferences(),
    getSessions(),
  ]);

  apiConfig = savedApiCfg;
  prefs = savedPrefs;
  activeMode = prefs.defaultMode || 'copilot';

  applyThemeToDom(savedTheme);
  applyFontSizesToDom(prefs.chatFontSize, prefs.uiFontSize);
  applyAccentColorToDom(prefs.accentColor);
  applyProfileToUi();
  applyMinimalModeToDom(prefs.minimalMode);
  updateHeaderApiStatus();
  if (el.settingsVersion) {
    const ver = chrome.runtime.getManifest?.()?.version || '1.5.0';
    el.settingsVersion.textContent = `v${ver}`;
  }
  bindEvents();
  updateSendButtonState();

  // 全新使用者自動啟動 2 步驟引導（先設定稱呼與文字大小，再引導設定 API）
  if (!prefs.onboardingDone) {
    const alreadyUsed = isEndpointConfigured(getActiveEndpoint(apiConfig)) || savedSessions.length > 0;
    if (alreadyUsed) {
      prefs = await savePreferences({ onboardingDone: true });
    } else {
      openOnboarding();
    }
  }

  // 通知背景腳本側邊欄已開啟
  chrome.windows?.getCurrent?.().then((win) => {
    currentWindowId = win?.id ?? null;
    chrome.runtime.sendMessage({ type: 'SIDE_PANEL_OPENED', windowId: currentWindowId }).catch(() => {});
  }).catch(() => {});

  window.addEventListener('pagehide', () => {
    if (isGenerating) stopGeneration();
    chrome.runtime.sendMessage({ type: 'SIDE_PANEL_CLOSED', windowId: currentWindowId }).catch(() => {});
  });

  await refreshChartContext();
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      void refreshChartContext();
    }
  }, 4000);
}

void init();
