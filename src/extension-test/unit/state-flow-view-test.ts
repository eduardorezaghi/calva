import * as expectLib from 'expect';
import {
  buildStateFlowTree,
  datastoreGroupLabel,
  messagingGroupLabel,
  parseStateFlowSnapshotEvalResult,
  StateFlowSnapshot,
} from '../../state-flow-view-model';

describe('state-flow sidebar view model', () => {
  it('parses double-encoded JSON returned by nREPL eval', () => {
    const payload: StateFlowSnapshot = {
      watchEnabled: true,
      timeline: {
        flow: 'credit-scalar-mismatch',
        status: 'fail',
        totalMs: 42,
        assertions: { pass: 2, fail: 1 },
        steps: [],
      },
      replState: null,
    };
    const nreplPrinted = JSON.stringify(JSON.stringify(payload));
    const parsed = parseStateFlowSnapshotEvalResult(nreplPrinted);
    expectLib.expect(parsed?.watchEnabled).toBe(true);
    expectLib.expect(parsed?.timeline?.flow).toBe('credit-scalar-mismatch');
    expectLib.expect(parseStateFlowSnapshotEvalResult('nil')).toBeNull();
    expectLib.expect(parseStateFlowSnapshotEvalResult(undefined)).toBeNull();
  });

  it('builds accumulated state, flow stack mutations, generated property markers, and REPL state', () => {
    const snapshot: StateFlowSnapshot = {
      watchEnabled: false,
      timeline: {
        flow: 'set-custom-available-threshold-happy-path-test',
        status: 'fail',
        bootMs: 2114,
        totalMs: 102,
        assertions: { pass: 2, fail: 4 },
        cumulative: {
          datomic: { system: { delta: 6, from: 1012, to: 1018 } },
        },
        finalState: {
          clock: '2026-10-23T10:00:00Z',
          datomic: { system: 1018 },
          systemKeys: ['clock', 'datomic', 'kafka'],
          custom: {
            kind: 'map',
            count: 1,
            preview: '{:credit {...}}',
            edn: '{:credit {:credit/principal 1000M :credit/type :__generated92915}}',
            children: [
              {
                kind: 'map',
                key: ':credit',
                count: 2,
                preview: '{:credit/principal 1000M, :credit/type :__generated92915}',
                edn: '{:credit/principal 1000M, :credit/type :__generated92915}',
                generated: false,
                children: [
                  {
                    kind: 'scalar',
                    key: ':credit/principal',
                    preview: '1000M',
                    edn: '1000M',
                    generated: false,
                  },
                  {
                    kind: 'scalar',
                    key: ':credit/type',
                    preview: ':__generated92915',
                    edn: ':__generated92915',
                    generated: true,
                  },
                ],
              },
            ],
          },
        },
        steps: [
          {
            idx: 0,
            flow: 'Set available threshold to custom amount',
            loc: 'threshold_test.clj:30',
            file: 'threshold_test.clj',
            line: 30,
            depth: 2,
            elapsedMs: 5,
            changes: {
              datomic: { system: { delta: 3, from: 1015, to: 1018 } },
              events: ['HTTP PUT /api/v1/accounts/:id/custom', 'HTTP -> 404'],
            },
            matches: [
              {
                'ok?': false,
                loc: 'threshold_test.clj:41',
                file: 'threshold_test.clj',
                line: 41,
                'elapsed-ms': 1,
              },
            ],
          },
        ],
      },
      replState: {
        testVar: "#'integration.diff-playground-test/credit-scalar-mismatch",
        staleCode: true,
        clock: '2026-10-23T10:00:00Z',
        datomic: { system: 1012 },
        systemKeys: ['clock', 'datomic', 'producer', 'servlet'],
        bindings: {
          kind: 'map',
          count: 5,
          preview: 'customer-id, charge-request, http-response, delta, persisted-command',
          edn: '{}',
          children: [
            {
              kind: 'scalar',
              key: 'customer-id',
              component: 'fixture',
              preview: '#uuid "4bb41d5d-..."',
              edn: '#uuid "4bb41d5d-..."',
              generated: false,
            },
            {
              kind: 'map',
              key: 'charge-request',
              component: 'fixture',
              count: 1,
              preview: '{:principal 1000M}',
              edn: '{:principal 1000M}',
              generated: false,
              children: [
                {
                  kind: 'scalar',
                  key: ':principal',
                  preview: '1000M',
                  edn: '1000M',
                  generated: false,
                },
              ],
            },
            {
              kind: 'map',
              key: 'http-response',
              component: 'http',
              source: 'helpers.delta/with-delta servlet/request',
              count: 2,
              preview: '{:status 201, :body {:operations []}}',
              edn: '{:status 201, :body {:operations []}}',
              generated: false,
            },
            {
              kind: 'map',
              key: 'delta',
              component: 'kafka',
              count: 2,
              preview: '{:consumed-messages nil, :produced-messages {}}',
              edn: '{:consumed-messages nil, :produced-messages {}}',
              generated: false,
            },
            {
              kind: 'map',
              key: 'persisted-command',
              component: 'datastore',
              source: 'aux.db/command-by-idempotency-key',
              count: 1,
              preview: '#:command{:id #uuid "01a2"}',
              edn: '#:command{:id #uuid "01a2"}',
              generated: false,
            },
          ],
        },
        replSteps: [
          {
            idx: 0,
            elapsedMs: 14,
            datomic: { system: { delta: 2, from: 1010, to: 1012 } },
            newLogs: 1,
            events: ['HTTP POST /api/v1/commands'],
            newBindings: ['customer-id', 'charge-request'],
          },
        ],
        custom: null,
      },
    };

    const roots = buildStateFlowTree(snapshot);
    expectLib.expect(roots.length).toBe(2);

    const replRoot = roots[0];
    expectLib.expect(replRoot.label).toBe('Interactive REPL State');
    expectLib.expect(replRoot.description).toContain('5 vars');
    expectLib.expect(replRoot.description).toContain('1 steps');
    expectLib.expect(replRoot.children?.[0].icon).toBe('warning');
    const dsGroup = replRoot.children?.find((c) => c.id === 'repl/bindings/datastore');
    expectLib.expect(dsGroup?.label).toBe('Datomic (1)');
    expectLib.expect(dsGroup?.children?.map((c) => c.label)).toEqual(['persisted-command']);
    expectLib
      .expect(dsGroup?.children?.[0].tooltipHeader)
      .toContain('aux.db/command-by-idempotency-key');

    const kafkaGroup = replRoot.children?.find((c) => c.id === 'repl/bindings/kafka');
    expectLib.expect(kafkaGroup?.label).toBe('Kafka / Messages (1)');
    expectLib.expect(kafkaGroup?.children?.map((c) => c.label)).toEqual(['delta']);

    const httpGroup = replRoot.children?.find((c) => c.id === 'repl/bindings/http');
    expectLib.expect(httpGroup?.label).toBe('HTTP / Servlet (1)');
    expectLib.expect(httpGroup?.children?.map((c) => c.label)).toEqual(['http-response']);

    const fixGroup = replRoot.children?.find((c) => c.id === 'repl/bindings/fixture');
    expectLib.expect(fixGroup?.label).toBe('Fixtures & Locals (2)');
    expectLib
      .expect(fixGroup?.children?.map((c) => c.label))
      .toEqual(['customer-id', 'charge-request']);

    const replSteps = replRoot.children?.find((c) => c.id === 'repl/steps');
    expectLib.expect(replSteps?.label).toBe('REPL Steps (1)');

    expectLib.expect(datastoreGroupLabel(['clock', 'dynamodb'])).toBe('DynamoDB');
    expectLib.expect(datastoreGroupLabel(['datomic', 'dynamodb'])).toBe('Datomic / DynamoDB');
    expectLib.expect(datastoreGroupLabel(['app.db/sqlite', 'app.mq/rabbitmq'])).toBe('SQLite');
    expectLib.expect(datastoreGroupLabel(['app.db/postgresql', 'sqs'])).toBe('PostgreSQL');
    expectLib.expect(datastoreGroupLabel(['app.db/xtdb', 'app.queue/rq'])).toBe('XTDB');
    expectLib.expect(datastoreGroupLabel(['eventstoredb'])).toBe('EventStoreDB');
    expectLib.expect(datastoreGroupLabel(['clock', 'http'])).toBe('Datastore');

    expectLib.expect(messagingGroupLabel(['app.mq/rabbitmq'])).toBe('RabbitMQ');
    expectLib.expect(messagingGroupLabel(['app.queue/sqs'])).toBe('Amazon SQS');
    expectLib.expect(messagingGroupLabel(['app.queue/rq'])).toBe('RQ');
    expectLib.expect(messagingGroupLabel(['rabbitmq', 'sqs'])).toBe('RabbitMQ / Amazon SQS');
    expectLib.expect(messagingGroupLabel(['producer', 'consumer'])).toBe('Kafka / Messages');

    const tlRoot = roots[1];
    expectLib.expect(tlRoot.label).toBe('set-custom-available-threshold-happy-path-test');
    expectLib.expect(tlRoot.icon).toBe('run-fail');
    expectLib.expect(tlRoot.description).toContain('FAIL');
    expectLib.expect(tlRoot.description).toContain('+6tx');

    const accState = tlRoot.children?.[0];
    expectLib.expect(accState?.label).toBe('Accumulated State');
    const creditNode = accState?.children?.find((c) => c.label === ':credit');
    expectLib.expect(creditNode?.children?.map((c) => [c.label, c.icon])).toEqual([
      [':credit/principal', 'field'],
      [':credit/type', 'generated'],
    ]);
    expectLib.expect(creditNode?.children?.[1].description).toContain('[generated]');

    const flowStack = tlRoot.children?.[1];
    expectLib.expect(flowStack?.label).toBe('Flow Stack (1 steps)');
    const step0 = flowStack?.children?.[0];
    expectLib.expect(step0?.icon).toBe('match-fail');
    expectLib.expect(step0?.file).toBe('threshold_test.clj');
    expectLib.expect(step0?.line).toBe(30);
    expectLib.expect(step0?.children?.some((c) => c.icon === 'event-warn')).toBe(true);
    expectLib.expect(step0?.children?.some((c) => c.icon === 'match-fail')).toBe(true);
  });

  it('merges runtime component activity (persisted entities, Kafka messages, HTTP exchanges) into component groups', () => {
    const roots = buildStateFlowTree({
      watchEnabled: false,
      timeline: {
        flow: 'payment-simulation-with-two-allocation-thresholds',
        status: 'pass',
        totalMs: 305,
        assertions: { pass: 12, fail: 0 },
        finalState: {
          systemKeys: ['clock', 'datomic', 'producer', 'servlet'],
        },
        activity: {
          datastore: {
            kind: 'map',
            count: 2,
            preview: 'persisted #1 :credit, persisted #2 :charge',
            edn: '[]',
            children: [
              {
                kind: 'map',
                key: 'persisted #1 :credit',
                component: 'datastore',
                source: 'datomic tx',
                preview: '{:credit/principal 100M}',
                edn: '{:credit/principal 100M}',
              },
              {
                kind: 'map',
                key: 'persisted #2 :charge',
                component: 'datastore',
                source: 'datomic tx',
                preview: '{:charge/total-amount 100M}',
                edn: '{:charge/total-amount 100M}',
              },
            ],
          },
          kafka: {
            kind: 'map',
            count: 1,
            preview: 'produced :credit.core/credit-events (2)',
            edn: '[]',
            children: [
              {
                kind: 'vector',
                key: 'produced :credit.core/credit-events (2)',
                component: 'kafka',
                source: 'kafka producer',
                preview: '[{:operations [...]}]',
                edn: '[{:operations [...]}]',
              },
            ],
          },
          http: {
            kind: 'map',
            count: 1,
            preview: 'POST /api/commands → 200',
            edn: '[]',
            children: [
              {
                kind: 'map',
                key: 'POST /api/commands → 200',
                component: 'http',
                source: 'servlet',
                preview: '{:status 200}',
                edn: '{:status 200}',
              },
            ],
          },
        },
        bindings: {
          kind: 'map',
          count: 1,
          preview: 'persisted-command',
          edn: '{}',
          children: [
            {
              kind: 'scalar',
              key: 'persisted-command',
              component: 'datastore',
              preview: 'nil',
              edn: 'nil',
            },
          ],
        },
      },
      replState: null,
    });

    const tlRoot = roots[0];
    const ds = tlRoot.children?.find((c) => c.id === 'timeline/bindings/datastore');
    expectLib.expect(ds?.label).toBe('Datomic (3)');
    expectLib
      .expect(ds?.children?.map((c) => c.label))
      .toEqual(['persisted #1 :credit', 'persisted #2 :charge', 'persisted-command']);
    const kf = tlRoot.children?.find((c) => c.id === 'timeline/bindings/kafka');
    expectLib.expect(kf?.label).toBe('Kafka / Messages (1)');
    const ht = tlRoot.children?.find((c) => c.id === 'timeline/bindings/http');
    expectLib.expect(ht?.label).toBe('HTTP / Servlet (1)');
  });
});
