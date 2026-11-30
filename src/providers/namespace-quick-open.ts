import * as fs from 'fs';
import * as vscode from 'vscode';
import {
  extractNamespaceFromSource,
  findTopLevelDefLocations,
  inferNamespaceFromRelativePath,
  ParsedNamespaceQuery,
  parseNamespaceQuery,
  rankNamespaceEntries,
} from './namespace-quick-open-core';

interface NamespaceEntry {
  uri: vscode.Uri;
  ns: string;
  nsLower: string;
  range: vscode.Range;
}

const CLOJURE_GLOB = '**/*.{clj,cljc,cljs}';
const EXCLUDE_GLOB =
  '**/{.git,.cpcache,.lsp,.clj-kondo,target,node_modules,.calva,.dev,out,dist,classes}/**';
const HEADER_READ_BYTES = 4096;

const indexByUri = new Map<string, NamespaceEntry>();
let initialScanPromise: Promise<void> | undefined;

async function readHead(fsPath: string, maxBytes = HEADER_READ_BYTES): Promise<string> {
  const handle = await fs.promises.open(fsPath, 'r');
  try {
    const buf = new Uint8Array(maxBytes);
    const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
    return Buffer.from(buf.subarray(0, bytesRead)).toString('utf8');
  } finally {
    await handle.close();
  }
}

async function indexUri(uri: vscode.Uri): Promise<void> {
  if (uri.scheme !== 'file') {
    return;
  }
  try {
    const head = await readHead(uri.fsPath);
    const extracted = extractNamespaceFromSource(head);
    const relPath = vscode.workspace.asRelativePath(uri, false);
    const ns = extracted?.ns ?? inferNamespaceFromRelativePath(relPath);
    if (!ns) {
      indexByUri.delete(uri.toString());
      return;
    }
    const pos = extracted
      ? new vscode.Position(extracted.line, extracted.character)
      : new vscode.Position(0, 0);
    indexByUri.set(uri.toString(), {
      uri,
      ns,
      nsLower: ns.toLowerCase(),
      range: new vscode.Range(pos, pos),
    });
  } catch {
    indexByUri.delete(uri.toString());
  }
}

function indexDocument(doc: vscode.TextDocument): void {
  if (doc.uri.scheme !== 'file' || !/\.(clj|cljc|cljs)$/.test(doc.uri.fsPath)) {
    return;
  }
  const head = doc.getText(new vscode.Range(0, 0, 120, 0));
  const extracted = extractNamespaceFromSource(head);
  const relPath = vscode.workspace.asRelativePath(doc.uri, false);
  const ns = extracted?.ns ?? inferNamespaceFromRelativePath(relPath);
  if (!ns) {
    indexByUri.delete(doc.uri.toString());
    return;
  }
  const pos = extracted
    ? new vscode.Position(extracted.line, extracted.character)
    : new vscode.Position(0, 0);
  indexByUri.set(doc.uri.toString(), {
    uri: doc.uri,
    ns,
    nsLower: ns.toLowerCase(),
    range: new vscode.Range(pos, pos),
  });
}

async function ensureIndexed(): Promise<void> {
  if (!initialScanPromise) {
    initialScanPromise = (async () => {
      const uris = await vscode.workspace.findFiles(CLOJURE_GLOB, EXCLUDE_GLOB);
      const batchSize = 64;
      for (let i = 0; i < uris.length; i += batchSize) {
        await Promise.all(uris.slice(i, i + batchSize).map((u) => indexUri(u)));
      }
    })();
  }
  return initialScanPromise;
}

function formatSymbolLabel(ns: string, parsed: ParsedNamespaceQuery, varSuffix?: string): string {
  const core = varSuffix !== undefined ? `${ns}/${varSuffix}` : `${ns}${parsed.trailingExt}`;
  return `${parsed.leadingQuote}${core}`;
}

