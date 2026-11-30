import * as vscode from 'vscode';
import * as util from './utilities';
import * as outputWindow from './repl-window/repl-window-doc';
import * as nrepl from './nrepl';
import * as cider from './nrepl/cider';
import * as lsp from './lsp/definitions';
import * as namespace from './namespace';
import * as replSession from './nrepl/repl-session';
import * as getText from './util/get-text';
import * as output from './results-output/output';
import * as stateFlowView from './state-flow-view';
import * as datomicPanel from './datomic-panel';
import {
  cleanDiff,
  cleanStepLabel,
  colorizeTimelineLine,
  compactFailureOutput,
  DiscoveredFlow,
  findGeneratedPropertySpans,
  inferSuiteGroup,
  inferTestTags,
  parseDefflowLocations,
  stripAnsi,
} from './test-runner-formatting';

const diagnosticCollection = vscode.languages.createDiagnosticCollection('calva');

// Theme-aware dark purple decoration for generated fixture properties (`:__generated*`, `"__generated*"`)
// in VS Code Test Explorer side-by-side diffs (`vscode-test-data:`) and Calva REPL output.
const generatedPropertyDecoration = vscode.window.createTextEditorDecorationType({
  color: new vscode.ThemeColor('terminal.ansiMagenta'),
  opacity: '0.78',
});

const SUITE_ID_PREFIX = 'suite:';

// Tracks discovered state-flow defflow tests so clojure-lsp onTestTree refreshes preserve them.
const defflowIdsByUri = new Map<string, string[]>();
const defflowsByNs = new Map<string, { uri: vscode.Uri; flows: DiscoveredFlow[] }>();
// Tracks namespace names owned by each file URI for clean delete/rename pruning.
const nsByUri = new Map<string, string>();
// Tracks the last document version loaded per REPL session + namespace for automatic reload.
const loadedDocVersionBySessionNs = new Map<string, number>();

async function uriForFile(fileName: string): Promise<vscode.Uri | undefined> {
  if (!fileName) {
    return undefined;
  }
  if (fileName.startsWith('file://')) {
    return vscode.Uri.parse(fileName);
  }
  if (fileName.startsWith('/')) {
    return vscode.Uri.file(fileName);
  }
  const uris = await vscode.workspace.findFiles('**/' + fileName, null, 1);
  return uris[0];
}

function appendRunOutput(
  run: vscode.TestRun | null | undefined,
  text: string | undefined,
  location?: vscode.Location,
  testItem?: vscode.TestItem
): void {
  if (run && text) {
    run.appendOutput(String(text).replace(/\r?\n/g, '\r\n'), location, testItem);
  }
}

function mergeTags(existing: readonly vscode.TestTag[], tagIds: string[]): vscode.TestTag[] {
  const seen = new Set(existing.map((t) => t.id));
  const merged = [...existing];
  for (const id of tagIds) {
    if (id && !seen.has(id)) {
      seen.add(id);
      merged.push(new vscode.TestTag(id));
    }
  }
  return merged;
}

function getOrCreateSuiteContainer(
  controller: vscode.TestController,
  groupName: string
): vscode.TestItem {
  const suiteId = `${SUITE_ID_PREFIX}${groupName}`;
  let suite = controller.items.get(suiteId);
  if (!suite) {
    suite = controller.createTestItem(suiteId, groupName);
    suite.canResolveChildren = false;
    suite.tags = [new vscode.TestTag(groupName)];
    controller.items.add(suite);
  }
  return suite;
}

function findNamespaceItem(
  controller: vscode.TestController,
  nsName: string
): vscode.TestItem | undefined {
  const direct = controller.items.get(nsName);
  if (direct) {
    return direct;
  }
  let found: vscode.TestItem | undefined;
  controller.items.forEach((item) => {
    if (!found && item.id.startsWith(SUITE_ID_PREFIX)) {
      const child = item.children.get(nsName);
      if (child) {
        found = child;
      }
    }
  });
  return found;
}

function collectAllNamespaceItems(
  controller: vscode.TestController,
  excludedIds: Set<string> = new Set()
): vscode.TestItem[] {
  const namespaces: vscode.TestItem[] = [];
  controller.items.forEach((item) => {
    if (excludedIds.has(item.id)) {
      return;
    }
    if (item.id.startsWith(SUITE_ID_PREFIX)) {
      item.children.forEach((nsItem) => {
        if (!excludedIds.has(nsItem.id)) {
          namespaces.push(nsItem);
        }
      });
    } else {
      namespaces.push(item);
    }
  });
  return namespaces.sort((a, b) => a.id.localeCompare(b.id));
}

function removeNamespaceItem(controller: vscode.TestController, nsName: string): void {
  if (controller.items.get(nsName)) {
    controller.items.delete(nsName);
    return;
  }
  controller.items.forEach((item) => {
    if (item.id.startsWith(SUITE_ID_PREFIX) && item.children.get(nsName)) {
      item.children.delete(nsName);
      if (item.children.size === 0) {
        controller.items.delete(item.id);
      }
    }
  });
}

function createCleanNamespaceItem(
  controller: vscode.TestController,
  uri: vscode.Uri | undefined,
  nsName: string,
  range?: vscode.Range
): vscode.TestItem {
  const group = inferSuiteGroup(uri?.path, nsName);
  const ns = controller.createTestItem(nsName, nsName, uri);
  if (range) {
    ns.range = range;
  }
  ns.canResolveChildren = false;
  if (group) {
    ns.tags = [new vscode.TestTag(group)];
    if (controller.items.get(nsName)) {
      controller.items.delete(nsName);
    }
    const suite = getOrCreateSuiteContainer(controller, group);
    suite.children.add(ns);
  } else {
    controller.items.add(ns);
  }
  if (uri) {
    nsByUri.set(uri.toString(), nsName);
  }
  return ns;
}

