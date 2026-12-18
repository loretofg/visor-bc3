import { parseBC3 } from './bc3-parser.js';
import { parsePZH } from './pzh-parser.js';
import { parseDBZ } from './cype-parser.js';
import { saveRecentFile, listRecentFiles, getRecentFile, deleteRecentFile } from './storage.js';

const els = {
  welcomeView: document.getElementById('welcome-view'),
  budgetView: document.getElementById('budget-view'),
  detailView: document.getElementById('detail-view'),
  fileInput: document.getElementById('file-input'),
  dropZone: document.getElementById('drop-zone'),
  recentSection: document.getElementById('recent-section'),
  recentList: document.getElementById('recent-list'),
  headerTitle: document.getElementById('header-title'),
  headerSubtitle: document.getElementById('header-subtitle'),
  btnBack: document.getElementById('btn-back'),
  btnHome: document.getElementById('btn-home'),
  btnInstall: document.getElementById('btn-install'),
  searchInput: document.getElementById('search-input'),
  btnClearSearch: document.getElementById('btn-clear-search'),
  viewToolbar: document.getElementById('view-toolbar'),
  btnModeTree: document.getElementById('btn-mode-tree'),
  btnModeDrill: document.getElementById('btn-mode-drill'),
  treeActions: document.getElementById('tree-actions'),
  btnExpandAll: document.getElementById('btn-expand-all'),
  btnCollapseAll: document.getElementById('btn-collapse-all'),
  breadcrumbs: document.getElementById('breadcrumbs'),
  nodeSummary: document.getElementById('current-node-summary'),
  itemsList: document.getElementById('items-list'),
  detailContent: document.getElementById('detail-content'),
  toast: document.getElementById('toast')
};

const state = {
  bc3: null,
  viewMode: 'tree',  // 'tree' (árbol completo) | 'drill' (por niveles)
  expandedNodes: new Set(),
  lastScrollY: 0,
  navStack: [],      // [{ code, parentCode, label, yieldVal }]
  detailStack: [],   // [{ code, parentCode, yieldVal }]
  searchQuery: '',
  deferredPrompt: null
};

function showToast(msg, ms = 2600) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => els.toast.classList.add('hidden'), ms);
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatNum(value, decimals = 2) {
  return new Intl.NumberFormat('es-ES', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  }).format(value || 0);
}

