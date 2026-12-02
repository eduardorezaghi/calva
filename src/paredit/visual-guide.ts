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

export type GuideViewMode = 'deck' | 'grid';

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
  extensionUri: vscode.Uri,
  initialViewMode: GuideViewMode
): {
  defaultOs: OsProfile;
  initialViewMode: GuideViewMode;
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
    initialViewMode,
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

function buildWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  initialViewMode: GuideViewMode = 'deck'
): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const initialData = JSON.stringify(buildPayload(webview, extensionUri, initialViewMode)).replace(
    /</g,
    '\\u003c'
  );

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
    --muted: var(--vscode-descriptionForeground, #a59bb5);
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
    --font-mono: var(--vscode-editor-font-family, 'MesloLGLNerdFontMono-Regular', 'JetBrains Mono', Menlo, Consolas, monospace);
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
    padding: 11px 16px 10px;
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
  }
  .title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 9px;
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
    font-size: 15.5px;
    font-weight: 700;
    letter-spacing: 0.2px;
  }
  .subtitle {
    font-size: 11.5px;
    opacity: 0.78;
  }
  .header-right-group {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .view-mode-switcher, .os-switcher {
    display: inline-flex;
    background: var(--card-bg);
    border: 1px solid var(--card-border);
    border-radius: 7px;
    overflow: hidden;
  }
  .view-mode-btn, .os-btn {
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
  .view-mode-btn:last-child, .os-btn:last-child { border-right: none; }
  .view-mode-btn:hover, .os-btn:hover { background: rgba(255, 255, 255, 0.06); }
  .view-mode-btn.active {
    background: var(--accent-mint);
    color: #102016;
    font-weight: 700;
  }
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

  /* ══════════════════════════════════════════════════════════════════════════
     SECONDARY VIEW: 1-BY-1 CARD DECK NAVIGATION LAYOUT
     ══════════════════════════════════════════════════════════════════════════ */
  .deck-container {
    max-width: 1060px;
    margin: 0 auto;
    padding: 16px 18px 24px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .deck-nav-bar {
    background: var(--card-bg);
    border: 1px solid var(--card-border);
    border-radius: 10px;
    padding: 10px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .deck-nav-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    flex-wrap: wrap;
  }
  .deck-nav-btn {
    background: var(--code-bg);
    color: var(--fg);
    border: 1px solid var(--card-border);
    border-radius: 7px;
    padding: 7px 14px;
    font-size: 12.5px;
    font-weight: 700;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    transition: border-color 0.12s, background 0.12s, transform 0.08s;
  }
  .deck-nav-btn:hover {
    border-color: var(--accent);
    background: rgba(255, 143, 196, 0.12);
  }
  .deck-nav-btn:active {
    transform: translateY(1px);
  }
  .deck-center-info {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .deck-counter-pill {
    background: rgba(150, 204, 255, 0.15);
    color: var(--accent-cyan);
    border: 1px solid rgba(150, 204, 255, 0.4);
    border-radius: 99px;
    padding: 3px 12px;
    font-family: var(--font-mono);
    font-size: 12px;
    font-weight: 700;
  }
  .deck-jump-select {
    background: var(--code-bg);
    color: var(--fg);
    border: 1px solid var(--card-border);
    border-radius: 6px;
    padding: 5px 10px;
    font-size: 12px;
    font-weight: 600;
    max-width: 280px;
    outline: none;
    cursor: pointer;
  }
  .deck-jump-select:focus {
    border-color: var(--accent);
  }
  .deck-progress-track {
    width: 100%;
    height: 5px;
    background: rgba(255, 255, 255, 0.07);
    border-radius: 99px;
    overflow: hidden;
  }
  .deck-progress-fill {
    height: 100%;
    background: linear-gradient(90deg, var(--accent) 0%, var(--accent-mint) 100%);
    transition: width 0.2s ease;
  }
  .deck-dots-strip {
    display: flex;
    align-items: center;
    gap: 4px;
    overflow-x: auto;
    padding-bottom: 2px;
  }
  .deck-dot {
    min-width: 24px;
    height: 22px;
    padding: 0 5px;
    border-radius: 5px;
    border: 1px solid var(--card-border);
    background: var(--code-bg);
    color: var(--fg);
    font-family: var(--font-mono);
    font-size: 10.5px;
    font-weight: 600;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: 0.72;
    transition: all 0.12s;
  }
  .deck-dot:hover {
    opacity: 1;
    border-color: var(--accent);
  }
  .deck-dot.active {
    opacity: 1;
    background: var(--accent);
    color: #191320;
    border-color: var(--accent);
    font-weight: 700;
  }
  .deck-dot.essential-dot {
    border-bottom: 2px solid var(--accent-mint);
  }
  .deck-spotlight-card {
    background: var(--card-bg);
    border: 1.5px solid var(--card-border);
    border-radius: 12px;
    padding: 18px 20px;
    display: flex;
    flex-direction: column;
    gap: 15px;
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.35);
  }
  .deck-spotlight-card.essential-card {
    border-left: 4px solid var(--accent-mint);
  }
  .deck-card-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    padding-bottom: 12px;
  }
  .deck-card-title {
    font-size: 19px;
    font-weight: 800;
    display: flex;
    align-items: center;
    gap: 9px;
    flex-wrap: wrap;
  }
  .deck-cat-tag {
    background: rgba(150, 204, 255, 0.14);
    color: var(--accent-cyan);
    border: 1px solid rgba(150, 204, 255, 0.35);
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 5px;
    font-weight: 700;
  }
  .deck-card-summary {
    font-size: 13.5px;
    line-height: 1.5;
    margin: 4px 0 0;
    opacity: 0.94;
  }
  .deck-split-body {
    display: grid;
    grid-template-columns: 1.15fr 1fr;
    gap: 16px;
    align-items: stretch;
  }
  @media (max-width: 760px) {
    .deck-split-body {
      grid-template-columns: 1fr;
    }
  }
  .deck-left-col, .deck-right-col {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .deck-gif-wrap {
    position: relative;
    border-radius: 10px;
    overflow: hidden;
    border: 1px solid var(--card-border);
    background: #1e1e1e;
    display: flex;
    flex-direction: column;
    flex: 1;
    justify-content: center;
  }
  .deck-gif-wrap img {
    width: 100%;
    height: auto;
    display: block;
    max-height: 310px;
    object-fit: contain;
    background: #1e1e1e;
    cursor: zoom-in;
  }
  .deck-kbd-hint-bar {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 14px;
    padding: 8px 12px;
    background: var(--code-bg);
    border: 1px dashed var(--card-border);
    border-radius: 8px;
    font-size: 11.5px;
    opacity: 0.85;
  }
  .deck-kbd-hint-bar code {
    font-family: var(--font-mono);
    color: var(--accent-gold);
    background: rgba(251, 232, 140, 0.12);
    padding: 1px 5px;
    border-radius: 4px;
  }

  /* ══════════════════════════════════════════════════════════════════════════
     GRID CATALOG VIEW
     ══════════════════════════════════════════════════════════════════════════ */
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
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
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
    padding: 8px 10px;
    background: rgba(0, 0, 0, 0.25);
    border-radius: 5px;
    min-height: 44px;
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
  /* ── Clean Animated GIF Container ── */
  .gif-wrap {
    position: relative;
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid var(--card-border);
    background: #1e1e1e;
    display: flex;
    flex-direction: column;
  }
  .gif-wrap img {
    width: 100%;
    height: auto;
    display: block;
    max-height: 240px;
    object-fit: contain;
    background: #1e1e1e;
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
    flex-wrap: wrap;
  }
  .btn-action {
    flex: 1;
    padding: 7px 11px;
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
          <div class="subtitle">46 clean animated GIFs + 1-by-1 Shortcut Card Deck + interactive Clojure sandbox</div>
        </div>
      </div>

      <div class="header-right-group">
        <div class="view-mode-switcher" role="group" aria-label="View Layout Mode">
          <button class="view-mode-btn" data-view-mode="deck" title="Present one shortcut at a time with card navigation (← / →)">🃏 Card Deck (1-by-1)</button>
          <button class="view-mode-btn" data-view-mode="grid" title="Browse all shortcuts in a multi-card grid">⊞ Grid Catalog</button>
        </div>

        <div class="os-switcher" role="group" aria-label="Operating System Keymap Profile">
          <button class="os-btn" data-os="mac">🍎 macOS (⌘ ⌥ ⌃)</button>
          <button class="os-btn" data-os="win">🪟 Windows</button>
          <button class="os-btn" data-os="linux">🐧 Linux</button>
          <button class="os-btn" data-os="emacs">⚡ Emacs / CIDER</button>
        </div>
      </div>
    </div>

    <div class="controls-row">
      <input type="search" id="searchInput" class="search-input" placeholder="Search Paredit command or shortcut (e.g. slurp, barf, splice, raise, ctrl+w, alt+up, M-r)..." />
      <button class="anim-toggle-btn" id="toggleAnimBtn">⏸ Pause Key Animation</button>
    </div>

    <div class="cat-bar" id="catBar"></div>
  </div>

  <div id="mainContentArea"></div>

  <div class="lightbox" id="lightbox">
    <img id="lightboxImg" src="" alt="Zoomed Paredit GIF" />
  </div>

<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  const DATA = ${initialData};

  let currentOs = DATA.defaultOs || 'mac';
  let viewMode = DATA.initialViewMode || 'deck';
  let currentCat = 'all';
  let searchQuery = '';
  let deckIndex = 0;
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
    escaped = escaped.replace(/«([\\s\\S]*?)»/g, '<span class="sel-span">$1</span><span class="cursor-bar"></span>');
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

  function getCategoryLabel(catId) {
    const found = DATA.categories.find((c) => c.id === catId);
    return found ? found.label : catId;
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

  function buildKeybindingBoxHtml(entry) {
    const customKeys = DATA.userBindings[entry.command] || [];
    const osChord = entry.shortcuts[currentOs] || entry.shortcuts.mac;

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

    return '<div class="keybinding-box">' +
      customRowHtml +
      '<div class="alt-shortcuts-line">' +
        '<span>Emacs / CIDER: <code>' + escHtml(entry.shortcuts.emacs) + '</code></span>' +
        '<button class="rebind-link" data-rebind="' + escHtml(entry.command) + '">Customize Shortcut ⚙</button>' +
      '</div>' +
    '</div>';
  }

  function buildStepAnimatorHtml(entry) {
    const stepsTabsHtml = entry.steps.map((st, idx) => {
      const cls = idx === 0 ? 'active-before' : '';
      return '<button class="step-tab ' + cls + '" data-entry="' + escHtml(entry.id) + '" data-step="' + idx + '">' +
        escHtml(st.label) + '</button>';
    }).join('');

    return '<div class="step-animator" data-step-count="' + entry.steps.length + '" data-current-step="0">' +
      '<div class="step-header">' +
        '<div class="step-tabs">' + stepsTabsHtml + '</div>' +
        '<span class="cmd-meta">│ = cursor</span>' +
      '</div>' +
      '<div class="step-code" id="step-code-' + escHtml(entry.id) + '">' +
        formatStepCodeHtml(entry.steps[0].code) +
      '</div>' +
    '</div>';
  }

  function renderDeckView(list) {
    const area = document.getElementById('mainContentArea');
    if (!list.length) {
      area.innerHTML = '<div style="padding:36px;text-align:center;opacity:0.75;">No Paredit commands match your filter.</div>';
      return;
    }

    if (deckIndex >= list.length) deckIndex = 0;
    if (deckIndex < 0) deckIndex = list.length - 1;

    const entry = list[deckIndex];
    const progressPct = Math.round(((deckIndex + 1) / list.length) * 100);

    const optionsHtml = list.map((item, idx) => {
      const sel = idx === deckIndex ? 'selected' : '';
      const star = item.essential ? '★ ' : '';
      return '<option value="' + idx + '" ' + sel + '>' +
        (idx + 1) + '. ' + star + escHtml(item.title) +
        '</option>';
    }).join('');

    const dotsHtml = list.map((item, idx) => {
      const cls = [
        'deck-dot',
        idx === deckIndex ? 'active' : '',
        item.essential ? 'essential-dot' : ''
      ].filter(Boolean).join(' ');
      return '<button class="' + cls + '" data-deck-jump="' + idx + '" title="' + escHtml((idx + 1) + '. ' + item.title) + '">' +
        (idx + 1) +
      '</button>';
    }).join('');

    area.innerHTML =
      '<div class="deck-container">' +
        '<div class="deck-nav-bar">' +
          '<div class="deck-nav-top">' +
            '<button class="deck-nav-btn" id="deckPrevBtn" title="Previous Shortcut (← or K)">← Previous</button>' +
            '<div class="deck-center-info">' +
              '<span class="deck-counter-pill">Shortcut ' + (deckIndex + 1) + ' of ' + list.length + '</span>' +
              '<select class="deck-jump-select" id="deckJumpSelect" aria-label="Jump to shortcut">' +
                optionsHtml +
              '</select>' +
              '<button class="deck-nav-btn" id="deckRandomBtn" title="Jump to a random shortcut (R)">🎲 Random</button>' +
            '</div>' +
            '<button class="deck-nav-btn" id="deckNextBtn" title="Next Shortcut (→ or J)">Next →</button>' +
          '</div>' +
          '<div class="deck-progress-track">' +
            '<div class="deck-progress-fill" style="width:' + progressPct + '%"></div>' +
          '</div>' +
          '<div class="deck-dots-strip">' + dotsHtml + '</div>' +
        '</div>' +

        '<article class="deck-spotlight-card ' + (entry.essential ? 'essential-card' : '') + '" data-entry-card="' + escHtml(entry.id) + '">' +
          '<div class="deck-card-header">' +
            '<div>' +
              '<div class="deck-card-title">' +
                '<span>' + (deckIndex + 1) + '. ' + escHtml(entry.title) + '</span>' +
                (entry.essential ? '<span class="badge-essential">★ Essential</span>' : '') +
                '<span class="deck-cat-tag">' + escHtml(getCategoryLabel(entry.category)) + '</span>' +
              '</div>' +
              '<div class="cmd-meta" style="margin-top:3px;">' +
                escHtml(entry.command) + '  ·  ' + escHtml(entry.shortcuts.emacsFn) +
              '</div>' +
              '<p class="deck-card-summary">' + escHtml(entry.summary) + '</p>' +
            '</div>' +
          '</div>' +

          '<div class="deck-split-body">' +
            '<div class="deck-left-col">' +
              '<div class="deck-gif-wrap">' +
                '<img src="' + escHtml(entry.gifUri) + '" alt="' + escHtml(entry.title) + ' clean animated GIF" data-zoom-src="' + escHtml(entry.gifUri) + '" />' +
                '<div class="gif-caption">' +
                  '<span>🎬 Clean Animated Demo (' + escHtml(entry.gif) + ')</span>' +
                  '<span>Click GIF to zoom</span>' +
                '</div>' +
              '</div>' +
            '</div>' +

            '<div class="deck-right-col">' +
              buildKeybindingBoxHtml(entry) +
              buildStepAnimatorHtml(entry) +
              '<div class="card-actions">' +
                '<button class="btn-action primary" data-practice="' + escHtml(entry.id) + '">▶ Practice in Sandbox (Enter)</button>' +
                '<button class="btn-action secondary" data-exec="' + escHtml(entry.id) + '">⚡ Run Command Now</button>' +
                '<button class="btn-action secondary" data-replay-step="' + escHtml(entry.id) + '">🔁 Step (Space)</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</article>' +

        '<div class="deck-kbd-hint-bar">' +
          '<span><code>←</code> / <code>→</code> Prev / Next Card</span>' +
          '<span><code>Space</code> Step Before/After</span>' +
          '<span><code>Enter</code> Open in Clojure Sandbox</span>' +
          '<span><code>R</code> Random Card</span>' +
          '<span><code>V</code> Switch Deck / Grid</span>' +
        '</div>' +
      '</div>';

    const selectEl = document.getElementById('deckJumpSelect');
    if (selectEl) {
      selectEl.addEventListener('change', (ev) => {
        deckIndex = Number(ev.target.value || '0');
        renderMainArea();
      });
    }
  }

  function renderGridView(list) {
    const area = document.getElementById('mainContentArea');
    if (!list.length) {
      area.innerHTML = '<div style="padding:36px;text-align:center;opacity:0.75;">No Paredit commands match your filter.</div>';
      return;
    }

    area.innerHTML = '<div class="cards-grid">' + list.map((entry, idx) => {
      return '<article class="card ' + (entry.essential ? 'essential-card' : '') + '" data-entry-card="' + escHtml(entry.id) + '">' +
        '<div class="card-head">' +
          '<div class="card-title-wrap">' +
            '<div class="card-title">' +
              escHtml(entry.title) +
              (entry.essential ? ' <span class="badge-essential">★ Essential</span>' : '') +
            '</div>' +
            '<div class="cmd-meta">' + escHtml(entry.command) + '  ·  ' + escHtml(entry.shortcuts.emacsFn) + '</div>' +
          '</div>' +
          '<button class="step-tab" data-open-in-deck="' + idx + '" title="Focus this shortcut in 1-by-1 Card Deck view">🃏 Focus Card</button>' +
        '</div>' +

        '<p class="card-summary">' + escHtml(entry.summary) + '</p>' +

        buildKeybindingBoxHtml(entry) +
        buildStepAnimatorHtml(entry) +

        '<div class="gif-wrap">' +
          '<img src="' + escHtml(entry.gifUri) + '" alt="' + escHtml(entry.title) + ' animated GIF" loading="lazy" data-zoom-src="' + escHtml(entry.gifUri) + '" />' +
          '<div class="gif-caption">' +
            '<span>🎬 Clean Animated GIF (' + escHtml(entry.gif) + ')</span>' +
            '<span>Click GIF to zoom</span>' +
          '</div>' +
        '</div>' +

        '<div class="card-actions">' +
          '<button class="btn-action primary" data-practice="' + escHtml(entry.id) + '">▶ Practice in Sandbox</button>' +
          '<button class="btn-action secondary" data-exec="' + escHtml(entry.id) + '">⚡ Run Command Now</button>' +
        '</div>' +
      '</article>';
    }).join('') + '</div>';
  }

  function renderMainArea() {
    const list = getFilteredEntries();
    if (viewMode === 'deck') {
      renderDeckView(list);
    } else {
      renderGridView(list);
    }
  }

  function setCardStep(entryId, stepIdx, depressKeys) {
    const entry = DATA.entries.find((e) => e.id === entryId);
    if (!entry || !entry.steps[stepIdx]) return;
    const card = document.querySelector('[data-entry-card="' + entryId + '"]');
    if (!card) return;
    const animator = card.querySelector('.step-animator');
    if (animator) animator.setAttribute('data-current-step', String(stepIdx));

    const tabs = card.querySelectorAll('.step-tab[data-step]');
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

  function advanceEntryStep(entryId) {
    const card = document.querySelector('[data-entry-card="' + entryId + '"]');
    if (!card) return;
    const animator = card.querySelector('.step-animator');
    if (!animator) return;
    const total = Number(animator.getAttribute('data-step-count') || '1');
    const cur = Number(animator.getAttribute('data-current-step') || '0');
    const next = (cur + 1) % total;
    setCardStep(entryId, next, next > 0);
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

  function updateHeaderButtons() {
    document.querySelectorAll('.os-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-os') === currentOs);
    });
    document.querySelectorAll('.view-mode-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-view-mode') === viewMode);
    });
  }

  // Receive messages from extension host (e.g. switching between Deck & Grid)
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg && msg.type === 'setViewMode' && (msg.mode === 'deck' || msg.mode === 'grid')) {
      viewMode = msg.mode;
      updateHeaderButtons();
      renderMainArea();
    }
  });

  // Click Delegation
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;

    const viewBtn = target.closest('[data-view-mode]');
    if (viewBtn) {
      viewMode = viewBtn.getAttribute('data-view-mode');
      updateHeaderButtons();
      renderMainArea();
      return;
    }

    const openInDeckBtn = target.closest('[data-open-in-deck]');
    if (openInDeckBtn) {
      deckIndex = Number(openInDeckBtn.getAttribute('data-open-in-deck') || '0');
      viewMode = 'deck';
      updateHeaderButtons();
      renderMainArea();
      return;
    }

    if (target.closest('#deckPrevBtn')) {
      const list = getFilteredEntries();
      if (list.length) {
        deckIndex = (deckIndex - 1 + list.length) % list.length;
        renderMainArea();
      }
      return;
    }

    if (target.closest('#deckNextBtn')) {
      const list = getFilteredEntries();
      if (list.length) {
        deckIndex = (deckIndex + 1) % list.length;
        renderMainArea();
      }
      return;
    }

    if (target.closest('#deckRandomBtn')) {
      const list = getFilteredEntries();
      if (list.length > 1) {
        let next = Math.floor(Math.random() * list.length);
        if (next === deckIndex) next = (next + 1) % list.length;
        deckIndex = next;
        renderMainArea();
      }
      return;
    }

    const dotBtn = target.closest('[data-deck-jump]');
    if (dotBtn) {
      deckIndex = Number(dotBtn.getAttribute('data-deck-jump') || '0');
      renderMainArea();
      return;
    }

    const osBtn = target.closest('[data-os]');
    if (osBtn) {
      currentOs = osBtn.getAttribute('data-os');
      updateHeaderButtons();
      renderMainArea();
      return;
    }

    const catBtn = target.closest('[data-cat]');
    if (catBtn) {
      currentCat = catBtn.getAttribute('data-cat');
      deckIndex = 0;
      renderCategoryBar();
      renderMainArea();
      return;
    }

    const stepTab = target.closest('[data-step]');
    if (stepTab) {
      const entryId = stepTab.getAttribute('data-entry');
      const idx = Number(stepTab.getAttribute('data-step') || '0');
      setCardStep(entryId, idx, idx > 0);
      return;
    }

    const replayBtn = target.closest('[data-replay-step]');
    if (replayBtn) {
      advanceEntryStep(replayBtn.getAttribute('data-replay-step'));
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

  // Keyboard Navigation for 1-by-1 Card Deck
  document.addEventListener('keydown', (e) => {
    const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
    if (activeTag === 'input' || activeTag === 'select' || activeTag === 'textarea') {
      if (e.key === 'Escape') {
        document.activeElement.blur();
      }
      return;
    }

    if (e.key === 'Escape') {
      document.getElementById('lightbox').classList.remove('open');
      return;
    }

    if (e.key === 'v' || e.key === 'V') {
      viewMode = viewMode === 'deck' ? 'grid' : 'deck';
      updateHeaderButtons();
      renderMainArea();
      return;
    }

    if (viewMode !== 'deck') return;
    const list = getFilteredEntries();
    if (!list.length) return;

    if (e.key === 'ArrowRight' || e.key === 'j' || e.key === 'l') {
      e.preventDefault();
      deckIndex = (deckIndex + 1) % list.length;
      renderMainArea();
    } else if (e.key === 'ArrowLeft' || e.key === 'k' || e.key === 'h') {
      e.preventDefault();
      deckIndex = (deckIndex - 1 + list.length) % list.length;
      renderMainArea();
    } else if (e.key === ' ') {
      e.preventDefault();
      const entry = list[deckIndex];
      if (entry) advanceEntryStep(entry.id);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = list[deckIndex];
      if (entry) {
        vscode.postMessage({ type: 'practiceInSandbox', entryId: entry.id });
      }
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      if (list.length > 1) {
        let next = Math.floor(Math.random() * list.length);
        if (next === deckIndex) next = (next + 1) % list.length;
        deckIndex = next;
        renderMainArea();
      }
    }
  });

  document.getElementById('searchInput').addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    deckIndex = 0;
    renderMainArea();
  });

  updateHeaderButtons();
  renderCategoryBar();
  renderMainArea();
</script>
</body>
</html>`;
}

export function openPareditVisualGuide(
  context: vscode.ExtensionContext,
  initialMode: GuideViewMode = 'grid'
): void {
  if (activeGuidePanel) {
    activeGuidePanel.reveal(vscode.ViewColumn.Beside);
    void activeGuidePanel.webview.postMessage({
      type: 'setViewMode',
      mode: initialMode,
    });
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    'calva.pareditVisualGuide',
    'Paredit Visual Guide & Card Deck',
    vscode.ViewColumn.Beside,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'assets', 'paredit')],
    }
  );

  activeGuidePanel = panel;
  panel.webview.html = buildWebviewHtml(panel.webview, context.extensionUri, initialMode);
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
    webviewView.webview.html = buildWebviewHtml(
      webviewView.webview,
      this.context.extensionUri,
      'deck'
    );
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
      openPareditVisualGuide(context, 'grid');
    }),
    vscode.commands.registerCommand('calva.paredit.openCardDeck', () => {
      openPareditVisualGuide(context, 'deck');
    })
  );
}