function upsertTest(
  controller: vscode.TestController,
  uri: vscode.Uri | undefined,
  nsName: string,
  varName: string,
  range?: vscode.Range,
  kind: 'deftest' | 'defflow' = 'deftest',
  metaTags: string[] = []
): vscode.TestItem {
  let ns = findNamespaceItem(controller, nsName);
  if (!ns) {
    ns = createCleanNamespaceItem(controller, uri, nsName);
  }
  const testId = nsName + '/' + varName;
  let test = ns.children.get(testId);
  if (!test) {
    test = controller.createTestItem(testId, varName, uri);
  }
  if (range) {
    test.range = range;
  }
  const tagIds = inferTestTags(uri?.path ?? ns.uri?.path, nsName, kind, metaTags);
  test.tags = mergeTags(test.tags, tagIds);
  ns.tags = mergeTags(ns.tags, tagIds);
  ns.canResolveChildren = false;
  ns.children.add(test);
  return test;
}

export function assertionName(result: cider.TestResult): string {
  return cleanStepLabel(result);
}

function existingUriForNameSpace(
  controller: vscode.TestController,
  nsName: string
): vscode.Uri | undefined {
  return findNamespaceItem(controller, nsName)?.uri;
}

async function buildStackTraceFrames(
  causes: cider.StacktraceCause[]
): Promise<unknown[] | undefined> {
  const StackFrameCtor = (vscode as any).TestMessageStackFrame;
  if (typeof StackFrameCtor !== 'function' || !causes || causes.length === 0) {
    return undefined;
  }
  const frames: unknown[] = [];
  const rawFrames = causes[0]?.stacktrace ?? [];
  for (const frame of rawFrames.slice(0, 25)) {
    const label = frame.var || frame.name || `${frame.class}/${frame.method}`;
    let uri: vscode.Uri | undefined;
    if (typeof frame['file-url'] === 'string' && frame['file-url'].startsWith('file:')) {
      uri = vscode.Uri.parse(frame['file-url']);
    } else if (frame.file && frame.file !== 'NO_SOURCE_FILE') {
      uri = await uriForFile(frame.file);
    }
    const pos =
      typeof frame.line === 'number' && frame.line > 0
        ? new vscode.Position(frame.line - 1, 0)
        : undefined;
    frames.push(new StackFrameCtor(label, uri, pos));
  }
  return frames.length > 0 ? frames : undefined;
}

function formatTestMessage(
  result: cider.TestResult,
  uri: vscode.Uri | undefined,
  stackTraceFrames?: unknown[]
): vscode.TestMessage {
  const label = cleanStepLabel(result);
  const loc = cider.lineInformation(result);
  let msg: vscode.TestMessage;

  if (result.type === 'error') {
    const err = stripAnsi(String(result.error || cider.shortMessage(result))).trim();
    msg = new vscode.TestMessage(
      `ERROR in ${result.ns}/${result.var}${loc}${
        label !== 'assertion' ? ` — ${label}` : ''
      }\n${err}`
    );
    if (stackTraceFrames && stackTraceFrames.length > 0) {
      (msg as any).stackTrace = stackTraceFrames;
    }
  } else {
    const { expected, actual } = cleanDiff(result.expected, result.actual);
    const header =
      label !== 'assertion' ? `FAIL: ${label}${loc}` : `FAIL in ${result.ns}/${result.var}${loc}`;
    msg =
      expected || actual
        ? vscode.TestMessage.diff(header, expected, actual)
        : new vscode.TestMessage(header);
  }

  if (cider.hasLineNumber(result) && uri) {
    msg.location = new vscode.Location(uri, new vscode.Position(Math.max(0, result.line - 1), 0));
  }
  return msg;
}

async function onTestResult(
  controller: vscode.TestController,
  session: nrepl.NReplSession,
  run: vscode.TestRun,
  nsName: string,
  varName: string,
  assertions: cider.TestResult[],
  durationMs?: number,
  stacktracesByIndex?: Map<number, cider.StacktraceCause[]>
): Promise<vscode.TestItem> {
  let uri = existingUriForNameSpace(controller, nsName);
  if (!uri) {
    uri = await namespace.getUriForNamespace(session, nsName);
  }
  if (!uri) {
    console.warn('Test Runner: Unable to find file corresponding to namespace: ' + nsName);
  }

  const test = upsertTest(controller, uri, nsName, varName);

  if (!test.range || test.range.isEmpty) {
    const lines = assertions
      .filter(cider.hasLineNumber)
      .map((a) => a.line)
      .sort((a, b) => a - b);
    if (lines.length > 0) {
      test.range = new vscode.Range(lines[0] - 1, 0, lines[lines.length - 1], 1000);
    }
  }

  test.children.replace([]);

  const failures = assertions.filter((result) => result.type !== 'pass');
  if (failures.length === 0) {
    run.passed(test, durationMs);
    return test;
  }

  const messages: vscode.TestMessage[] = [];
  for (const result of failures) {
    const causes = result.type === 'error' ? stacktracesByIndex?.get(result.index) : undefined;
    const frames = causes ? await buildStackTraceFrames(causes) : undefined;
    messages.push(formatTestMessage(result, uri, frames));
  }

  const hasError = failures.some((result) => result.type === 'error');
  if (hasError) {
    run.errored(test, messages, durationMs);
  } else {
    run.failed(test, messages, durationMs);
  }
  return test;
}

function useTestExplorer(): boolean | undefined {
  return vscode.workspace.getConfiguration('calva').get('useTestExplorer');
}