function formatMoney(value) {
  if (!state.bc3) return formatNum(value, 2) + ' €';
  const dec = state.bc3.meta.decimals.importe;
  return `${formatNum(value, dec)} ${state.bc3.meta.currency}`;
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// ---------- Vistas ----------

function setView(viewName) {
  els.welcomeView.classList.toggle('hidden', viewName !== 'welcome');
  els.budgetView.classList.toggle('hidden', viewName !== 'budget');
  els.detailView.classList.toggle('hidden', viewName !== 'detail');

  if (viewName === 'welcome') {
    els.headerTitle.textContent = 'Visor BC3';
    els.headerSubtitle.classList.add('hidden');
    els.btnBack.classList.add('hidden');
    els.btnHome.classList.add('hidden');
  } else if (viewName === 'budget') {
    const rootConcept = state.bc3.concepts.get(state.bc3.rootCode);
    els.headerTitle.textContent = rootConcept?.summary || state.bc3.meta.fileName;
    els.headerSubtitle.textContent = state.bc3.meta.software
      ? `${state.bc3.meta.software} · ${state.bc3.meta.fileName}`
      : state.bc3.meta.fileName;
    els.headerSubtitle.classList.remove('hidden');
    els.btnHome.classList.remove('hidden');
    const canGoBack = state.searchQuery || (state.viewMode === 'drill' && state.navStack.length > 1);
    els.btnBack.classList.toggle('hidden', !canGoBack);
  } else if (viewName === 'detail') {
    const cur = state.detailStack[state.detailStack.length - 1];
    const concept = state.bc3.concepts.get(cur.code);
    els.headerTitle.textContent = concept?.code || cur.code;
    els.headerSubtitle.textContent = concept?.summary || '';
    els.headerSubtitle.classList.remove('hidden');
    els.btnBack.classList.remove('hidden');
    els.btnHome.classList.remove('hidden');
  }
}

// ---------- Carga de BC3 ----------

async function loadBC3Buffer(buffer, fileName, saveToDb = true) {
  try {
    if (/\.(dbd|dat|idx)$/i.test(fileName)) {
      showToast('Para CYPE Arquímedes, selecciona el archivo .dbz de esa misma obra (contiene todo el presupuesto).', 5000);
      return;
    }
    const isPzh = /\.(pzh|pzha)$/i.test(fileName);
    const isDbz = /\.dbz$/i.test(fileName);
    let parsed;
    if (isDbz) {
      parsed = await parseDBZ(buffer, fileName);
    } else if (isPzh) {
      parsed = parsePZH(buffer, fileName);
    } else {
      parsed = parseBC3(buffer, fileName);
    }
    if (!parsed || !parsed.concepts.size) {
      showToast(
        isDbz ? 'No se pudo leer este archivo .dbz.'
        : isPzh ? 'No se pudo leer este archivo .pzh.'
        : 'El archivo no parece ser un .bc3 válido.'
      );
      return;
    }
    state.bc3 = parsed;
    state.searchQuery = '';
    els.searchInput.value = '';
    els.btnClearSearch.classList.add('hidden');
    state.detailStack = [];

    const rootConcept = parsed.concepts.get(parsed.rootCode);
    state.navStack = [{
      code: parsed.rootCode,
      parentCode: null,
      yieldVal: 1,
      label: rootConcept?.summary || 'Presupuesto'
    }];

    // Preparar árbol inicial: abrir automáticamente los capítulos que contienen subcapítulos
    state.expandedNodes = new Set();
    initDefaultTreeExpansion();
    state.lastScrollY = 0;

    if (saveToDb) {
      await saveRecentFile(fileName, buffer, rootConcept?.summary || fileName);
      renderRecentFiles();
    }

    renderBudgetView();
    setView('budget');
    window.scrollTo(0, 0);
  } catch (err) {
    console.error(err);
    showToast('Error al leer el archivo: ' + (err?.message || 'formato no compatible'), 4000);
  }
}

async function handleFile(file) {
  if (!file) return;
  const buf = await file.arrayBuffer();
  await loadBC3Buffer(buf, file.name, true);
}

async function renderRecentFiles() {
  const items = await listRecentFiles();
  if (!items.length) {
    els.recentSection.classList.add('hidden');
    return;
  }
  els.recentSection.classList.remove('hidden');
  els.recentList.innerHTML = items.map(item => `
    <div class="recent-item" data-id="${escapeHtml(item.id)}">
      <div class="recent-item-info">
        <div class="recent-item-title">${escapeHtml(item.title)}</div>
        <div class="recent-item-meta">${escapeHtml(item.name)} · ${formatSize(item.size)}</div>
      </div>
      <button class="delete-recent-btn" data-del="${escapeHtml(item.id)}" aria-label="Eliminar">✕</button>
    </div>
  `).join('');

  els.recentList.querySelectorAll('.recent-item').forEach(row => {
    row.addEventListener('click', async (e) => {
      const delBtn = e.target.closest('.delete-recent-btn');
      if (delBtn) {
        e.stopPropagation();
        await deleteRecentFile(delBtn.dataset.del);
        renderRecentFiles();
        return;
      }
      const rec = await getRecentFile(row.dataset.id);
      if (rec && rec.buffer) {
        await loadBC3Buffer(rec.buffer, rec.name, false);
      }
    });
  });
}

// ---------- Navegación del Presupuesto ----------

function renderBreadcrumbs() {
  if (state.searchQuery) {
    els.breadcrumbs.innerHTML = `<span class="crumb-btn active">Resultados de búsqueda</span>`;
    return;
  }
  els.breadcrumbs.innerHTML = state.navStack.map((step, idx) => {
    const isLast = idx === state.navStack.length - 1;
    return `
      ${idx > 0 ? '<span class="crumb-sep">›</span>' : ''}
      <button class="crumb-btn ${isLast ? 'active' : ''}" data-idx="${idx}" title="${escapeHtml(step.label)}">
        ${escapeHtml(step.label)}
      </button>
    `;
  }).join('');

  els.breadcrumbs.querySelectorAll('.crumb-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.idx);
      if (idx < state.navStack.length - 1) {
        state.navStack = state.navStack.slice(0, idx + 1);
        renderBudgetView();
        setView('budget');
      }
    });
  });
  els.breadcrumbs.scrollLeft = els.breadcrumbs.scrollWidth;
}

