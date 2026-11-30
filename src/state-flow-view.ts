import * as vscode from 'vscode';
import * as util from './utilities';
import * as nrepl from './nrepl';
import * as replSession from './nrepl/repl-session';
import * as output from './results-output/output';
import {
  buildStateFlowTree,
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
        md.appendMarkdown(`**${node.tooltipHeader}**\n\n`);
      }
      if (node.tooltipEdn) {
        md.appendCodeblock(node.tooltipEdn, 'clojure');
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
        void vscode.env.clipboard.writeText(text);
        void vscode.window.setStatusBarMessage('Copied State-Flow EDN to clipboard', 2000);
      }
    }),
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