async function reportTests(
  controller: vscode.TestController,
  session: nrepl.NReplSession,
  possibleResults: cider.TestResults[],
  existingRun?: vscode.TestRun,
  durationMs?: number,
  quietSummary = false
) {
  const results = possibleResults.filter((pr) => pr?.results);
  const diagnostics: { [key: string]: vscode.Diagnostic[] } = {};
  diagnosticCollection.clear();

  const recordDiagnostic = (result: cider.TestResult) => {
    if (!cider.hasLineNumber(result) || typeof result.file !== 'string') {
      return;
    }
    const msg = cider.diagnosticMessage(result);
    const err = new vscode.Diagnostic(
      new vscode.Range(result.line - 1, 0, result.line - 1, 1000),
      msg,
      vscode.DiagnosticSeverity.Error
    );
    if (!diagnostics[result.file]) {
      diagnostics[result.file] = [];
    }
    diagnostics[result.file].push(err);
  };

  const ownsRun = Boolean(useTestExplorer() && !existingRun);
  const run = useTestExplorer()
    ? existingRun ?? controller.createTestRun(new vscode.TestRunRequest(), 'Clojure', false)
    : null;

  try {
    // Pre-fetch stacktraces for error results once so both TestMessage.stackTrace and output use them.
    const stacktracesByVar = new Map<string, Map<number, cider.StacktraceCause[]>>();
    for (const result of results) {
      for (const ns in result.results) {
        const resultSet = result.results[ns];
        for (const test in resultSet) {
          for (const item of resultSet[test]) {
            if (item.type === 'error') {
              const causes = await session.testStacktrace(ns, test, item.index);
              const key = `${ns}/${test}`;
              let map = stacktracesByVar.get(key);
              if (!map) {
                map = new Map();
                stacktracesByVar.set(key, map);
              }
              map.set(item.index, causes ?? []);
            }
          }
        }
      }
    }

    const testItemByKey = new Map<string, vscode.TestItem>();
    if (run) {
      for (const result of results) {
        for (const ns in result.results) {
          const tests = result.results[ns];
          for (const test in tests) {
            const key = `${ns}/${test}`;
            const item = await onTestResult(
              controller,
              session,
              run,
              ns,
              test,
              tests[test],
              durationMs,
              stacktracesByVar.get(key)
            );
            testItemByKey.set(key, item);
          }
        }
      }
    }

    for (const result of results) {
      for (const ns in result.results) {
        const resultSet = result.results[ns];
        for (const test in resultSet) {
          const testItem = testItemByKey.get(`${ns}/${test}`);
          const uri = testItem?.uri ?? existingUriForNameSpace(controller, ns);
          for (const resultsForTest of resultSet[test]) {
            const message = cider.detailedMessage(resultsForTest);
            const loc =
              cider.hasLineNumber(resultsForTest) && uri
                ? new vscode.Location(
                    uri,
                    new vscode.Position(Math.max(0, resultsForTest.line - 1), 0)
                  )
                : undefined;

            if (resultsForTest.type === 'error') {
              const causes = stacktracesByVar.get(`${ns}/${test}`)?.get(resultsForTest.index) ?? [];
              output.appendLineOtherOut(message.replace(/^; /gm, ''), {}, undefined, causes);
              appendRunOutput(
                run,
                `\x1b[31m${message.replace(/^; /gm, '')}\x1b[0m\n`,
                loc,
                testItem
              );
              if (causes.length > 0) {
                appendRunOutput(run, cider.stacktraceText(causes) + '\n', loc, testItem);
              }
            } else if (resultsForTest.type === 'fail') {
              if (message) {
                output.appendClojureOther(message);
              }
              appendRunOutput(run, compactFailureOutput(resultsForTest), loc, testItem);
              recordDiagnostic(resultsForTest);
            } else if (message) {
              output.appendClojureOther(message);
            }
          }
        }
      }
    }

    if (!quietSummary) {
      const summary = cider.totalSummary(results.map((r) => r.summary));
      const summaryText =
        cider.summaryMessage(summary) + (durationMs !== undefined ? ` (${durationMs}ms)` : '');
      output.appendLineOtherOut(summaryText);
      const color = summary.error + summary.fail > 0 ? '\x1b[1;31m' : '\x1b[1;32m';
      appendRunOutput(run, `${color}${summaryText}\x1b[0m\n`);
    }

    if (!useTestExplorer()) {
      for (const fileName in diagnostics) {
        void uriForFile(fileName).then((uri) => {
          if (uri) {
            diagnosticCollection.set(uri, diagnostics[fileName]);
          }
        });
      }
    }
  } finally {
    if (ownsRun && run) {
      run.end();
    }
    stateFlowView.scheduleRefreshFromSession(session, 100);
    datomicPanel.scheduleDatomicRefresh(session, 120, false);
  }
}

