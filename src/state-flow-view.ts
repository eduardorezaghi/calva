import * as crypto from 'crypto';
import * as vscode from 'vscode';
import * as util from './utilities';
import * as nrepl from './nrepl';
import * as replSession from './nrepl/repl-session';
import * as output from './results-output/output';
import {
  buildStateFlowTree,
  formatEdnPretty,
  parseStateFlowSnapshotEvalResult,
  STATE_FLOW_SNAPSHOT_CLJ,
  StateFlowNodeIcon,
  StateFlowNodeSpec,
  StateFlowSnapshot,
} from './state-flow-view-model';

function iconForNode(kind: StateFlowNodeIcon): vscode.ThemeIcon {
  switch (kind) {
    case 'run-pass':
      return new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
    case 'run-fail':
      return new vscode.ThemeIcon('error', new vscode.ThemeColor('testing.iconFailed'));
    case 'run-error':
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('testing.iconErrored'));
    case 'section-state':
      return new vscode.ThemeIcon(
        'symbol-namespace',
        new vscode.ThemeColor('symbolIcon.namespaceForeground')
      );
    case 'section-steps':
      return new vscode.ThemeIcon(
        'list-tree',
        new vscode.ThemeColor('symbolIcon.interfaceForeground')
      );
    case 'section-repl':
      return new vscode.ThemeIcon('debug-console', new vscode.ThemeColor('terminal.ansiCyan'));
    case 'step':
      return new vscode.ThemeIcon(
        'debug-stackframe',
        new vscode.ThemeColor('debugIcon.stepOverForeground')
      );
    case 'match-pass':
      return new vscode.ThemeIcon('check', new vscode.ThemeColor('testing.iconPassed'));
    case 'match-fail':
      return new vscode.ThemeIcon('close', new vscode.ThemeColor('testing.iconFailed'));
    case 'clock':
      return new vscode.ThemeIcon('clock', new vscode.ThemeColor('terminal.ansiYellow'));
    case 'datomic':
      return new vscode.ThemeIcon('database', new vscode.ThemeColor('terminal.ansiCyan'));
    case 'kafka':
      return new vscode.ThemeIcon('mail', new vscode.ThemeColor('terminal.ansiYellow'));
    case 'http':
      return new vscode.ThemeIcon('globe', new vscode.ThemeColor('terminal.ansiBlue'));
    case 'config':
      return new vscode.ThemeIcon('settings-gear', new vscode.ThemeColor('terminal.ansiGreen'));
    case 'fixture':
      return new vscode.ThemeIcon('beaker', new vscode.ThemeColor('symbolIcon.variableForeground'));
    case 'event':
      return new vscode.ThemeIcon('zap', new vscode.ThemeColor('terminal.ansiBlue'));
    case 'event-warn':
      return new vscode.ThemeIcon('zap', new vscode.ThemeColor('terminal.ansiYellow'));
    case 'system':
      return new vscode.ThemeIcon('gear', new vscode.ThemeColor('descriptionForeground'));
    case 'generated':
      return new vscode.ThemeIcon('sparkle', new vscode.ThemeColor('terminal.ansiMagenta'));
    case 'collection':
      return new vscode.ThemeIcon(
        'symbol-object',
        new vscode.ThemeColor('symbolIcon.objectForeground')
      );
    case 'field':
      return new vscode.ThemeIcon(
        'symbol-field',
        new vscode.ThemeColor('symbolIcon.fieldForeground')
      );
    case 'warning':
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
    default:
      return new vscode.ThemeIcon('info', new vscode.ThemeColor('descriptionForeground'));
  }
}

async function resolveFileUri(file: string): Promise<vscode.Uri | undefined> {
  if (!file) {
    return undefined;
  }
  if (file.startsWith('file://')) {
    return vscode.Uri.parse(file);
  }
  if (file.startsWith('/')) {
    return vscode.Uri.file(file);
  }
  const matches = await vscode.workspace.findFiles(
    `**/${file}`,
    '**/{.git,target,node_modules}/**',
    1
  );
  return matches[0];
}