export class ClojureNamespaceQuickOpenProvider implements vscode.WorkspaceSymbolProvider {
  public async provideWorkspaceSymbols(
    query: string,
    token: vscode.CancellationToken
  ): Promise<vscode.SymbolInformation[]> {
    const parsed = parseNamespaceQuery(query);
    if (!parsed) {
      return [];
    }

    await ensureIndexed();
    if (token.isCancellationRequested) {
      return [];
    }

    const ranked = rankNamespaceEntries(indexByUri.values(), parsed.nsQuery, 60);
    if (ranked.length === 0) {
      return [];
    }

    if (parsed.varQuery !== undefined) {
      const out: vscode.SymbolInformation[] = [];
      for (const entry of ranked.slice(0, 15)) {
        if (token.isCancellationRequested) {
          break;
        }
        try {
          const fullText = await fs.promises.readFile(entry.uri.fsPath, 'utf8');
          const defs = findTopLevelDefLocations(fullText, parsed.varQuery, 8);
          if (defs.length > 0) {
            for (const d of defs) {
              const pos = new vscode.Position(d.line, d.character);
              out.push(
                new vscode.SymbolInformation(
                  formatSymbolLabel(entry.ns, parsed, d.name),
                  vscode.SymbolKind.Namespace,
                  '',
                  new vscode.Location(entry.uri, new vscode.Range(pos, pos))
                )
              );
            }
          } else if (!parsed.varQuery) {
            out.push(
              new vscode.SymbolInformation(
                formatSymbolLabel(entry.ns, parsed, ''),
                vscode.SymbolKind.Namespace,
                '',
                new vscode.Location(entry.uri, entry.range)
              )
            );
          }
        } catch {
          // Ignore unreadable files
        }
      }
      return out;
    }

    return ranked.map(
      (entry) =>
        new vscode.SymbolInformation(
          formatSymbolLabel(entry.ns, parsed),
          vscode.SymbolKind.Namespace,
          '',
          new vscode.Location(entry.uri, entry.range)
        )
    );
  }
}

const GLOBAL_SYMBOL_KINDS = new Set<vscode.SymbolKind>([
  vscode.SymbolKind.File,
  vscode.SymbolKind.Module,
  vscode.SymbolKind.Namespace,
  vscode.SymbolKind.Package,
  vscode.SymbolKind.Class,
  vscode.SymbolKind.Interface,
  vscode.SymbolKind.Enum,
]);

/**
 * Normalizes `clojure-lsp` workspace symbols so:
 * 1) Namespace-like `Cmd+P` queries don't show duplicate `SymbolKind.Namespace` entries alongside
 *    `ClojureNamespaceQuickOpenProvider`.
 * 2) Function/var symbols always carry a `containerName` (their namespace), allowing VS Code's
 *    `Cmd+P` (`skipLocal: true`) to keep file/namespace results clean while `Cmd+T` (`#`) displays
 *    every symbol with its enclosing namespace.
 */
export function normalizeLspWorkspaceSymbols(
  query: string,
  symbols: vscode.SymbolInformation[]
): vscode.SymbolInformation[] {
  const handledByNsQuickOpen = Boolean(parseNamespaceQuery(query));
  const out: vscode.SymbolInformation[] = [];

  for (const sym of symbols) {
    if (handledByNsQuickOpen && sym.kind === vscode.SymbolKind.Namespace) {
      continue;
    }
    if (!GLOBAL_SYMBOL_KINDS.has(sym.kind) && !sym.containerName) {
      const indexed = sym.location?.uri ? indexByUri.get(sym.location.uri.toString()) : undefined;
      const fallbackContainer =
        indexed?.ns ??
        (sym.location?.uri
          ? inferNamespaceFromRelativePath(
              vscode.workspace.asRelativePath(sym.location.uri, false)
            ) ?? vscode.workspace.asRelativePath(sym.location.uri, false)
          : 'clojure');
      sym.containerName = fallbackContainer;
    }
    out.push(sym);
  }
  return out;
}

export function activate(context: vscode.ExtensionContext): void {
  // Kick off background namespace indexing immediately upon activation
  void ensureIndexed();

  const watcher = vscode.workspace.createFileSystemWatcher(CLOJURE_GLOB);
  context.subscriptions.push(
    watcher,
    watcher.onDidCreate((uri) => void indexUri(uri)),
    watcher.onDidChange((uri) => void indexUri(uri)),
    watcher.onDidDelete((uri) => {
      indexByUri.delete(uri.toString());
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => indexDocument(doc)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      indexByUri.clear();
      initialScanPromise = undefined;
      void ensureIndexed();
    }),
    vscode.languages.registerWorkspaceSymbolProvider(new ClojureNamespaceQuickOpenProvider())
  );
}