function attachOutputTap(
  session: nrepl.NReplSession,
  run: vscode.TestRun,
  getActiveTestItem: () => vscode.TestItem | undefined
): () => void {
  const sessions = Object.values(session?.client?.sessions ?? { _: session });
  const originals = new Map<nrepl.NReplSession, (data: any) => void>();
  let lineBuffer = '';
  let lastChunk = '';
  let lastChunkAt = 0;

  const emitStdout = (chunk: string) => {
    const now = Date.now();
    if (chunk === lastChunk && now - lastChunkAt < 10) {
      return;
    }
    lastChunk = chunk;
    lastChunkAt = now;
    lineBuffer += chunk;
    const lines = lineBuffer.split(/\r?\n/);
    lineBuffer = lines.pop() ?? '';
    const active = getActiveTestItem();
    for (const ln of lines) {
      appendRunOutput(run, colorizeTimelineLine(ln) + '\n', undefined, active);
    }
  };

  for (const sc of sessions) {
    if (!sc || typeof sc._response !== 'function') {
      continue;
    }
    const prev = sc._response;
    originals.set(sc, prev);
    sc._response = function (msg: any) {
      if (msg) {
        if (typeof msg.out === 'string' && msg.out.length > 0) {
          emitStdout(msg.out);
        } else if (typeof msg.err === 'string' && msg.err.length > 0) {
          appendRunOutput(run, `\x1b[31m${msg.err}\x1b[0m`, undefined, getActiveTestItem());
        }
      }
      return prev.call(this, msg);
    };
  }

  return () => {
    if (lineBuffer.length > 0) {
      appendRunOutput(run, colorizeTimelineLine(lineBuffer) + '\n', undefined, getActiveTestItem());
      lineBuffer = '';
    }
    for (const [sc, prev] of originals) {
      sc._response = prev;
    }
    originals.clear();
  };
}

async function ensureNamespaceLoaded(
  controller: vscode.TestController,
  session: nrepl.NReplSession,
  nsName: string,
  run?: vscode.TestRun,
  testItem?: vscode.TestItem
): Promise<void> {
  const nsItem = findNamespaceItem(controller, nsName);
  const openDoc = vscode.workspace.textDocuments.find(
    (d) => nsItem?.uri && d.uri.toString() === nsItem.uri.toString()
  );
  if (openDoc) {
    const versionKey = `${session.sessionId}:${nsName}`;
    if (loadedDocVersionBySessionNs.get(versionKey) !== openDoc.version || openDoc.isDirty) {
      const fileName = openDoc.uri.path.split('/').pop() ?? `${nsName}.clj`;
      appendRunOutput(
        run,
        `\x1b[90mLoading ${nsName} (${fileName})…\x1b[0m\n`,
        undefined,
        testItem
      );
      await session.loadFile(openDoc.getText(), {
        fileName,
        filePath: openDoc.uri.fsPath,
        pprintOptions: { enabled: false },
      }).value;
      loadedDocVersionBySessionNs.set(versionKey, openDoc.version);
      return;
    }
  }
  await session.eval(`(when-not (find-ns '${nsName}) (require '${nsName}))`, 'user').value;
}

// FIXME: use cljs session where necessary
async function runAllTests(controller: vscode.TestController, document = {}) {
  const session = replSession.getSession(util.tryToGetDocument(document));
  output.appendLineOtherOut('Running all project tests…');
  try {
    await reportTests(controller, session, [await session.testAll()]);
  } catch (e) {
    output.appendLineOtherErr(e);
  }
  replSession.updateReplSessionType();
  void output.replWindowAppendPrompt();
}

function runAllTestsCommand(controller: vscode.TestController) {
  if (!util.getConnectedState()) {
    void vscode.window.showInformationMessage(
      'You must connect to a REPL server to run this command.'
    );
    return;
  }
  runAllTests(controller).catch((msg) => {
    void vscode.window.showWarningMessage(msg);
  });
}

async function loadTestNS() {
  const document = util.getActiveTextEditor().document;
  const session = replSession.getSession(document);
  const doc = util.tryToGetDocument(document);

  const [ns] = namespace.getNamespace(doc, vscode.window.activeTextEditor?.selections[0]?.active);

  const testNS = !ns.endsWith('-test') ? ns + '-test' : ns;
  const nsPath = await session.nsPath(testNS);
  const testFilePath = nsPath.path;
  if (testFilePath && testFilePath !== '') {
    const filePath = vscode.Uri.parse(testFilePath).path;
    const loadForms = `(load-file "${filePath}")`;
    return session.eval(loadForms, testNS).value;
  }
}

async function runNamespaceTestsImpl(
  controller: vscode.TestController,
  document: vscode.TextDocument,
  nss: string[]
) {
  if (!util.getConnectedState()) {
    void vscode.window.showInformationMessage(
      'You must connect to a REPL server to run this command.'
    );
    return;
  }

  if (nss.length === 0) {
    void vscode.window.showInformationMessage('No namespace selected.');
    return;
  }

  const session = replSession.getSession(document);

  output.appendLineOtherOut(
    `Running tests for the following namespaces:\n${
      nss.map((item) => `  ${item}`).join('\n') + '\n'
    }`
  );

  const resultPromises = nss.map((ns) => session.testNs(ns));
  try {
    await reportTests(controller, session, await Promise.all(resultPromises));
  } catch (e) {
    output.appendLineOtherErr(e);
  }

  outputWindow.setSession(session, nss[0]);
  replSession.updateReplSessionType();
  void output.replWindowAppendPrompt();
}

async function runNamespaceTests(controller: vscode.TestController, document: vscode.TextDocument) {
  const doc = util.tryToGetDocument(document);
  if (outputWindow.isReplWindowDoc(doc)) {
    return;
  }
  const [currentDocNs] = namespace.getNamespace(
    doc,
    vscode.window.activeTextEditor?.selections[0]?.active
  );
  const namespacesToRunTestsFor = [
    currentDocNs,
    currentDocNs.endsWith('-test') ? currentDocNs.slice(0, -5) : currentDocNs + '-test',
  ];
  return runNamespaceTestsImpl(controller, document, namespacesToRunTestsFor);
}

function getTestUnderCursor() {
  const editor = util.tryToGetActiveTextEditor();
  if (editor) {
    return getText.currentTopLevelDefined(editor?.document, editor?.selections[0].active)[1];
  }
}