function getChildYield(parentCode, childRel) {
  // La medición ~M prevalece si existe, si no el rendimiento de ~D
  const meas = state.bc3.getMeasurement(parentCode, childRel.code);
  if (meas && meas.total !== 0) return meas.total;
  return childRel.yieldVal * childRel.factor;
}

function isChapterNode(code) {
  const bc3 = state.bc3;
  const c = bc3.concepts.get(code);
  if (c?.isRoot) return true;
  if (c?.isChapter) return true;
  const subChildren = bc3.decompositions.get(code) || [];
  if (!subChildren.length) return false;
  return subChildren.some(sc => {
    const scConcept = bc3.concepts.get(sc.code);
    return scConcept?.isChapter || (bc3.decompositions.get(sc.code)?.length > 0 && !c?.unit);
  });
}

function initDefaultTreeExpansion() {
  const bc3 = state.bc3;
  if (!bc3) return;
  const visited = new Set();
  function walk(code, pathPrefix) {
    if (visited.has(code)) return;
    visited.add(code);
    const children = bc3.decompositions.get(code) || [];
    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      if (isChapterNode(ch.code)) {
        const nodeKey = `${pathPrefix}/${ch.code}#${i}`;
        const sub = bc3.decompositions.get(ch.code) || [];
        // Si este capítulo tiene subcapítulos, expandirlo por defecto para mostrar todo el esquema de capítulos
        if (sub.some(s => isChapterNode(s.code))) {
          state.expandedNodes.add(nodeKey);
        }
        walk(ch.code, nodeKey);
      }
    }
  }
  walk(bc3.rootCode, 'root');
}

function expandAllTreeNodes() {
  const bc3 = state.bc3;
  if (!bc3) return;
  state.expandedNodes = new Set();
  const visited = new Set();
  function walk(code, pathPrefix) {
    if (visited.has(code)) return;
    visited.add(code);
    const children = bc3.decompositions.get(code) || [];
    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      if (isChapterNode(ch.code)) {
        const nodeKey = `${pathPrefix}/${ch.code}#${i}`;
        state.expandedNodes.add(nodeKey);
        walk(ch.code, nodeKey);
      }
    }
  }
  walk(bc3.rootCode, 'root');
}

