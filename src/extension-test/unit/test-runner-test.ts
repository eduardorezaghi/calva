import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as expectLib from 'expect';
import * as cider from '../../nrepl/cider';
import {
  cleanDiff,
  cleanStepLabel,
  colorizeTimelineLine,
  compactFailureOutput,
  inferSuiteGroup,
  inferTestTags,
  parseDefflowLocations,
} from '../../test-runner-formatting';
import { saveProjectJackInProfile } from '../../nrepl/jack-in-profile-store';

describe('test result processing', () => {
  it('handles absent line data nicely', () => {
    const result: cider.TestResult = {
      type: 'pass',
      ns: 'core',
      context: 'ctx',
      index: 0,
      var: 'test',
      message: '',
    };

    expectLib.expect(cider.lineInformation(result)).toBe('');

    expectLib
      .expect(
        cider.lineInformation({
          ...result,
          file: 'socks.clj',
        })
      )
      .toBe(' (socks.clj)');

    expectLib
      .expect(
        cider.lineInformation({
          ...result,
          line: 19,
        })
      )
      .toBe(' (line 19)');

    expectLib
      .expect(
        cider.lineInformation({
          ...result,
          line: 17,
          file: 'tree.clj',
        })
      )
      .toBe(' (tree.clj:17)');
  });

  it('shows a summary', () => {
    expectLib
      .expect(
        cider.summaryMessage({
          ns: 0,
          var: 0,
          test: 0,
          pass: 0,
          fail: 0,
          error: 0,
        })
      )
      .toBe('No tests found. 😱, ns: 0, vars: 0');

    expectLib
      .expect(
        cider.summaryMessage({
          ns: 1,
          var: 1,
          test: 1,
          pass: 1,
          fail: 0,
          error: 0,
        })
      )
      .toBe('1 tests finished, all passing 👍, ns: 1, vars: 1');

    expectLib
      .expect(
        cider.summaryMessage({
          ns: 1,
          var: 2,
          test: 3,
          pass: 4,
          fail: 5,
          error: 6,
        })
      )
      .toBe('3 tests finished, problems found. 😭 errors: 6, failures: 5, ns: 1, vars: 2');
  });

  it('can merge results', () => {
    expectLib.expect(cider.totalSummary([])).toMatchObject({
      test: 0,
      error: 0,
      ns: 0,
      var: 0,
      fail: 0,
      pass: 0,
    });

    expectLib
      .expect(
        cider.totalSummary([
          { test: 0, error: 0, ns: 0, var: 0, fail: 0, pass: 0 },
          { test: 0, error: 0, ns: 0, var: 0, fail: 0, pass: 0 },
        ])
      )
      .toMatchObject({
        test: 0,
        error: 0,
        ns: 0,
        var: 0,
        fail: 0,
        pass: 0,
      });

    expectLib
      .expect(
        cider.totalSummary([
          { test: 1, error: 2, ns: 3, var: 5, fail: 7, pass: 11 },
          { test: 13, error: 17, ns: 19, var: 23, fail: 29, pass: 31 },
        ])
      )
      .toMatchObject({
        test: 14,
        error: 19,
        ns: 22,
        var: 28,
        fail: 36,
        pass: 42,
      });
  });

  it('can produce detailed messages', () => {
    expectLib
      .expect(
        cider.detailedMessage({
          type: 'pass',
          ns: 'core',
          context: 'ctx',
          index: 0,
          var: 'test',
          message: '',
        })
      )
      .toBeUndefined();

    expectLib
      .expect(
        cider.detailedMessage({
          type: 'fail',
          ns: 'core',
          context: 'ctx',
          index: 1,
          expected: 'apple',
          actual: 'orange',
          var: 'test',
          file: 'core.clj',
          line: 7,
          message: 'an extra message',
        })
      )
      .toBe(
        `; FAIL in core/test (core.clj:7):
; ctx: an extra message
; expected:
apple
; actual:
orange`
      );

    expectLib
      .expect(
        cider.detailedMessage({
          type: 'error',
          ns: 'core',
          context: 'ctx',
          index: 1,
          expected: 'apple',
          actual: 'orange',
          var: 'test',
          error: 'shoes fell off',
          file: 'impl.clj',
          line: 9,
          message: 'an extra message',
        })
      )
      .toBe(
        `; ERROR in core/test (impl.clj:9):
; ctx: an extra message
; error: shoes fell off (impl.clj:9)
; expected:
apple`
      );
  });

  it('can produce detailed messages with diffs', () => {
    expectLib.expect(
      cider.detailedMessage({
        type: 'fail',
        ns: 'core',
        context: 'ctx',
        index: 2,
        expected: '{:key1 "value1", :key2 "value2"}',
        actual: '{:key1 "wrongValue", :key2 "value2"}',
        var: 'test',
        file: 'core.clj',
        line: 10,
        message: 'Values do not match',
        diffs: [
          [
            '{:key1 "wrongValue", :key2 "value2"}',
            ['{:key1 "value1", :key2 "value2"}', '{:key1 "wrongValue"}'],
          ],
        ],
      })
    ).toBe(`; FAIL in core/test (core.clj:10):
; ctx: Values do not match
; expected:
{:key1 "value1", :key2 "value2"}
; actual:
{:key1 "wrongValue", :key2 "value2"}
; diff:
- {:key1 "value1", :key2 "value2"}
+ {:key1 "wrongValue"}`);
  });
});