async function runTestUnderCursor(controller: vscode.TestController) {
  const editor = util.tryToGetActiveTextEditor();
  const doc = editor?.document;
  const session = replSession.getSession(doc);
  const [ns] = namespace.getNamespace(doc, editor?.selections[0]?.active);
  const test = getTestUnderCursor();

  if (test) {
    output.appendLineOtherOut(`Running test: ${test}…`);
    try {
      const testResults = await session.test(ns, test);
      await reportTests(controller, session, [testResults]);
    } catch (e) {
      output.appendLineOtherErr(e);
    }
  } else {
    output.appendLineOtherOut('No test found at cursor');
  }
  void output.replWindowAppendPrompt();
}

function runTestUnderCursorCommand(controller: vscode.TestController) {
  if (!util.getConnectedState()) {
    void vscode.window.showInformationMessage(
      'You must connect to a REPL server to run this command.'
    );
    return;
  }
  runTestUnderCursor(controller).catch((msg) => {
    void vscode.window.showWarningMessage(msg);
  });
}

function runNamespaceTestsCommand(controller: vscode.TestController) {
  if (!util.getConnectedState()) {
    void vscode.window.showInformationMessage(
      'You must connect to a REPL server to run this command.'
    );
    return;
  }
  runNamespaceTests(controller, util.getActiveTextEditor().document).catch((msg) => {
    void vscode.window.showWarningMessage(msg);
  });
}

async function rerunTests(controller: vscode.TestController, document = {}) {
  const session = replSession.getSession(util.tryToGetDocument(document));
  output.appendLineOtherOut('Running previously failed tests…');
  try {
    await reportTests(controller, session, [await session.retest()]);
  } catch (e) {
    output.appendLineOtherErr(e);
  }
  void output.replWindowAppendPrompt();
}

function rerunTestsCommand(controller: vscode.TestController) {
  if (!util.getConnectedState()) {
    void vscode.window.showInformationMessage(
      'You must connect to a REPL server to run this command.'
    );
    return;
  }
  rerunTests(controller).catch((msg) => {
    void vscode.window.showWarningMessage(msg);
  });
}

function applyDefflowsToController(
  controller: vscode.TestController,
  uri: vscode.Uri,
  nsName: string,
  flows: DiscoveredFlow[]
): void {
  if (flows.length === 0) {
    return;
  }
  let nsItem = findNamespaceItem(controller, nsName);
  if (!nsItem) {
    nsItem = createCleanNamespaceItem(controller, uri, nsName, new vscode.Range(0, 0, 0, 1));
  }
  for (const flow of flows) {
    upsertTest(
      controller,
      uri,
      nsName,
      flow.name,
      new vscode.Range(flow.line, 0, flow.line, flow.endCol),
      'defflow',
      flow.metaTags
    );
  }
}

function pruneDeletedUri(controller: vscode.TestController, uri: vscode.Uri): void {
  const key = uri.toString();
  const nsName = nsByUri.get(key);
  if (nsName) {
    removeNamespaceItem(controller, nsName);
    defflowsByNs.delete(nsName);
    nsByUri.delete(key);
  }
  defflowIdsByUri.delete(key);
}

function createDefflowScanner(controller: vscode.TestController) {
  const scanText = (uri: vscode.Uri, text: string) => {
    if (!useTestExplorer()) {
      return;
    }
    const discovered = parseDefflowLocations(text);
    const key = uri.toString();
    const prevIds = defflowIdsByUri.get(key) ?? [];

    if (!discovered || discovered.flows.length === 0) {
      if (prevIds.length > 0) {
        const prevNs = prevIds[0].split('/')[0];
        const existingNs = findNamespaceItem(controller, prevNs);
        if (existingNs) {
          for (const oldId of prevIds) {
            existingNs.children.delete(oldId);
          }
          if (existingNs.children.size === 0) {
            removeNamespaceItem(controller, prevNs);
          }
        }
        defflowIdsByUri.delete(key);
        defflowsByNs.delete(prevNs);
      }
      return;
    }

    const { ns, flows } = discovered;
    const currentIds = new Set(flows.map((f) => `${ns}/${f.name}`));
    const existingNs = findNamespaceItem(controller, ns);
    if (existingNs) {
      for (const oldId of prevIds) {
        if (!currentIds.has(oldId)) {
          existingNs.children.delete(oldId);
        }
      }
    }
    defflowsByNs.set(ns, { uri, flows });
    applyDefflowsToController(controller, uri, ns, flows);
    defflowIdsByUri.set(key, Array.from(currentIds));
  };

  const scanDocument = (doc: vscode.TextDocument) => {
    if (doc && (doc.languageId === 'clojure' || /\.cljc?$/.test(doc.uri.path))) {
      scanText(doc.uri, doc.getText());
    }
  };

  const scanUri = async (uri: vscode.Uri) => {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      scanText(uri, Buffer.from(bytes).toString('utf8'));
    } catch {
      pruneDeletedUri(controller, uri);
    }
  };

  const scanWorkspace = async (token?: vscode.CancellationToken) => {
    if (!useTestExplorer()) {
      return;
    }
    vscode.workspace.textDocuments.forEach(scanDocument);
    try {
      const uris = await vscode.workspace.findFiles(
        '**/test/**/*.{clj,cljc}',
        '**/{.git,repositories,target,node_modules}/**',
        500,
        token
      );
      await Promise.all(uris.map((u) => (token?.isCancellationRequested ? undefined : scanUri(u))));
    } catch {
      // Ignore workspace scan cancellations or fs errors.
    }
  };

  return { scanText, scanDocument, scanUri, scanWorkspace };
}

