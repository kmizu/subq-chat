const MAX_CONTEXT_TOKENS = 4_000_000;
const PRICE_INPUT_PER_M = 0.10;
const PRICE_CACHED_PER_M = 0.01;
const PRICE_OUTPUT_PER_M = 0.50;
const STORAGE_KEY = 'subq_4m_playground_v1';

const SYSTEM_PRESETS = {
  default: '',
  code: 'あなたはシニアソフトウェアエンジニアです。提供されたコードベースやログを正確に読み取り、ファイルパスや具体的な根拠を示しながら日本語でわかりやすく回答してください。',
  doc: 'あなたは精密なリサーチアナリストです。提供された長文ドキュメントの内容のみに基づいて事実を整理し、推測と本文記載事項を明確に分けて回答してください。',
  concise: '結論から簡潔に答えてください。箇条書きを活用し、余計な前置きは省いてください。',
};

const state = {
  models: [],
  model: 'subq-savant-latest',
  reasoningEffort: 'high',
  maxTokens: '',
  systemPrompt: '',
  enterToSend: false,
  theme: 'dark',
  sessions: [],
  activeSessionId: null,
  contextItems: [], // { id, name, kind: 'text'|'image'|'file_id'|'file_data', text?, dataUrl?, fileId?, mimeType?, bytes, estTokens, fileCount? }
  cloudFiles: [],
  lastRequestPayload: null,
  inspectorTab: 'curl',
  isStreaming: false,
  abortController: null,
  needleTokens: 200000,
};

// DOM refs
const $ = (id) => document.getElementById(id);
const els = {
  sidebar: $('sidebar'),
  toggleSidebarBtn: $('toggleSidebarBtn'),
  newChatBtn: $('newChatBtn'),
  modelSelect: $('modelSelect'),
  effortControl: $('effortControl'),
  maxTokensInput: $('maxTokensInput'),
  systemPromptInput: $('systemPromptInput'),
  dropzone: $('dropzone'),
  fileInput: $('fileInput'),
  clearContextBtn: $('clearContextBtn'),
  openFolderModalBtn: $('openFolderModalBtn'),
  openNeedleModalBtn: $('openNeedleModalBtn'),
  contextList: $('contextList'),
  cloudFilesList: $('cloudFilesList'),
  cloudFileCount: $('cloudFileCount'),
  refreshCloudFilesBtn: $('refreshCloudFilesBtn'),
  sessionList: $('sessionList'),
  sessionCount: $('sessionCount'),
  clearAllSessionsBtn: $('clearAllSessionsBtn'),
  resetChatBtn: $('resetChatBtn'),
  apiStatus: $('apiStatus'),
  apiStatusText: $('apiStatusText'),
  inspectorBtn: $('inspectorBtn'),
  exportBtn: $('exportBtn'),
  themeToggleBtn: $('themeToggleBtn'),
  activeModelLabel: $('activeModelLabel'),
  activeEffortLabel: $('activeEffortLabel'),
  meterTokens: $('meterTokens'),
  meterCost: $('meterCost'),
  meterFill: $('meterFill'),
  chatFeed: $('chatFeed'),
  welcomeState: $('welcomeState'),
  composerContextStrip: $('composerContextStrip'),
  promptInput: $('promptInput'),
  quickAttachBtn: $('quickAttachBtn'),
  enterToSendToggle: $('enterToSendToggle'),
  inputEstimate: $('inputEstimate'),
  sendBtn: $('sendBtn'),
  stopBtn: $('stopBtn'),
  folderModal: $('folderModal'),
  folderPathInput: $('folderPathInput'),
  folderMaxFiles: $('folderMaxFiles'),
  folderMaxMb: $('folderMaxMb'),
  folderModalStatus: $('folderModalStatus'),
  loadFolderConfirmBtn: $('loadFolderConfirmBtn'),
  needleModal: $('needleModal'),
  needleSizeControl: $('needleSizeControl'),
  needleDepthInput: $('needleDepthInput'),
  needleDepthLabel: $('needleDepthLabel'),
  needleSecretInput: $('needleSecretInput'),
  needleModalStatus: $('needleModalStatus'),
  generateNeedleBtn: $('generateNeedleBtn'),
  inspectorModal: $('inspectorModal'),
  inspectorCode: $('inspectorCode'),
  copyInspectorBtn: $('copyInspectorBtn'),
  toastContainer: $('toastContainer'),
};

// Utilities
function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function estimateTokens(text) {
  if (!text) return 0;
  const len = text.length;
  // Sample for very large strings so UI stays instant even at 10MB+
  if (len > 40000) {
    let nonAscii = 0;
    const sample = 20000;
    const step = Math.floor(len / sample);
    for (let i = 0; i < len; i += step) {
      if (text.charCodeAt(i) > 127) nonAscii++;
    }
    const nonAsciiRatio = nonAscii / (len / step);
    const nonAsciiChars = len * nonAsciiRatio;
    const asciiChars = len - nonAsciiChars;
    return Math.ceil(asciiChars / 4 + nonAsciiChars / 1.35);
  }
  let ascii = 0;
  let nonAscii = 0;
  for (let i = 0; i < len; i++) {
    if (text.charCodeAt(i) <= 127) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.35);
}

function formatNumber(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString('en-US');
}

