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
import {
  cleanDiff,
  cleanStepLabel,
  colorizeTimelineLine,
  compactFailureOutput,
  DiscoveredFlow,
  parseDefflowLocations,
  stripAnsi,
} from './test-runner-formatting';

const diagnosticCollection = vscode.languages.createDiagnosticCollection('calva');

// Tracks discovered state-flow defflow tests so clojure-lsp onTestTree refreshes preserve them.
const defflowIdsByUri = new Map<string, string[]>();
const defflowsByNs = new Map<string, { uri: vscode.Uri; flows: DiscoveredFlow[] }>();
// Tracks the last document version loaded per REPL session + namespace for automatic reload.
const loadedDocVersionBySessionNs = new Map<string, number>();

async function uriForFile(fileName: string): Promise<vscode.Uri> {
  if (fileName.startsWith('/')) {
    return vscode.Uri.file(fileName);
  }
  const uris = await vscode.workspace.findFiles('**/' + fileName, null, 1);
  return uris[0];
}

function appendRunOutput(run: vscode.TestRun | null | undefined, text: string | undefined): void {
  if (run && text) {
    run.appendOutput(String(text).replace(/\r?\n/g, '\r\n'));
  }
}

function createCleanNamespaceItem(
  controller: vscode.TestController,
  uri: vscode.Uri,
  nsName: string,
  range?: vscode.Range
): vscode.TestItem {
  const ns = controller.createTestItem(nsName, nsName, uri);
  if (range) {
    ns.range = range;
  }
  controller.items.add(ns);
  return ns;
}

function upsertTest(
  controller: vscode.TestController,
  uri: vscode.Uri | undefined,
  nsName: string,
  varName: string,
  range?: vscode.Range
): vscode.TestItem {
  let ns = controller.items.get(nsName);
  if (!ns) {
    ns = controller.createTestItem(nsName, nsName, uri);
    ns.canResolveChildren = true;
    controller.items.add(ns);
  }
  const testId = nsName + '/' + varName;
  let test = ns.children.get(testId);
  if (!test) {
    test = controller.createTestItem(testId, varName, uri);
  }
  if (range) {
    test.range = range;
  }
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
  return controller.items.get(nsName)?.uri;
}

function formatTestMessage(
  result: cider.TestResult,
  uri: vscode.Uri | undefined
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
  durationMs?: number
) {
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

  // Clear any stale children from previous runs; report all assertion failures directly
  // on the test item via TestMessage[] so VS Code counts 1 test per var (no duplicate rows)
  // while still rendering inline diffs at each failure's exact source line via msg.location.
  test.children.replace([]);

  const failures = assertions.filter((result) => result.type !== 'pass');
  if (failures.length === 0) {
    run.passed(test, durationMs);
    return;
  }

  const messages = failures.map((result) => formatTestMessage(result, uri));
  const hasError = failures.some((result) => result.type === 'error');
  if (hasError) {
    run.errored(test, messages, durationMs);
  } else {
    run.failed(test, messages, durationMs);
  }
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
    if (run) {
      for (const result of results) {
        for (const ns in result.results) {
          const tests = result.results[ns];
          for (const test in tests) {
            await onTestResult(controller, session, run, ns, test, tests[test], durationMs);
          }
        }
      }
    }

    for (const result of results) {
      for (const ns in result.results) {
        const resultSet = result.results[ns];
        for (const test in resultSet) {
          for (const resultsForTest of resultSet[test]) {
            const message = cider.detailedMessage(resultsForTest);
            if (resultsForTest.type === 'error') {
              const causes = await session.testStacktrace(ns, test, resultsForTest.index);
              output.appendLineOtherOut(message.replace(/^; /gm, ''), {}, undefined, causes ?? []);
              appendRunOutput(run, `\x1b[31m${message.replace(/^; /gm, '')}\x1b[0m\n`);
              if (causes && causes.length > 0) {
                appendRunOutput(run, cider.stacktraceText(causes) + '\n');
              }
            } else if (resultsForTest.type === 'fail') {
              if (message) {
                output.appendClojureOther(message);
              }
              appendRunOutput(run, compactFailureOutput(resultsForTest));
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
          diagnosticCollection.set(uri, diagnostics[fileName]);
        });
      }
    }
  } finally {
    if (ownsRun && run) {
      run.end();
    }
  }
}