function renderBudgetView() {
  const bc3 = state.bc3;

  // Sincronizar barra de modo y controles
  const isSearch = Boolean(state.searchQuery);
  els.viewToolbar.classList.toggle('hidden', isSearch);
  els.btnModeTree.classList.toggle('active', state.viewMode === 'tree');
  els.btnModeDrill.classList.toggle('active', state.viewMode === 'drill');
  els.treeActions.classList.toggle('hidden', state.viewMode !== 'tree');
  els.breadcrumbs.classList.toggle('hidden', !isSearch && state.viewMode === 'tree');

  if (isSearch) {
    renderBreadcrumbs();
    renderSearchResults();
    return;
  }

  if (state.viewMode === 'tree') {
    renderTreeView();
    return;
  }

  renderBreadcrumbs();

  const current = state.navStack[state.navStack.length - 1];
  const concept = bc3.concepts.get(current.code);
  const children = bc3.decompositions.get(current.code) || [];
  const totalAmount = bc3.getEffectivePrice(current.code) * (current.yieldVal || 1);

  els.nodeSummary.classList.remove('hidden');
  els.nodeSummary.innerHTML = `
    <div class="node-summary-top">
      <div>
        <span class="node-code">${escapeHtml(current.code)}</span>
        <h2 class="node-title">${escapeHtml(concept?.summary || current.label)}</h2>
      </div>
    </div>
    <div class="node-summary-bottom">
      <span class="node-count">${children.length} elemento${children.length === 1 ? '' : 's'}</span>
      <span class="node-total">${formatMoney(totalAmount)}</span>
    </div>
  `;

  if (!children.length) {
    els.itemsList.innerHTML = `<div class="empty-state">Este elemento no tiene capítulos ni partidas hijas.</div>`;
    return;
  }

  let runningBase = 0;
  els.itemsList.innerHTML = children.map((ch, index) => {
    const c = bc3.concepts.get(ch.code);
    const subChildren = bc3.decompositions.get(ch.code) || [];
    const isChapter = isChapterNode(ch.code);

    const meas = bc3.getMeasurement(current.code, ch.code);
    const hasText = bc3.texts.has(ch.code);
    const hasMeas = Boolean(meas && meas.lines.length);
    const unitPrice = ch.code.startsWith('%')
      ? runningBase * (ch.yieldVal / 100)
      : bc3.getEffectivePrice(ch.code);

    const qty = ch.code.startsWith('%') ? 1 : getChildYield(current.code, ch);
    const amount = ch.code.startsWith('%') ? unitPrice * ch.factor : unitPrice * qty;
    if (!ch.code.startsWith('%')) runningBase += amount;

    return `
      <article class="item-card ${isChapter ? 'is-chapter' : ''}" data-idx="${index}">
        <div class="item-card-top">
          <div class="item-badges">
            <span class="badge-code">${escapeHtml(ch.code)}</span>
            ${isChapter ? '<span class="badge-chapter">CAP</span>' : ''}
            ${c?.unit ? `<span class="badge-unit">${escapeHtml(c.unit)}</span>` : ''}
          </div>
          <span class="item-amount">${formatMoney(amount)}</span>
        </div>
        <div class="item-summary">${escapeHtml(c?.summary || ch.code)}</div>
        <div class="item-card-bottom">
          <span>
            ${isChapter
              ? `${subChildren.length} elemento${subChildren.length === 1 ? '' : 's'} · Pulsa para abrir`
              : `${formatNum(qty, bc3.meta.decimals.medicion)} × ${formatNum(unitPrice, bc3.meta.decimals.precio)} ${bc3.meta.currency}`}
          </span>
          <div class="item-tags">
            ${hasText ? '<span class="mini-tag">Texto</span>' : ''}
            ${hasMeas ? `<span class="mini-tag">${meas.lines.length} med.</span>` : ''}
            ${!isChapter && subChildren.length ? '<span class="mini-tag">Desc.</span>' : ''}
          </div>
        </div>
      </article>
    `;
  }).join('');

  els.itemsList.querySelectorAll('.item-card').forEach(card => {
    card.addEventListener('click', () => {
      const ch = children[Number(card.dataset.idx)];
      const c = bc3.concepts.get(ch.code);
      const subChildren = bc3.decompositions.get(ch.code) || [];
      const isChapter = isChapterNode(ch.code);
      const qty = getChildYield(current.code, ch);

      if (isChapter && subChildren.length > 0) {
        state.navStack.push({
          code: ch.code,
          parentCode: current.code,
          yieldVal: qty,
          label: c?.summary || ch.code
        });
        renderBudgetView();
        setView('budget');
        window.scrollTo(0, 0);
      } else {
        openDetail(ch.code, current.code, qty);
      }
    });
  });
}