export class StateFlowTreeDataProvider implements vscode.TreeDataProvider<StateFlowNodeSpec> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    StateFlowNodeSpec | undefined | null | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  public treeView?: vscode.TreeView<StateFlowNodeSpec>;
  private snapshot: StateFlowSnapshot | null = null;
  private roots: StateFlowNodeSpec[] = [];
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshing = false;

  getTreeItem(node: StateFlowNodeSpec): vscode.TreeItem {
    const collapsibleState =
      node.collapsible === 'expanded'
        ? vscode.TreeItemCollapsibleState.Expanded
        : node.collapsible === 'collapsed'
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None;

    const item = new vscode.TreeItem(node.label, collapsibleState);
    item.id = node.id;
    item.description = node.description;
    item.iconPath = iconForNode(node.icon);
    item.contextValue = node.contextValue;

    if (node.tooltipEdn || node.tooltipHeader) {
      const md = new vscode.MarkdownString();
      if (node.tooltipHeader) {
        md.appendMarkdown(`**${node.tooltipHeader}** — _click to open fullscreen formatted view_\n\n`);
      }
      if (node.tooltipEdn) {
        md.appendCodeblock(formatEdnPretty(node.tooltipEdn, 78), 'clojure');
      }
      item.tooltip = md;
    }

    if (node.datomicStepRange) {
      item.command = {
        command: 'calva.datomic.openStepDiff',
        title: 'Open Datomic Diff for Step',
        arguments: [
          node.datomicStepRange.svc,
          node.datomicStepRange.from,
          node.datomicStepRange.to,
        ],
      };
    } else if (node.file && node.line) {
      item.command = {
        command: 'calva.stateFlow.jumpToLocation',
        title: 'Jump to Flow Step',
        arguments: [node.file, node.line],
      };
    } else if (node.contextValue === 'stateFlow.value' || node.edn) {
      item.command = {
        command: 'calva.stateFlow.openValueViewer',
        title: 'Open Formatted Fullscreen View',
        arguments: [node],
      };
    }

    return item;
  }

  getChildren(element?: StateFlowNodeSpec): StateFlowNodeSpec[] {
    if (!element) {
      return this.roots;
    }
    return element.children ?? [];
  }

  public clear(): void {
    this.snapshot = null;
    this.roots = [];
    if (this.treeView) {
      this.treeView.description = undefined;
    }
    this._onDidChangeTreeData.fire();
  }

  public isVisible(): boolean {
    return Boolean(this.treeView?.visible);
  }

  public scheduleRefresh(session?: nrepl.NReplSession, delayMs = 150): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      void this.refreshFromSession(session);
    }, delayMs);
  }

  public async refreshFromSession(session?: nrepl.NReplSession): Promise<void> {
    if (this.refreshing || !util.getConnectedState()) {
      return;
    }
    const sess = session ?? replSession.getSession(util.tryToGetActiveTextEditor()?.document);
    if (!sess) {
      return;
    }
    this.refreshing = true;
    try {
      const evalVal = await sess.eval(STATE_FLOW_SNAPSHOT_CLJ, 'user', {
        pprintOptions: { enabled: false },
      }).value;
      const parsed = parseStateFlowSnapshotEvalResult(evalVal);
      if (parsed) {
        this.snapshot = parsed;
        this.roots = buildStateFlowTree(parsed);
        if (this.treeView) {
          const watchTag = parsed.watchEnabled ? ' [live]' : '';
          if (parsed.timeline) {
            const st = (parsed.timeline.status ?? 'pass').toUpperCase();
            this.treeView.description = `${st} · ${parsed.timeline.totalMs ?? 0}ms${watchTag}`;
          } else if (parsed.replState) {
            this.treeView.description = `REPL state${watchTag}`;
          } else {
            this.treeView.description = watchTag ? 'live stream on' : undefined;
          }
        }
        this._onDidChangeTreeData.fire();
      }
    } catch {
      // Ignore if session disconnected or cljdev is not loaded.
    } finally {
      this.refreshing = false;
    }
  }

  public async toggleWatch(): Promise<void> {
    if (!util.getConnectedState()) {
      void vscode.window.showInformationMessage('Connect to a REPL first to toggle live timeline.');
      return;
    }
    const sess = replSession.getSession(util.tryToGetActiveTextEditor()?.document);
    if (!sess) {
      return;
    }
    try {
      const res = await sess.eval(
        `(when-let [f (requiring-resolve 'cljdev.state-timeline/watch-defflow!)] (f))`,
        'user',
        { pprintOptions: { enabled: false } }
      ).value;
      const enabled = res?.trim() === 'true';
      output.appendLineOtherOut(
        `State-Flow live timeline streaming: ${enabled ? 'ENABLED' : 'DISABLED'}`
      );
      await this.refreshFromSession(sess);
    } catch (err) {
      void vscode.window.showWarningMessage(`Could not toggle State-Flow live timeline: ${err}`);
    }
  }
}

