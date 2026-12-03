import * as expectLib from 'expect';
import * as fs from 'fs';
import * as path from 'path';
import * as vm from 'vm';
import {
  buildDatomicQueryClj,
  computeInlineDiffSegments,
  DatomRow,
  EntityDiffRow,
  extractDatalogQueryFromText,
  findEnclosingDatalogFormAtCursor,
  parseDatomicSnapshotEvalResult,
  sortDatomRows,
  sortEntityDiffRows,
} from '../../datomic-panel-model';
import { buildStateFlowTree, formatEdnPretty } from '../../state-flow-view-model';

describe('Datomic Datoms Table & Diff model', () => {
  describe('buildDatomicQueryClj & parseDatomicSnapshotEvalResult', () => {
    it('builds escaped Clojure query expressions with optional *1 capture', () => {
      const clj = buildDatomicQueryClj(
        {
          dbId: 'sf:orders',
          tBefore: 1002,
          tAfter: 1015,
          tableTarget: 'before',
          filter: ':account/id "abc"',
          includeSchema: true,
          includeTxMeta: true,
          datalogQuery: '[:find ?e ?v :where [?e :acct/status ?v]]',
          queryArgs: ':active',
        },
        true
      );
      expectLib.expect(clj).toContain('maybe-capture-star1!');
      expectLib.expect(clj).toContain(':dbId "sf:orders"');
      expectLib.expect(clj).toContain(':tBefore 1002');
      expectLib.expect(clj).toContain(':tAfter 1015');
      expectLib.expect(clj).toContain(':tableTarget "before"');
      expectLib.expect(clj).toContain(':filter ":account/id \\"abc\\""');
      expectLib.expect(clj).toContain(':includeSchema true');
      expectLib.expect(clj).toContain(':includeTxMeta true');
      expectLib.expect(clj).toContain(':datalogQuery "[:find ?e ?v :where [?e :acct/status ?v]]"');
      expectLib.expect(clj).toContain(':queryArgs ":active"');
    });

    it('extracts enclosing Datalog query or (d/q ...) call at cursor offset', () => {
      const doc = `(ns my.test
  (:require [datomic.api :as d]))

(defn active-accounts [db]
  (d/q '[:find ?e ?limit
         :in $ ?status
         :where [?e :acct/status ?status]
                [?e :acct/limit ?limit]]
       db :active))`;
      const idxInsideWhere = doc.indexOf(':acct/limit');
      const extracted = findEnclosingDatalogFormAtCursor(doc, idxInsideWhere);
      expectLib.expect(extracted).toContain('(d/q ');
      expectLib.expect(extracted).toContain(':find ?e ?limit');
      expectLib.expect(extracted).toContain('db :active)');

      expectLib
        .expect(extractDatalogQueryFromText('[:find ?e :where [?e :a ?v]]'))
        .toEqual({ query: '[:find ?e :where [?e :a ?v]]' });
      expectLib
        .expect(extractDatalogQueryFromText('(d/q credits-q (db) customer-id)'))
        .toEqual({ query: '(d/q credits-q (db) customer-id)' });
      expectLib.expect(extractDatalogQueryFromText('(println "hello")')).toBeNull();
    });

    it('validates that the embedded Datomic Webview <script> has valid JavaScript syntax', () => {
      const panelSrcPath = path.resolve(__dirname, '../../../src/datomic-panel.ts');
      const panelSrc = fs.readFileSync(panelSrcPath, 'utf8');
      const htmlMatch = panelSrc.match(/return `(<!DOCTYPE html>[\s\S]*?)`;/);
      expectLib.expect(htmlMatch).not.toBeNull();
      // Evaluate the template literal with dummy `webview.cspSource` and `nonce`
      const renderedHtml = new Function(
        'webview',
        'nonce',
        'return `' + htmlMatch![1] + '`;'
      )({ cspSource: 'vscode-webview:' }, 'test-nonce');
      const scriptMatch = renderedHtml.match(/<script[^>]*>([\s\S]*?)<\/script>/);
      expectLib.expect(scriptMatch).not.toBeNull();
      expectLib.expect(() => new vm.Script(scriptMatch![1])).not.toThrow();
    });

    it('parses EDN-quoted JSON strings returned by nREPL', () => {
      const payload = {
        available: true,
        selectedDb: 'df:system',
        tBefore: 1012,
        tAfter: 1021,
        diffCounts: { added: 4, modified: 1, retracted: 0 },
      };
      const ednWrapped = JSON.stringify(JSON.stringify(payload));
      expectLib.expect(parseDatomicSnapshotEvalResult(ednWrapped)).toEqual(payload);
      expectLib.expect(parseDatomicSnapshotEvalResult('nil')).toBeNull();
    });
  });

  describe('computeInlineDiffSegments', () => {
    it('isolates exact changed middle spans for modified Datomic values', () => {
      const numDiff = computeInlineDiffSegments('1000M', '600M');
      expectLib.expect(numDiff).toEqual({
        prefix: '',
        beforeChanged: '10',
        afterChanged: '6',
        suffix: '00M',
      });

      const refDiff = computeInlineDiffSegments(
        '4101965621929968632 [:account-event/id 6b0dd1fc…]',
        '4101965621929968638 [:account-event/id 6b0dd1fc…]'
      );
      expectLib.expect(refDiff).toEqual({
        prefix: '410196562192996863',
        beforeChanged: '2',
        afterChanged: '8',
        suffix: ' [:account-event/id 6b0dd1fc…]',
      });
    });
  });

  describe('sorting & State-Flow deep-link nodes', () => {
    it('sorts numeric entity IDs numerically and groups modified -> added -> retracted', () => {
      const diffs: EntityDiffRow[] = [
        { e: '17592186045499', a: ':a/z', change: 'retracted', before: '1', tx: 1005 },
        { e: '17592186045402', a: ':a/b', change: 'added', after: '2', tx: 1003 },
        { e: '999', a: ':a/a', change: 'modified', before: '10', after: '20', tx: 1004 },
      ];
      expectLib
        .expect(sortEntityDiffRows(diffs, 'change', true).map((r) => r.change))
        .toEqual(['modified', 'added', 'retracted']);
      expectLib
        .expect(sortEntityDiffRows(diffs, 'e', true).map((r) => r.e))
        .toEqual(['999', '17592186045402', '17592186045499']);

      const datoms: DatomRow[] = [
        { e: '100', a: ':x/b', v: '2', tx: 1009, added: true },
        { e: '20', a: ':x/a', v: '1', tx: 1002, added: true },
      ];
      expectLib.expect(sortDatomRows(datoms, 'e', true).map((r) => r.e)).toEqual(['20', '100']);
      expectLib.expect(sortDatomRows(datoms, 'tx', false).map((r) => r.tx)).toEqual([1009, 1002]);
    });

    it('attaches datomicStepRange metadata to State-Flow Datomic step nodes', () => {
      const tree = buildStateFlowTree({
        timeline: {
          flow: 'decrease-line-test',
          status: 'pass',
          steps: [
            {
              idx: 0,
              flow: 'Decrease the line',
              depth: 2,
              changes: {
                datomic: {
                  system: { delta: 3, from: 1018, to: 1021 },
                },
              },
            },
          ],
        },
      });
      const stepsSection = tree[0]?.children?.find((c) => c.icon === 'section-steps');
      const stepNode = stepsSection?.children?.[0];
      const datomicChild = stepNode?.children?.find((c) => c.icon === 'datomic');
      expectLib.expect(datomicChild?.contextValue).toBe('stateFlow.datomicStep');
      expectLib.expect(datomicChild?.datomicStepRange).toEqual({
        svc: 'system',
        from: 1018,
        to: 1021,
      });
    });

    it('pretty-prints nested Clojure EDN maps, vectors, sets, and reader tags across multiple lines', () => {
      const dense =
        '{delta {:consumed-messages {:experiment-updated ({:topic :experiment-updated, :message {:experiments #{:cc-accounts-feature-check}, :reason :experiment-update}, :produced-at #nu/time "2026-12-03T14:50:14.386Z"})}, :logs {:info [{:line 35, :cid "CID", :settings {:backoff true, :retries 0}}]}}}';
      const pretty = formatEdnPretty(dense, 60);
      expectLib.expect(pretty.split('\n').length).toBeGreaterThan(5);
      expectLib.expect(pretty).toContain(':consumed-messages');
      expectLib.expect(pretty).toContain('#{:cc-accounts-feature-check}');
      expectLib.expect(pretty).toContain('#nu/time "2026-12-03T14:50:14.386Z"');

      // Also validate the embedded Webview <script> in state-flow-view.ts
      const sfSrcPath = path.resolve(__dirname, '../../../src/state-flow-view.ts');
      const sfSrc = fs.readFileSync(sfSrcPath, 'utf8');
      const htmlMatch = sfSrc.match(/return `(<!DOCTYPE html>[\s\S]*?)`;/);
      expectLib.expect(htmlMatch).not.toBeNull();
      const renderedHtml = new Function(
        'webview',
        'nonce',
        'return `' + htmlMatch![1] + '`;'
      )({ cspSource: 'vscode-webview:' }, 'test-nonce');
      const scriptMatch = renderedHtml.match(/<script[^>]*>([\s\S]*?)<\/script>/);
      expectLib.expect(scriptMatch).not.toBeNull();
      expectLib.expect(() => new vm.Script(scriptMatch![1])).not.toThrow();
    });
  });
});