async function executeTestRunOnce(
  controller: vscode.TestController,
  request: vscode.TestRunRequest,
  token: vscode.CancellationToken
): Promise<void> {
  const run = controller.createTestRun(request);
  let detachOutputTap: (() => void) | undefined;
  let cancelDisp: vscode.Disposable | undefined;
  let activeTestItem: vscode.TestItem | undefined;

  try {
    const doc = util.tryToGetActiveTextEditor()?.document;
    const session = replSession.getSession(doc);
    detachOutputTap = attachOutputTap(session, run, () => activeTestItem);
    cancelDisp = token.onCancellationRequested(() => {
      try {
        session.interruptAll();
      } catch {
        // Ignore interrupt errors if the REPL already finished or disconnected.
      }
    });

    const excludedIds = new Set((request.exclude ?? []).map((it) => it.id));

    const runNamespaceList = async (nsList: string[], header: string) => {
      const totalStart = Date.now();
      const totals: cider.TestSummary = {
        test: 0,
        pass: 0,
        fail: 0,
        error: 0,
        ns: 0,
        var: 0,
      };
      const addSummary = (s?: cider.TestSummary) => {
        if (!s) {
          return;
        }
        totals.test += s.test || 0;
        totals.pass += s.pass || 0;
        totals.fail += s.fail || 0;
        totals.error += s.error || 0;
        totals.ns += s.ns || 0;
        totals.var += s.var || 0;
      };

      for (const ns of nsList) {
        const nsItem = findNamespaceItem(controller, ns);
        if (nsItem) {
          nsItem.children.forEach((child) => {
            if (!excludedIds.has(child.id)) {
              run.enqueued(child);
            }
          });
        }
      }

      appendRunOutput(run, `\x1b[36m▶ ${header}\x1b[0m\n`);
      output.appendLineOtherOut(header);

      for (const ns of nsList) {
        if (token.isCancellationRequested) {
          appendRunOutput(run, '\x1b[33m■ Test run cancelled.\x1b[0m\n');
          break;
        }
        const nsItem = findNamespaceItem(controller, ns);
        const startedChildren: vscode.TestItem[] = [];
        if (nsItem) {
          nsItem.children.forEach((child) => {
            if (!excludedIds.has(child.id)) {
              child.children.replace([]);
              run.started(child);
              startedChildren.push(child);
            }
          });
        }

        activeTestItem = startedChildren.length === 1 ? startedChildren[0] : nsItem;
        const nsStart = Date.now();
        try {
          await ensureNamespaceLoaded(controller, session, ns, run, activeTestItem);
          const res = await session.testNs(ns);
          const nsDur = Date.now() - nsStart;
          if (token.isCancellationRequested) {
            for (const child of startedChildren) {
              run.skipped(child);
            }
            appendRunOutput(run, '\x1b[33m■ Test run cancelled.\x1b[0m\n');
            break;
          }
          addSummary(res?.summary);

          const reportedIds = new Set(
            Object.keys(res?.results?.[ns] ?? {}).map((vr) => `${ns}/${vr}`)
          );
          for (const child of startedChildren) {
            if (!reportedIds.has(child.id)) {
              run.skipped(child);
            }
          }

          if (res?.results && Object.keys(res.results).length > 0) {
            await reportTests(controller, session, [res], run, nsDur, nsList.length > 1);
            if (nsList.length > 1) {
              const s = res.summary;
              const bad = (s?.fail || 0) + (s?.error || 0);
              appendRunOutput(
                run,
                bad > 0
                  ? `\x1b[31m✗ ${ns} (${s?.pass || 0} pass, ${s?.fail || 0} fail, ${
                      s?.error || 0
                    } err, ${nsDur}ms)\x1b[0m\n`
                  : `\x1b[32m✓ ${ns}\x1b[0m \x1b[90m(${s?.var || 0} vars, ${nsDur}ms)\x1b[0m\n`,
                undefined,
                nsItem
              );
            }
          }
        } catch (err) {
          const msg = String(err);
          appendRunOutput(run, `\x1b[31m✗ Error in ${ns}: ${msg}\x1b[0m\n`, undefined, nsItem);
          output.appendLineOtherErr(`Error in ${ns}: ${msg}`);
          const elapsed = Date.now() - nsStart;
          if (startedChildren.length > 0) {
            startedChildren.forEach((child) =>
              run.errored(child, new vscode.TestMessage(msg), elapsed)
            );
          } else if (nsItem) {
            run.errored(nsItem, new vscode.TestMessage(msg), elapsed);
          }
        } finally {
          activeTestItem = undefined;
        }
      }

      if (nsList.length > 1) {
        const totalMs = Date.now() - totalStart;
        const durLabel = totalMs >= 1000 ? `${(totalMs / 1000).toFixed(2)}s` : `${totalMs}ms`;
        const bad = totals.fail + totals.error;
        const line = `${cider.summaryMessage(totals)} (${durLabel})`;
        output.appendLineOtherOut(line);
        appendRunOutput(run, `${bad > 0 ? '\x1b[1;31m' : '\x1b[1;32m'}${line}\x1b[0m\n`);
      }
    };

    if (!request.include) {
      const allNs = collectAllNamespaceItems(controller, excludedIds).map((it) => it.id);
      if (allNs.length > 0) {
        await runNamespaceList(allNs, `Running all ${allNs.length} loaded test namespaces…`);
      } else {
        appendRunOutput(run, '\x1b[36m▶ Loading & running all project tests…\x1b[0m\n');
        const start = Date.now();
        const res = await session.testVarQuery({
          'test?': true,
          'ns-query': {
            'project?': true,
            'load-project-ns?': true,
            'has-tests?': true,
          },
        });
        await reportTests(controller, session, [res], run, Date.now() - start);
      }
      replSession.updateReplSessionType();
      void output.replWindowAppendPrompt();
      return;
    }

    // Expand suite containers (`suite:unit`, `suite:integration`, ...) into their namespaces.
    const expandedNs = new Set<string>();
    const seenVars = new Set<string>();
    const individualVars: [string, string][] = [];

    for (const item of request.include) {
      if (excludedIds.has(item.id)) {
        continue;
      }
      if (item.id.startsWith(SUITE_ID_PREFIX)) {
        item.children.forEach((nsItem) => {
          if (!excludedIds.has(nsItem.id)) {
            expandedNs.add(nsItem.id);
          }
        });
        continue;
      }
      const parts = item.id.split('/');
      if (parts.length === 1) {
        expandedNs.add(parts[0]);
      } else if (parts.length >= 2) {
        const key = `${parts[0]}/${parts[1]}`;
        if (!excludedIds.has(key) && !seenVars.has(key)) {
          seenVars.add(key);
          individualVars.push([parts[0], parts[1]]);
        }
      }
    }

    const wholeNamespaces = Array.from(expandedNs).sort();
    if (wholeNamespaces.length > 0) {
      const suiteLabel =
        request.include.length === 1 && request.include[0].id.startsWith(SUITE_ID_PREFIX)
          ? `Running ${request.include[0].label} tests (${wholeNamespaces.length} namespaces)…`
          : wholeNamespaces.length === 1
          ? `Running namespace: ${wholeNamespaces[0]}`
          : `Running ${wholeNamespaces.length} namespaces…`;
      await runNamespaceList(wholeNamespaces, suiteLabel);
    }

    for (const [ns, varName] of individualVars) {
      if (token.isCancellationRequested) {
        appendRunOutput(run, '\x1b[33m■ Test run cancelled.\x1b[0m\n');
        break;
      }
      const item = findNamespaceItem(controller, ns)?.children.get(`${ns}/${varName}`);
      activeTestItem = item;
      if (item) {
        item.children.replace([]);
        run.started(item);
      }
      appendRunOutput(run, `\x1b[36m▶ Running test: ${ns}/${varName}\x1b[0m\n`, undefined, item);
      output.appendLineOtherOut(`Running test: ${ns}/${varName}…`);
      const start = Date.now();
      try {
        await ensureNamespaceLoaded(controller, session, ns, run, item);
        const res = await session.test(ns, varName);
        const dur = Date.now() - start;
        if (token.isCancellationRequested) {
          if (item) {
            run.skipped(item);
          }
          appendRunOutput(run, '\x1b[33m■ Test run cancelled.\x1b[0m\n', undefined, item);
          break;
        }
        const hasResult = Boolean(res?.results?.[ns]?.[varName]);
        if (!hasResult) {
          const warn = `No test result returned for ${ns}/${varName} (is the var defined?)`;
          appendRunOutput(run, `\x1b[33m⚠ ${warn}\x1b[0m\n`, undefined, item);
          if (item) {
            run.errored(item, new vscode.TestMessage(warn), dur);
          }
        } else {
          await reportTests(controller, session, [res], run, dur);
        }
      } catch (err) {
        const msg = String(err);
        appendRunOutput(
          run,
          `\x1b[31m✗ Error running ${ns}/${varName}: ${msg}\x1b[0m\n`,
          undefined,
          item
        );
        output.appendLineOtherErr(msg);
        if (item) {
          run.errored(item, new vscode.TestMessage(msg), Date.now() - start);
        }
      } finally {
        activeTestItem = undefined;
      }
    }

    if (wholeNamespaces.length > 0 || individualVars.length > 0) {
      replSession.updateReplSessionType();
      void output.replWindowAppendPrompt();
    }
  } catch (err) {
    const msg = String(err);
    appendRunOutput(run, `\x1b[31m✗ ${msg}\x1b[0m\n`);
    void vscode.window.showWarningMessage(msg);
  } finally {
    cancelDisp?.dispose();
    detachOutputTap?.();
    run.end();
  }
}