let activeProvider: StateFlowTreeDataProvider | undefined;
let activeValueViewerPanel: vscode.WebviewPanel | undefined;

export interface SerializableViewerNode {
  id: string;
  label: string;
  description: string;
  header: string;
  rawEdn: string;
  prettyEdn: string;
  isGenerated: boolean;
  children: SerializableViewerNode[];
}

function toSerializableViewerNode(node: StateFlowNodeSpec): SerializableViewerNode {
  const raw = node.edn ?? node.tooltipEdn ?? node.description ?? node.label;
  return {
    id: node.id,
    label: node.label,
    description: node.description ?? '',
    header: node.tooltipHeader ?? node.label,
    rawEdn: raw,
    prettyEdn: formatEdnPretty(raw, 86),
    isGenerated: node.icon === 'generated',
    children: (node.children ?? []).map(toSerializableViewerNode),
  };
}

async function openStateFlowValueInEditor(node?: StateFlowNodeSpec, rawEdnOverride?: string): Promise<void> {
  const raw = rawEdnOverride ?? node?.edn ?? node?.tooltipEdn ?? node?.description ?? node?.label;
  if (!raw) {
    return;
  }
  const headerComment = node?.tooltipHeader ? `;; ${node.tooltipHeader}\n` : '';
  const formatted = `${headerComment}${formatEdnPretty(raw, 88)}\n`;
  const doc = await vscode.workspace.openTextDocument({
    language: 'clojure',
    content: formatted,
  });
  await vscode.window.showTextDocument(doc, {
    viewColumn: vscode.ViewColumn.Active,
    preview: false,
  });
}