function renderTreeView() {
  const bc3 = state.bc3;
  const rootConcept = bc3.concepts.get(bc3.rootCode);
  const rootChildren = bc3.decompositions.get(bc3.rootCode) || [];
  const totalAmount = bc3.getEffectivePrice(bc3.rootCode);

  els.nodeSummary.classList.remove('hidden');
  els.nodeSummary.innerHTML = `
    <div class="node-summary-top">
      <div>
        <span class="node-code">${escapeHtml(bc3.rootCode)}</span>
        <h2 class="node-title">${escapeHtml(rootConcept?.summary || bc3.meta.fileName)}</h2>
      </div>
    </div>
    <div class="node-summary-bottom">
      <span class="node-count">${rootChildren.length} capítulo${rootChildren.length === 1 ? '' : 's'} principales</span>
      <span class="node-total">${formatMoney(totalAmount)}</span>
    </div>
  `;

  if (!rootChildren.length) {
    els.itemsList.innerHTML = `<div class="empty-state">Este presupuesto no contiene capítulos ni partidas.</div>`;
    return;
  }

  const rows = [];

  function buildRows(parentCode, pathPrefix, depth, ancestorSet) {
    const children = bc3.decompositions.get(parentCode) || [];
    let runningBase = 0;

    for (let i = 0; i < children.length; i++) {
      const ch = children[i];
      if (ancestorSet.has(ch.code)) continue;

      const c = bc3.concepts.get(ch.code);
      const subChildren = bc3.decompositions.get(ch.code) || [];
      const isChapter = isChapterNode(ch.code) && subChildren.length > 0;
      const nodeKey = `${pathPrefix}/${ch.code}#${i}`;
      const isOpen = isChapter && state.expandedNodes.has(nodeKey);

      const meas = bc3.getMeasurement(parentCode, ch.code);
      const hasText = bc3.texts.has(ch.code);
      const hasMeas = Boolean(meas && meas.lines.length);
      const unitPrice = ch.code.startsWith('%')
        ? runningBase * (ch.yieldVal / 100)
        : bc3.getEffectivePrice(ch.code);
      const qty = ch.code.startsWith('%') ? 1 : getChildYield(parentCode, ch);
      const amount = ch.code.startsWith('%') ? unitPrice * ch.factor : unitPrice * qty;
      if (!ch.code.startsWith('%')) runningBase += amount;

      const rowIndex = rows.length;
      rows.push({
        isChapter,
        nodeKey,
        code: ch.code,
        parentCode,
        qty,
        unitPrice,
        amount,
        depth,
        isOpen,
        subCount: subChildren.length,
        unit: c?.unit || '',
        summary: c?.summary || ch.code,
        hasText,
        measLines: hasMeas ? meas.lines.length : 0,
        hasDecomp: !isChapter && subChildren.length > 0
      });

      if (isOpen) {
        const nextAnc = new Set(ancestorSet);
        nextAnc.add(ch.code);
        buildRows(ch.code, nodeKey, depth + 1, nextAnc);
      }
    }
  }

  buildRows(bc3.rootCode, 'root', 0, new Set([bc3.rootCode]));

  els.itemsList.innerHTML = `<div class="tree-container">${rows.map((r, idx) => {
    const padLeft = 10 + Math.min(r.depth, 5) * 16;
    const levelClass = r.isChapter ? `tree-chapter level-${Math.min(r.depth, 2)}` : 'tree-part';
    return `
      <div class="tree-row ${levelClass}" data-ridx="${idx}" style="padding-left:${padLeft}px">
        ${r.isChapter
          ? `<span class="tree-toggle ${r.isOpen ? 'open' : ''}">▸</span>`
          : `<span class="tree-dot">•</span>`}
        <div class="tree-body">
          <div class="tree-line-top">
            <div class="tree-title-wrap">
              <span class="tree-code">${escapeHtml(r.code)}</span>
              ${r.unit ? `<span class="badge-unit">${escapeHtml(r.unit)}</span>` : ''}
              <span class="tree-name">${escapeHtml(r.summary)}</span>
            </div>
            <span class="tree-amount">${formatMoney(r.amount)}</span>
          </div>
          <div class="tree-line-sub">
            <span>
              ${r.isChapter
                ? `${r.subCount} elemento${r.subCount === 1 ? '' : 's'}`
                : `${formatNum(r.qty, bc3.meta.decimals.medicion)} × ${formatNum(r.unitPrice, bc3.meta.decimals.precio)} ${bc3.meta.currency}`}
            </span>
            <div class="item-tags">
              ${r.hasText ? '<span class="mini-tag">Texto</span>' : ''}
              ${r.measLines ? `<span class="mini-tag">${r.measLines} med.</span>` : ''}
              ${r.hasDecomp ? '<span class="mini-tag">Desc.</span>' : ''}
            </div>
          </div>
        </div>
      </div>
    `;
  }).join('')}</div>`;

  els.itemsList.querySelectorAll('.tree-row').forEach(el => {
    el.addEventListener('click', () => {
      const r = rows[Number(el.dataset.ridx)];
      if (r.isChapter) {
        if (state.expandedNodes.has(r.nodeKey)) {
          state.expandedNodes.delete(r.nodeKey);
        } else {
          state.expandedNodes.add(r.nodeKey);
        }
        renderTreeView();
      } else {
        state.lastScrollY = window.scrollY;
        openDetail(r.code, r.parentCode, r.qty);
      }
    });
  });
}

