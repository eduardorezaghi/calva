import * as expectLib from 'expect';
import {
  extractNamespaceFromSource,
  findTopLevelDefLocations,
  inferNamespaceFromRelativePath,
  parseNamespaceQuery,
  rankNamespaceEntries,
} from '../../providers/namespace-quick-open-core';

describe('Clojure namespace Quick Open (`Cmd+P`) core', () => {
  describe('extractNamespaceFromSource', () => {
    it('extracts standard (ns ...) declarations and exact position', () => {
      const src = [
        ';; Copyright header',
        '(ns integration.account-event.successful-account-event-test',
        '  (:require [clojure.test :refer :all]))',
      ].join('\n');
      expectLib.expect(extractNamespaceFromSource(src)).toEqual({
        ns: 'integration.account-event.successful-account-event-test',
        line: 1,
        character: 4,
      });
    });

    it('skips reader metadata and discard forms before the namespace symbol', () => {
      const src =
        '#_(comment ignored)\n(ns ^:no-doc ^{:author "team"} my-service.logic.billing\n  "Docstring")';
      expectLib.expect(extractNamespaceFromSource(src)).toEqual({
        ns: 'my-service.logic.billing',
        line: 1,
        character: 31,
      });
    });
  });

  describe('inferNamespaceFromRelativePath', () => {
    it('converts source/test roots and underscores to Clojure namespaces', () => {
      expectLib
        .expect(
          inferNamespaceFromRelativePath(
            'test/integration/integration/account_event/successful_account_event_test.clj'
          )
        )
        .toBe('integration.account-event.successful-account-event-test');

      expectLib
        .expect(
          inferNamespaceFromRelativePath(
            'repositories/orders/src/orders/controllers/account_event.clj'
          )
        )
        .toBe('orders.controllers.account-event');
    });
  });

  describe('parseNamespaceQuery', () => {
    it('recognizes dotted, hyphenated, quoted, and var-qualified Clojure namespace queries', () => {
      expectLib
        .expect(parseNamespaceQuery('integration.account-event.successful-account-event-test'))
        .toEqual({
          nsQuery: 'integration.account-event.successful-account-event-test',
          varQuery: undefined,
          leadingQuote: '',
          trailingExt: '',
        });

      expectLib
        .expect(
          parseNamespaceQuery(
            "#'integration.account-event.successful-account-event-test/happy-path-flow"
          )
        )
        .toEqual({
          nsQuery: 'integration.account-event.successful-account-event-test',
          varQuery: 'happy-path-flow',
          leadingQuote: "#'",
          trailingExt: '',
        });

      expectLib.expect(parseNamespaceQuery('successful-account-event-test')).toEqual({
        nsQuery: 'successful-account-event-test',
        varQuery: undefined,
        leadingQuote: '',
        trailingExt: '',
      });
    });

    it('ignores ordinary underscored filenames, directory paths, and non-Clojure files', () => {
      expectLib.expect(parseNamespaceQuery('')).toBeUndefined();
      expectLib.expect(parseNamespaceQuery('successful_account')).toBeUndefined();
      expectLib.expect(parseNamespaceQuery('test/integration/account_event')).toBeUndefined();
      expectLib.expect(parseNamespaceQuery('deps.edn')).toBeUndefined();
      expectLib.expect(parseNamespaceQuery('package.json')).toBeUndefined();
      expectLib.expect(parseNamespaceQuery('account')).toBeUndefined();
    });
  });

  describe('rankNamespaceEntries & findTopLevelDefLocations', () => {
    const entries = [
      'integration.account-event.successful-account-event-test',
      'integration.account-event.successful-new-account-test',
      'integration.account-event.successful-voluntary-account-cancellation-test',
      'orders.logic.account-event',
    ].map((ns) => ({ ns, nsLower: ns.toLowerCase() }));

    it('ranks exact and partial namespace queries accurately', () => {
      const exact = rankNamespaceEntries(
        entries,
        'integration.account-event.successful-account-event-test'
      );
      expectLib.expect(exact[0].ns).toBe('integration.account-event.successful-account-event-test');

      const fuzzy = rankNamespaceEntries(entries, 'int.acc-event.voluntary-test');
      expectLib
        .expect(fuzzy.map((e) => e.ns))
        .toContain('integration.account-event.successful-voluntary-account-cancellation-test');
    });

    it('finds top-level defflow and defn locations for ns/var queries', () => {
      const clj = [
        '(ns integration.account-event.successful-account-event-test)',
        '',
        '(defn helper-fn [x] x)',
        '',
        '(defflow ^:integration account-created-flow',
        '  {:init start!}',
        '  (flow "works" ...))',
      ].join('\n');
      const defs = findTopLevelDefLocations(clj, 'account-created');
      expectLib.expect(defs).toEqual([{ name: 'account-created-flow', line: 4, character: 23 }]);
    });
  });
});