export function buildStateFlowValueViewerHtml(webview: vscode.Webview, nonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
  :root {
    --bg: var(--vscode-editor-background);
    --fg: var(--vscode-editor-foreground, var(--vscode-foreground));
    --muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-panel-border, rgba(128,128,128,0.22));
    --header-bg: var(--vscode-editorGroupHeader-tabsBackground, rgba(128,128,128,0.08));
    --hover-bg: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12));
    --sel-bg: var(--vscode-list-activeSelectionBackground, rgba(77, 170, 252, 0.22));
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, rgba(128,128,128,0.3));
    --accent: var(--vscode-textLink-foreground, #4daafc);
    --kw-fg: var(--vscode-debugTokenExpression-name, #56b6c2);
    --str-fg: var(--vscode-debugTokenExpression-string, #ce9178);
    --num-fg: var(--vscode-debugTokenExpression-number, #b5cea8);
    --bool-fg: var(--vscode-debugTokenExpression-boolean, #569cd6);
    --tag-fg: var(--vscode-terminal-ansiMagenta, #c586c0);
    --match-bg: rgba(234, 179, 8, 0.35);
    --mono: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    font-size: 12.5px;
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    padding: 8px 14px;
    background: var(--header-bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .title-wrap {
    display: flex;
    flex-direction: column;
    gap: 1px;
    margin-right: 8px;
  }
  .title-main {
    font-family: var(--mono);
    font-weight: 700;
    font-size: 13px;
    color: var(--accent);
  }
  .title-sub {
    font-size: 11px;
    color: var(--muted);
  }
  .seg {
    display: inline-flex;
    border: 1px solid var(--input-border);
    border-radius: 4px;
    overflow: hidden;
  }
  .seg button {
    background: transparent;
    color: var(--muted);
    border: none;
    padding: 3px 10px;
    font-size: 11.5px;
    cursor: pointer;
    white-space: nowrap;
  }
  .seg button + button {
    border-left: 1px solid var(--input-border);
  }
  .seg button.active {
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.26));
    color: var(--fg);
    font-weight: 600;
  }
  input[type="text"] {
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: 4px;
    padding: 3px 8px;
    font-size: 12px;
    height: 25px;
    width: 210px;
    outline: none;
  }
  input[type="text"]:focus {
    border-color: var(--vscode-focusBorder, var(--accent));
  }
  .chk {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11.5px;
    color: var(--muted);
    cursor: pointer;
    user-select: none;
  }
  .actions {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .btn {
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.2));
    color: var(--vscode-button-secondaryForeground, var(--fg));
    border: 1px solid var(--input-border);
    border-radius: 4px;
    padding: 3px 10px;
    font-size: 11.5px;
    cursor: pointer;
    white-space: nowrap;
  }
  .btn.primary {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #fff);
    border-color: transparent;
  }
  .btn:hover {
    opacity: 0.92;
  }
  .crumbs {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    padding: 5px 14px;
    background: rgba(128, 128, 128, 0.05);
    border-bottom: 1px solid var(--border);
    font-family: var(--mono);
    font-size: 11.5px;
    flex-shrink: 0;
  }
  .crumb {
    color: var(--accent);
    cursor: pointer;
    padding: 1px 5px;
    border-radius: 3px;
  }
  .crumb:hover {
    background: var(--hover-bg);
    text-decoration: underline;
  }
  .crumb.current {
    color: var(--fg);
    font-weight: 700;
  }
  .crumb-sep {
    color: var(--muted);
  }
  .workspace {
    flex: 1;
    display: flex;
    overflow: hidden;
  }
  .tree-pane {
    width: 38%;
    min-width: 240px;
    max-width: 55%;
    border-right: 1px solid var(--border);
    overflow: auto;
    padding: 6px 0;
  }
  .tree-pane.full {
    width: 100%;
    max-width: 100%;
    border-right: none;
  }
  .code-pane {
    flex: 1;
    overflow: auto;
    padding: 10px 0;
  }
  .tree-row {
    display: flex;
    align-items: baseline;
    gap: 6px;
    padding: 3px 10px;
    font-family: var(--mono);
    font-size: 12px;
    cursor: pointer;
    user-select: none;
  }
  .tree-row:hover {
    background: var(--hover-bg);
  }
  .tree-row.selected {
    background: var(--sel-bg);
  }
  .twisty {
    display: inline-block;
    width: 14px;
    color: var(--muted);
    text-align: center;
    flex-shrink: 0;
  }
  .t-key {
    color: var(--kw-fg);
    font-weight: 600;
    flex-shrink: 0;
  }
  .t-preview {
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .code-table {
    width: 100%;
    border-collapse: collapse;
    font-family: var(--mono);
    font-size: 12.5px;
    line-height: 1.48;
  }
  .code-table td.ln {
    width: 44px;
    padding: 0 12px 0 10px;
    text-align: right;
    color: var(--muted);
    opacity: 0.55;
    user-select: none;
    vertical-align: top;
  }
  .code-table td.code-line {
    padding: 0 16px 0 4px;
    white-space: pre;
  }
  .code-table.wrap td.code-line {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .tok-kw { color: var(--kw-fg); }
  .tok-str { color: var(--str-fg); }
  .tok-num { color: var(--num-fg); }
  .tok-bool { color: var(--bool-fg); font-weight: 600; }
  .tok-tag { color: var(--tag-fg); }
  .tok-gen { color: var(--tag-fg); font-style: italic; }
  .hl-match {
    background: var(--match-bg);
    border-radius: 2px;
    outline: 1px solid rgba(234, 179, 8, 0.7);
  }
  .footer {
    padding: 4px 14px;
    font-size: 11px;
    color: var(--muted);
    background: var(--header-bg);
    border-top: 1px solid var(--border);
    flex-shrink: 0;
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div class="title-wrap">
      <div class="title-main" id="titleMain">State-Flow Value</div>
      <div class="title-sub" id="titleSub"></div>
    </div>

    <div class="seg" id="viewSeg">
      <button data-view="split" class="active">Split (Tree + Formatted EDN)</button>
      <button data-view="edn">Formatted EDN</button>
      <button data-view="tree">Interactive Tree</button>
    </div>

    <input id="searchInput" type="text" placeholder="Search keys or values…">
    <label class="chk"><input type="checkbox" id="wrapChk" checked> wrap lines</label>

    <div class="actions">
      <button class="btn" id="copyBtn" title="Copy formatted multi-line EDN">📋 Copy Formatted EDN</button>
      <button class="btn primary" id="editorBtn" title="Open formatted EDN in a Clojure editor tab">↗ Open in Clojure Editor (.edn)</button>
    </div>
  </div>

  <div class="crumbs" id="crumbBar"></div>

  <div class="workspace" id="workspace"></div>
  <div class="footer" id="footerBar"></div>

<script nonce="${nonce}">
(function() {
  const vscode = acquireVsCodeApi();
  let rootNode = null;
  let selectedPath = []; // array of nodes from rootNode to focused node
  let viewMode = 'split'; // 'split' | 'edn' | 'tree'
  let searchQuery = '';
  let wrapLines = true;
  const collapsedIds = new Set();

  const titleMain = document.getElementById('titleMain');
  const titleSub = document.getElementById('titleSub');
  const viewSeg = document.getElementById('viewSeg');
  const searchInput = document.getElementById('searchInput');
  const wrapChk = document.getElementById('wrapChk');
  const copyBtn = document.getElementById('copyBtn');
  const editorBtn = document.getElementById('editorBtn');
  const crumbBar = document.getElementById('crumbBar');
  const workspace = document.getElementById('workspace');
  const footerBar = document.getElementById('footerBar');

  function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function currentFocusedNode() {
    return selectedPath.length > 0 ? selectedPath[selectedPath.length - 1] : rootNode;
  }

  function highlightClojureLine(rawLine, queryLower) {
    // Tokenize line for Clojure syntax highlighting while escaping HTML safely
    const tokenRe = /("(?:\\\\.|[^"\\\\])*")|(#[a-zA-Z][\\w./+-]*|#function\\[[^\\]]*\\])|(:[\\w./+*!?-]+)|(\\b(?:-?\\d+(?:\\.\\d+)?[MN]?|true|false|nil)\\b)/g;
    let out = '';
    let lastIdx = 0;
    let m;

    const appendText = (txt, cls) => {
      let html = esc(txt);
      if (queryLower && txt.toLowerCase().includes(queryLower)) {
        const idx = txt.toLowerCase().indexOf(queryLower);
        const before = esc(txt.slice(0, idx));
        const hit = esc(txt.slice(idx, idx + queryLower.length));
        const after = esc(txt.slice(idx + queryLower.length));
        html = before + '<span class="hl-match">' + hit + '</span>' + after;
      }
      return cls ? '<span class="' + cls + '">' + html + '</span>' : html;
    };

    while ((m = tokenRe.exec(rawLine)) !== null) {
      if (m.index > lastIdx) {
        out += appendText(rawLine.slice(lastIdx, m.index), '');
      }
      const full = m[0];
      if (m[1]) {
        out += appendText(full, full.includes('__generated') ? 'tok-gen' : 'tok-str');
      } else if (m[2]) {
        out += appendText(full, 'tok-tag');
      } else if (m[3]) {
        out += appendText(full, full.includes('__generated') ? 'tok-gen' : 'tok-kw');
      } else if (m[4]) {
        const isBool = full === 'true' || full === 'false' || full === 'nil';
        out += appendText(full, isBool ? 'tok-bool' : 'tok-num');
      }
      lastIdx = m.index + full.length;
    }
    if (lastIdx < rawLine.length) {
      out += appendText(rawLine.slice(lastIdx), '');
    }
    return out;
  }

  function nodeMatchesSearch(node, qLower) {
    if (!qLower) return true;
    if ((node.label || '').toLowerCase().includes(qLower)) return true;
    if ((node.description || '').toLowerCase().includes(qLower)) return true;
    if ((node.rawEdn || '').toLowerCase().includes(qLower)) return true;
    return (node.children || []).some(c => nodeMatchesSearch(c, qLower));
  }

  function renderCrumbs() {
    if (!rootNode) {
      crumbBar.innerHTML = '';
      return;
    }
    const parts = [];
    for (let i = 0; i < selectedPath.length; i++) {
      const n = selectedPath[i];
      const isLast = i === selectedPath.length - 1;
      if (i > 0) parts.push('<span class="crumb-sep">›</span>');
      parts.push(
        '<span class="crumb' + (isLast ? ' current' : '') + '" data-crumb-idx="' + i + '">' +
        esc(n.label) + '</span>'
      );
    }
    crumbBar.innerHTML = '<span style="color:var(--muted);margin-right:4px">Focus:</span>' + parts.join('');
    for (const el of crumbBar.querySelectorAll('[data-crumb-idx]')) {
      el.addEventListener('click', () => {
        const idx = Number(el.dataset.crumbIdx);
        selectedPath = selectedPath.slice(0, idx + 1);
        renderAll();
      });
    }
  }

  function buildTreeRowsHtml(node, pathArr, depth, qLower, focusedId) {
    if (!nodeMatchesSearch(node, qLower)) return '';
    const hasKids = node.children && node.children.length > 0;
    const isCollapsed = collapsedIds.has(node.id) && !qLower;
    const isSelected = node.id === focusedId;
    const indentPx = 8 + depth * 16;
    const twisty = hasKids ? (isCollapsed ? '▸' : '▾') : '·';
    const pathIds = pathArr.map(p => p.id).join('||');

    let html =
      '<div class="tree-row' + (isSelected ? ' selected' : '') + '" style="padding-left:' + indentPx + 'px" data-path="' + esc(pathIds) + '" data-id="' + esc(node.id) + '" data-has-kids="' + (hasKids ? '1' : '0') + '">' +
      '<span class="twisty" data-toggle="' + esc(node.id) + '">' + twisty + '</span>' +
      '<span class="t-key">' + esc(node.label) + '</span>' +
      '<span class="t-preview">' + esc(node.description) + '</span>' +
      '</div>';

    if (hasKids && !isCollapsed) {
      for (const child of node.children) {
        html += buildTreeRowsHtml(child, pathArr.concat([child]), depth + 1, qLower, focusedId);
      }
    }
    return html;
  }

  function findNodePathByIds(idList) {
    if (!rootNode || idList.length === 0) return [rootNode];
    const out = [rootNode];
    let cur = rootNode;
    for (let i = 1; i < idList.length; i++) {
      const next = (cur.children || []).find(c => c.id === idList[i]);
      if (!next) break;
      out.push(next);
      cur = next;
    }
    return out;
  }

  function renderAll() {
    if (!rootNode) return;
    const focused = currentFocusedNode();
    titleMain.textContent = focused.label;
    titleSub.textContent = focused.header && focused.header !== focused.label ? focused.header : '';
    renderCrumbs();

    const qLower = searchQuery.trim().toLowerCase();
    const hasTree = rootNode.children && rootNode.children.length > 0;
    const effectiveMode = (!hasTree && viewMode === 'split') ? 'edn' : viewMode;

    let treeHtml = '';
    if (effectiveMode === 'split' || effectiveMode === 'tree') {
      const rows = buildTreeRowsHtml(rootNode, [rootNode], 0, qLower, focused.id);
      treeHtml = '<div class="tree-pane' + (effectiveMode === 'tree' ? ' full' : '') + '">' +
        (rows || '<div style="padding:14px;color:var(--muted)">No keys matched filter.</div>') +
        '</div>';
    }

    let codeHtml = '';
    let lineCount = 0;
    if (effectiveMode === 'split' || effectiveMode === 'edn') {
      const pretty = focused.prettyEdn || focused.rawEdn || '';
      const lines = pretty.split('\\n');
      lineCount = lines.length;
      const trs = lines.map((line, i) =>
        '<tr><td class="ln">' + (i + 1) + '</td><td class="code-line">' +
        highlightClojureLine(line, qLower) + '</td></tr>'
      ).join('');
      codeHtml = '<div class="code-pane"><table class="code-table' + (wrapLines ? ' wrap' : '') + '"><tbody>' +
        trs + '</tbody></table></div>';
    }

    workspace.innerHTML = treeHtml + codeHtml;
    footerBar.textContent =
      'Focused: ' + selectedPath.map(p => p.label).join(' › ') +
      (lineCount > 0 ? ' · ' + lineCount + ' formatted lines' : '') +
      ' · Click any tree node to inspect its formatted subtree, or click "Open in Clojure Editor (.edn)" for Paredit & REPL eval';

    for (const row of workspace.querySelectorAll('.tree-row')) {
      row.addEventListener('click', (ev) => {
        const toggleEl = ev.target.closest('[data-toggle]');
        const id = row.dataset.id;
        const hasKids = row.dataset.hasKids === '1';
        if (toggleEl && hasKids) {
          if (collapsedIds.has(id)) collapsedIds.delete(id);
          else collapsedIds.add(id);
          renderAll();
          return;
        }
        const ids = (row.dataset.path || '').split('||').filter(Boolean);
        selectedPath = findNodePathByIds(ids);
        renderAll();
      });
    }
  }

  viewSeg.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-view]');
    if (!btn) return;
    viewMode = btn.dataset.view;
    for (const b of viewSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
    renderAll();
  });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value || '';
    renderAll();
  });

  wrapChk.addEventListener('change', () => {
    wrapLines = wrapChk.checked;
    renderAll();
  });

  copyBtn.addEventListener('click', () => {
    const focused = currentFocusedNode();
    if (focused) {
      vscode.postMessage({ type: 'copy', text: focused.prettyEdn || focused.rawEdn });
    }
  });

  editorBtn.addEventListener('click', () => {
    const focused = currentFocusedNode();
    if (focused) {
      vscode.postMessage({
        type: 'openEditor',
        text: focused.prettyEdn || focused.rawEdn,
        header: focused.header || focused.label
      });
    }
  });

  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (msg?.type === 'loadNode' && msg.node) {
      rootNode = msg.node;
      selectedPath = [rootNode];
      collapsedIds.clear();
      const hasTree = rootNode.children && rootNode.children.length > 0;
      viewMode = hasTree ? 'split' : 'edn';
      for (const b of viewSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.view === viewMode);
      }
      renderAll();
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
}

export function openStateFlowValueViewer(node?: StateFlowNodeSpec): void {
  if (!node) {
    return;
  }
  const serialized = toSerializableViewerNode(node);
  const title = `State-Flow: ${node.label}`;

  if (activeValueViewerPanel) {
    activeValueViewerPanel.title = title;
    activeValueViewerPanel.reveal(vscode.ViewColumn.Active, false);
    void activeValueViewerPanel.webview.postMessage({ type: 'loadNode', node: serialized });
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    'calva.stateFlowValueViewer',
    title,
    { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
    { enableScripts: true, retainContextWhenHidden: true }
  );
  activeValueViewerPanel = panel;
  const nonce = crypto.randomBytes(16).toString('base64');
  panel.webview.html = buildStateFlowValueViewerHtml(panel.webview, nonce);

  panel.webview.onDidReceiveMessage((msg) => {
    if (msg?.type === 'ready') {
      void panel.webview.postMessage({ type: 'loadNode', node: serialized });
    } else if (msg?.type === 'copy' && typeof msg.text === 'string') {
      void vscode.env.clipboard.writeText(msg.text);
      void vscode.window.setStatusBarMessage('Copied formatted State-Flow EDN to clipboard', 2000);
    } else if (msg?.type === 'openEditor' && typeof msg.text === 'string') {
      void openStateFlowValueInEditor(
        {
          id: node.id,
          label: node.label,
          tooltipHeader: typeof msg.header === 'string' ? msg.header : node.tooltipHeader,
          icon: node.icon,
          collapsible: 'none',
        },
        msg.text
      );
    }
  });

  panel.onDidDispose(() => {
    if (activeValueViewerPanel === panel) {
      activeValueViewerPanel = undefined;
    }
  });
}

export function getStateFlowViewProvider(): StateFlowTreeDataProvider | undefined {
  return activeProvider;
}

export function scheduleRefreshFromSession(session?: nrepl.NReplSession, delayMs = 150): void {
  activeProvider?.scheduleRefresh(session, delayMs);
}

export function registerStateFlowView(context: vscode.ExtensionContext): StateFlowTreeDataProvider {
  const provider = new StateFlowTreeDataProvider();
  activeProvider = provider;

  const treeView = vscode.window.createTreeView('calva.stateFlow', {
    treeDataProvider: provider,
    showCollapseAll: true,
  });
  provider.treeView = treeView;

  context.subscriptions.push(
    treeView,
    treeView.onDidChangeVisibility((ev) => {
      if (ev.visible && util.getConnectedState()) {
        provider.scheduleRefresh(undefined, 50);
      }
    }),
    vscode.commands.registerCommand('calva.stateFlow.refresh', () => {
      void provider.refreshFromSession();
    }),
    vscode.commands.registerCommand('calva.stateFlow.toggleWatch', () => {
      void provider.toggleWatch();
    }),
    vscode.commands.registerCommand('calva.stateFlow.clear', () => {
      provider.clear();
    }),
    vscode.commands.registerCommand('calva.stateFlow.copyEdn', (node?: StateFlowNodeSpec) => {
      const text = node?.edn ?? node?.tooltipEdn ?? node?.description ?? node?.label;
      if (text) {
        void vscode.env.clipboard.writeText(formatEdnPretty(text, 88));
        void vscode.window.setStatusBarMessage('Copied formatted State-Flow EDN to clipboard', 2000);
      }
    }),
    vscode.commands.registerCommand(
      'calva.stateFlow.openValueViewer',
      (node?: StateFlowNodeSpec) => {
        openStateFlowValueViewer(node);
      }
    ),
    vscode.commands.registerCommand(
      'calva.stateFlow.openValueInEditor',
      (node?: StateFlowNodeSpec) => {
        void openStateFlowValueInEditor(node);
      }
    ),
    vscode.commands.registerCommand(
      'calva.stateFlow.jumpToLocation',
      async (file: string, line: number) => {
        const uri = await resolveFileUri(file);
        if (!uri) {
          return;
        }
        const doc = await vscode.workspace.openTextDocument(uri);
        const editor = await vscode.window.showTextDocument(doc, { preserveFocus: false });
        const pos = new vscode.Position(Math.max(0, line - 1), 0);
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
      }
    )
  );

  return provider;
}