function renderSearchResults() {
  const q = state.searchQuery.toLowerCase();
  const bc3 = state.bc3;
  const results = [];

  for (const [code, c] of bc3.concepts) {
    if (c.isRoot) continue;
    const text = bc3.texts.get(code) || '';
    if (
      code.toLowerCase().includes(q) ||
      c.summary.toLowerCase().includes(q) ||
      text.toLowerCase().includes(q)
    ) {
      results.push({ code, concept: c, text });
      if (results.length >= 80) break;
    }
  }

  els.nodeSummary.classList.add('hidden');

  if (!results.length) {
    els.itemsList.innerHTML = `<div class="empty-state">No se encontraron partidas ni capítulos para "${escapeHtml(state.searchQuery)}".</div>`;
    return;
  }

  els.itemsList.innerHTML = results.map((r, i) => {
    const price = bc3.getEffectivePrice(r.code);
    const hasChildren = (bc3.decompositions.get(r.code) || []).length > 0;
    return `
      <article class="item-card ${r.concept.isChapter ? 'is-chapter' : ''}" data-sidx="${i}">
        <div class="item-card-top">
          <div class="item-badges">
            <span class="badge-code">${escapeHtml(r.code)}</span>
            ${r.concept.isChapter ? '<span class="badge-chapter">CAP</span>' : ''}
            ${r.concept.unit ? `<span class="badge-unit">${escapeHtml(r.concept.unit)}</span>` : ''}
          </div>
          <span class="item-amount">${formatMoney(price)}</span>
        </div>
        <div class="item-summary">${escapeHtml(r.concept.summary || r.code)}</div>
        <div class="item-card-bottom">
          <span>${r.text ? escapeHtml(r.text.slice(0, 95)) + (r.text.length > 95 ? '…' : '') : 'Sin descripción ampliada'}</span>
          ${hasChildren ? '<span class="mini-tag">Con hijos</span>' : ''}
        </div>
      </article>
    `;
  }).join('');

  els.itemsList.querySelectorAll('.item-card').forEach(card => {
    card.addEventListener('click', () => {
      const r = results[Number(card.dataset.sidx)];
      openDetail(r.code, null, 1);
    });
  });
}

// ---------- Vista de Detalle Completo ----------

function openDetail(code, parentCode, yieldVal = 1) {
  state.detailStack.push({ code, parentCode, yieldVal });
  renderDetailView();
  setView('detail');
  window.scrollTo(0, 0);
}

