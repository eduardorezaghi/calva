import * as crypto from 'crypto';
import * as vscode from 'vscode';
import * as util from './utilities';
import * as nrepl from './nrepl';
import * as replSession from './nrepl/repl-session';
import {
  buildDatomicQueryClj,
  DatomicPanelSnapshot,
  DatomicQueryOptions,
  extractDatalogQueryFromText,
  findEnclosingDatalogFormAtCursor,
  parseDatomicSnapshotEvalResult,
} from './datomic-panel-model';

async function resolveWorkspaceFile(file: string): Promise<vscode.Uri | undefined> {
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

export class DatomicPanelViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'calva.datomicView';

  private view?: vscode.WebviewView;
  private queryOpts: DatomicQueryOptions = {
    presetId: 'all',
    tableTarget: 'after',
    includeSchema: false,
    includeTxMeta: false,
    maxRows: 500,
  };
  private lastSnapshot: DatomicPanelSnapshot | null = null;
  private refreshTimer?: ReturnType<typeof setTimeout>;
  private refreshing = false;
  private pendingCaptureStar1 = false;
  private queuedRefresh?: {
    session?: nrepl.NReplSession;
    captureStar1: boolean;
    resetRange: boolean;
  };

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
    };
    webviewView.webview.html = this.buildHtml(webviewView.webview);

    webviewView.webview.onDidReceiveMessage((msg) => {
      switch (msg?.type) {
        case 'ready':
          if (this.lastSnapshot) {
            void this.postSnapshot(this.lastSnapshot);
          }
          if (util.getConnectedState()) {
            this.scheduleRefresh(undefined, 30, true);
          }
          break;

        case 'query': {
          const presetId = typeof msg.presetId === 'string' ? msg.presetId : 'custom';
          const isAll = presetId === 'all';
          this.queryOpts = {
            ...this.queryOpts,
            dbId: msg.dbId || undefined,
            presetId,
            tBefore: !isAll && typeof msg.tBefore === 'number' ? msg.tBefore : undefined,
            tAfter: !isAll && typeof msg.tAfter === 'number' ? msg.tAfter : undefined,
            tableTarget: msg.tableTarget === 'before' ? 'before' : 'after',
            filter: typeof msg.filter === 'string' ? msg.filter : '',
            includeSchema: Boolean(msg.includeSchema),
            includeTxMeta: Boolean(msg.includeTxMeta),
            datalogQuery:
              typeof msg.datalogQuery === 'string'
                ? msg.datalogQuery.trim() || undefined
                : this.queryOpts.datalogQuery,
            queryArgs:
              typeof msg.queryArgs === 'string'
                ? msg.queryArgs.trim() || undefined
                : this.queryOpts.queryArgs,
          };
          void this.refreshFromSession(undefined, false);
          break;
        }

        case 'copy':
          if (typeof msg.text === 'string' && msg.text.length > 0) {
            void vscode.env.clipboard.writeText(msg.text);
            void vscode.window.setStatusBarMessage('Copied Datomic EDN to clipboard', 2000);
          }
          break;

        case 'jump':
          if (typeof msg.file === 'string' && typeof msg.line === 'number') {
            void this.jumpToSource(msg.file, msg.line);
          }
          break;
      }
    });

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible && util.getConnectedState()) {
        this.scheduleRefresh(undefined, 50, true);
      }
    });
  }

  public isVisible(): boolean {
    return Boolean(this.view?.visible);
  }

  public async openStepRange(svc: string, tBefore: number, tAfter: number): Promise<void> {
    this.queryOpts = {
      ...this.queryOpts,
      dbId: svc,
      presetId: 'step',
      tBefore,
      tAfter,
    };
    await vscode.commands.executeCommand('calva.datomicView.focus');
    await this.refreshFromSession(undefined, false);
    if (this.view) {
      void this.view.webview.postMessage({ type: 'setMode', mode: 'diff' });
    }
  }

  public async openDatalogQuery(datalogQuery: string, queryArgs?: string): Promise<void> {
    this.queryOpts = {
      ...this.queryOpts,
      datalogQuery: datalogQuery.trim(),
      queryArgs: queryArgs?.trim() || undefined,
    };
    await vscode.commands.executeCommand('calva.datomicView.focus');
    await this.refreshFromSession(undefined, false);
    if (this.view) {
      void this.view.webview.postMessage({
        type: 'setMode',
        mode: 'query',
        datalogQuery: this.queryOpts.datalogQuery,
        queryArgs: this.queryOpts.queryArgs || '',
      });
    }
  }

  public getCurrentDatalogQuery(): string | undefined {
    return this.queryOpts.datalogQuery;
  }

  public scheduleRefresh(session?: nrepl.NReplSession, delayMs = 180, captureStar1 = false): void {
    if (captureStar1) {
      this.pendingCaptureStar1 = true;
    }
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = setTimeout(() => {
      const cap = this.pendingCaptureStar1;
      this.pendingCaptureStar1 = false;
      void this.refreshFromSession(session, cap);
    }, delayMs);
  }

  public async refreshFromSession(
    session?: nrepl.NReplSession,
    captureStar1 = false,
    resetRange = false
  ): Promise<void> {
    if (resetRange) {
      this.queryOpts.presetId = 'all';
      this.queryOpts.tBefore = undefined;
      this.queryOpts.tAfter = undefined;
    }
    if (!util.getConnectedState()) {
      return;
    }
    if (this.refreshing) {
      this.queuedRefresh = {
        session: session ?? this.queuedRefresh?.session,
        captureStar1: captureStar1 || Boolean(this.queuedRefresh?.captureStar1),
        resetRange: resetRange || Boolean(this.queuedRefresh?.resetRange),
      };
      return;
    }
    const sess = session ?? replSession.getSession(util.tryToGetActiveTextEditor()?.document);
    if (!sess) {
      return;
    }
    this.refreshing = true;
    try {
      const clj = buildDatomicQueryClj(this.queryOpts, captureStar1);
      const raw = await sess.eval(clj, 'user', {
        pprintOptions: { enabled: false },
      }).value;
      const snap = parseDatomicSnapshotEvalResult(raw);
      if (snap) {
        this.lastSnapshot = snap;
        if (this.view) {
          const dc = snap.diffCounts;
          const totalChanges = dc ? (dc.added || 0) + (dc.modified || 0) + (dc.retracted || 0) : 0;
          this.view.description = snap.available
            ? `t ${snap.tBefore ?? 0}→${snap.tAfter ?? 0} · ${totalChanges} changes`
            : undefined;
          await this.postSnapshot(snap);
        }
      }
    } catch {
      // Ignore transient eval errors if session disconnects mid-query
    } finally {
      this.refreshing = false;
      if (this.queuedRefresh) {
        const next = this.queuedRefresh;
        this.queuedRefresh = undefined;
        void this.refreshFromSession(next.session, next.captureStar1, next.resetRange);
      }
    }
  }

  public async clear(): Promise<void> {
    this.queryOpts = {
      presetId: 'all',
      tableTarget: 'after',
      includeSchema: false,
      includeTxMeta: false,
      maxRows: 500,
    };
    this.lastSnapshot = {
      available: false,
      reason: 'Cleared. Run a defflow or evaluate a Datomic tx.',
    };
    if (util.getConnectedState()) {
      const sess = replSession.getSession(util.tryToGetActiveTextEditor()?.document);
      if (sess) {
        try {
          await sess.eval(
            `(when-let [c (try (requiring-resolve 'cljdev.datomic-inspector/clear!) (catch Throwable _ nil))] (c))`,
            'user',
            { pprintOptions: { enabled: false } }
          ).value;
        } catch {
          // Ignore
        }
      }
    }
    if (this.view) {
      this.view.description = undefined;
      await this.postSnapshot(this.lastSnapshot);
    }
  }

  private async postSnapshot(snapshot: DatomicPanelSnapshot): Promise<void> {
    if (!this.view) {
      return;
    }
    await this.view.webview.postMessage({
      type: 'snapshot',
      snapshot,
      opts: this.queryOpts,
    });
  }

  private async jumpToSource(file: string, line: number): Promise<void> {
    const uri = await resolveWorkspaceFile(file);
    if (!uri) {
      return;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    const editor = await vscode.window.showTextDocument(doc, { preserveFocus: false });
    const pos = new vscode.Position(Math.max(0, line - 1), 0);
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
  }

  private buildHtml(webview: vscode.Webview): string {
    const nonce = crypto.randomBytes(16).toString('base64');
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style nonce="${nonce}">
  :root {
    --bg: var(--vscode-panel-background, var(--vscode-editor-background));
    --fg: var(--vscode-foreground);
    --muted: var(--vscode-descriptionForeground);
    --border: var(--vscode-panel-border, rgba(128,128,128,0.22));
    --header-bg: var(--vscode-editorGroupHeader-tabsBackground, rgba(128,128,128,0.08));
    --hover-bg: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12));
    --input-bg: var(--vscode-input-background);
    --input-fg: var(--vscode-input-foreground);
    --input-border: var(--vscode-input-border, rgba(128,128,128,0.3));
    --added-fg: var(--vscode-gitDecoration-addedResourceForeground, #73c991);
    --removed-fg: var(--vscode-gitDecoration-deletedResourceForeground, #f14c4c);
    --modified-fg: var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d);
    --ins-line-bg: var(--vscode-diffEditor-insertedLineBackground, rgba(46, 160, 67, 0.16));
    --rem-line-bg: var(--vscode-diffEditor-removedLineBackground, rgba(248, 81, 73, 0.16));
    --ins-word-bg: var(--vscode-diffEditor-insertedTextBackground, rgba(46, 160, 67, 0.40));
    --rem-word-bg: var(--vscode-diffEditor-removedTextBackground, rgba(248, 81, 73, 0.40));
    --empty-side-bg: var(--vscode-diffEditor-diagonalFill, rgba(128, 128, 128, 0.06));
    --hunk-bg: rgba(77, 170, 252, 0.09);
    --hunk-fg: var(--vscode-textLink-foreground, #75beff);
    --gen-fg: var(--vscode-terminal-ansiMagenta, #c586c0);
    --accent: var(--vscode-textLink-foreground, #4daafc);
    --mono: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
    font-size: 12px;
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    background: var(--header-bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  select, input[type="text"] {
    background: var(--input-bg);
    color: var(--input-fg);
    border: 1px solid var(--input-border);
    border-radius: 3px;
    padding: 2px 6px;
    font-size: 11.5px;
    height: 23px;
    outline: none;
  }
  select:focus, input[type="text"]:focus {
    border-color: var(--vscode-focusBorder, var(--accent));
  }
  .seg {
    display: inline-flex;
    border: 1px solid var(--input-border);
    border-radius: 3px;
    overflow: hidden;
  }
  .seg button {
    background: transparent;
    color: var(--muted);
    border: none;
    padding: 2px 8px;
    font-size: 11px;
    height: 21px;
    cursor: pointer;
    white-space: nowrap;
  }
  .seg button + button {
    border-left: 1px solid var(--input-border);
  }
  .seg button.active {
    background: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.24));
    color: var(--fg);
    font-weight: 600;
  }
  .lbl {
    color: var(--muted);
    font-size: 11px;
  }
  .chk {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    color: var(--muted);
    font-size: 11px;
    cursor: pointer;
    user-select: none;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 3px;
    background: rgba(77, 170, 252, 0.16);
    color: var(--accent);
    font-family: var(--mono);
    font-size: 11px;
    cursor: pointer;
  }
  .counts {
    display: inline-flex;
    gap: 6px;
    font-family: var(--mono);
    font-size: 11px;
    margin-left: auto;
  }
  .c-add { color: var(--added-fg); }
  .c-mod { color: var(--modified-fg); }
  .c-rem { color: var(--removed-fg); }
  .jump-btn {
    background: transparent;
    color: var(--accent);
    border: 1px solid var(--input-border);
    border-radius: 3px;
    height: 23px;
    padding: 0 6px;
    font-size: 11px;
    cursor: pointer;
  }
  .table-wrap {
    flex: 1;
    overflow: auto;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-family: var(--mono);
    font-size: 11.5px;
  }
  thead th {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--header-bg);
    color: var(--muted);
    font-weight: 600;
    text-align: left;
    padding: 5px 8px;
    border-bottom: 1px solid var(--border);
    cursor: pointer;
    user-select: none;
    white-space: nowrap;
  }
  thead th:hover { color: var(--fg); }
  tbody tr {
    border-bottom: 1px solid var(--border);
  }
  tbody tr:hover {
    background: var(--hover-bg);
  }
  td {
    padding: 4px 8px;
    vertical-align: top;
    line-height: 1.35;
  }
  td.col-op {
    width: 78px;
    white-space: nowrap;
    font-weight: 600;
  }
  td.col-e {
    white-space: nowrap;
    cursor: pointer;
  }
  td.col-e:hover .eid {
    text-decoration: underline;
    color: var(--accent);
  }
  .eref {
    color: var(--muted);
    font-size: 10.5px;
    margin-left: 5px;
  }
  td.col-a {
    color: var(--accent);
    white-space: nowrap;
    cursor: pointer;
  }
  td.col-a:hover { text-decoration: underline; }
  td.col-v {
    word-break: break-word;
    cursor: pointer;
  }
  td.col-tx {
    color: var(--muted);
    white-space: nowrap;
    width: 72px;
  }
  tr.row-added td.col-op { color: var(--added-fg); border-left: 3px solid var(--added-fg); }
  tr.row-retracted td.col-op { color: var(--removed-fg); border-left: 3px solid var(--removed-fg); }
  tr.row-modified td.col-op { color: var(--modified-fg); border-left: 3px solid var(--modified-fg); }
  tr.row-unchanged td { color: var(--muted); opacity: 0.78; }
  td.git-del {
    background: var(--rem-line-bg);
    border-left: 2px solid rgba(241, 76, 76, 0.55);
  }
  td.git-add {
    background: var(--ins-line-bg);
    border-left: 2px solid rgba(115, 201, 145, 0.55);
  }
  td.git-empty {
    background: repeating-linear-gradient(
      -45deg,
      transparent,
      transparent 4px,
      rgba(128, 128, 128, 0.07) 4px,
      rgba(128, 128, 128, 0.07) 8px
    );
    color: var(--muted);
  }
  tr.hunk-header td {
    background: var(--hunk-bg);
    color: var(--hunk-fg);
    font-weight: 600;
    padding: 4px 8px;
    border-top: 1px solid var(--border);
    cursor: pointer;
  }
  tr.fold-row td {
    background: rgba(128, 128, 128, 0.06);
    color: var(--muted);
    font-style: italic;
    padding: 3px 10px;
    cursor: pointer;
    user-select: none;
  }
  tr.fold-row:hover td {
    background: var(--hover-bg);
    color: var(--fg);
  }
  .diff-before {
    background: var(--rem-word-bg);
    color: var(--fg);
    border-radius: 2px;
    padding: 0 2px;
    font-weight: 600;
  }
  .diff-after {
    background: var(--ins-word-bg);
    color: var(--fg);
    border-radius: 2px;
    padding: 0 2px;
    font-weight: 600;
  }
  .gen-tok {
    color: var(--gen-fg);
  }
  .empty {
    padding: 28px 18px;
    color: var(--muted);
    font-family: var(--vscode-font-family, sans-serif);
    font-size: 12.5px;
  }
  .footer-note {
    padding: 4px 10px;
    color: var(--muted);
    font-size: 11px;
    border-top: 1px solid var(--border);
    background: var(--header-bg);
    flex-shrink: 0;
  }
  .query-bar {
    display: none;
    flex-direction: column;
    gap: 5px;
    padding: 6px 10px;
    background: var(--header-bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }
  .query-bar.visible {
    display: flex;
  }
  .query-input-row {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .dq-input {
    flex: 1;
    font-family: var(--mono);
    font-size: 11.5px;
    height: 25px;
  }
  .dq-args {
    width: 170px;
    font-family: var(--mono);
    font-size: 11.5px;
    height: 25px;
  }
  .run-btn {
    background: var(--vscode-button-background, #0e639c);
    color: var(--vscode-button-foreground, #fff);
    border: none;
    border-radius: 3px;
    height: 25px;
    padding: 0 10px;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }
  .run-btn:hover {
    background: var(--vscode-button-hoverBackground, #1177bb);
  }
  .sugg-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
  }
  .sugg-chip {
    background: rgba(128, 128, 128, 0.14);
    color: var(--fg);
    border: 1px solid var(--input-border);
    border-radius: 3px;
    padding: 1px 7px;
    font-size: 10.5px;
    font-family: var(--mono);
    cursor: pointer;
  }
  .sugg-chip:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
  .q-section {
    padding: 8px 10px;
    border-bottom: 1px solid var(--border);
  }
  .q-sec-title {
    font-weight: 600;
    font-size: 11.5px;
    color: var(--muted);
    margin-bottom: 6px;
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .idx-badge {
    display: inline-block;
    padding: 1px 6px;
    border-radius: 3px;
    font-family: var(--mono);
    font-size: 10.5px;
    font-weight: 700;
  }
  .idx-avet { background: rgba(46, 160, 67, 0.22); color: var(--added-fg); }
  .idx-eavt { background: rgba(77, 170, 252, 0.20); color: var(--accent); }
  .idx-vaet { background: rgba(197, 134, 192, 0.22); color: var(--gen-fg); }
  .idx-aevt { background: rgba(226, 192, 141, 0.20); color: var(--modified-fg); }
  .idx-warn { background: rgba(241, 76, 76, 0.22); color: var(--removed-fg); }
  .idx-fn   { background: rgba(128, 128, 128, 0.22); color: var(--fg); }
  .schema-tag {
    display: inline-block;
    padding: 0 5px;
    border-radius: 3px;
    background: rgba(128, 128, 128, 0.15);
    color: var(--muted);
    font-size: 10px;
    margin-left: 5px;
  }
  .funnel-zero {
    color: var(--removed-fg);
    font-weight: 700;
  }
  .sample-inline {
    color: var(--muted);
    font-size: 10.5px;
  }
</style>
</head>
<body>
  <div class="toolbar">
    <select id="dbSelect" title="Datomic database source"></select>
    <select id="presetSelect" title="Step / transaction range preset"></select>
    <button id="jumpBtn" class="jump-btn" title="Jump to step in source" style="display:none">↗ Step</button>
    <span class="lbl">t:</span>
    <select id="tBeforeSelect" title="db-before basis-t"></select>
    <span class="lbl">→</span>
    <select id="tAfterSelect" title="db-after basis-t"></select>

    <div class="seg" id="modeSeg">
      <button data-mode="diff" class="active">Diff (before → after)</button>
      <button data-mode="tx">Tx Datoms</button>
      <button data-mode="table">Datoms Table</button>
      <button data-mode="query">d/q Projection</button>
    </div>

    <div class="seg" id="tableTargetSeg" style="display:none">
      <button data-target="after" class="active">db-after</button>
      <button data-target="before">db-before</button>
    </div>

    <input id="filterInput" type="text" placeholder="Filter E / :attr / value…" style="width:160px">
    <span id="chipSlot"></span>

    <label class="chk" title="Omit/collapse unchanged attributes on entities"><input type="checkbox" id="collapseChk" checked> collapse unchanged</label>
    <label class="chk"><input type="checkbox" id="txMetaChk"> txInstant</label>
    <label class="chk"><input type="checkbox" id="schemaChk"> schema</label>

    <span class="counts" id="countsSlot"></span>
  </div>

  <div class="query-bar" id="queryBar">
    <div class="query-input-row">
      <span class="lbl">d/q:</span>
      <input id="dqInput" class="dq-input" type="text" placeholder="[:find ?e ?attr ?v :where [?e ?a ?v] [?a :db/ident ?attr]]  or  (d/q '[:find ...] db)">
      <input id="dqArgsInput" class="dq-args" type="text" placeholder="Optional :in args (EDN)">
      <button id="dqRunBtn" class="run-btn" title="Execute Datalog query & inspect Index/Clause Funnel">▶ Project d/q</button>
    </div>
    <div class="sugg-row" id="suggSlot"></div>
  </div>

  <div class="table-wrap" id="tableWrap">
    <div class="empty">Connect to an nREPL and run a <code>defflow</code>, <code>(nu/reset-state!)</code>, or Datomic transaction to inspect datoms and diffs.</div>
  </div>
  <div class="footer-note" id="footerSlot" style="display:none"></div>

<script nonce="${nonce}">
(function() {
  const vscode = acquireVsCodeApi();
  let snap = null;
  let selectedPresetId = 'all';
  let mode = 'diff'; // 'diff' | 'tx' | 'table'
  let tableTarget = 'after';
  let sortCol = 'e';
  let sortAsc = true;
  let chipFilter = '';
  let collapseUnchanged = true;
  const expandedHunks = new Set();
  let filterTimer = null;

  const dbSelect = document.getElementById('dbSelect');
  const presetSelect = document.getElementById('presetSelect');
  const jumpBtn = document.getElementById('jumpBtn');
  const tBeforeSelect = document.getElementById('tBeforeSelect');
  const tAfterSelect = document.getElementById('tAfterSelect');
  const modeSeg = document.getElementById('modeSeg');
  const tableTargetSeg = document.getElementById('tableTargetSeg');
  const filterInput = document.getElementById('filterInput');
  const chipSlot = document.getElementById('chipSlot');
  const collapseChk = document.getElementById('collapseChk');
  const txMetaChk = document.getElementById('txMetaChk');
  const schemaChk = document.getElementById('schemaChk');
  const countsSlot = document.getElementById('countsSlot');
  const queryBar = document.getElementById('queryBar');
  const dqInput = document.getElementById('dqInput');
  const dqArgsInput = document.getElementById('dqArgsInput');
  const dqRunBtn = document.getElementById('dqRunBtn');
  const suggSlot = document.getElementById('suggSlot');
  const tableWrap = document.getElementById('tableWrap');
  const footerSlot = document.getElementById('footerSlot');

  function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function styleGenerated(htmlStr) {
    return htmlStr.replace(/(:?[\\w.*+-]*__generated[\\w.*+-]*)/g, '<span class="gen-tok">$1</span>');
  }

  function diffSegments(before, after) {
    if (before === after) return { prefix: before, bMid: '', aMid: '', suffix: '' };
    const minLen = Math.min(before.length, after.length);
    let p = 0;
    while (p < minLen && before.charCodeAt(p) === after.charCodeAt(p)) p++;
    let s = 0;
    const maxS = minLen - p;
    while (s < maxS && before.charCodeAt(before.length - 1 - s) === after.charCodeAt(after.length - 1 - s)) s++;
    return {
      prefix: before.slice(0, p),
      bMid: before.slice(p, before.length - s),
      aMid: after.slice(p, after.length - s),
      suffix: s > 0 ? before.slice(before.length - s) : ''
    };
  }

  function cmpEid(a, b) {
    if (a === b) return 0;
    if (a.length !== b.length && /^\\d+$/.test(a) && /^\\d+$/.test(b)) return a.length - b.length;
    return a.localeCompare(b);
  }

  function sortRows(rows, isEntityDiff) {
    const dir = sortAsc ? 1 : -1;
    const rank = { modified: 0, added: 1, retracted: 2 };
    return rows.slice().sort((r1, r2) => {
      let c = 0;
      if (sortCol === 'change' && isEntityDiff) {
        c = ((rank[r1.change] ?? 9) - (rank[r2.change] ?? 9)) || cmpEid(r1.e, r2.e) || r1.a.localeCompare(r2.a);
      } else if (sortCol === 'a') {
        c = r1.a.localeCompare(r2.a) || cmpEid(r1.e, r2.e) || (r1.tx - r2.tx);
      } else if (sortCol === 'tx') {
        c = (r1.tx - r2.tx) || cmpEid(r1.e, r2.e) || r1.a.localeCompare(r2.a);
      } else if (sortCol === 'v') {
        const v1 = isEntityDiff ? (r1.after ?? r1.before ?? '') : (r1.v ?? '');
        const v2 = isEntityDiff ? (r2.after ?? r2.before ?? '') : (r2.v ?? '');
        c = v1.localeCompare(v2);
      } else {
        c = cmpEid(r1.e, r2.e) || r1.a.localeCompare(r2.a) || (r1.tx - r2.tx);
      }
      return c * dir;
    });
  }

  function matchesClientChip(row) {
    if (!chipFilter) return true;
    return row.e === chipFilter || row.a === chipFilter;
  }

  function sendQuery(overrides) {
    const isAll = ((overrides && overrides.presetId) || selectedPresetId) === 'all';
    const payload = Object.assign({
      type: 'query',
      dbId: dbSelect.value || undefined,
      presetId: selectedPresetId,
      tBefore: isAll ? null : (tBeforeSelect.value ? Number(tBeforeSelect.value) : null),
      tAfter: isAll ? null : (tAfterSelect.value ? Number(tAfterSelect.value) : null),
      tableTarget: tableTarget,
      filter: filterInput.value || '',
      includeSchema: schemaChk.checked,
      includeTxMeta: txMetaChk.checked,
      datalogQuery: dqInput.value || '',
      queryArgs: dqArgsInput.value || ''
    }, overrides || {});
    vscode.postMessage(payload);
  }

  dqRunBtn.addEventListener('click', () => {
    sendQuery({ datalogQuery: dqInput.value, queryArgs: dqArgsInput.value });
  });
  dqInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      sendQuery({ datalogQuery: dqInput.value, queryArgs: dqArgsInput.value });
    }
  });
  dqArgsInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      sendQuery({ datalogQuery: dqInput.value, queryArgs: dqArgsInput.value });
    }
  });

  dbSelect.addEventListener('change', () => {
    chipFilter = '';
    selectedPresetId = 'all';
    sendQuery({ dbId: dbSelect.value, presetId: 'all', tBefore: null, tAfter: null });
  });

  presetSelect.addEventListener('change', () => {
    const chosenId = presetSelect.value;
    selectedPresetId = chosenId;
    const presets = (snap && snap.presets) || [];
    const p = presets.find(x => x.id === chosenId);
    if (chosenId === 'all') {
      if (p) {
        tBeforeSelect.value = String(p.tBefore);
        tAfterSelect.value = String(p.tAfter);
      }
      updateJumpBtn();
      sendQuery({ presetId: 'all', tBefore: null, tAfter: null });
    } else if (p) {
      tBeforeSelect.value = String(p.tBefore);
      tAfterSelect.value = String(p.tAfter);
      updateJumpBtn();
      sendQuery({ presetId: p.id, tBefore: p.tBefore, tAfter: p.tAfter });
    }
  });

  jumpBtn.addEventListener('click', () => {
    const p = snap && snap.presets && snap.presets.find(x => x.id === presetSelect.value);
    if (p && p.file && p.line) {
      vscode.postMessage({ type: 'jump', file: p.file, line: p.line });
    }
  });

  tBeforeSelect.addEventListener('change', () => {
    selectedPresetId = 'custom';
    sendQuery({
      presetId: 'custom',
      tBefore: Number(tBeforeSelect.value),
      tAfter: Number(tAfterSelect.value)
    });
  });

  tAfterSelect.addEventListener('change', () => {
    selectedPresetId = 'custom';
    sendQuery({
      presetId: 'custom',
      tBefore: Number(tBeforeSelect.value),
      tAfter: Number(tAfterSelect.value)
    });
  });
  collapseChk.addEventListener('change', () => {
    collapseUnchanged = collapseChk.checked;
    expandedHunks.clear();
    renderTable();
  });
  txMetaChk.addEventListener('change', () => sendQuery());
  schemaChk.addEventListener('change', () => sendQuery());

  filterInput.addEventListener('input', () => {
    if (filterTimer) clearTimeout(filterTimer);
    filterTimer = setTimeout(() => sendQuery(), 180);
  });

  modeSeg.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-mode]');
    if (!btn) return;
    mode = btn.dataset.mode;
    for (const b of modeSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
    tableTargetSeg.style.display = (mode === 'table' || mode === 'query') ? 'inline-flex' : 'none';
    queryBar.classList.toggle('visible', mode === 'query');
    if (mode === 'query' && !dqInput.value && snap && snap.suggestedQueries && snap.suggestedQueries.length > 0) {
      dqInput.value = snap.suggestedQueries[0].query;
      sendQuery({ datalogQuery: dqInput.value });
      return;
    }
    renderTable();
  });

  tableTargetSeg.addEventListener('click', (ev) => {
    const btn = ev.target.closest('button[data-target]');
    if (!btn) return;
    tableTarget = btn.dataset.target;
    for (const b of tableTargetSeg.querySelectorAll('button')) b.classList.toggle('active', b === btn);
    sendQuery({ tableTarget });
  });

  function updateJumpBtn() {
    const p = snap && snap.presets && snap.presets.find(x => x.id === presetSelect.value);
    if (p && p.file && p.line) {
      jumpBtn.style.display = 'inline-block';
      jumpBtn.title = 'Jump to ' + p.file + ':' + p.line;
    } else {
      jumpBtn.style.display = 'none';
    }
  }

  function renderControls() {
    if (!snap || !snap.available) {
      countsSlot.innerHTML = '';
      jumpBtn.style.display = 'none';
      return;
    }
    // Databases
    const dbs = snap.databases || [];
    dbSelect.innerHTML = dbs.map(d =>
      '<option value="' + esc(d.id) + '"' + (d.id === snap.selectedDb ? ' selected' : '') + '>' +
      esc(d.label) + ' (' + (d.txCount || 0) + ' tx)</option>'
    ).join('');

    // tPoints
    const pts = snap.tPoints || [];
    const optsHtml = pts.map(t => '<option value="' + t + '">' + t + '</option>').join('');
    tBeforeSelect.innerHTML = optsHtml;
    tAfterSelect.innerHTML = optsHtml;
    tBeforeSelect.value = String(snap.tBefore ?? snap.t0 ?? '');
    tAfterSelect.value = String(snap.tAfter ?? snap.tLatest ?? '');

    // Presets — match explicit selectedPresetId first so a step sharing [t0, tLatest]
    // with All changes never snaps back to All changes when selected!
    const presets = snap.presets || [];
    let matchedId = null;
    const byId = presets.find(p => p.id === selectedPresetId);
    if (byId && byId.tBefore === snap.tBefore && byId.tAfter === snap.tAfter) {
      matchedId = byId.id;
    } else if (selectedPresetId !== 'all') {
      const stepMatch = presets.find(p => p.id !== 'all' && p.tBefore === snap.tBefore && p.tAfter === snap.tAfter);
      if (stepMatch) {
        matchedId = stepMatch.id;
        selectedPresetId = matchedId;
      }
    }
    if (!matchedId && selectedPresetId !== 'custom') {
      const anyMatch = presets.find(p => p.tBefore === snap.tBefore && p.tAfter === snap.tAfter);
      if (anyMatch) {
        matchedId = anyMatch.id;
        selectedPresetId = matchedId;
      }
    }

    let presetHtml = presets.map(p => {
      const lbl = p.label.length > 60 ? p.label.slice(0, 59) + '…' : p.label;
      return '<option value="' + esc(p.id) + '"' + (p.id === matchedId ? ' selected' : '') + '>' + esc(lbl) + '</option>';
    }).join('');
    if (!matchedId) {
      presetHtml = '<option value="custom" selected>Custom (t ' + snap.tBefore + ' → ' + snap.tAfter + ')</option>' + presetHtml;
    }
    presetSelect.innerHTML = presetHtml;
    updateJumpBtn();

    // Update table target toggle labels with exact basis-t values
    const btnAfter = tableTargetSeg.querySelector('button[data-target="after"]');
    const btnBefore = tableTargetSeg.querySelector('button[data-target="before"]');
    if (btnAfter) btnAfter.textContent = 'db-after (t=' + snap.tAfter + ')';
    if (btnBefore) btnBefore.textContent = 'db-before (t=' + snap.tBefore + ')';

    // Counts badge
    const dc = snap.diffCounts || { added: 0, modified: 0, retracted: 0 };
    countsSlot.innerHTML =
      '<span class="c-add">+' + (dc.added || 0) + '</span>' +
      '<span class="c-mod">~' + (dc.modified || 0) + '</span>' +
      '<span class="c-rem">-' + (dc.retracted || 0) + '</span>';

    // Suggested Datalog queries
    const suggs = snap.suggestedQueries || [];
    if (suggs.length > 0) {
      suggSlot.innerHTML = '<span class="lbl">Starter queries:</span>' +
        suggs.map((s, idx) =>
          '<button class="sugg-chip" data-sugg="' + idx + '" title="' + esc(s.query) + '">' + esc(s.label) + '</button>'
        ).join('');
      for (const btn of suggSlot.querySelectorAll('button[data-sugg]')) {
        btn.addEventListener('click', () => {
          const item = suggs[Number(btn.dataset.sugg)];
          if (item) {
            dqInput.value = item.query;
            sendQuery({ datalogQuery: item.query, queryArgs: dqArgsInput.value });
          }
        });
      }
    } else {
      suggSlot.innerHTML = '';
    }
  }

  function renderChip() {
    if (!chipFilter) {
      chipSlot.innerHTML = '';
      return;
    }
    chipSlot.innerHTML = '<span class="pill" id="activeChip" title="Click to clear filter">' + esc(chipFilter) + ' ×</span>';
    document.getElementById('activeChip').addEventListener('click', () => {
      chipFilter = '';
      renderChip();
      renderTable();
    });
  }

  function th(col, label) {
    const arrow = sortCol === col ? (sortAsc ? ' ▲' : ' ▼') : '';
    return '<th data-sort="' + col + '">' + label + arrow + '</th>';
  }

  function renderTable() {
    renderChip();
    if (!snap || !snap.available) {
      tableWrap.innerHTML = '<div class="empty">' + esc((snap && snap.reason) || 'No Datomic database active yet.') + '</div>';
      footerSlot.style.display = 'none';
      return;
    }

    if (mode === 'diff') {
      const hunks = (snap.entityHunks || []).filter(h => {
        if (!chipFilter) return true;
        return h.e === chipFilter ||
          (h.changes || []).some(c => c.a === chipFilter) ||
          (h.unchanged || []).some(u => u.a === chipFilter);
      });
      const container = snap.entityDiffs || { rows: [], total: 0, truncated: 0 };

      if (hunks.length === 0 && container.rows.length === 0) {
        tableWrap.innerHTML = '<div class="empty">No entity differences between <code>db-before (t=' + snap.tBefore + ')</code> and <code>db-after (t=' + snap.tAfter + ')</code>. Switch to <b>Datoms Table</b> to inspect all current datoms.</div>';
        footerSlot.style.display = 'none';
        return;
      }

      const bodyParts = [];
      let totalChangedShown = 0;
      let totalCollapsed = 0;

      for (const h of hunks) {
        const changes = sortRows((h.changes || []).filter(matchesClientChip), true);
        const unchanged = (h.unchanged || []).filter(u => !chipFilter || h.e === chipFilter || u.a === chipFilter);
        if (changes.length === 0 && unchanged.length === 0) continue;

        // Pick a helpful domain keyword badge from unchanged attributes (e.g. :line-set-update, :ofac)
        const kwHint = unchanged.find(u => u.v && u.v.startsWith(':') && !u.a.endsWith('/status') && !u.a.endsWith('/category'));
        const prevNote = h.prevE
          ? ('  ←  prev ' + esc(h.prevE) + (h.prevTx ? ' @ t=' + h.prevTx : ''))
          : '';
        bodyParts.push(
          '<tr class="hunk-header"><td colspan="5" data-chip="' + esc(h.e) + '" title="Click to filter to entity ' + esc(h.e) + '">' +
          '@@ Entity ' + esc(h.e) +
          (h.entityLabel ? ' · ' + esc(h.entityLabel) : '') +
          (kwHint ? ' (' + esc(kwHint.v) + ')' : '') +
          prevNote +
          ' · tx ' + h.tx + ' @@</td></tr>'
        );

        for (const r of changes) {
          totalChangedShown++;
          const opBadge = r.change === 'added' ? '+ ' : r.change === 'retracted' ? '- ' : '~ ';
          let bTdCls = 'col-v ';
          let aTdCls = 'col-v ';
          let bHtml = '';
          let aHtml = '';

          if (r.change === 'modified' && r.before && r.after) {
            const seg = diffSegments(r.before, r.after);
            bTdCls += 'git-del';
            aTdCls += 'git-add';
            bHtml = '- ' + styleGenerated(esc(seg.prefix) + '<span class="diff-before">' + esc(seg.bMid) + '</span>' + esc(seg.suffix));
            aHtml = '+ ' + styleGenerated(esc(seg.prefix) + '<span class="diff-after">' + esc(seg.aMid) + '</span>' + esc(seg.suffix));
          } else if (r.change === 'retracted') {
            bTdCls += 'git-del';
            aTdCls += 'git-empty';
            bHtml = '- ' + styleGenerated(esc(r.before || ''));
            aHtml = '';
          } else {
            bTdCls += 'git-empty';
            aTdCls += 'git-add';
            bHtml = '';
            aHtml = '+ ' + styleGenerated(esc(r.after || ''));
          }

          const copyEdn = '[' + r.e + ' ' + r.a + ' ' + (r.after || r.before || 'nil') + ' ' + r.tx + ']';
          bodyParts.push(
            '<tr class="row-' + esc(r.change) + '">' +
            '<td class="col-op">' + opBadge + esc(r.change.toUpperCase()) + '</td>' +
            '<td class="col-a" data-chip="' + esc(r.a) + '" title="Click to filter by attribute">' + esc(r.a) + '</td>' +
            '<td class="' + bTdCls + '" data-copy="' + esc(r.before || copyEdn) + '" title="Click to copy EDN">' + bHtml + '</td>' +
            '<td class="' + aTdCls + '" data-copy="' + esc(r.after || copyEdn) + '" title="Click to copy EDN">' + aHtml + '</td>' +
            '<td class="col-tx" title="' + esc(r.txInstant || '') + '">' + r.tx + '</td>' +
            '</tr>'
          );
        }

        if (unchanged.length > 0) {
          const isExpanded = !collapseUnchanged || expandedHunks.has(h.e);
          const sampleAttrs = Array.from(new Set(unchanged.map(u => u.a))).slice(0, 5).join(', ');
          if (!isExpanded) {
            totalCollapsed += unchanged.length;
            bodyParts.push(
              '<tr class="fold-row" data-fold="' + esc(h.e) + '">' +
              '<td colspan="5">▸ ' + unchanged.length + ' unchanged attribute' + (unchanged.length === 1 ? '' : 's') +
              ' omitted (' + esc(sampleAttrs) + (unchanged.length > 5 ? ', …' : '') + ') — click to expand</td></tr>'
            );
          } else {
            bodyParts.push(
              '<tr class="fold-row" data-fold="' + esc(h.e) + '">' +
              '<td colspan="5">▾ Hide ' + unchanged.length + ' unchanged attribute' + (unchanged.length === 1 ? '' : 's') + '</td></tr>'
            );
            for (const u of unchanged) {
              const uEdn = '[' + h.e + ' ' + u.a + ' ' + u.v + ']';
              bodyParts.push(
                '<tr class="row-unchanged">' +
                '<td class="col-op">  =</td>' +
                '<td class="col-a" data-chip="' + esc(u.a) + '">' + esc(u.a) + '</td>' +
                '<td class="col-v" data-copy="' + esc(uEdn) + '">' + styleGenerated(esc(u.v)) + '</td>' +
                '<td class="col-v" data-copy="' + esc(uEdn) + '">' + styleGenerated(esc(u.v)) + '</td>' +
                '<td class="col-tx">=</td>' +
                '</tr>'
              );
            }
          }
        }
      }

      tableWrap.innerHTML =
        '<table><thead><tr>' +
        th('change', 'Diff') +
        th('a', 'Attribute (A)') +
        '<th>db-before (t=' + snap.tBefore + ')</th>' +
        th('v', 'db-after (t=' + snap.tAfter + ')') +
        th('tx', 'Tx (t)') +
        '</tr></thead><tbody>' + bodyParts.join('') + '</tbody></table>';

      footerSlot.textContent = 'Showing ' + totalChangedShown + ' changes across ' + hunks.length + ' entit' + (hunks.length === 1 ? 'y' : 'ies') +
        (totalCollapsed > 0 ? ' · ' + totalCollapsed + ' unchanged omitted' : '') +
        ' · Click hunk/attribute to filter, click fold bar to expand unchanged';
      footerSlot.style.display = 'block';
    } else {
      const container = (mode === 'tx' ? snap.txDatoms : snap.datomsTable) || { rows: [], total: 0, truncated: 0 };
      const rows = sortRows(container.rows.filter(matchesClientChip), false);
      if (rows.length === 0) {
        tableWrap.innerHTML = '<div class="empty">No datoms matched the selected range/filter.</div>';
        footerSlot.style.display = 'none';
        return;
      }
      const body = rows.map(r => {
        const cls = r.added ? 'row-added' : 'row-retracted';
        const copyEdn = '[' + r.e + ' ' + r.a + ' ' + r.v + ' ' + r.tx + ' ' + r.added + ']';
        return '<tr class="' + cls + '">' +
          (mode === 'tx' ? '<td class="col-op">' + (r.added ? '+ assert' : '- retract') + '</td>' : '') +
          '<td class="col-e" data-chip="' + esc(r.e) + '" title="Click to filter by entity ' + esc(r.e) + '"><span class="eid">' + esc(r.e) + '</span>' +
            (r.entityLabel ? '<span class="eref">' + esc(r.entityLabel) + '</span>' : '') + '</td>' +
          '<td class="col-a" data-chip="' + esc(r.a) + '" title="Click to filter by attribute">' + esc(r.a) + '</td>' +
          '<td class="col-v" data-copy="' + esc(copyEdn) + '" title="Click to copy datom EDN">' + styleGenerated(esc(r.v)) + '</td>' +
          '<td class="col-tx" title="' + esc(r.txInstant || '') + '">' + r.tx + '</td>' +
          (mode === 'table' ? '<td class="col-tx">' + (r.added ? 'true' : 'false') + '</td>' : '') +
          '</tr>';
      }).join('');

      tableWrap.innerHTML =
        '<table><thead><tr>' +
        (mode === 'tx' ? '<th>Op</th>' : '') +
        th('e', 'E') +
        th('a', 'Attribute (A)') +
        th('v', 'Value (V)') +
        th('tx', 'Tx (t)') +
        (mode === 'table' ? '<th>Added</th>' : '') +
        '</tr></thead><tbody>' + body + '</tbody></table>';

      const targetLabel = mode === 'table'
        ? ('db-' + (snap.tableTarget || 'after') + ' (t=' + (snap.tableTarget === 'before' ? snap.tBefore : snap.tAfter) + ')')
        : ('tx-range (' + snap.tBefore + ', ' + snap.tAfter + ']');
      footerSlot.textContent = targetLabel + ' · Showing ' + rows.length + ' of ' + container.total + ' datoms' +
        (container.truncated > 0 ? ' (' + container.truncated + ' truncated — refine filter)' : '') +
        ' · Click E or A to filter, click V to copy [e a v tx added]';
      footerSlot.style.display = 'block';
    } else if (mode === 'query') {
      const qp = snap.queryProjection;
      if (!qp) {
        tableWrap.innerHTML = '<div class="empty">Enter a Datalog query above (e.g. <code>[:find ?e ?v :where [?e :attr ?v]]</code> or <code>(d/q \'[:find ...] db)</code>) or click a starter query chip to project results and inspect the Index &amp; Clause Funnel.</div>';
        footerSlot.style.display = 'none';
        return;
      }
      if (!qp.ok) {
        tableWrap.innerHTML = '<div class="empty" style="color:var(--removed-fg)"><b>Datalog Query Error:</b> ' + esc(qp.error || 'Unknown error') + '</div>';
        footerSlot.style.display = 'none';
        return;
      }

      // 1. Clause & Index Funnel
      const clauses = qp.clauses || [];
      const funnelRows = clauses.map(c => {
        const idxCls = c.warning
          ? 'idx-warn'
          : c.index === 'AVET'
          ? 'idx-avet'
          : c.index === 'EAVT'
          ? 'idx-eavt'
          : c.index === 'VAET'
          ? 'idx-vaet'
          : c.index === 'AEVT'
          ? 'idx-aevt'
          : 'idx-fn';
        const deltaStr = typeof c.deltaRows === 'number' && c.deltaRows !== 0
          ? ' (' + (c.deltaRows > 0 ? '+' + c.deltaRows : c.deltaRows) + ')'
          : '';
        const countHtml = c.error
          ? '<span class="funnel-zero">Error: ' + esc(c.error) + '</span>'
          : c.droppedToZero
          ? '<span class="funnel-zero">0 rows ◀── Dropped to 0 here</span>'
          : (typeof c.rowCount === 'number' ? ('<b>' + c.rowCount + '</b> row' + (c.rowCount === 1 ? '' : 's') + deltaStr) : '—');
        const sampleStr = (c.samples || []).slice(0, 2).map(s =>
          Object.entries(s).map(([k, v]) => k + '=' + v).join(' ')
        ).join('  |  ');
        return '<tr class="' + (c.droppedToZero ? 'row-retracted' : '') + '">' +
          '<td class="col-tx">#' + c.step + '</td>' +
          '<td style="white-space:nowrap"><span class="idx-badge ' + idxCls + '">' + esc(c.index) + '</span>' +
            (c.schemaBadge ? '<span class="schema-tag">' + esc(c.schemaBadge) + '</span>' : '') + '</td>' +
          '<td class="col-v" data-copy="' + esc(c.clause) + '" title="Click to copy clause"><code>' + styleGenerated(esc(c.clause)) + '</code></td>' +
          '<td>' + esc(c.strategy) + '</td>' +
          '<td style="white-space:nowrap">' + countHtml + '</td>' +
          '<td class="sample-inline">' + styleGenerated(esc(sampleStr)) + '</td>' +
          '</tr>';
      }).join('');

      const funnelHtml =
        '<div class="q-section">' +
        '<div class="q-sec-title">1. :where Clause &amp; Index Funnel (db-' + esc(snap.tableTarget || 'after') + ' @ t=' + (snap.tableTarget === 'before' ? snap.tBefore : snap.tAfter) + ')</div>' +
        '<table><thead><tr>' +
        '<th>Step</th><th>Index &amp; Schema</th><th>:where Clause</th><th>Lookup Strategy</th><th>Cumulative Rows</th><th>Sample Bindings</th>' +
        '</tr></thead><tbody>' + funnelRows + '</tbody></table></div>';

      // 2. Projected :find Results Table (with tBefore -> tAfter diff)
      const cols = qp.columns || [];
      const qdc = qp.diffCounts || { added: 0, removed: 0, unchanged: 0 };
      const qRows = (qp.rows || []).filter(r => {
        if (!chipFilter) return true;
        return (r.cells || []).some(cell => cell.entityId === chipFilter || cell.value === chipFilter || cell.display.includes(chipFilter));
      });

      const colHeaders = '<th>Diff (t' + snap.tBefore + '→t' + snap.tAfter + ')</th>' +
        cols.map(col => '<th>' + esc(col) + '</th>').join('');

      const resBody = qRows.length === 0
        ? '<tr><td colspan="' + (cols.length + 1) + '" class="lbl" style="padding:10px">0 tuples returned by query. Check the Clause Funnel above to see which clause filtered out all rows.</td></tr>'
        : qRows.map(r => {
            const trCls = r.diff === 'added' ? 'row-added' : r.diff === 'removed' ? 'row-retracted' : '';
            const diffBadge = r.diff === 'added' ? '+ ADDED' : r.diff === 'removed' ? '- REMOVED' : '= UNCHANGED';
            const cellsHtml = (r.cells || []).map(cell => {
              if (cell.entityId) {
                return '<td class="col-e" data-chip="' + esc(cell.entityId) + '" title="Click to filter by entity ' + esc(cell.entityId) + '">' +
                  '<span class="eid">' + esc(cell.entityId) + '</span>' +
                  (cell.entityLabel ? '<span class="eref">' + esc(cell.entityLabel) + '</span>' : '') + '</td>';
              }
              return '<td class="col-v" data-copy="' + esc(cell.value) + '" title="Click to copy value">' + styleGenerated(esc(cell.display)) + '</td>';
            }).join('');
            return '<tr class="' + trCls + '"><td class="col-op">' + diffBadge + '</td>' + cellsHtml + '</tr>';
          }).join('');

      const resultsHtml =
        '<div class="q-section">' +
        '<div class="q-sec-title">2. Projected :find Results (' + qp.totalRows + ' tuple' + (qp.totalRows === 1 ? '' : 's') +
        ' · ' + (qp.elapsedMs ?? 0) + ' ms · ' +
        '<span class="c-add">+' + (qdc.added || 0) + ' added</span> ' +
        '<span class="c-rem">-' + (qdc.removed || 0) + ' removed</span> ' +
        '<span>=' + (qdc.unchanged || 0) + ' unchanged</span>)</div>' +
        '<table><thead><tr>' + colHeaders + '</tr></thead><tbody>' + resBody + '</tbody></table></div>';

      // 3. Underlying EAVT Index Datoms touched by query
      const md = qp.matchedDatoms || { rows: [], total: 0, truncated: 0 };
      const mdRows = (md.rows || []).filter(matchesClientChip);
      const mdBody = mdRows.map(r => {
        const copyEdn = '[' + r.e + ' ' + r.a + ' ' + r.v + ' ' + r.tx + ' ' + r.added + ']';
        return '<tr class="row-added">' +
          '<td class="col-e" data-chip="' + esc(r.e) + '"><span class="eid">' + esc(r.e) + '</span>' +
            (r.entityLabel ? '<span class="eref">' + esc(r.entityLabel) + '</span>' : '') + '</td>' +
          '<td class="col-a" data-chip="' + esc(r.a) + '">' + esc(r.a) + '</td>' +
          '<td class="col-v" data-copy="' + esc(copyEdn) + '">' + styleGenerated(esc(r.v)) + '</td>' +
          '<td class="col-tx">' + r.tx + '</td>' +
          '</tr>';
      }).join('');

      const datomsHtml = mdRows.length > 0
        ? ('<div class="q-section">' +
           '<div class="q-sec-title">3. Underlying :eavt Index Datoms Matched (' + mdRows.length + ' of ' + md.total + ' datoms)</div>' +
           '<table><thead><tr><th>E</th><th>Attribute (A)</th><th>Value (V)</th><th>Tx (t)</th></tr></thead><tbody>' +
           mdBody + '</tbody></table></div>')
        : '';

      tableWrap.innerHTML = funnelHtml + resultsHtml + datomsHtml;
      footerSlot.textContent = 'd/q Projection (' + (qp.findMode || 'rel') + ') · ' + clauses.length + ' clauses · ' +
        qp.totalRows + ' result tuples · ' + (qp.elapsedMs ?? 0) + ' ms · Click any E or :attr to filter';
      footerSlot.style.display = 'block';
    } else {
      const container = (mode === 'tx' ? snap.txDatoms : snap.datomsTable) || { rows: [], total: 0, truncated: 0 };
      const rows = sortRows(container.rows.filter(matchesClientChip), false);
      if (rows.length === 0) {
        tableWrap.innerHTML = '<div class="empty">No datoms matched the selected range/filter.</div>';
        footerSlot.style.display = 'none';
        return;
      }
      const body = rows.map(r => {
        const cls = r.added ? 'row-added' : 'row-retracted';
        const copyEdn = '[' + r.e + ' ' + r.a + ' ' + r.v + ' ' + r.tx + ' ' + r.added + ']';
        return '<tr class="' + cls + '">' +
          (mode === 'tx' ? '<td class="col-op">' + (r.added ? '+ assert' : '- retract') + '</td>' : '') +
          '<td class="col-e" data-chip="' + esc(r.e) + '" title="Click to filter by entity ' + esc(r.e) + '"><span class="eid">' + esc(r.e) + '</span>' +
            (r.entityLabel ? '<span class="eref">' + esc(r.entityLabel) + '</span>' : '') + '</td>' +
          '<td class="col-a" data-chip="' + esc(r.a) + '" title="Click to filter by attribute">' + esc(r.a) + '</td>' +
          '<td class="col-v" data-copy="' + esc(copyEdn) + '" title="Click to copy datom EDN">' + styleGenerated(esc(r.v)) + '</td>' +
          '<td class="col-tx" title="' + esc(r.txInstant || '') + '">' + r.tx + '</td>' +
          (mode === 'table' ? '<td class="col-tx">' + (r.added ? 'true' : 'false') + '</td>' : '') +
          '</tr>';
      }).join('');

      tableWrap.innerHTML =
        '<table><thead><tr>' +
        (mode === 'tx' ? '<th>Op</th>' : '') +
        th('e', 'E') +
        th('a', 'Attribute (A)') +
        th('v', 'Value (V)') +
        th('tx', 'Tx (t)') +
        (mode === 'table' ? '<th>Added</th>' : '') +
        '</tr></thead><tbody>' + body + '</tbody></table>';

      const targetLabel = mode === 'table'
        ? ('db-' + (snap.tableTarget || 'after') + ' (t=' + (snap.tableTarget === 'before' ? snap.tBefore : snap.tAfter) + ')')
        : ('tx-range (' + snap.tBefore + ', ' + snap.tAfter + ']');
      footerSlot.textContent = targetLabel + ' · Showing ' + rows.length + ' of ' + container.total + ' datoms' +
        (container.truncated > 0 ? ' (' + container.truncated + ' truncated — refine filter)' : '') +
        ' · Click E or A to filter, click V to copy [e a v tx added]';
      footerSlot.style.display = 'block';
    }

    // Attach table header sort & cell click handlers
    for (const h of tableWrap.querySelectorAll('th[data-sort]')) {
      h.addEventListener('click', () => {
        const col = h.dataset.sort;
        if (sortCol === col) sortAsc = !sortAsc;
        else { sortCol = col; sortAsc = true; }
        renderTable();
      });
    }
    for (const cell of tableWrap.querySelectorAll('[data-chip]')) {
      cell.addEventListener('click', () => {
        const val = cell.dataset.chip;
        chipFilter = chipFilter === val ? '' : val;
        renderTable();
      });
    }
    for (const fold of tableWrap.querySelectorAll('tr[data-fold]')) {
      fold.addEventListener('click', () => {
        const eid = fold.dataset.fold;
        if (expandedHunks.has(eid)) expandedHunks.delete(eid);
        else expandedHunks.add(eid);
        renderTable();
      });
    }
    for (const cell of tableWrap.querySelectorAll('td[data-copy]')) {
      cell.addEventListener('click', () => {
        vscode.postMessage({ type: 'copy', text: cell.dataset.copy });
      });
    }
  }

  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (msg?.type === 'snapshot') {
      snap = msg.snapshot;
      if (msg.opts && msg.opts.presetId) {
        selectedPresetId = msg.opts.presetId;
      }
      if (msg.opts && typeof msg.opts.datalogQuery === 'string' && !dqInput.value) {
        dqInput.value = msg.opts.datalogQuery;
      }
      renderControls();
      renderTable();
    } else if (msg?.type === 'setMode' && msg.mode) {
      mode = msg.mode;
      for (const b of modeSeg.querySelectorAll('button')) {
        b.classList.toggle('active', b.dataset.mode === mode);
      }
      tableTargetSeg.style.display = (mode === 'table' || mode === 'query') ? 'inline-flex' : 'none';
      queryBar.classList.toggle('visible', mode === 'query');
      if (typeof msg.datalogQuery === 'string') {
        dqInput.value = msg.datalogQuery;
      }
      if (typeof msg.queryArgs === 'string') {
        dqArgsInput.value = msg.queryArgs;
      }
      renderTable();
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
</script>
</body>
</html>`;
  }
}

let activeDatomicPanel: DatomicPanelViewProvider | undefined;

export function getDatomicPanelProvider(): DatomicPanelViewProvider | undefined {
  return activeDatomicPanel;
}

export function scheduleDatomicRefresh(
  session?: nrepl.NReplSession,
  delayMs = 180,
  captureStar1 = false
): void {
  if (activeDatomicPanel?.isVisible()) {
    activeDatomicPanel.scheduleRefresh(session, delayMs, captureStar1);
  }
}

export function registerDatomicPanelView(
  context: vscode.ExtensionContext
): DatomicPanelViewProvider {
  const provider = new DatomicPanelViewProvider();
  activeDatomicPanel = provider;

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(DatomicPanelViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('calva.datomic.refresh', () => {
      void provider.refreshFromSession(undefined, false, true);
    }),
    vscode.commands.registerCommand('calva.datomic.clear', () => {
      void provider.clear();
    }),
    vscode.commands.registerCommand(
      'calva.datomic.openStepDiff',
      (
        arg?: { datomicStepRange?: { svc: string; from: number; to: number } } | string,
        tBefore?: number,
        tAfter?: number
      ) => {
        if (typeof arg === 'string' && typeof tBefore === 'number' && typeof tAfter === 'number') {
          void provider.openStepRange(arg, tBefore, tAfter);
        } else if (arg && typeof arg === 'object' && arg.datomicStepRange) {
          const r = arg.datomicStepRange;
          void provider.openStepRange(r.svc, r.from, r.to);
        } else {
          void vscode.commands.executeCommand('calva.datomicView.focus');
          void provider.refreshFromSession(undefined, false, true);
        }
      }
    ),
    vscode.commands.registerCommand('calva.datomic.explainQueryAtCursor', async () => {
      const editor = util.tryToGetActiveTextEditor();
      let detectedQuery: string | null = null;
      if (editor) {
        const selText = editor.document.getText(editor.selection);
        const fromSel = extractDatalogQueryFromText(selText);
        if (fromSel) {
          detectedQuery = fromSel.query;
        } else {
          const offset = editor.document.offsetAt(editor.selection.active);
          detectedQuery = findEnclosingDatalogFormAtCursor(editor.document.getText(), offset);
        }
      }
      if (!detectedQuery) {
        const entered = await vscode.window.showInputBox({
          title: 'Project / Explain Datomic Query (d/q)',
          prompt:
            'Enter a Datalog query vector [:find ... :where ...] or (d/q ...) form to project against the active DB',
          value:
            provider.getCurrentDatalogQuery() ||
            '[:find ?e ?ident ?v :where [?e ?a ?v] [?a :db/ident ?ident]]',
        });
        if (!entered || !entered.trim()) {
          return;
        }
        detectedQuery = entered.trim();
      }
      await provider.openDatalogQuery(detectedQuery);
    })
  );

  return provider;
}