function attachOutputTap(session: nrepl.NReplSession, run: vscode.TestRun): () => void {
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
    for (const ln of lines) {
      appendRunOutput(run, colorizeTimelineLine(ln) + '\n');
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
          appendRunOutput(run, `\x1b[31m${msg.err}\x1b[0m`);
        }
      }
      return prev.call(this, msg);
    };
  }

  return () => {
    if (lineBuffer.length > 0) {
      appendRunOutput(run, colorizeTimelineLine(lineBuffer) + '\n');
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
  run?: vscode.TestRun
): Promise<void> {
  const nsItem = controller.items.get(nsName);
  const openDoc = vscode.workspace.textDocuments.find(
    (d) => nsItem?.uri && d.uri.toString() === nsItem.uri.toString()
  );
  if (openDoc) {
    const versionKey = `${session.sessionId}:${nsName}`;
    if (loadedDocVersionBySessionNs.get(versionKey) !== openDoc.version || openDoc.isDirty) {
      const fileName = openDoc.uri.path.split('/').pop() ?? `${nsName}.clj`;
      appendRunOutput(run, `\x1b[90mLoading ${nsName} (${fileName})…\x1b[0m\n`);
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
  let nsItem = controller.items.get(nsName);
  if (!nsItem) {
    nsItem = controller.createTestItem(nsName, nsName, uri);
    nsItem.range = new vscode.Range(0, 0, 0, 1);
    nsItem.canResolveChildren = true;
    controller.items.add(nsItem);
  }
  for (const flow of flows) {
    upsertTest(
      controller,
      uri,
      nsName,
      flow.name,
      new vscode.Range(flow.line, 0, flow.line, flow.endCol)
    );
  }
}

function registerDefflowDiscovery(controller: vscode.TestController): void {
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
        const existingNs = controller.items.get(prevNs);
        if (existingNs) {
          for (const oldId of prevIds) {
            existingNs.children.delete(oldId);
          }
        }
        defflowIdsByUri.delete(key);
        defflowsByNs.delete(prevNs);
      }
      return;
    }

    const { ns, flows } = discovered;
    const currentIds = new Set(flows.map((f) => `${ns}/${f.name}`));
    const existingNs = controller.items.get(ns);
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

  const scanWorkspace = () => {
    if (!useTestExplorer()) {
      return;
    }
    vscode.workspace.textDocuments.forEach(scanDocument);
    void vscode.workspace
      .findFiles('**/test/**/*.{clj,cljc}', '**/{.git,repositories,target,node_modules}/**', 500)
      .then(
        (uris) => {
          uris.forEach((uri) => {
            void vscode.workspace.fs.readFile(uri).then(
              (bytes) => scanText(uri, Buffer.from(bytes).toString('utf8')),
              () => undefined
            );
          });
        },
        () => undefined
      );
  };

  vscode.workspace.onDidOpenTextDocument(scanDocument);
  vscode.workspace.onDidSaveTextDocument(scanDocument);
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  vscode.workspace.onDidChangeTextDocument((ev) => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => scanDocument(ev.document), 250);
  });
  vscode.workspace.onDidChangeConfiguration((ev) => {
    if (ev.affectsConfiguration('calva.useTestExplorer')) {
      scanWorkspace();
    }
  });
  setTimeout(scanWorkspace, 500);
}