function initialize(controller: vscode.TestController): void {
  const scanner = createDefflowScanner(controller);

  const profile = controller.createRunProfile(
    'Clojure Run Profile',
    vscode.TestRunProfileKind.Run,
    (request: vscode.TestRunRequest, token: vscode.CancellationToken) => {
      if (!util.getConnectedState()) {
        void vscode.window.showInformationMessage(
          'You must connect to a REPL server to run tests.'
        );
        return;
      }

      const isContinuous = Boolean((request as any).continuous);
      if (!isContinuous) {
        return executeTestRunOnce(controller, request, token);
      }

      // Continuous Run (Watch Mode): run once now, then reload saved Clojure files and re-run.
      return new Promise<void>((resolve) => {
        let running = false;
        let pendingRerun = false;
        let debounceTimer: ReturnType<typeof setTimeout> | undefined;

        const triggerRun = async (savedDoc?: vscode.TextDocument) => {
          if (token.isCancellationRequested || !util.getConnectedState()) {
            return;
          }
          if (running) {
            pendingRerun = true;
            return;
          }
          running = true;
          try {
            if (savedDoc) {
              const session = replSession.getSession(savedDoc);
              const fileName = savedDoc.uri.path.split('/').pop() ?? 'file.clj';
              try {
                await session.loadFile(savedDoc.getText(), {
                  fileName,
                  filePath: savedDoc.uri.fsPath,
                  pprintOptions: { enabled: false },
                }).value;
              } catch (err) {
                output.appendLineOtherErr(`Watch reload failed for ${fileName}: ${err}`);
              }
            }
            await executeTestRunOnce(controller, request, token);
          } finally {
            running = false;
            if (pendingRerun && !token.isCancellationRequested) {
              pendingRerun = false;
              void triggerRun();
            }
          }
        };

        const saveDisp = vscode.workspace.onDidSaveTextDocument((doc) => {
          if (doc.languageId !== 'clojure' && !/\.cljc?$/.test(doc.uri.path)) {
            return;
          }
          if (debounceTimer) {
            clearTimeout(debounceTimer);
          }
          debounceTimer = setTimeout(() => {
            void triggerRun(doc);
          }, 200);
        });

        const cancelDisp = token.onCancellationRequested(() => {
          if (debounceTimer) {
            clearTimeout(debounceTimer);
          }
          saveDisp.dispose();
          cancelDisp.dispose();
          resolve();
        });

        void triggerRun();
      });
    },
    true
  );

  // Enable native VS Code Continuous Run (Eye/Watch icon) on VS Code 1.78+.
  (profile as any).supportsContinuousRun = true;

  controller.resolveHandler = async (item: vscode.TestItem | undefined) => {
    if (!item) {
      await scanner.scanWorkspace();
      return;
    }
    if (item.uri) {
      await scanner.scanUri(item.uri);
    }
  };

  controller.refreshHandler = async (token: vscode.CancellationToken) => {
    const existingUris = Array.from(nsByUri.keys());
    await Promise.all(
      existingUris.map(async (uriStr) => {
        const uri = vscode.Uri.parse(uriStr);
        try {
          await vscode.workspace.fs.stat(uri);
        } catch {
          pruneDeletedUri(controller, uri);
        }
      })
    );
    await scanner.scanWorkspace(token);
  };

  vscode.workspace.onDidOpenTextDocument(scanner.scanDocument);
  vscode.workspace.onDidSaveTextDocument(scanner.scanDocument);
  let changeTimer: ReturnType<typeof setTimeout> | undefined;
  vscode.workspace.onDidChangeTextDocument((ev) => {
    if (changeTimer) {
      clearTimeout(changeTimer);
    }
    changeTimer = setTimeout(() => scanner.scanDocument(ev.document), 250);
  });
  vscode.workspace.onDidDeleteFiles((ev) => {
    ev.files.forEach((uri) => pruneDeletedUri(controller, uri));
  });
  vscode.workspace.onDidRenameFiles((ev) => {
    ev.files.forEach(({ oldUri, newUri }) => {
      pruneDeletedUri(controller, oldUri);
      if (/\.cljc?$/.test(newUri.path)) {
        void scanner.scanUri(newUri);
      }
    });
  });
  vscode.workspace.onDidChangeConfiguration((ev) => {
    if (ev.affectsConfiguration('calva.useTestExplorer')) {
      void scanner.scanWorkspace();
    }
  });

  // Decorate generated properties (`:__generated*` / `"__generated*"`) in theme purple
  // inside Test Explorer diff editors (`vscode-test-data`) and Calva REPL output.
  const isDiffOrReplEditor = (ed: vscode.TextEditor): boolean =>
    ed.document.uri.scheme === 'vscode-test-data' ||
    outputWindow.isReplWindowDoc(ed.document) ||
    ed.document.uri.path.endsWith('.calva-repl');

  const applyGeneratedDecorations = (editor: vscode.TextEditor) => {
    if (!isDiffOrReplEditor(editor)) {
      return;
    }
    const text = editor.document.getText();
    const spans = findGeneratedPropertySpans(text);
    const ranges = spans.map(
      (sp) =>
        new vscode.Range(editor.document.positionAt(sp.start), editor.document.positionAt(sp.end))
    );
    editor.setDecorations(generatedPropertyDecoration, ranges);
  };

  vscode.window.onDidChangeVisibleTextEditors((editors) => {
    editors.forEach(applyGeneratedDecorations);
  });
  let decoTimer: ReturnType<typeof setTimeout> | undefined;
  vscode.workspace.onDidChangeTextDocument((ev) => {
    const matching = vscode.window.visibleTextEditors.filter(
      (ed) => ed.document === ev.document && isDiffOrReplEditor(ed)
    );
    if (matching.length === 0) {
      return;
    }
    if (decoTimer) {
      clearTimeout(decoTimer);
    }
    decoTimer = setTimeout(() => matching.forEach(applyGeneratedDecorations), 120);
  });
  vscode.window.visibleTextEditors.forEach(applyGeneratedDecorations);

  setTimeout(() => void scanner.scanWorkspace(), 500);
}

