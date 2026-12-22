/**
 * 安全 Markdown 渲染器 ＋ Pine Script v6 語法高亮與操作卡片
 */

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const PINE_KEYWORDS = /\b(?:indicator|strategy|library|import|export|method|type|var|varip|if|else|for|while|switch|case|default|series|simple|const|input|and|or|not|true|false|na|int|float|bool|string|color|line|label|box|table|array|matrix|map|continue|break|return|to|by|in)\b/g;
const PINE_NAMESPACES = /\b(?:ta|math|str|array|matrix|map|request|ticker|strategy|input|color|line|label|box|table|plot|chart|syminfo|timeframe|barstate|session|runtime|log)\.[a-zA-Z_][\w]*/g;

export function highlightPine(code) {
  const tokenRe = /(\/\/[^\n]*)|("(?:[^"\\]|\\.)*")|('(?:[^'\\]|\\.)*')/g;
  let result = '';
  let lastIndex = 0;
  let match;

  const highlightSegment = (seg) => {
    let html = escapeHtml(seg);
    html = html.replace(PINE_NAMESPACES, (m) => `<span class="cp-hl-fn">${m}</span>`);
    html = html.replace(PINE_KEYWORDS, (m) => `<span class="cp-hl-kw">${m}</span>`);
    html = html.replace(/\b(\d+\.?\d*)\b/g, '<span class="cp-hl-num">$1</span>');
    return html;
  };

  while ((match = tokenRe.exec(code)) !== null) {
    result += highlightSegment(code.slice(lastIndex, match.index));
    if (match[1]) {
      result += `<span class="cp-hl-com">${escapeHtml(match[1])}</span>`;
    } else {
      result += `<span class="cp-hl-str">${escapeHtml(match[2] ?? match[3] ?? '')}</span>`;
    }
    lastIndex = match.index + match[0].length;
  }
  result += highlightSegment(code.slice(lastIndex));
  return result;
}

function renderInline(text) {
  let html = escapeHtml(text);
  html = html.replace(/`([^`\n]+)`/g, '<code class="cp-md-inline-code">$1</code>');
  html = html.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, label, url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`
  );
  // 圖表商品連結：[台積電](tv:TWSE:2330) → 點了切換圖表（只接受「交易所:代號」格式）
  html = html.replace(
    /\[([^\]\n]+)\]\(tv:([A-Z]{2,10}:[A-Z0-9._]{1,15})\)/g,
    (_, label, sym) => `<a href="#" class="cp-sym-link" data-tv-symbol="${sym}" title="切換到 ${sym}">${label}</a>`
  );
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/(^|[^*])\*(?!\s)([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
  return html;
}

function isTableSeparator(line) {
  return /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes('-');
}

function splitTableRow(row) {
  return row
    .replace(/^\s*\||\|\s*$/g, '')
    .split('|')
    .map((cell) => cell.trim());
}

/**
 * 將 Markdown（含串流中尚未閉合的程式碼區塊）渲染為安全 HTML
 */
export function renderMarkdown(rawText) {
  if (!rawText) return '';
  let normalized = String(rawText).replace(/\r\n/g, '\n');

  // 若串流進行中，奇數個 ``` 自動補齊結尾以便即時渲染程式碼區塊
  const fenceCount = (normalized.match(/```/g) || []).length;
  if (fenceCount % 2 === 1) {
    normalized += '\n```';
  }

  const lines = normalized.split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 1. 程式碼區塊
    const fenceMatch = line.match(/^\s*```([a-zA-Z0-9_-]*)\s*$/);
    if (fenceMatch) {
      const lang = (fenceMatch[1] || '').toLowerCase();
      const codeLines = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // 跳過結尾 ```

      const code = codeLines.join('\n');
      const isPine =
        lang === 'pine' ||
        lang === 'pinescript' ||
        lang === 'pine-verified' ||
        (!lang && /^\/\/@version=/m.test(code));
      const isVerified = lang === 'pine-verified';
      const encoded = encodeURIComponent(code);
      const isStrategy = /(^|\n)\s*strategy\s*\(/.test(code);

      if (isPine) {
        const verifiedBadge = isVerified
          ? `<span class="cp-pine-verified" title="已通過 TradingView 編譯語法檢查">✓ 已通過編譯驗證</span>`
          : '';
        out.push(`
          <div class="cp-pine-card">
            <div class="cp-pine-card-bar">
              <div class="cp-pine-card-meta">
                <span class="cp-pine-lang">Pine Script ${isStrategy ? '策略' : '指標'}</span>
                ${verifiedBadge}
              </div>
              <div class="cp-pine-card-actions">
                <button type="button" class="cp-code-btn cp-load-pine-btn" data-code="${encoded}" data-kind="${isStrategy ? 'strategy' : 'indicator'}" title="將程式碼載入至 TradingView Pine 編輯器">
                  載入編輯器
                </button>
                <button type="button" class="cp-code-btn cp-copy-code-btn" data-code="${encoded}" title="複製程式碼">
                  複製
                </button>
              </div>
            </div>
            <pre class="cp-pine-pre"><code>${highlightPine(code)}</code></pre>
            <div class="cp-pine-status" role="status"></div>
          </div>
        `);
      } else {
        out.push(`
          <div class="cp-pine-card">
            <div class="cp-pine-card-bar">
              <span class="cp-pine-lang">${escapeHtml(lang || 'code')}</span>
              <div class="cp-pine-card-actions">
                <button type="button" class="cp-code-btn cp-copy-code-btn" data-code="${encoded}">複製</button>
              </div>
            </div>
            <pre class="cp-pine-pre"><code>${escapeHtml(code)}</code></pre>
          </div>
        `);
      }
      continue;
    }

    // 2. Markdown 表格
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const thead = headers.map((h) => `<th>${renderInline(h)}</th>`).join('');
      const tbody = rows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c)}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<div class="cp-table-wrap"><table class="cp-md-table"><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table></div>`);
      continue;
    }

    // 3. 標題
    const hMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (hMatch) {
      const level = hMatch[1].length;
      out.push(`<div class="cp-md-h cp-md-h${level}">${renderInline(hMatch[2])}</div>`);
      i++;
      continue;
    }

    // 4. 分隔線
    if (/^\s*---+\s*$/.test(line)) {
      out.push('<hr class="cp-md-hr" />');
      i++;
      continue;
    }

    // 5. 引用區塊
    if (/^\s*>\s?/.test(line)) {
      out.push(`<blockquote class="cp-md-quote">${renderInline(line.replace(/^\s*>\s?/, ''))}</blockquote>`);
      i++;
      continue;
    }

    // 6. 有序／無序清單
    if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const isOrdered = /^\s*\d+\.\s+/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, ''))}</li>`);
        i++;
      }
      const tag = isOrdered ? 'ol' : 'ul';
      out.push(`<${tag} class="cp-md-list">${items.join('')}</${tag}>`);
      continue;
    }

    // 7. 空行與一般段落
    if (line.trim() === '') {
      out.push('<div class="cp-md-gap"></div>');
      i++;
      continue;
    }

    out.push(`<p class="cp-md-p">${renderInline(line)}</p>`);
    i++;
  }

  return out.join('');
}