describe('test runner formatting and discovery', () => {
  it('splits top-level matcher-combinators mismatch and strips ANSI codes', () => {
    const res = cleanDiff(
      '[{:account-id #uuid "55137b68-9eeb-4d12-abd2-ec0a6a7f751e"}]\n',
      '(mismatch\n (expected\n  \x1b[33m[{:account-id\n    #uuid "55137b68-9eeb-4d12-abd2-ec0a6a7f751e"}]\x1b[0m)\n (actual \x1b[31mnil\x1b[0m))\n'
    );
    expectLib
      .expect(res.expected)
      .toBe('[{:account-id\n  #uuid "55137b68-9eeb-4d12-abd2-ec0a6a7f751e"}]');
    expectLib.expect(res.actual).toBe('nil');
  });

  it('splits nested matcher-combinators maps with mismatch, missing, and unexpected', () => {
    const res = cleanDiff(
      '{:body {:a 1, :b 2, :c 3}, :status 200}\n',
      '{:body\n {:a 1,\n  :b (mismatch (expected \x1b[33m2\x1b[0m) (actual \x1b[31m999\x1b[0m)),\n  :c (missing \x1b[31m3\x1b[0m),\n  :d (unexpected \x1b[31m4\x1b[0m),\n  :extra x},\n :status 200}\n'
    );
    expectLib
      .expect(res.expected)
      .toBe('{:body\n {:a 1,\n  :b 2,\n  :c 3,\n  :d <unexpected>,\n  :extra x},\n :status 200}');
    expectLib
      .expect(res.actual)
      .toBe('{:body\n {:a 1,\n  :b 999,\n  :c <missing>,\n  :d 4,\n  :extra x},\n :status 200}');
  });

  it('extracts expected/actual from plain clojure.test equality failures', () => {
    const res = cleanDiff('(= 42 43)\n', '(not (= 42 43))\n');
    expectLib.expect(res).toEqual({ expected: '42', actual: '43' });
  });

  it('derives clean step labels from context or state-flow message stacks', () => {
    expectLib
      .expect(
        cleanStepLabel({
          type: 'fail',
          ns: 'integration.account',
          var: 'my-flow-test',
          context: 'Creates usage correctly.',
          message: 'ignored',
          index: 0,
        })
      )
      .toBe('Creates usage correctly.');

    expectLib
      .expect(
        cleanStepLabel({
          type: 'fail',
          ns: 'integration.account',
          var: 'set-custom-available-threshold-happy-path-test',
          context: '',
          message:
            'set-custom-available-threshold-happy-path-test -> Set available threshold -> match? (foo_test.clj:44) -> (cats.core/do-let ...)',
          index: 0,
        })
      )
      .toBe('Set available threshold — match? (foo_test.clj:44)');
  });

  it('compacts verbose failure output around the first mismatch line', () => {
    const out = compactFailureOutput({
      type: 'fail',
      ns: 'ns',
      var: 't',
      context: 'checks status',
      message: '',
      file: 'foo.clj',
      line: 41,
      index: 0,
      actual:
        '{:headers\n' +
        '  {"H" "v"\n'.repeat(20) +
        ' :status (mismatch (expected 200) (actual 404))}',
    });
    expectLib.expect(out).toContain('unchanged lines omitted');
    expectLib.expect(out).toContain('(mismatch (expected 200) (actual 404))');
  });

  it('colorizes state-timeline output markers', () => {
    expectLib.expect(colorizeTimelineLine('═══ FAIL (1 pass, 2 fail) ═══')).toContain('\x1b[1;31m');
    expectLib.expect(colorizeTimelineLine('  ✓ match? (a.clj:10)')).toContain('\x1b[32m');
    expectLib
      .expect(colorizeTimelineLine('  │ events: HTTP -> 404'))
      .toContain('\x1b[33mHTTP -> 404');
  });

  it('discovers top-level defflow and defflow-* forms while ignoring indented comment examples', () => {
    const src = [
      '(ns ^{:product-narratives true} my.integration.sample-test',
      '  (:require [state-flow.api :refer [defflow]]))',
      '',
      '(defflow happy-path-test',
      '  (flow "step"))',
      '',
      '(sf/defflow-us ^:slow us-loan-test',
      '  (flow "step"))',
      '',
      '(comment',
      '  (defflow not-a-real-test',
      '    (flow "example")))',
    ].join('\n');

    const parsed = parseDefflowLocations(src);
    expectLib.expect(parsed?.ns).toBe('my.integration.sample-test');
    expectLib.expect(parsed?.flows.map((f) => [f.name, f.line, f.metaTags])).toEqual([
      ['happy-path-test', 3, []],
      ['us-loan-test', 6, ['slow']],
    ]);
  });

  it('infers suite groups and test tags from paths, namespaces, and metadata', () => {
    expectLib
      .expect(inferSuiteGroup('/repo/test/unit/foo/bar_test.clj', 'foo.bar-test'))
      .toBe('unit');
    expectLib
      .expect(
        inferSuiteGroup('/repo/test/integration/integration/hold_test.clj', 'integration.hold-test')
      )
      .toBe('integration');
    expectLib
      .expect(
        inferSuiteGroup(
          '/repo/test/mst/us/product_acceptance_tests/loan.clj',
          'mst.us.product-acceptance-tests.loan'
        )
      )
      .toBe('acceptance');
    expectLib
      .expect(inferSuiteGroup('/repo/test/state_flow/core_test.clj', 'state-flow.core-test'))
      .toBeNull();

    expectLib
      .expect(
        inferTestTags(
          '/repo/test/integration/integration/hold_test.clj',
          'integration.hold-test',
          'defflow',
          ['slow', 'us']
        )
      )
      .toEqual(['defflow', 'integration', 'slow', 'us']);
    expectLib
      .expect(inferTestTags('/repo/test/unit/foo_test.clj', 'foo-test', 'deftest'))
      .toEqual(['deftest', 'unit']);
  });

  it('persists manual Jack-in profiles per project and skips Auto REPL / flowstorm', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'calva-profile-test-'));
    const storeFile = path.join(tmpDir, 'projects.json');
    try {
      const proj = path.join(tmpDir, 'ghorman');
      saveProjectJackInProfile(
        proj,
        { name: 'Fast REPL (Leiningen, JDK 27)', projectType: 'Leiningen' },
        { 'LEIN-PROFILES': ':dev,integration' },
        storeFile
      );
      let db = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      expectLib.expect(db[path.resolve(proj)].leinProfiles).toEqual(['dev', 'integration']);
      expectLib.expect(db[path.resolve(proj)].leinAlias).toBeNull();

      // Auto REPL should never overwrite the stored manual choice
      saveProjectJackInProfile(
        proj,
        { name: 'Auto REPL', projectType: 'Leiningen' },
        { 'LEIN-PROFILES': '' },
        storeFile
      );
      db = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      expectLib.expect(db[path.resolve(proj)].leinProfiles).toEqual(['dev', 'integration']);

      // Explicit empty manual choice clears saved profiles
      saveProjectJackInProfile(
        proj,
        { name: 'Leiningen', projectType: 'Leiningen' },
        { 'LEIN-PROFILES': '' },
        storeFile
      );
      db = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      expectLib.expect(db[path.resolve(proj)].leinProfiles).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
