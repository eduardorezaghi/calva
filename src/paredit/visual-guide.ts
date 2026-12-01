import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  detectDefaultOsProfile,
  OsProfile,
  PAREDIT_CATEGORIES,
  PAREDIT_GUIDE_ENTRIES,
  PareditGuideEntry,
  parseSandboxSnippet,
  parseUserKeybindingsJson,
} from './visual-guide-model';

const ALLOWED_COMMANDS = new Set<string>(
  PAREDIT_GUIDE_ENTRIES.map((e) => e.command).concat(['paredit.togglemode'])
);

function getCandidateKeybindingsPaths(): string[] {
  const home = os.homedir();
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    candidates.push(
      path.join(home, 'Library', 'Application Support', 'VSCodium', 'User', 'keybindings.json'),
      path.join(home, 'Library', 'Application Support', 'Code', 'User', 'keybindings.json'),
      path.join(home, 'Library', 'Application Support', 'Cursor', 'User', 'keybindings.json')
    );
  } else if (process.platform === 'win32' && process.env.APPDATA) {
    candidates.push(
      path.join(process.env.APPDATA, 'VSCodium', 'User', 'keybindings.json'),
      path.join(process.env.APPDATA, 'Code', 'User', 'keybindings.json'),
      path.join(process.env.APPDATA, 'Cursor', 'User', 'keybindings.json')
    );
  } else {
    const cfgHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    candidates.push(
      path.join(cfgHome, 'VSCodium', 'User', 'keybindings.json'),
      path.join(cfgHome, 'Code', 'User', 'keybindings.json'),
      path.join(cfgHome, 'Cursor', 'User', 'keybindings.json')
    );
  }
  return candidates;
}

function loadUserCustomPareditBindings(): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const filePath of getCandidateKeybindingsPaths()) {
    try {
      if (fs.existsSync(filePath)) {
        const raw = fs.readFileSync(filePath, 'utf8');
        const parsed = parseUserKeybindingsJson(raw);
        for (const [cmd, keys] of Object.entries(parsed)) {
          if (!merged[cmd]) {
            merged[cmd] = [];
          }
          for (const k of keys) {
            if (!merged[cmd].includes(k)) {
              merged[cmd].push(k);
            }
          }
        }
      }
    } catch {
      // Ignore unreadable keybindings files
    }
  }
  return merged;
}

let activeGuidePanel: vscode.WebviewPanel | undefined;
let sandboxDoc: vscode.TextDocument | undefined;

async function openOrUpdateSandbox(
  entry: PareditGuideEntry,
  runCommandAfterPlace: boolean
): Promise<void> {
  const parsed = parseSandboxSnippet(entry.sandboxSnippet);
  const header = [
    ';; ╔══════════════════════════════════════════════════════════════════════╗',
    `;; ║  PAREDIT SANDBOX — ${entry.title.padEnd(48, ' ')}║`,
    `;; ║  Command: ${entry.command.padEnd(57, ' ')}║`,
    `;; ║  Emacs/CIDER: ${entry.shortcuts.emacsFn.padEnd(53, ' ')}║`,
    ';; ╚══════════════════════════════════════════════════════════════════════╝',
    `;; ${entry.summary}`,
    ';;',
    ';; 👉 Your cursor (or selection) is placed at the exact `Before` position below.',
    ';;    Press the shortcut shown in the Visual Guide (or click "⚡ Run Command")!',
    '',
  ].join('\n');

  const fullContent = `${header}${parsed.text}\n`;
  const offsetBase = header.length;

  if (!sandboxDoc || sandboxDoc.isClosed) {
    sandboxDoc = await vscode.workspace.openTextDocument({
      language: 'clojure',
      content: fullContent,
    });
  } else {
    const edit = new vscode.WorkspaceEdit();
    const fullRange = new vscode.Range(
      sandboxDoc.positionAt(0),
      sandboxDoc.positionAt(sandboxDoc.getText().length)
    );
    edit.replace(sandboxDoc.uri, fullRange, fullContent);
    await vscode.workspace.applyEdit(edit);
  }

  const editor = await vscode.window.showTextDocument(sandboxDoc, {
    viewColumn: vscode.ViewColumn.One,
    preserveFocus: false,
    preview: false,
  });

  const anchorPos = sandboxDoc.positionAt(offsetBase + parsed.anchorOffset);
  const activePos = sandboxDoc.positionAt(offsetBase + parsed.activeOffset);
  editor.selection = new vscode.Selection(anchorPos, activePos);
  editor.revealRange(new vscode.Range(anchorPos, activePos), vscode.TextEditorRevealType.InCenter);

  if (runCommandAfterPlace && ALLOWED_COMMANDS.has(entry.command)) {
    setTimeout(() => {
      void vscode.commands.executeCommand(entry.command);
    }, 180);
  }
}