function formatBytes(b) {
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${b} B`;
}

function computeCostUsd(usage) {
  if (!usage) return 0;
  const prompt = usage.prompt_tokens || 0;
  const cached = usage.prompt_tokens_details?.cached_tokens || 0;
  const uncachedPrompt = Math.max(0, prompt - cached);
  const completion = usage.completion_tokens || 0;
  return (
    (uncachedPrompt / 1_000_000) * PRICE_INPUT_PER_M +
    (cached / 1_000_000) * PRICE_CACHED_PER_M +
    (completion / 1_000_000) * PRICE_OUTPUT_PER_M
  );
}

function toast(msg, isError = false) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' err' : ''}`;
  el.textContent = msg;
  els.toastContainer.appendChild(el);
  setTimeout(() => el.remove(), 3600);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Lightweight safe Markdown renderer (zero dependencies)
function renderMarkdown(md) {
  if (!md) return '';
  const codeBlocks = [];
  let text = md.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push({ lang: lang || 'text', code: code.replace(/\n$/, '') });
    return `\u0000CODEBLOCK_${idx}\u0000`;
  });

  // Escape raw HTML
  text = escapeHtml(text);

  // Tables
  text = text.replace(
    /(^\|.+\|\n\|[ \t:|-]+\|\n(?:\|.+\|\n?)*)/gm,
    (tableBlock) => {
      const rows = tableBlock.trim().split('\n');
      if (rows.length < 2) return tableBlock;
      const parseRow = (r) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());
      const headers = parseRow(rows[0]);
      const bodyRows = rows.slice(2).map(parseRow);
      let html = '<table><thead><tr>';
      for (const h of headers) html += `<th>${renderInline(h)}</th>`;
      html += '</tr></thead><tbody>';
      for (const row of bodyRows) {
        html += '<tr>';
        for (let i = 0; i < headers.length; i++) {
          html += `<td>${renderInline(row[i] || '')}</td>`;
        }
        html += '</tr>';
      }
      html += '</tbody></table>';
      return html;
    }
  );

  // Process block-level lines
  const lines = text.split('\n');
  const out = [];
  let inUl = false;
  let inOl = false;
  let inQuote = false;

  const closeLists = () => {
    if (inUl) { out.push('</ul>'); inUl = false; }
    if (inOl) { out.push('</ol>'); inOl = false; }
    if (inQuote) { out.push('</blockquote>'); inQuote = false; }
  };

  for (const line of lines) {
    if (/^\u0000CODEBLOCK_\d+\u0000$/.test(line.trim())) {
      closeLists();
      out.push(line.trim());
      continue;
    }
    if (/^<table>/.test(line.trim())) {
      closeLists();
      out.push(line);
      continue;
    }
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      closeLists();
      const lvl = hMatch[1].length;
      out.push(`<h${lvl}>${renderInline(hMatch[2])}</h${lvl}>`);
      continue;
    }
    if (/^&gt;\s?/.test(line)) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inQuote) { out.push('<blockquote>'); inQuote = true; }
      out.push(`<p>${renderInline(line.replace(/^&gt;\s?/, ''))}</p>`);
      continue;
    } else if (inQuote) {
      out.push('</blockquote>');
      inQuote = false;
    }

    const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inUl) { out.push('<ul>'); inUl = true; }
      out.push(`<li>${renderInline(ulMatch[1])}</li>`);
      continue;
    }

    const olMatch = line.match(/^\s*\d+\.\s+(.+)$/);
    if (olMatch) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (!inOl) { out.push('<ol>'); inOl = true; }
      out.push(`<li>${renderInline(olMatch[1])}</li>`);
      continue;
    }

    if (/^---+$|^\*\*\*+$/.test(line.trim())) {
      closeLists();
      out.push('<hr />');
      continue;
    }

    if (!line.trim()) {
      closeLists();
      continue;
    }

    closeLists();
    out.push(`<p>${renderInline(line)}</p>`);
  }
  closeLists();

  let html = out.join('\n');
  html = html.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_, idxStr) => {
    const blk = codeBlocks[Number(idxStr)];
    const safeCode = escapeHtml(blk.code);
    return (
      `<div class="code-block">` +
      `<div class="code-block-header"><span>${escapeHtml(blk.lang)}</span>` +
      `<button type="button" class="text-btn copy-code-btn">Copy</button></div>` +
      `<pre><code>${safeCode}</code></pre></div>`
    );
  });
  return html;
}

function renderInline(str) {
  return str
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
}

// Sessions & Persistence
function getActiveSession() {
  return state.sessions.find((s) => s.id === state.activeSessionId) || state.sessions[0];
}

function createSession(title = 'New Chat') {
  const session = {
    id: uid(),
    title,
    createdAt: Date.now(),
    messages: [], // { id, role: 'user'|'assistant'|'error', content, reasoning?, encryptedReasoning?, attachments?, metrics? }
  };
  state.sessions.unshift(session);
  state.activeSessionId = session.id;
  saveState();
  renderSessions();
  renderChat();
  updateContextMeter();
  return session;
}

function saveState() {
  try {
    const compactSessions = state.sessions.slice(0, 20).map((s) => ({
      ...s,
      messages: s.messages.map((m) => ({
        ...m,
        // Avoid storing huge inline images in localStorage
        attachments: m.attachments?.map((a) => ({
          name: a.name,
          kind: a.kind,
          estTokens: a.estTokens,
        })),
      })),
    }));
    const data = {
      model: state.model,
      defaultLatestMigrated: true,
      reasoningEffort: state.reasoningEffort,
      maxTokens: state.maxTokens,
      systemPrompt: state.systemPrompt,
      enterToSend: state.enterToSend,
      theme: state.theme,
      activeSessionId: state.activeSessionId,
      sessions: compactSessions,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore quota errors
  }
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data.model) {
      state.model = !data.defaultLatestMigrated && data.model === 'subq-savant-1.4'
        ? 'subq-savant-latest'
        : data.model;
    }
    if (data.reasoningEffort) state.reasoningEffort = data.reasoningEffort;
    if (data.maxTokens !== undefined) state.maxTokens = data.maxTokens;
    if (data.systemPrompt !== undefined) state.systemPrompt = data.systemPrompt;
    if (typeof data.enterToSend === 'boolean') state.enterToSend = data.enterToSend;
    if (data.theme) state.theme = data.theme;
    if (Array.isArray(data.sessions) && data.sessions.length) {
      state.sessions = data.sessions;
      state.activeSessionId = data.activeSessionId || data.sessions[0].id;
    }
  } catch {
    // Ignore corrupt state
  }
}

// Context Meter
function calculateContextEstimate() {
  let tokens = estimateTokens(state.systemPrompt);
  for (const item of state.contextItems) {
    tokens += item.estTokens || 0;
  }
  const session = getActiveSession();
  if (session) {
    for (const m of session.messages) {
      if (m.role === 'user' || m.role === 'assistant') {
        tokens += estimateTokens(m.content || '');
      }
    }
  }
  tokens += estimateTokens(els.promptInput.value);
  return tokens;
}

function updateContextMeter() {
  const est = calculateContextEstimate();
  const pct = Math.min(100, (est / MAX_CONTEXT_TOKENS) * 100);
  const estCost = (est / 1_000_000) * PRICE_INPUT_PER_M;
  els.meterTokens.textContent = `${formatNumber(est)} / 4.00M tokens (${pct < 0.01 && est > 0 ? '<0.01' : pct.toFixed(2)}%)`;
  els.meterCost.textContent = `est. $${estCost.toFixed(4)}`;
  els.meterFill.style.width = `${Math.max(est > 0 ? 0.6 : 0, pct)}%`;

  const promptEst = estimateTokens(els.promptInput.value);
  els.inputEstimate.textContent = promptEst > 0 ? `~${formatNumber(promptEst)} tok` : '';
}

// Rendering
function renderHeaderLabels() {
  els.activeModelLabel.textContent = state.model;
  els.activeEffortLabel.textContent = `effort: ${state.reasoningEffort}`;
}