function renderDetailView() {
  const bc3 = state.bc3;
  const cur = state.detailStack[state.detailStack.length - 1];
  const concept = bc3.concepts.get(cur.code);
  const fullText = bc3.texts.get(cur.code);
  const meas = bc3.getMeasurement(cur.parentCode, cur.code);
  const decomp = bc3.decompositions.get(cur.code) || [];

  const unitPrice = bc3.getEffectivePrice(cur.code);
  const qty = meas && meas.total ? meas.total : (cur.yieldVal || 1);
  const totalAmount = unitPrice * qty;

  let html = `
    <div class="detail-card">
      <div class="detail-header-badges">
        <span class="badge-code">${escapeHtml(cur.code)}</span>
        ${concept?.unit ? `<span class="badge-unit">Ud: ${escapeHtml(concept.unit)}</span>` : ''}
        ${concept?.date ? `<span class="badge-unit">${escapeHtml(concept.date)}</span>` : ''}
      </div>
      <h2 class="detail-title">${escapeHtml(concept?.summary || cur.code)}</h2>
      <div class="detail-metrics">
        <div class="metric-box">
          <span class="metric-label">Medición</span>
          <span class="metric-value">${formatNum(qty, bc3.meta.decimals.medicion)}</span>
        </div>
        <div class="metric-box">
          <span class="metric-label">Precio</span>
          <span class="metric-value">${formatNum(unitPrice, bc3.meta.decimals.precio)} ${bc3.meta.currency}</span>
        </div>
        <div class="metric-box">
          <span class="metric-label">Importe</span>
          <span class="metric-value highlight">${formatMoney(totalAmount)}</span>
        </div>
      </div>
    </div>
  `;

  // Descripción completa (~T)
  html += `
    <div class="detail-card">
      <h3 class="detail-section-title">Descripción completa</h3>
      ${fullText
        ? `<p class="detail-description">${escapeHtml(fullText)}</p>`
        : `<p class="detail-description" style="color:var(--text-light)">Esta partida no incluye texto descriptivo adicional en este archivo.</p>`}
    </div>
  `;

  // Mediciones (~M)
  if (meas && meas.lines.length > 0) {
    html += `
      <div class="detail-card">
        <h3 class="detail-section-title">Desglose de mediciones (${meas.lines.length} líneas)</h3>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Comentario</th>
                <th class="num">Uds</th>
                <th class="num">Largo</th>
                <th class="num">Ancho</th>
                <th class="num">Alto</th>
                <th class="num">Parcial</th>
              </tr>
            </thead>
            <tbody>
              ${meas.lines.map(l => {
                const isSub = l.type === '1' || l.type === '2';
                return `
                  <tr class="${isSub ? 'subtotal-row' : ''}">
                    <td>${escapeHtml(l.comment || (isSub ? 'Subtotal' : '—'))}</td>
                    <td class="num">${escapeHtml(l.uds)}</td>
                    <td class="num">${escapeHtml(l.length)}</td>
                    <td class="num">${escapeHtml(l.width)}</td>
                    <td class="num">${escapeHtml(l.height)}</td>
                    <td class="num">${l.partial !== null ? formatNum(l.partial, bc3.meta.decimals.medicion) : ''}</td>
                  </tr>
                `;
              }).join('')}
              <tr class="subtotal-row">
                <td colspan="5">Total medición</td>
                <td class="num">${formatNum(meas.total, bc3.meta.decimals.medicion)} ${escapeHtml(concept?.unit || '')}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  // Descomposición (~D)
  if (decomp.length > 0) {
    let runningBase = 0;
    html += `
      <div class="detail-card">
        <h3 class="detail-section-title">Descomposición (${decomp.length} componentes)</h3>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Código / Concepto</th>
                <th class="num">Rend.</th>
                <th class="num">Precio</th>
                <th class="num">Importe</th>
              </tr>
            </thead>
            <tbody>
              ${decomp.map((d, idx) => {
                const dc = bc3.concepts.get(d.code);
                const isPct = d.code.startsWith('%');
                const dPrice = isPct ? runningBase * (d.yieldVal / 100) : bc3.getEffectivePrice(d.code);
                const dQty = isPct ? 1 : d.yieldVal * d.factor;
                const dAmt = isPct ? dPrice * d.factor : dPrice * dQty;
                if (!isPct) runningBase += dAmt;
                return `
                  <tr class="decomp-row" data-didx="${idx}">
                    <td>
                      <div style="font-weight:700;color:var(--primary);font-size:0.78rem">${escapeHtml(d.code)} ${dc?.unit ? `(${escapeHtml(dc.unit)})` : ''}</div>
                      <div>${escapeHtml(dc?.summary || d.code)}</div>
                    </td>
                    <td class="num">${isPct ? formatNum(d.yieldVal, 2) + '%' : formatNum(dQty, bc3.meta.decimals.rendimiento)}</td>
                    <td class="num">${formatNum(isPct ? runningBase : dPrice, bc3.meta.decimals.precio)}</td>
                    <td class="num"><strong>${formatMoney(dAmt)}</strong></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  els.detailContent.innerHTML = html;

  // Permitir pulsar un componente del descompuesto para ver su detalle
  els.detailContent.querySelectorAll('.decomp-row').forEach(row => {
    row.addEventListener('click', () => {
      const d = decomp[Number(row.dataset.didx)];
      if (!d.code.startsWith('%')) {
        openDetail(d.code, cur.code, d.yieldVal * d.factor);
      }
    });
  });
}

// ---------- Eventos ----------

els.fileInput.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (file) handleFile(file);
  e.target.value = '';
});

els.dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropZone.classList.add('dragover');
});
els.dropZone.addEventListener('dragleave', () => {
  els.dropZone.classList.remove('dragover');
});
els.dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  els.dropZone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFile(file);
});

els.btnBack.addEventListener('click', () => {
  if (!els.detailView.classList.contains('hidden')) {
    state.detailStack.pop();
    if (state.detailStack.length > 0) {
      renderDetailView();
      setView('detail');
    } else {
      renderBudgetView();
      setView('budget');
      window.scrollTo(0, state.lastScrollY || 0);
    }
    return;
  }

  if (state.searchQuery) {
    state.searchQuery = '';
    els.searchInput.value = '';
    els.btnClearSearch.classList.add('hidden');
    renderBudgetView();
    setView('budget');
    return;
  }

  if (state.navStack.length > 1) {
    state.navStack.pop();
    renderBudgetView();
    setView('budget');
  }
});

els.btnHome.addEventListener('click', () => {
  state.detailStack = [];
  setView('welcome');
  renderRecentFiles();
});

els.searchInput.addEventListener('input', (e) => {
  state.searchQuery = e.target.value.trim();
  els.btnClearSearch.classList.toggle('hidden', !state.searchQuery);
  renderBudgetView();
  setView('budget');
});

els.btnClearSearch.addEventListener('click', () => {
  state.searchQuery = '';
  els.searchInput.value = '';
  els.btnClearSearch.classList.add('hidden');
  renderBudgetView();
  setView('budget');
});

els.btnModeTree.addEventListener('click', () => {
  if (state.viewMode === 'tree') return;
  state.viewMode = 'tree';
  renderBudgetView();
  setView('budget');
});

els.btnModeDrill.addEventListener('click', () => {
  if (state.viewMode === 'drill') return;
  state.viewMode = 'drill';
  renderBudgetView();
  setView('budget');
});

els.btnExpandAll.addEventListener('click', () => {
  expandAllTreeNodes();
  renderTreeView();
});

els.btnCollapseAll.addEventListener('click', () => {
  state.expandedNodes.clear();
  renderTreeView();
});

// PWA Install & Service Worker
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredPrompt = e;
  els.btnInstall.classList.remove('hidden');
});

els.btnInstall.addEventListener('click', async () => {
  if (!state.deferredPrompt) return;
  state.deferredPrompt.prompt();
  await state.deferredPrompt.userChoice;
  state.deferredPrompt = null;
  els.btnInstall.classList.add('hidden');
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

renderRecentFiles();