function createRange(test: lsp.TestTreeNode): vscode.Range {
  return new vscode.Range(
    test.range.start.line,
    test.range.start.character,
    test.range.end.line,
    test.range.end.character
  );
}

function onTestTree(controller: vscode.TestController, testTree: lsp.TestTreeParams) {
  if (!useTestExplorer()) {
    return;
  }
  try {
    const uri = vscode.Uri.parse(testTree.uri);
    const ns = createCleanNamespaceItem(
      controller,
      uri,
      testTree.tree.name,
      createRange(testTree.tree)
    );
    ns.canResolveChildren = false;
    testTree.tree.children.forEach((c) => {
      upsertTest(controller, uri, testTree.tree.name, c.name, createRange(c), 'deftest');
    });
    const savedFlows = defflowsByNs.get(testTree.tree.name);
    if (savedFlows) {
      applyDefflowsToController(controller, savedFlows.uri, testTree.tree.name, savedFlows.flows);
    }
  } catch (e) {
    void vscode.window.showErrorMessage('Error in test tree parsing', e);
  }
}

export {
  initialize,
  runNamespaceTests,
  runNamespaceTestsCommand,
  runAllTestsCommand,
  rerunTestsCommand,
  runTestUnderCursorCommand,
  onTestTree,
  loadTestNS,
};