function renderContextItems() {
  if (!state.contextItems.length) {
    els.contextList.innerHTML = '<div class="empty-hint">まだコンテキストは空です</div>';
    els.composerContextStrip.hidden = true;
    els.composerContextStrip.innerHTML = '';
    updateContextMeter();
    return;
  }

  els.contextList.innerHTML = '';
  els.composerContextStrip.hidden = false;
  els.composerContextStrip.innerHTML = '';

  for (const item of state.contextItems) {
    const kindLabel =
      item.kind === 'image' ? 'IMG' : item.kind === 'file_id' ? 'CLOUD' : item.kind === 'file_data' ? 'FILE' : 'TEXT';
    const metaText =
      item.kind === 'file_id'
        ? `${item.fileId.slice(0, 14)}…`
        : `${formatBytes(item.bytes || 0)}${item.estTokens ? ` · ~${formatNumber(item.estTokens)} tok` : ''}`;

    const row = document.createElement('div');
    row.className = 'context-item';
    row.innerHTML = `
      <div class="context-item-info">
        <div class="context-item-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
        <div class="context-item-meta">
          <span class="kind-pill ${item.kind === 'file_id' ? 'cloud' : ''}">${kindLabel}</span>
          <span>${escapeHtml(metaText)}</span>
        </div>
      </div>
      <button type="button" class="icon-btn icon-btn-xs" title="削除">&times;</button>
    `;
    row.querySelector('button').addEventListener('click', () => {
      state.contextItems = state.contextItems.filter((x) => x.id !== item.id);
      renderContextItems();
    });
    els.contextList.appendChild(row);

    const chip = document.createElement('span');
    chip.className = 'attach-chip';
    chip.innerHTML = `<span class="kind-pill ${item.kind === 'file_id' ? 'cloud' : ''}">${kindLabel}</span> ${escapeHtml(item.name)}`;
    els.composerContextStrip.appendChild(chip);
  }

  updateContextMeter();
}

function renderSessions() {
  els.sessionCount.textContent = String(state.sessions.length);
  els.sessionList.innerHTML = '';
  for (const s of state.sessions) {
    const item = document.createElement('div');
    item.className = `session-item${s.id === state.activeSessionId ? ' active' : ''}`;
    item.innerHTML = `
      <span class="session-title">${escapeHtml(s.title)}</span>
      <button type="button" class="icon-btn icon-btn-xs" title="セッション削除">&times;</button>
    `;
    item.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      state.activeSessionId = s.id;
      saveState();
      renderSessions();
      renderChat();
      updateContextMeter();
    });
    item.querySelector('button').addEventListener('click', () => {
      state.sessions = state.sessions.filter((x) => x.id !== s.id);
      if (!state.sessions.length) {
        createSession();
      } else if (state.activeSessionId === s.id) {
        state.activeSessionId = state.sessions[0].id;
        saveState();
        renderSessions();
        renderChat();
      } else {
        saveState();
        renderSessions();
      }
      updateContextMeter();
    });
    els.sessionList.appendChild(item);
  }
}