function initialize(controller: vscode.TestController): void {
  controller.createRunProfile(
    'Clojure Run Profile',
    vscode.TestRunProfileKind.Run,
    (request: vscode.TestRunRequest, token: vscode.CancellationToken) => {
      if (!util.getConnectedState()) {
        void vscode.window.showInformationMessage(
          'You must connect to a REPL server to run tests.'
        );
        return;
      }

      return (async () => {
        const run = controller.createTestRun(request);
        let detachOutputTap: (() => void) | undefined;
        try {
          const doc = util.tryToGetActiveTextEditor()?.document;
          const session = replSession.getSession(doc);
          detachOutputTap = attachOutputTap(session, run);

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
              const nsItem = controller.items.get(ns);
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
              const nsItem = controller.items.get(ns);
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

              const nsStart = Date.now();
              try {
                await ensureNamespaceLoaded(controller, session, ns, run);
                const res = await session.testNs(ns);
                const nsDur = Date.now() - nsStart;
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
                        : `\x1b[32m✓ ${ns}\x1b[0m \x1b[90m(${
                            s?.var || 0
                          } vars, ${nsDur}ms)\x1b[0m\n`
                    );
                  }
                }
              } catch (err) {
                const msg = String(err);
                appendRunOutput(run, `\x1b[31m✗ Error in ${ns}: ${msg}\x1b[0m\n`);
                output.appendLineOtherErr(`Error in ${ns}: ${msg}`);
                const elapsed = Date.now() - nsStart;
                if (startedChildren.length > 0) {
                  startedChildren.forEach((child) =>
                    run.errored(child, new vscode.TestMessage(msg), elapsed)
                  );
                } else if (nsItem) {
                  run.errored(nsItem, new vscode.TestMessage(msg), elapsed);
                }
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
            const allNs: string[] = [];
            controller.items.forEach((item) => {
              if (!excludedIds.has(item.id)) {
                allNs.push(item.id);
              }
            });
            allNs.sort();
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

          const parts = request.include
            .filter((item) => !excludedIds.has(item.id))
            .map((item) => item.id.split('/'));
          const wholeNamespaces = util.distinct(
            parts.filter((p) => p.length === 1).map((p) => p[0])
          );
          const seenVars = new Set<string>();
          const individualVars: [string, string][] = [];
          for (const p of parts) {
            if (p.length >= 2) {
              const key = `${p[0]}/${p[1]}`;
              if (!excludedIds.has(key) && !seenVars.has(key)) {
                seenVars.add(key);
                individualVars.push([p[0], p[1]]);
              }
            }
          }

          if (wholeNamespaces.length > 0) {
            await runNamespaceList(
              wholeNamespaces,
              wholeNamespaces.length === 1
                ? `Running namespace: ${wholeNamespaces[0]}`
                : `Running ${wholeNamespaces.length} namespaces…`
            );
          }

          for (const [ns, varName] of individualVars) {
            if (token.isCancellationRequested) {
              break;
            }
            const item = controller.items.get(ns)?.children.get(`${ns}/${varName}`);
            if (item) {
              item.children.replace([]);
              run.started(item);
            }
            appendRunOutput(run, `\x1b[36m▶ Running test: ${ns}/${varName}\x1b[0m\n`);
            output.appendLineOtherOut(`Running test: ${ns}/${varName}…`);
            const start = Date.now();
            try {
              await ensureNamespaceLoaded(controller, session, ns, run);
              const res = await session.test(ns, varName);
              const dur = Date.now() - start;
              const hasResult = Boolean(res?.results?.[ns]?.[varName]);
              if (!hasResult) {
                const warn = `No test result returned for ${ns}/${varName} (is the var defined?)`;
                appendRunOutput(run, `\x1b[33m⚠ ${warn}\x1b[0m\n`);
                if (item) {
                  run.errored(item, new vscode.TestMessage(warn), dur);
                }
              } else {
                await reportTests(controller, session, [res], run, dur);
              }
            } catch (err) {
              const msg = String(err);
              appendRunOutput(run, `\x1b[31m✗ Error running ${ns}/${varName}: ${msg}\x1b[0m\n`);
              output.appendLineOtherErr(msg);
              if (item) {
                run.errored(item, new vscode.TestMessage(msg), Date.now() - start);
              }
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
          if (detachOutputTap) {
            detachOutputTap();
          }
          run.end();
        }
      })();
    },
    true
  );

  controller.resolveHandler = (_item: vscode.TestItem | undefined) => {
    // currently unused
  };

  registerDefflowDiscovery(controller);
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
    ns.canResolveChildren = true;
    testTree.tree.children.forEach((c) => {
      upsertTest(controller, uri, testTree.tree.name, c.name, createRange(c));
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