function buildPayload(
  webview: vscode.Webview,
  extensionUri: vscode.Uri
): {
  defaultOs: OsProfile;
  categories: typeof PAREDIT_CATEGORIES;
  entries: Array<PareditGuideEntry & { gifUri: string; secondaryGifUri?: string }>;
  userBindings: Record<string, string[]>;
  pareditKeyMap: string;
} {
  const defaultOs = detectDefaultOsProfile(process.platform);
  const userBindings = loadUserCustomPareditBindings();
  const pareditKeyMap = String(
    vscode.workspace.getConfiguration().get('calva.paredit.defaultKeyMap') || 'strict'
  );

  const entries = PAREDIT_GUIDE_ENTRIES.map((entry) => {
    const safeGif = path.basename(entry.gif);
    const gifUri = webview
      .asWebviewUri(vscode.Uri.joinPath(extensionUri, 'assets', 'paredit', safeGif))
      .toString();
    const secondaryGifUri = entry.secondaryGif
      ? webview
          .asWebviewUri(
            vscode.Uri.joinPath(extensionUri, 'assets', 'paredit', path.basename(entry.secondaryGif))
          )
          .toString()
      : undefined;
    return {
      ...entry,
      gifUri,
      secondaryGifUri,
    };
  });

  return {
    defaultOs,
    categories: PAREDIT_CATEGORIES,
    entries,
    userBindings,
    pareditKeyMap,
  };
}

function handleWebviewMessage(msg: any): void {
  if (!msg || typeof msg.type !== 'string') {
    return;
  }
  switch (msg.type) {
    case 'practiceInSandbox': {
      const entry = PAREDIT_GUIDE_ENTRIES.find((e) => e.id === msg.entryId);
      if (entry) {
        void openOrUpdateSandbox(entry, false);
      }
      break;
    }
    case 'runCommandInSandbox': {
      const entry = PAREDIT_GUIDE_ENTRIES.find((e) => e.id === msg.entryId);
      if (entry) {
        const activeEditor = vscode.window.activeTextEditor;
        if (activeEditor && activeEditor.document.languageId === 'clojure') {
          void vscode.commands.executeCommand(entry.command);
        } else {
          void openOrUpdateSandbox(entry, true);
        }
      }
      break;
    }
    case 'toggleStrictMode': {
      void vscode.commands.executeCommand('paredit.togglemode');
      break;
    }
    case 'openKeybindingsSettings': {
      if (typeof msg.command === 'string' && ALLOWED_COMMANDS.has(msg.command)) {
        void vscode.commands.executeCommand(
          'workbench.action.openGlobalKeybindings',
          msg.command
        );
      }
      break;
    }
    case 'copyText': {
      if (typeof msg.text === 'string' && msg.text.length > 0 && msg.text.length < 500) {
        void vscode.env.clipboard.writeText(msg.text);
        void vscode.window.setStatusBarMessage(`Copied: ${msg.text}`, 2000);
      }
      break;
    }
  }
}

function buildWebviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const initialData = JSON.stringify(buildPayload(webview, extensionUri)).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Calva Paredit Visual Guide</title>
<style>
  :root {
    --bg: var(--vscode-editor-background, #1a1622);
    --fg: var(--vscode-editor-foreground, #e8dff0);
    --muted: var(--vscode-descriptionForeground, #9d8par);
    --card-bg: var(--vscode-sideBar-background, #221d2b);
    --card-border: var(--vscode-panel-border, #3a3147);
    --accent: #ff8fc4;
    --accent-mint: #8cfba2;
    --accent-cyan: #96ccff;
    --accent-gold: #fbe88c;
    --accent-purple: #c792ea;
    --keycap-bg: #2d2638;
    --keycap-border: #5a4c6e;
    --keycap-shadow: #120e18;
    --keycap-active-bg: #ff8fc4;
    --keycap-active-fg: #191320;
    --code-bg: #14101c;
    --font-mono: var(--vscode-editor-font-family, 'MesloLGS Nerd Font Mono', 'JetBrains Mono', Menlo, Consolas, monospace);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 0;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
    font-size: 13px;
    line-height: 1.45;
  }
  .sticky-header {
    position: sticky;
    top: 0;
    z-index: 50;
    background: var(--bg);
    border-bottom: 1px solid var(--card-border);
    padding: 12px 16px 10px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
  }
  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 10px;
  }
  .title-main {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .lambda-pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: rgba(255, 143, 196, 0.15);
    color: var(--accent);
    border: 1px solid var(--accent);
    border-radius: 6px;
    padding: 3px 9px;
    font-family: var(--font-mono);
    font-weight: 700;
    cursor: pointer;
    font-size: 12px;
  }
  .lambda-pill:hover {
    background: rgba(255, 143, 196, 0.28);
  }
  h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0.2px;
  }
  .subtitle {
    font-size: 11.5px;
    opacity: 0.78;
  }
  .os-switcher {
    display: inline-flex;
    background: var(--card-bg);
    border: 1px solid var(--card-border);
    border-radius: 7px;
    overflow: hidden;
  }
  .os-btn {
    background: transparent;
    color: var(--fg);
    border: none;
    padding: 5px 11px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    border-right: 1px solid var(--card-border);
    transition: background 0.12s, color 0.12s;
  }
  .os-btn:last-child { border-right: none; }
  .os-btn:hover { background: rgba(255, 255, 255, 0.06); }
  .os-btn.active {
    background: var(--accent);
    color: #191320;
    font-weight: 700;
  }
  .controls-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 8px;
  }
  .search-input {
    flex: 1;
    min-width: 210px;
    background: var(--card-bg);
    color: var(--fg);
    border: 1px solid var(--card-border);
    border-radius: 6px;
    padding: 6px 11px;
    font-size: 12.5px;
    outline: none;
  }
  .search-input:focus {
    border-color: var(--accent);
  }
  .anim-toggle-btn {
    background: var(--card-bg);
    color: var(--fg);
    border: 1px solid var(--card-border);
    border-radius: 6px;
    padding: 5px 10px;
    font-size: 11.5px;
    cursor: pointer;
    font-weight: 600;
  }
  .anim-toggle-btn:hover {
    border-color: var(--accent-cyan);
  }
  .cat-bar {
    display: flex;
    gap: 6px;
    overflow-x: auto;
    padding-bottom: 3px;
  }
  .cat-pill {
    background: var(--card-bg);
    color: var(--fg);
    border: 1px solid var(--card-border);
    border-radius: 999px;
    padding: 4px 11px;
    font-size: 11.5px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .cat-pill:hover {
    border-color: var(--accent);
  }
  .cat-pill.active {
    background: rgba(255, 143, 196, 0.18);
    border-color: var(--accent);
    color: var(--accent);
  }
  .cat-count {
    font-size: 10px;
    opacity: 0.75;
    background: rgba(255, 255, 255, 0.08);
    padding: 1px 6px;
    border-radius: 99px;
  }
  .cards-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(460px, 1fr));
    gap: 14px;
    padding: 16px;
  }
  @media (max-width: 620px) {
    .cards-grid { grid-template-columns: 1fr; }
  }
  .card {
    background: var(--card-bg);
    border: 1px solid var(--card-border);
    border-radius: 10px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 11px;
    transition: border-color 0.15s;
  }
  .card:hover {
    border-color: rgba(255, 143, 196, 0.55);
  }
  .card.essential-card {
    border-left: 3px solid var(--accent-mint);
  }
  .card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
  }
  .card-title-wrap {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .card-title {
    font-size: 14.5px;
    font-weight: 700;
    display: flex;
    align-items: center;
    gap: 7px;
    flex-wrap: wrap;
  }
  .badge-essential {
    background: rgba(140, 251, 162, 0.16);
    color: var(--accent-mint);
    border: 1px solid rgba(140, 251, 162, 0.45);
    font-size: 10px;
    padding: 1px 6px;
    border-radius: 4px;
    font-weight: 700;
    text-transform: uppercase;
  }
  .cmd-meta {
    font-family: var(--font-mono);
    font-size: 11px;
    opacity: 0.72;
  }
  .card-summary {
    font-size: 12.5px;
    opacity: 0.92;
    margin: 0;
  }
  /* ── Animated 3D Keycap Bar ── */
  .keybinding-box {
    background: var(--code-bg);
    border: 1px solid var(--card-border);
    border-radius: 8px;
    padding: 9px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .key-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
  }
  .key-row-left {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .key-source-tag {
    font-size: 10.5px;
    font-weight: 700;
    padding: 2px 7px;
    border-radius: 4px;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }
  .tag-os {
    background: rgba(150, 204, 255, 0.15);
    color: var(--accent-cyan);
    border: 1px solid rgba(150, 204, 255, 0.35);
  }
  .tag-custom {
    background: rgba(251, 232, 140, 0.16);
    color: var(--accent-gold);
    border: 1px solid rgba(251, 232, 140, 0.45);
  }
  .tag-emacs {
    background: rgba(199, 146, 234, 0.15);
    color: var(--accent-purple);
    border: 1px solid rgba(199, 146, 234, 0.35);
  }
  .chord-sequence {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .chord-group {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .chord-then {
    font-size: 10px;
    opacity: 0.6;
    font-style: italic;
  }
  .keycap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 28px;
    height: 26px;
    padding: 0 8px;
    background: linear-gradient(180deg, #352d42 0%, #261f30 100%);
    color: #f3eaf8;
    border: 1px solid var(--keycap-border);
    border-bottom-width: 3px;
    border-radius: 6px;
    font-family: var(--font-mono);
    font-size: 12.5px;
    font-weight: 700;
    box-shadow: 0 2px 0 var(--keycap-shadow);
    transition: transform 0.11s ease, background 0.11s ease, color 0.11s ease, border-color 0.11s ease, box-shadow 0.11s ease;
    user-select: none;
  }
  .keycap.depressed {
    transform: translateY(2px);
    border-bottom-width: 1px;
    background: var(--keycap-active-bg);
    color: var(--keycap-active-fg);
    border-color: #ffd1e8;
    box-shadow: 0 0 12px rgba(255, 143, 196, 0.65);
  }
  .keycap-plus {
    font-size: 11px;
    opacity: 0.55;
    font-weight: 700;
  }
  .alt-shortcuts-line {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 6px;
    font-size: 11px;
    opacity: 0.82;
    border-top: 1px dashed rgba(255, 255, 255, 0.08);
    padding-top: 5px;
  }
  .rebind-link {
    background: none;
    border: none;
    color: var(--accent-cyan);
    font-size: 11px;
    cursor: pointer;
    padding: 0;
    text-decoration: underline;
  }
  /* ── Interactive Before -> After Step Animator ── */
  .step-animator {
    background: var(--code-bg);
    border: 1px solid var(--card-border);
    border-radius: 8px;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .step-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .step-tabs {
    display: inline-flex;
    gap: 5px;
    flex-wrap: wrap;
  }
  .step-tab {
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 4px;
    background: rgba(255, 255, 255, 0.05);
    color: var(--fg);
    border: 1px solid transparent;
    cursor: pointer;
  }
  .step-tab.active-before {
    background: rgba(150, 204, 255, 0.16);
    color: var(--accent-cyan);
    border-color: rgba(150, 204, 255, 0.45);
  }
  .step-tab.active-after {
    background: rgba(140, 251, 162, 0.18);
    color: var(--accent-mint);
    border-color: rgba(140, 251, 162, 0.5);
  }
  .step-code {
    font-family: var(--font-mono);
    font-size: 13px;
    line-height: 1.5;
    white-space: pre-wrap;
    padding: 6px 8px;
    background: rgba(0, 0, 0, 0.25);
    border-radius: 5px;
    min-height: 36px;
  }
  .cursor-bar {
    display: inline-block;
    width: 2.5px;
    height: 1.15em;
    background: var(--accent);
    vertical-align: text-bottom;
    margin: 0 1px;
    box-shadow: 0 0 6px var(--accent);
    animation: blink 1s step-end infinite;
  }
  @keyframes blink {
    50% { opacity: 0.2; }
  }
  .sel-span {
    background: rgba(255, 143, 196, 0.28);
    border: 1px solid var(--accent);
    border-radius: 3px;
    padding: 0 2px;
    color: #fff;
  }
  /* ── Official Animated GIF Container ── */
  .gif-wrap {
    position: relative;
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid var(--card-border);
    background: #0d0a12;
    display: flex;
    flex-direction: column;
  }
  .gif-wrap img {
    width: 100%;
    height: auto;
    display: block;
    max-height: 240px;
    object-fit: contain;
    background: #14111b;
    cursor: zoom-in;
  }
  .gif-caption {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 4px 10px;
    font-size: 10.5px;
    opacity: 0.75;
    background: rgba(0, 0, 0, 0.4);
  }
  /* ── Card Action Footer ── */
  .card-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: auto;
    padding-top: 2px;
  }
  .btn-action {
    flex: 1;
    padding: 6px 10px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    border: 1px solid var(--card-border);
    background: var(--code-bg);
    color: var(--fg);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    transition: background 0.12s, border-color 0.12s;
  }
  .btn-action.primary {
    background: rgba(140, 251, 162, 0.14);
    border-color: rgba(140, 251, 162, 0.45);
    color: var(--accent-mint);
  }
  .btn-action.primary:hover {
    background: rgba(140, 251, 162, 0.25);
  }
  .btn-action.secondary:hover {
    border-color: var(--accent);
    color: var(--accent);
  }
  /* ── Lightbox Modal for Zooming GIFs ── */
  .lightbox {
    display: none;
    position: fixed;
    inset: 0;
    z-index: 200;
    background: rgba(10, 8, 16, 0.88);
    align-items: center;
    justify-content: center;
    padding: 24px;
    cursor: zoom-out;
  }
  .lightbox.open {
    display: flex;
  }
  .lightbox img {
    max-width: 94vw;
    max-height: 88vh;
    border-radius: 10px;
    border: 2px solid var(--accent);
    box-shadow: 0 12px 48px rgba(0, 0, 0, 0.8);
  }
</style>
</head>
<body>
  <div class="sticky-header">
    <div class="title-row">
      <div class="title-main">
        <span class="lambda-pill" id="strictModePill" title="Click to toggle Paredit Strict [λ] / Original (λ) mode">[λ] Strict</span>
        <div>
          <h1>Calva / CIDER Paredit Visual Guide &amp; Key-Press Trainer</h1>
          <div class="subtitle">59 animated GIFs + OS-aware keycap animations + interactive Clojure sandbox (calva.io/paredit · paredit-cheatsheet · paredit.el v26)</div>
        </div>
      </div>
      <div class="os-switcher" role="group" aria-label="Operating System Keymap Profile">
        <button class="os-btn" data-os="mac">🍎 macOS (⌘ ⌥ ⌃)</button>
        <button class="os-btn" data-os="win">🪟 Windows (Ctrl/Alt)</button>
        <button class="os-btn" data-os="linux">🐧 Linux (Ctrl/Alt)</button>
        <button class="os-btn" data-os="emacs">⚡ Emacs / CIDER (paredit.el)</button>
      </div>
    </div>

    <div class="controls-row">
      <input type="search" id="searchInput" class="search-input" placeholder="Search Paredit command, shortcut (e.g. slurp, barf, splice, raise, ctrl+w, alt+up, M-r)..." />
      <button class="anim-toggle-btn" id="toggleAnimBtn">⏸ Pause Key Animation</button>
    </div>

    <div class="cat-bar" id="catBar"></div>
  </div>

  <div class="cards-grid" id="cardsGrid"></div>

  <div class="lightbox" id="lightbox">
    <img id="lightboxImg" src="" alt="Zoomed Paredit GIF" />
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const DATA = ${initialData};

  let currentOs = DATA.defaultOs || 'mac';
  let currentCat = 'all';
  let searchQuery = '';
  let animPlaying = true;
  let tickCount = 0;

  const MAC_GLYPHS = {
    cmd: '⌘', meta: '⌘', super: '⌘',
    alt: '⌥', opt: '⌥', option: '⌥',
    ctrl: '⌃', control: '⌃',
    shift: '⇧',
    backspace: '⌫', delete: '⌦',
    enter: '↵', return: '↵', space: '␣ Space',
    up: '↑', down: '↓', left: '←', right: '→',
    home: '↖ Home', end: '↘ End'
  };

  const PC_GLYPHS = {
    cmd: 'Win', meta: 'Win',
    ctrl: 'Ctrl', control: 'Ctrl',
    alt: 'Alt', shift: 'Shift',
    backspace: '⌫ Bksp', delete: 'Del',
    enter: '↵ Enter', space: 'Space',
    up: '↑', down: '↓', left: '←', right: '→',
    home: 'Home', end: 'End'
  };

  function escHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function parseChordTokens(chordStr, osProfile) {
    const primary = String(chordStr || '').split(/\\s+\\/\\s+/)[0].trim();
    if (!primary) return [];
    const groups = primary.split(/\\s+/).filter(Boolean);
    return groups.map((group) => {
      if (osProfile === 'emacs') {
        const tokens = [];
        let rest = group;
        while (/^(C-|M-|S-|s-)/.test(rest)) {
          const p = rest.slice(0, 2);
          rest = rest.slice(2);
          if (p === 'C-') tokens.push('Ctrl (C-)');
          else if (p === 'M-') tokens.push('Alt/Meta (M-)');
          else if (p === 'S-') tokens.push('Shift (S-)');
          else if (p === 's-') tokens.push('Cmd (s-)');
        }
        if (rest) tokens.push(rest);
        return tokens;
      }
      const dict = osProfile === 'mac' ? MAC_GLYPHS : PC_GLYPHS;
      return group.split('+').map((part) => {
        const clean = part.trim();
        const lower = clean.toLowerCase();
        if (dict[lower]) return dict[lower];
        return clean.length === 1 ? clean.toUpperCase() : clean;
      });
    });
  }

  function renderChordSequenceHtml(chordStr, osProfile, extraClass) {
    const groups = parseChordTokens(chordStr, osProfile);
    if (!groups.length) {
      return '<span class="cmd-meta">Unbound</span>';
    }
    return '<span class="chord-sequence">' + groups.map((tokens, gIdx) => {
      const caps = tokens.map((t) =>
        '<kbd class="keycap ' + (extraClass || '') + '">' + escHtml(t) + '</kbd>'
      ).join('<span class="keycap-plus">+</span>');
      return (gIdx > 0 ? '<span class="chord-then">then</span>' : '') +
        '<span class="chord-group">' + caps + '</span>';
    }).join('') + '</span>';
  }

  function formatStepCodeHtml(rawCode) {
    let escaped = escHtml(rawCode);
    // Selection range «...»
    escaped = escaped.replace(/«([\s\S]*?)»/g, '<span class="sel-span">$1</span><span class="cursor-bar"></span>');
    // Cursor bar |
    escaped = escaped.replace(/\\|/g, '<span class="cursor-bar"></span>');
    return escaped;
  }

  function getFilteredEntries() {
    const q = searchQuery.trim().toLowerCase();
    return DATA.entries.filter((entry) => {
      if (currentCat === 'essential' && !entry.essential) return false;
      if (currentCat !== 'all' && currentCat !== 'essential' && entry.category !== currentCat) return false;
      if (!q) return true;
      const custom = (DATA.userBindings[entry.command] || []).join(' ');
      const hay = [
        entry.title,
        entry.command,
        entry.summary,
        entry.shortcuts.mac,
        entry.shortcuts.win,
        entry.shortcuts.linux,
        entry.shortcuts.emacs,
        entry.shortcuts.emacsFn,
        custom
      ].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  function renderCategoryBar() {
    const bar = document.getElementById('catBar');
    bar.innerHTML = DATA.categories.map((cat) => {
      const count = cat.id === 'all'
        ? DATA.entries.length
        : cat.id === 'essential'
          ? DATA.entries.filter((e) => e.essential).length
          : DATA.entries.filter((e) => e.category === cat.id).length;
      const active = cat.id === currentCat ? 'active' : '';
      return '<button class="cat-pill ' + active + '" data-cat="' + escHtml(cat.id) + '">' +
        escHtml(cat.label) +
        ' <span class="cat-count">' + count + '</span></button>';
    }).join('');
  }

  function getOsBadgeLabel(osProfile) {
    if (osProfile === 'mac') return 'macOS Default';
    if (osProfile === 'win') return 'Windows Default';
    if (osProfile === 'linux') return 'Linux Default';
    return 'Emacs / CIDER';
  }

  function renderCards() {
    const grid = document.getElementById('cardsGrid');
    const list = getFilteredEntries();
    if (!list.length) {
      grid.innerHTML = '<div style="grid-column:1/-1;padding:32px;text-align:center;opacity:0.75;">No Paredit commands match your filter.</div>';
      return;
    }

    grid.innerHTML = list.map((entry) => {
      const customKeys = DATA.userBindings[entry.command] || [];
      const osChord = entry.shortcuts[currentOs] || entry.shortcuts.mac;
      const primaryChord = customKeys.length > 0 && currentOs !== 'emacs' ? customKeys[0] : osChord;

      const customRowHtml = customKeys.length > 0
        ? '<div class="key-row">' +
            '<div class="key-row-left">' +
              '<span class="key-source-tag tag-custom">★ Your VSCodium Key</span>' +
              renderChordSequenceHtml(customKeys[0], currentOs === 'emacs' ? 'mac' : currentOs, 'anim-cap') +
            '</div>' +
            '<span class="cmd-meta">Calva default: ' + escHtml(osChord) + '</span>' +
          '</div>'
        : '<div class="key-row">' +
            '<div class="key-row-left">' +
              '<span class="key-source-tag ' + (currentOs === 'emacs' ? 'tag-emacs' : 'tag-os') + '">' +
                escHtml(getOsBadgeLabel(currentOs)) +
              '</span>' +
              renderChordSequenceHtml(osChord, currentOs, 'anim-cap') +
            '</div>' +
          '</div>';

      const stepsTabsHtml = entry.steps.map((st, idx) => {
        const cls = idx === 0 ? 'active-before' : '';
        return '<button class="step-tab ' + cls + '" data-entry="' + escHtml(entry.id) + '" data-step="' + idx + '">' +
          escHtml(st.label) + '</button>';
      }).join('');

      return '<article class="card ' + (entry.essential ? 'essential-card' : '') + '" data-entry-card="' + escHtml(entry.id) + '">' +
        '<div class="card-head">' +
          '<div class="card-title-wrap">' +
            '<div class="card-title">' +
              escHtml(entry.title) +
              (entry.essential ? ' <span class="badge-essential">★ Essential</span>' : '') +
            '</div>' +
            '<div class="cmd-meta">' + escHtml(entry.command) + '  ·  ' + escHtml(entry.shortcuts.emacsFn) + '</div>' +
          '</div>' +
        '</div>' +

        '<p class="card-summary">' + escHtml(entry.summary) + '</p>' +

        '<div class="keybinding-box">' +
          customRowHtml +
          '<div class="alt-shortcuts-line">' +
            '<span>Emacs / CIDER: <code>' + escHtml(entry.shortcuts.emacs) + '</code></span>' +
            '<button class="rebind-link" data-rebind="' + escHtml(entry.command) + '">Customize Shortcut ⚙</button>' +
          '</div>' +
        '</div>' +

        '<div class="step-animator" data-step-count="' + entry.steps.length + '" data-current-step="0">' +
          '<div class="step-header">' +
            '<div class="step-tabs">' + stepsTabsHtml + '</div>' +
            '<span class="cmd-meta">│ = cursor</span>' +
          '</div>' +
          '<div class="step-code" id="step-code-' + escHtml(entry.id) + '">' +
            formatStepCodeHtml(entry.steps[0].code) +
          '</div>' +
        '</div>' +

        '<div class="gif-wrap">' +
          '<img src="' + escHtml(entry.gifUri) + '" alt="' + escHtml(entry.title) + ' animated GIF" loading="lazy" data-zoom-src="' + escHtml(entry.gifUri) + '" />' +
          '<div class="gif-caption">' +
            '<span>🎬 Animated GIF (' + escHtml(entry.gif) + ')</span>' +
            '<span>Click GIF to zoom</span>' +
          '</div>' +
        '</div>' +

        '<div class="card-actions">' +
          '<button class="btn-action primary" data-practice="' + escHtml(entry.id) + '">▶ Practice in Sandbox</button>' +
          '<button class="btn-action secondary" data-exec="' + escHtml(entry.id) + '">⚡ Run Command Now</button>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  function setCardStep(entryId, stepIdx, depressKeys) {
    const entry = DATA.entries.find((e) => e.id === entryId);
    if (!entry || !entry.steps[stepIdx]) return;
    const card = document.querySelector('[data-entry-card="' + entryId + '"]');
    if (!card) return;
    const animator = card.querySelector('.step-animator');
    if (animator) animator.setAttribute('data-current-step', String(stepIdx));

    const tabs = card.querySelectorAll('.step-tab');
    tabs.forEach((t, i) => {
      t.classList.remove('active-before', 'active-after');
      if (i === stepIdx) {
        t.classList.add(i === 0 ? 'active-before' : 'active-after');
      }
    });

    const codeEl = document.getElementById('step-code-' + entryId);
    if (codeEl) {
      codeEl.innerHTML = formatStepCodeHtml(entry.steps[stepIdx].code);
    }

    if (depressKeys && stepIdx > 0) {
      const caps = card.querySelectorAll('.keycap.anim-cap');
      caps.forEach((c) => c.classList.add('depressed'));
      setTimeout(() => {
        caps.forEach((c) => c.classList.remove('depressed'));
      }, 340);
    }
  }

  // Synchronized Keypress + Before->After Animation Loop
  setInterval(() => {
    if (!animPlaying) return;
    tickCount++;
    const cards = document.querySelectorAll('[data-entry-card]');
    cards.forEach((card) => {
      const entryId = card.getAttribute('data-entry-card');
      const animator = card.querySelector('.step-animator');
      if (!entryId || !animator) return;
      const total = Number(animator.getAttribute('data-step-count') || '1');
      if (total <= 1) return;
      const nextStep = tickCount % total;
      setCardStep(entryId, nextStep, nextStep > 0);
    });
  }, 1900);

  function updateOsButtons() {
    document.querySelectorAll('.os-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-os') === currentOs);
    });
  }

  // Event Delegation
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;

    const osBtn = target.closest('[data-os]');
    if (osBtn) {
      currentOs = osBtn.getAttribute('data-os');
      updateOsButtons();
      renderCards();
      return;
    }

    const catBtn = target.closest('[data-cat]');
    if (catBtn) {
      currentCat = catBtn.getAttribute('data-cat');
      renderCategoryBar();
      renderCards();
      return;
    }

    const stepTab = target.closest('[data-step]');
    if (stepTab) {
      const entryId = stepTab.getAttribute('data-entry');
      const idx = Number(stepTab.getAttribute('data-step') || '0');
      setCardStep(entryId, idx, idx > 0);
      return;
    }

    const practiceBtn = target.closest('[data-practice]');
    if (practiceBtn) {
      vscode.postMessage({
        type: 'practiceInSandbox',
        entryId: practiceBtn.getAttribute('data-practice')
      });
      return;
    }

    const execBtn = target.closest('[data-exec]');
    if (execBtn) {
      vscode.postMessage({
        type: 'runCommandInSandbox',
        entryId: execBtn.getAttribute('data-exec')
      });
      return;
    }

    const rebindBtn = target.closest('[data-rebind]');
    if (rebindBtn) {
      vscode.postMessage({
        type: 'openKeybindingsSettings',
        command: rebindBtn.getAttribute('data-rebind')
      });
      return;
    }

    const zoomImg = target.closest('[data-zoom-src]');
    if (zoomImg) {
      const lb = document.getElementById('lightbox');
      const lbImg = document.getElementById('lightboxImg');
      lbImg.setAttribute('src', zoomImg.getAttribute('data-zoom-src'));
      lb.classList.add('open');
      return;
    }

    if (target.closest('#lightbox')) {
      document.getElementById('lightbox').classList.remove('open');
      return;
    }

    if (target.closest('#strictModePill')) {
      vscode.postMessage({ type: 'toggleStrictMode' });
      return;
    }

    if (target.closest('#toggleAnimBtn')) {
      animPlaying = !animPlaying;
      document.getElementById('toggleAnimBtn').textContent = animPlaying
        ? '⏸ Pause Key Animation'
        : '▶ Resume Key Animation';
    }
  });

  document.getElementById('searchInput').addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    renderCards();
  });

  updateOsButtons();
  renderCategoryBar();
  renderCards();
</script>
</body>
</html>`;
}

export function openPareditVisualGuide(context: vscode.ExtensionContext): void {
  if (activeGuidePanel) {
    activeGuidePanel.reveal(vscode.ViewColumn.Beside);
    activeGuidePanel.webview.html = buildWebviewHtml(
      activeGuidePanel.webview,
      context.extensionUri
    );
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    'calva.pareditVisualGuide',
    'Paredit Visual Guide (GIFs)',
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'assets', 'paredit')],
    }
  );

  activeGuidePanel = panel;
  panel.webview.html = buildWebviewHtml(panel.webview, context.extensionUri);
  panel.webview.onDidReceiveMessage(handleWebviewMessage, undefined, context.subscriptions);
  panel.onDidDispose(
    () => {
      activeGuidePanel = undefined;
    },
    undefined,
    context.subscriptions
  );
}

export class PareditGuideSidebarProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'calva.pareditGuideView';

  constructor(private readonly context: vscode.ExtensionContext) {}

  public resolveWebviewView(webviewView: vscode.WebviewView): void {
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'assets', 'paredit'),
      ],
    };
    webviewView.webview.html = buildWebviewHtml(webviewView.webview, this.context.extensionUri);
    webviewView.webview.onDidReceiveMessage(
      handleWebviewMessage,
      undefined,
      this.context.subscriptions
    );
  }
}

export function registerPareditVisualGuide(context: vscode.ExtensionContext): void {
  const sidebarProvider = new PareditGuideSidebarProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      PareditGuideSidebarProvider.viewType,
      sidebarProvider,
      { webviewOptions: { retainContextWhenHidden: true } }
    ),
    vscode.commands.registerCommand('calva.paredit.openVisualGuide', () => {
      openPareditVisualGuide(context);
    })
  );
}