function renderCloudFiles() {
  els.cloudFileCount.textContent = String(state.cloudFiles.length);
  if (!state.cloudFiles.length) {
    els.cloudFilesList.innerHTML = '<div class="empty-hint">クラウドファイルはありません</div>';
    return;
  }
  els.cloudFilesList.innerHTML = '';
  for (const f of state.cloudFiles) {
    const row = document.createElement('div');
    row.className = 'cloud-file-item';
    row.innerHTML = `
      <div class="context-item-info">
        <div class="context-item-name" title="${escapeHtml(f.filename || f.id)}">${escapeHtml(f.filename || f.id)}</div>
        <div class="context-item-meta">${formatBytes(f.bytes || 0)} · ${escapeHtml(f.status || 'ready')}</div>
      </div>
      <div style="display:flex;gap:2px;">
        <button type="button" class="text-btn add-cloud-btn">添付</button>
        <button type="button" class="icon-btn icon-btn-xs del-cloud-btn" title="クラウドから削除">&times;</button>
      </div>
    `;
    row.querySelector('.add-cloud-btn').addEventListener('click', () => {
      if (state.contextItems.some((c) => c.fileId === f.id)) {
        toast('すでにコンテキストに添付されています');
        return;
      }
      state.contextItems.push({
        id: uid(),
        name: f.filename || f.id,
        kind: 'file_id',
        fileId: f.id,
        bytes: f.bytes || 0,
        estTokens: Math.ceil((f.bytes || 0) / 4),
      });
      renderContextItems();
      toast(`"${f.filename || f.id}" をコンテキストに追加しました`);
    });
    row.querySelector('.del-cloud-btn').addEventListener('click', async () => {
      try {
        const res = await fetch(`/api/files/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(await res.text());
        state.cloudFiles = state.cloudFiles.filter((x) => x.id !== f.id);
        state.contextItems = state.contextItems.filter((x) => x.fileId !== f.id);
        renderCloudFiles();
        renderContextItems();
        toast('クラウドファイルを削除しました');
      } catch (err) {
        toast(`削除失敗: ${err.message}`, true);
      }
    });
    els.cloudFilesList.appendChild(row);
  }
}

function createMessageElement(msg) {
  const row = document.createElement('div');
  row.className = `msg-row ${msg.role}`;
  row.dataset.msgId = msg.id;

  const roleLabel =
    msg.role === 'user' ? 'You' : msg.role === 'error' ? 'Error' : `${msg.model || state.model}`;

  const header = document.createElement('div');
  header.className = 'msg-header';
  const actionsHtml =
    msg.role === 'user'
      ? `<div class="msg-actions">
           <button type="button" class="msg-action-btn" data-action="rewind" title="この発言を入力欄に戻してここからやり直す">やり直す</button>
           <button type="button" class="msg-action-btn" data-action="delete" title="このメッセージを削除">削除</button>
         </div>`
      : `<div class="msg-actions">
           <button type="button" class="msg-action-btn" data-action="copy" title="回答テキストをコピー">コピー</button>
           <button type="button" class="msg-action-btn" data-action="regen" title="現在の設定で再生成">再生成</button>
           <button type="button" class="msg-action-btn" data-action="delete" title="このメッセージを削除">削除</button>
         </div>`;
  header.innerHTML = `<span class="msg-role">${escapeHtml(roleLabel)}</span>${actionsHtml}`;
  row.appendChild(header);

  const bubble = document.createElement('div');
  bubble.className = 'msg-bubble';

  if (msg.attachments?.length) {
    const attDiv = document.createElement('div');
    attDiv.className = 'msg-attachments';
    for (const a of msg.attachments) {
      if (a.kind === 'image' && a.dataUrl) {
        const img = document.createElement('img');
        img.className = 'attach-thumb';
        img.src = a.dataUrl;
        img.alt = a.name;
        attDiv.appendChild(img);
      } else {
        const chip = document.createElement('span');
        chip.className = 'attach-chip';
        chip.textContent = `${a.name}${a.estTokens ? ` (~${formatNumber(a.estTokens)} tok)` : ''}`;
        attDiv.appendChild(chip);
      }
    }
    bubble.appendChild(attDiv);
  }

  if (msg.role === 'assistant') {
    const reasoningBox = document.createElement('details');
    reasoningBox.className = 'reasoning-box';
    reasoningBox.hidden = !msg.thinking && !msg.reasoning && !msg.encryptedReasoning;
    reasoningBox.innerHTML = `
      <summary>
        <span class="thinking-pulse" ${msg.thinking ? '' : 'hidden'}></span>
        <span class="reasoning-label"></span>
      </summary>
      <div class="reasoning-content"></div>
    `;
    updateReasoningBox(reasoningBox, msg);
    bubble.appendChild(reasoningBox);

    const body = document.createElement('div');
    body.className = 'md-body';
    body.innerHTML = renderMarkdown(msg.content || (msg.thinking ? '' : ''));
    bubble.appendChild(body);
  } else if (msg.role === 'user') {
    const body = document.createElement('div');
    body.style.whiteSpace = 'pre-wrap';
    body.textContent = msg.content || '';
    bubble.appendChild(body);
  } else {
    const body = document.createElement('div');
    body.style.whiteSpace = 'pre-wrap';
    body.textContent = msg.content || '';
    bubble.appendChild(body);
  }

  row.appendChild(bubble);

  if (msg.role === 'assistant' && msg.metrics) {
    const metricsEl = document.createElement('div');
    metricsEl.className = 'msg-metrics';
    metricsEl.innerHTML = formatMetricsHtml(msg.metrics);
    row.appendChild(metricsEl);
  }

  return row;
}

function updateReasoningBox(box, msg) {
  const pulse = box.querySelector('.thinking-pulse');
  const label = box.querySelector('.reasoning-label');
  const content = box.querySelector('.reasoning-content');
  const hasVisible = Boolean(msg.thinking || msg.reasoning || msg.encryptedReasoning || msg.metrics?.reasoningTokens);
  box.hidden = !hasVisible;
  if (!hasVisible) return;

  if (msg.thinking) {
    pulse.hidden = false;
    const sec = msg.thinkingSec ? ` (${msg.thinkingSec.toFixed(1)}s)` : '';
    label.textContent = `Reasoning${sec}...`;
  } else {
    pulse.hidden = true;
    const rTok = msg.metrics?.reasoningTokens;
    const tokLabel = rTok ? ` · ${formatNumber(rTok)} reasoning tokens` : '';
    const secLabel = msg.thinkingSec ? ` · ${msg.thinkingSec.toFixed(1)}s` : '';
    if (msg.reasoning) {
      label.textContent = `Thought process${secLabel}${tokLabel}`;
    } else {
      label.textContent = `Internal reasoning completed${secLabel}${tokLabel}`;
    }
  }

  if (msg.reasoning) {
    content.hidden = false;
    content.textContent = msg.reasoning;
  } else {
    content.hidden = true;
    content.textContent = '';
  }
}

function formatMetricsHtml(m) {
  const parts = [];
  if (m.ttftMs != null) parts.push(`TTFT ${(m.ttftMs / 1000).toFixed(2)}s`);
  if (m.totalMs != null) parts.push(`Total ${(m.totalMs / 1000).toFixed(2)}s`);
  if (m.promptTokens != null) {
    const cachedPart = m.cachedTokens
      ? ` (<span class="metric-highlight">${formatNumber(m.cachedTokens)} cached</span>)`
      : '';
    parts.push(`In ${formatNumber(m.promptTokens)}${cachedPart}`);
  }
  if (m.completionTokens != null) {
    const rPart = m.reasoningTokens ? ` (${formatNumber(m.reasoningTokens)} reasoning)` : '';
    parts.push(`Out ${formatNumber(m.completionTokens)}${rPart}`);
  }
  if (m.costUsd != null) {
    parts.push(`<span class="metric-highlight">$${m.costUsd.toFixed(5)}</span>`);
  }
  return parts.map((p) => `<span>${p}</span>`).join('');
}

function renderChat() {
  const session = getActiveSession();
  els.chatFeed.innerHTML = '';
  if (!session || !session.messages.length) {
    els.chatFeed.appendChild(els.welcomeState);
    els.welcomeState.hidden = false;
    return;
  }
  for (const msg of session.messages) {
    els.chatFeed.appendChild(createMessageElement(msg));
  }
  scrollChatToBottom();
}

function scrollChatToBottom() {
  els.chatFeed.scrollTop = els.chatFeed.scrollHeight;
}

// File ingestion
async function handleFilesAdded(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  for (const file of files) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const isImage = file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp'].includes(ext);
    const isDocUpload = ['pdf', 'doc', 'docx'].includes(ext) || file.type === 'application/pdf';

    if (isImage) {
      if (file.size > 10 * 1024 * 1024) {
        toast(`${file.name}: 画像は10MB以下にしてください`, true);
        continue;
      }
      const dataUrl = await readAsDataUrl(file);
      state.contextItems.push({
        id: uid(),
        name: file.name,
        kind: 'image',
        dataUrl,
        mimeType: file.type || 'image/png',
        bytes: file.size,
        estTokens: 1200,
      });
      renderContextItems();
      toast(`画像 "${file.name}" を添付しました`);
      continue;
    }

    if (isDocUpload) {
      if (file.size > 50 * 1024 * 1024) {
        toast(`${file.name}: 50MBを超えています`, true);
        continue;
      }
      toast(`"${file.name}" を SubQ Files API にアップロード中...`);
      try {
        const dataUrl = await readAsDataUrl(file);
        const res = await fetch('/api/files', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            base64: dataUrl,
          }),
        });
        const uploaded = await res.json();
        if (!res.ok) throw new Error(uploaded.error?.message || uploaded.error || 'Upload failed');
        state.contextItems.push({
          id: uid(),
          name: file.name,
          kind: 'file_id',
          fileId: uploaded.id,
          bytes: file.size,
          estTokens: Math.ceil(file.size / 4),
        });
        renderContextItems();
        await fetchCloudFiles();
        toast(`"${file.name}" をアップロード＆添付しました`);
      } catch (err) {
        // Fallback to inline base64 file_data
        const dataUrl = await readAsDataUrl(file);
        state.contextItems.push({
          id: uid(),
          name: file.name,
          kind: 'file_data',
          dataUrl,
          mimeType: file.type || 'application/octet-stream',
          bytes: file.size,
          estTokens: Math.ceil(file.size / 4),
        });
        renderContextItems();
        toast(`Files API失敗のためインライン添付に切替えました (${err.message})`);
      }
      continue;
    }

    // Default: read as UTF-8 text (ideal for code, logs, md, csv, json, txt)
    const text = await file.text();
    state.contextItems.push({
      id: uid(),
      name: file.webkitRelativePath || file.name,
      kind: 'text',
      text,
      bytes: file.size,
      estTokens: estimateTokens(text),
    });
    renderContextItems();
  }
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// Build OpenAI-compatible payload with cache-friendly prefix for contextItems
function buildRequestPayload(session) {
  const messages = [];
  if (state.systemPrompt.trim()) {
    messages.push({ role: 'system', content: state.systemPrompt.trim() });
  }

  let contextAttached = false;
  for (const m of session.messages) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    if (m.role === 'user' && !contextAttached && state.contextItems.length > 0) {
      contextAttached = true;
      const parts = buildContextParts();
      parts.push({ type: 'text', text: m.content });
      messages.push({ role: 'user', content: parts });
    } else {
      messages.push({ role: m.role, content: m.content });
    }
  }

  const payload = {
    model: state.model,
    messages,
    reasoning_effort: state.reasoningEffort,
    stream: true,
    stream_options: { include_usage: true },
  };

  const maxTok = Number(state.maxTokens);
  if (Number.isFinite(maxTok) && maxTok > 0) {
    payload.max_tokens = Math.floor(maxTok);
  }
  return payload;
}

function buildContextParts() {
  const parts = [];
  const textBlocks = [];

  for (const item of state.contextItems) {
    if (item.kind === 'text') {
      textBlocks.push(`===== FILE: ${item.name} =====\n${item.text}\n===== END FILE: ${item.name} =====`);
    } else if (item.kind === 'image') {
      parts.push({
        type: 'image_url',
        image_url: { url: item.dataUrl },
      });
    } else if (item.kind === 'file_id') {
      parts.push({
        type: 'file',
        file: { file_id: item.fileId },
      });
    } else if (item.kind === 'file_data') {
      parts.push({
        type: 'file',
        file: {
          filename: item.name,
          file_data: item.dataUrl,
        },
      });
    }
  }

  if (textBlocks.length) {
    parts.unshift({
      type: 'text',
      text: `<attached_context>\n${textBlocks.join('\n\n')}\n</attached_context>`,
    });
  }

  return parts;
}

// Reset & message manipulation helpers
function resetCurrentChat() {
  if (state.isStreaming) {
    state.abortController?.abort();
  }
  const session = getActiveSession();
  if (!session) {
    createSession();
    return;
  }
  if (!session.messages.length) {
    toast('会話はすでに空です');
    return;
  }
  session.messages = [];
  session.title = 'New Chat';
  state.lastRequestPayload = null;
  saveState();
  renderSessions();
  renderChat();
  updateContextMeter();
  toast(
    state.contextItems.length
      ? '会話をリセットしました（添付コンテキストは保持）'
      : '会話をリセットしました'
  );
}

function clearAllSessions() {
  if (state.isStreaming) {
    state.abortController?.abort();
  }
  state.sessions = [];
  state.lastRequestPayload = null;
  createSession('New Chat');
  toast('すべての会話セッションを消去しました');
}

function rewindToMessage(msgId) {
  if (state.isStreaming) {
    state.abortController?.abort();
  }
  const session = getActiveSession();
  if (!session) return;
  const idx = session.messages.findIndex((m) => m.id === msgId);
  if (idx === -1) return;
  const target = session.messages[idx];
  els.promptInput.value = target.content || '';
  session.messages = session.messages.slice(0, idx);
  if (!session.messages.length) session.title = 'New Chat';
  saveState();
  renderSessions();
  renderChat();
  autoResizeTextarea();
  updateContextMeter();
  els.promptInput.focus();
  toast('入力欄に復元しました。編集して再送できます');
}

function deleteMessage(msgId) {
  if (state.isStreaming) return;
  const session = getActiveSession();
  if (!session) return;
  session.messages = session.messages.filter((m) => m.id !== msgId);
  if (!session.messages.length) session.title = 'New Chat';
  saveState();
  renderSessions();
  renderChat();
  updateContextMeter();
}

async function regenerateFromMessage(msgId) {
  if (state.isStreaming) return;
  const session = getActiveSession();
  if (!session) return;
  const idx = session.messages.findIndex((m) => m.id === msgId);
  if (idx === -1) return;
  // Remove this assistant/error message and any subsequent turns
  session.messages = session.messages.slice(0, idx);
  if (!session.messages.some((m) => m.role === 'user')) {
    saveState();
    renderChat();
    return;
  }
  renderChat();
  await runCompletionForSession(session);
}

// Streaming chat request
async function sendMessage() {
  if (state.isStreaming) return;
  const text = els.promptInput.value.trim();
  if (!text) return;

  const session = getActiveSession() || createSession();
  const isFirstTurn = session.messages.length === 0;

  if (isFirstTurn) {
    session.title = text.slice(0, 36) + (text.length > 36 ? '…' : '');
    renderSessions();
  }

  const userMsg = {
    id: uid(),
    role: 'user',
    content: text,
    attachments: isFirstTurn && state.contextItems.length
      ? state.contextItems.map((c) => ({
          name: c.name,
          kind: c.kind,
          dataUrl: c.kind === 'image' ? c.dataUrl : undefined,
          estTokens: c.estTokens,
        }))
      : [],
  };
  session.messages.push(userMsg);

  els.promptInput.value = '';
  autoResizeTextarea();
  updateContextMeter();

  if (els.welcomeState.parentNode === els.chatFeed) {
    els.chatFeed.innerHTML = '';
  }
  els.chatFeed.appendChild(createMessageElement(userMsg));

  await runCompletionForSession(session);
}

async function runCompletionForSession(session) {
  const assistantMsg = {
    id: uid(),
    role: 'assistant',
    model: state.model,
    content: '',
    reasoning: '',
    encryptedReasoning: false,
    thinking: true,
    thinkingSec: 0,
    metrics: null,
  };
  session.messages.push(assistantMsg);
  const assistantEl = createMessageElement(assistantMsg);
  els.chatFeed.appendChild(assistantEl);
  scrollChatToBottom();

  const payload = buildRequestPayload(session);
  // Exclude the placeholder assistant message we just appended
  payload.messages = payload.messages.slice(0, -1);
  state.lastRequestPayload = payload;

  state.isStreaming = true;
  state.abortController = new AbortController();
  els.sendBtn.disabled = true;
  els.stopBtn.hidden = false;

  const startMs = performance.now();
  let ttftMs = null;
  let thinkingTimer = setInterval(() => {
    if (!assistantMsg.thinking) return;
    assistantMsg.thinkingSec = (performance.now() - startMs) / 1000;
    const box = assistantEl.querySelector('.reasoning-box');
    if (box) updateReasoningBox(box, assistantMsg);
  }, 100);

  let usage = null;
  let renderPending = false;
  const scheduleRender = () => {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      const body = assistantEl.querySelector('.md-body');
      if (body) body.innerHTML = renderMarkdown(assistantMsg.content);
      const box = assistantEl.querySelector('.reasoning-box');
      if (box) updateReasoningBox(box, assistantMsg);
      scrollChatToBottom();
    });
  };

  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: state.abortController.signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      let errMsg = errText;
      try {
        const parsed = JSON.parse(errText);
        errMsg = parsed.error?.message || parsed.error || errText;
      } catch {}
      throw new Error(`HTTP ${res.status}: ${errMsg}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') continue;

        let chunk;
        try {
          chunk = JSON.parse(dataStr);
        } catch {
          continue;
        }

        if (chunk.error) {
          throw new Error(chunk.error.message || JSON.stringify(chunk.error));
        }

        if (chunk.usage) {
          usage = chunk.usage;
        }

        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.reasoning === 'string' && delta.reasoning.length > 0) {
          if (delta.reasoning.startsWith('rt1.0.')) {
            assistantMsg.encryptedReasoning = true;
          } else {
            assistantMsg.reasoning += delta.reasoning;
          }
          scheduleRender();
        }
        if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0) {
          assistantMsg.reasoning += delta.reasoning_content;
          scheduleRender();
        }
        if (typeof delta.content === 'string' && delta.content.length > 0) {
          if (ttftMs === null) {
            ttftMs = performance.now() - startMs;
            assistantMsg.thinking = false;
            assistantMsg.thinkingSec = ttftMs / 1000;
          }
          assistantMsg.content += delta.content;
          scheduleRender();
        }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      assistantMsg.content += assistantMsg.content ? '\n\n*(Stopped by user)*' : '*(Stopped by user)*';
    } else {
      assistantMsg.role = 'error';
      assistantMsg.content = err.message || String(err);
      assistantEl.className = 'msg-row error';
      assistantEl.querySelector('.msg-role').textContent = 'Error';
    }
  } finally {
    clearInterval(thinkingTimer);
    assistantMsg.thinking = false;
    const totalMs = performance.now() - startMs;

    if (assistantMsg.role === 'assistant') {
      assistantMsg.metrics = {
        ttftMs,
        totalMs,
        promptTokens: usage?.prompt_tokens,
        cachedTokens: usage?.prompt_tokens_details?.cached_tokens || 0,
        completionTokens: usage?.completion_tokens,
        reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens || 0,
        costUsd: usage ? computeCostUsd(usage) : null,
      };
    }

    // Final synchronous render of the assistant message (if not already reset/removed)
    if (assistantEl.isConnected && session.messages.includes(assistantMsg)) {
      const replacement = createMessageElement(assistantMsg);
      assistantEl.replaceWith(replacement);
      scrollChatToBottom();
    }

    state.isStreaming = false;
    state.abortController = null;
    els.sendBtn.disabled = false;
    els.stopBtn.hidden = true;
    saveState();
    updateContextMeter();
  }
}

// Needle-in-a-Haystack generator
function randomNeedleSecret() {
  const words = ['COBALT', 'SOLARIS', 'LANTERN', 'ORBITAL', 'VERDANT', 'QUARTZ', 'POLARIS', 'ZENITH'];
  const w = words[Math.floor(Math.random() * words.length)];
  const num = Math.floor(100000 + Math.random() * 900000);
  return `Project Aurora の非常用解除コードは「${w}-${num}」（担当: 佐藤美咲、承認日: 2026-11-18）である。`;
}

function generateNeedleHaystack(targetTokens, depthPct, secretText) {
  const targetChars = Math.floor(targetTokens * 4);
  const paragraphs = [
    'System telemetry report: distributed sparse-attention cluster node completed routine checkpoint verification with nominal memory bandwidth and balanced shard utilization across all racks.',
    'Architecture review notes: ingestion pipelines normalize incoming document streams into deterministic UTF-8 segments while preserving structural headings, timestamps, and immutable audit hashes.',
    'Operations digest: scheduled cache compaction finished within the allotted maintenance window; latency percentiles remained stable across regional gateways with zero packet loss recorded.',
    'Engineering log: benchmark harness evaluated throughput across sequential and interleaved batch workloads, confirming predictable linear scaling under extended context window saturation.',
    'Compliance memo: archival snapshots are retained in redundant cold storage zones and validated periodically using checksum manifests and automated integrity probes.',
  ];

  const blocks = [];
  let charCount = 0;
  let entryId = 1000;
  const insertAtChars = Math.floor((targetChars * depthPct) / 100);
  let inserted = false;

  while (charCount < targetChars) {
    if (!inserted && charCount >= insertAtChars) {
      const needleBlock = `\n[ENTRY #${entryId++} | PRIORITY NOTE]\n${secretText}\n`;
      blocks.push(needleBlock);
      charCount += needleBlock.length;
      inserted = true;
      continue;
    }
    const p = paragraphs[entryId % paragraphs.length];
    const line = `[ENTRY #${entryId++} | 2026-11-${String((entryId % 28) + 1).padStart(2, '0')}T${String(entryId % 24).padStart(2, '0')}:15:00Z] ${p}\n`;
    blocks.push(line);
    charCount += line.length;
  }

  if (!inserted) {
    blocks.push(`\n[ENTRY #${entryId++} | PRIORITY NOTE]\n${secretText}\n`);
  }

  return blocks.join('');
}

// Inspector formatting
function renderInspector() {
  if (!state.lastRequestPayload) {
    els.inspectorCode.textContent = 'まだリクエストは送信されていません。メッセージを1回送ると最新のペイロードとcURLが表示されます。';
    return;
  }

  // Truncate very long text fields for readability in Inspector
  const trimmedPayload = JSON.parse(JSON.stringify(state.lastRequestPayload));
  for (const m of trimmedPayload.messages || []) {
    if (typeof m.content === 'string' && m.content.length > 2000) {
      m.content = `${m.content.slice(0, 1200)}\n... [truncated ${m.content.length - 1200} chars] ...`;
    } else if (Array.isArray(m.content)) {
      for (const p of m.content) {
        if (p.type === 'text' && p.text?.length > 2000) {
          p.text = `${p.text.slice(0, 1200)}\n... [truncated ${p.text.length - 1200} chars] ...`;
        }
        if (p.type === 'image_url' && p.image_url?.url?.length > 120) {
          p.image_url.url = `${p.image_url.url.slice(0, 80)}... [base64 omitted]`;
        }
        if (p.type === 'file' && p.file?.file_data?.length > 120) {
          p.file.file_data = `${p.file.file_data.slice(0, 80)}... [base64 omitted]`;
        }
      }
    }
  }

  if (state.inspectorTab === 'json') {
    els.inspectorCode.textContent = JSON.stringify(trimmedPayload, null, 2);
  } else {
    const jsonStr = JSON.stringify(trimmedPayload, null, 2).replace(/'/g, "'\\''");
    els.inspectorCode.textContent =
      `curl -X POST https://api.subq.ai/v1/chat/completions \\\n` +
      `  -H "Authorization: Bearer $SUBQ_API_KEY" \\\n` +
      `  -H "Content-Type: application/json" \\\n` +
      `  -d '${jsonStr}'`;
  }
}

// Server API calls
async function checkHealthAndModels() {
  try {
    const hRes = await fetch('/api/health');
    const health = await hRes.json();
    if (!health.hasApiKey) {
      els.apiStatus.className = 'api-status err';
      els.apiStatusText.textContent = 'SUBQ_API_KEY missing';
      toast('.env に SUBQ_API_KEY が見つかりません', true);
      return;
    }

    const mRes = await fetch('/api/models');
    if (!mRes.ok) throw new Error(`Models HTTP ${mRes.status}`);
    const data = await mRes.json();
    const list = Array.isArray(data.data) ? data.data : [];

    // Sort subq-savant-latest first, then other Savant (4M) models, then the rest
    list.sort((a, b) => {
      const rank = (id) => {
        if (id === 'subq-savant-latest') return 0;
        if (id.includes('savant')) return 1;
        return 2;
      };
      const diff = rank(a.id) - rank(b.id);
      if (diff !== 0) return diff;
      return b.id.localeCompare(a.id);
    });

    state.models = list;
    if (list.length) {
      els.modelSelect.innerHTML = '';
      for (const m of list) {
        const opt = document.createElement('option');
        opt.value = m.id;
        const tag =
          m.id === 'subq-savant-latest'
            ? ' (4M · Latest)'
            : m.id.includes('savant')
              ? ' (4M context)'
              : '';
        opt.textContent = `${m.id}${tag}`;
        els.modelSelect.appendChild(opt);
      }
      if (list.some((m) => m.id === state.model)) {
        els.modelSelect.value = state.model;
      } else {
        state.model = list[0].id;
        els.modelSelect.value = state.model;
      }
    }
    renderHeaderLabels();
    els.apiStatus.className = 'api-status ok';
    els.apiStatusText.textContent = 'API ready (.env)';
  } catch (err) {
    els.apiStatus.className = 'api-status err';
    els.apiStatusText.textContent = 'API error';
    toast(`API接続チェック失敗: ${err.message}`, true);
  }
}

async function fetchCloudFiles() {
  try {
    const res = await fetch('/api/files');
    if (!res.ok) return;
    const data = await res.json();
    state.cloudFiles = Array.isArray(data.data) ? data.data : [];
    renderCloudFiles();
  } catch {
    els.cloudFilesList.innerHTML = '<div class="empty-hint">取得できませんでした</div>';
  }
}

function autoResizeTextarea() {
  els.promptInput.style.height = 'auto';
  els.promptInput.style.height = Math.min(els.promptInput.scrollHeight, 220) + 'px';
}

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  saveState();
}

function openModal(id) {
  $(id).hidden = false;
}

function closeModal(id) {
  $(id).hidden = true;
}

// Event bindings
function bindEvents() {
  els.toggleSidebarBtn.addEventListener('click', () => {
    els.sidebar.classList.toggle('open');
  });

  els.newChatBtn.addEventListener('click', () => {
    createSession();
    toast('新しいセッションを作成しました');
  });

  els.resetChatBtn.addEventListener('click', resetCurrentChat);
  els.clearAllSessionsBtn.addEventListener('click', clearAllSessions);

  els.modelSelect.addEventListener('change', () => {
    state.model = els.modelSelect.value;
    renderHeaderLabels();
    saveState();
  });

  els.effortControl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-effort]');
    if (!btn) return;
    state.reasoningEffort = btn.dataset.effort;
    els.effortControl.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
    renderHeaderLabels();
    saveState();
  });

  els.maxTokensInput.addEventListener('input', () => {
    state.maxTokens = els.maxTokensInput.value;
    saveState();
  });

  els.systemPromptInput.addEventListener('input', () => {
    state.systemPrompt = els.systemPromptInput.value;
    updateContextMeter();
    saveState();
  });

  document.querySelectorAll('[data-sys-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.sysPreset;
      state.systemPrompt = SYSTEM_PRESETS[key] || '';
      els.systemPromptInput.value = state.systemPrompt;
      updateContextMeter();
      saveState();
    });
  });

  // Dropzone & global drag/drop
  els.dropzone.addEventListener('click', () => els.fileInput.click());
  els.quickAttachBtn.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (e) => {
    handleFilesAdded(e.target.files);
    els.fileInput.value = '';
  });

  const handleDragOver = (e) => {
    e.preventDefault();
    els.dropzone.classList.add('dragover');
  };
  const handleDragLeave = () => els.dropzone.classList.remove('dragover');
  const handleDrop = (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) {
      handleFilesAdded(e.dataTransfer.files);
    }
  };
  els.dropzone.addEventListener('dragover', handleDragOver);
  els.dropzone.addEventListener('dragleave', handleDragLeave);
  els.dropzone.addEventListener('drop', handleDrop);
  document.body.addEventListener('dragover', (e) => e.preventDefault());
  document.body.addEventListener('drop', (e) => {
    if (e.target.closest('#dropzone')) return;
    e.preventDefault();
    if (e.dataTransfer?.files?.length) {
      handleFilesAdded(e.dataTransfer.files);
    }
  });

  els.clearContextBtn.addEventListener('click', () => {
    state.contextItems = [];
    renderContextItems();
    toast('コンテキストバケットを空にしました');
  });

  els.refreshCloudFilesBtn.addEventListener('click', fetchCloudFiles);

  // Prompt input
  els.promptInput.addEventListener('input', () => {
    autoResizeTextarea();
    updateContextMeter();
  });
  els.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if ((e.ctrlKey || e.metaKey) || (state.enterToSend && !e.shiftKey)) {
        e.preventDefault();
        sendMessage();
      }
    }
  });
  els.enterToSendToggle.addEventListener('change', () => {
    state.enterToSend = els.enterToSendToggle.checked;
    saveState();
  });

  els.sendBtn.addEventListener('click', sendMessage);
  els.stopBtn.addEventListener('click', () => {
    state.abortController?.abort();
  });

  // Chat feed action delegation (copy code, message actions, starter cards)
  els.chatFeed.addEventListener('click', async (e) => {
    const copyBtn = e.target.closest('.copy-code-btn');
    if (copyBtn) {
      const code = copyBtn.closest('.code-block')?.querySelector('code')?.textContent || '';
      await navigator.clipboard.writeText(code);
      copyBtn.textContent = 'Copied!';
      setTimeout(() => (copyBtn.textContent = 'Copy'), 1500);
      return;
    }

    const actionBtn = e.target.closest('.msg-action-btn');
    if (actionBtn) {
      const row = actionBtn.closest('.msg-row');
      const msgId = row?.dataset.msgId;
      const action = actionBtn.dataset.action;
      if (!msgId) return;
      if (action === 'copy') {
        const session = getActiveSession();
        const msg = session?.messages.find((m) => m.id === msgId);
        if (msg?.content) {
          await navigator.clipboard.writeText(msg.content);
          toast('回答をコピーしました');
        }
      } else if (action === 'regen') {
        regenerateFromMessage(msgId);
      } else if (action === 'rewind') {
        rewindToMessage(msgId);
      } else if (action === 'delete') {
        deleteMessage(msgId);
      }
      return;
    }

    const starter = e.target.closest('.starter-card');
    if (starter) {
      const mode = starter.dataset.starter;
      if (mode === 'hello') {
        els.promptInput.value = 'SubQ Savant 4Mモデルの特徴と、どんなタスクに強いかを3行で簡潔に教えて。';
        autoResizeTextarea();
        sendMessage();
      } else if (mode === 'needle') {
        els.needleSecretInput.value = randomNeedleSecret();
        openModal('needleModal');
      } else if (mode === 'folder') {
        openModal('folderModal');
        els.folderPathInput.focus();
      }
    }
  });

  // Folder Modal
  els.openFolderModalBtn.addEventListener('click', () => {
    els.folderModalStatus.textContent = '';
    els.folderModalStatus.className = 'modal-status';
    openModal('folderModal');
    els.folderPathInput.focus();
  });

  els.loadFolderConfirmBtn.addEventListener('click', async () => {
    const dirPath = els.folderPathInput.value.trim();
    if (!dirPath) {
      els.folderModalStatus.textContent = 'パスを入力してください';
      els.folderModalStatus.className = 'modal-status err';
      return;
    }
    els.loadFolderConfirmBtn.disabled = true;
    els.folderModalStatus.textContent = 'スキャン中...';
    els.folderModalStatus.className = 'modal-status';
    try {
      const res = await fetch('/api/local-folder', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dirPath,
          maxFiles: Number(els.folderMaxFiles.value || 300),
          maxTotalBytes: Number(els.folderMaxMb.value || 15) * 1024 * 1024,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '読み込みに失敗しました');

      if (!data.files?.length) {
        throw new Error('読み込めるテキストファイルが見つかりませんでした');
      }

      const combined = data.files
        .map((f) => `--- ${f.path} ---\n${f.content}`)
        .join('\n\n');
      const folderName = data.root.split(/[\\/]/).filter(Boolean).pop() || data.root;
      state.contextItems.push({
        id: uid(),
        name: `📁 ${folderName} (${data.fileCount} files)`,
        kind: 'text',
        text: combined,
        bytes: data.totalBytes,
        estTokens: estimateTokens(combined),
      });
      renderContextItems();
      closeModal('folderModal');
      toast(`${data.fileCount} ファイル (${formatBytes(data.totalBytes)}) を読み込みました`);
    } catch (err) {
      els.folderModalStatus.textContent = err.message;
      els.folderModalStatus.className = 'modal-status err';
    } finally {
      els.loadFolderConfirmBtn.disabled = false;
    }
  });

  // Needle Modal
  els.openNeedleModalBtn.addEventListener('click', () => {
    els.needleSecretInput.value = randomNeedleSecret();
    els.needleModalStatus.textContent = '';
    openModal('needleModal');
  });

  els.needleSizeControl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tokens]');
    if (!btn) return;
    state.needleTokens = Number(btn.dataset.tokens);
    els.needleSizeControl.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === btn));
  });

  els.needleDepthInput.addEventListener('input', () => {
    const v = Number(els.needleDepthInput.value);
    const hint = v <= 20 ? '先頭寄り' : v >= 80 ? '末尾寄り' : '中央付近';
    els.needleDepthLabel.textContent = `${v}%（${hint}）`;
  });

  els.generateNeedleBtn.addEventListener('click', () => {
    const secret = els.needleSecretInput.value.trim() || randomNeedleSecret();
    const depth = Number(els.needleDepthInput.value);
    const tokens = state.needleTokens;

    els.needleModalStatus.textContent = `${formatNumber(tokens)} トークン相当の文書を生成中...`;
    setTimeout(() => {
      const text = generateNeedleHaystack(tokens, depth, secret);
      const est = estimateTokens(text);
      state.contextItems.push({
        id: uid(),
        name: `⚡ Needle ${formatNumber(tokens)} @ ${depth}%`,
        kind: 'text',
        text,
        bytes: text.length,
        estTokens: est,
      });
      renderContextItems();
      els.promptInput.value =
        '添付された大量のログ（ENTRY一覧）の中から、Project Aurora の非常用解除コード・担当者・承認日、およびその記載があった ENTRY 番号を探して答えてください。';
      autoResizeTextarea();
      updateContextMeter();
      closeModal('needleModal');
      toast(`約 ${formatNumber(est)} トークンのテストコンテキストを添付しました`);
    }, 30);
  });

  // Inspector Modal
  els.inspectorBtn.addEventListener('click', () => {
    renderInspector();
    openModal('inspectorModal');
  });

  document.querySelectorAll('.inspector-tabs .tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.inspectorTab = btn.dataset.tab;
      document.querySelectorAll('.inspector-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderInspector();
    });
  });

  els.copyInspectorBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(els.inspectorCode.textContent || '');
    toast('クリップボードにコピーしました');
  });

  // Export Markdown
  els.exportBtn.addEventListener('click', () => {
    const session = getActiveSession();
    if (!session || !session.messages.length) {
      toast('書き出す会話がありません');
      return;
    }
    const md = session.messages
      .map((m) => `## ${m.role === 'user' ? 'User' : m.model || 'Assistant'}\n\n${m.content}\n`)
      .join('\n---\n\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `subq-chat-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Theme toggle
  els.themeToggleBtn.addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  // Modal close buttons & backdrop click
  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });
}

// Bootstrap
function init() {
  loadState();
  applyTheme(state.theme);

  if (!state.sessions.length) {
    createSession('New Chat');
  }

  els.maxTokensInput.value = state.maxTokens;
  els.systemPromptInput.value = state.systemPrompt;
  els.enterToSendToggle.checked = state.enterToSend;
  els.effortControl.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('active', b.dataset.effort === state.reasoningEffort);
  });

  renderHeaderLabels();
  renderSessions();
  renderContextItems();
  renderChat();
  updateContextMeter();
  bindEvents();

  checkHealthAndModels();
  fetchCloudFiles();
}

init();
