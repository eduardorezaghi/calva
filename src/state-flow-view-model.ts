export type BindingComponent = 'datastore' | 'kafka' | 'http' | 'config' | 'fixture';

export interface UiValueNode {
  kind: 'map' | 'set' | 'vector' | 'seq' | 'scalar';
  key?: string;
  count?: number;
  preview: string;
  edn: string;
  generated?: boolean;
  component?: BindingComponent | string;
  source?: string;
  truncated?: number | null;
  children?: UiValueNode[];
}

export interface StateFlowDatomicDelta {
  delta: number;
  from: number;
  to: number;
}

export interface StateFlowStepChanges {
  clock?: { from?: string | null; to?: string | null };
  datomic?: Record<string, StateFlowDatomicDelta>;
  events?: string[];
  state?: Record<string, { added?: string; from?: string; to?: string }>;
}

export interface StateFlowMatchRecord {
  'ok?'?: boolean;
  ok?: boolean;
  loc?: string | null;
  file?: string | null;
  line?: number | null;
  'elapsed-ms'?: number | null;
  elapsedMs?: number | null;
}

export interface StateFlowStep {
  idx: number;
  flow: string;
  loc?: string | null;
  file?: string | null;
  line?: number | null;
  depth: number;
  elapsedMs?: number | null;
  changes?: StateFlowStepChanges | null;
  matches?: StateFlowMatchRecord[];
  bindings?: UiValueNode | null;
  stateAfter?: UiValueNode | null;
}

export interface StateFlowWorldSummary {
  clock?: string | null;
  datomic?: Record<string, number>;
  systemKeys?: string[];
  custom?: UiValueNode | null;
}

export interface StateFlowComponentActivity {
  datastore?: UiValueNode | null;
  kafka?: UiValueNode | null;
  http?: UiValueNode | null;
}

export interface StateFlowTimeline {
  flow: string;
  status?: 'pass' | 'fail' | 'error' | string;
  mode?: string;
  units?: number;
  bootMs?: number | null;
  totalMs?: number | null;
  assertions?: { pass?: number; fail?: number };
  cumulative?: StateFlowStepChanges | null;
  bindings?: UiValueNode | null;
  activity?: StateFlowComponentActivity | null;
  finalState?: StateFlowWorldSummary | null;
  steps?: StateFlowStep[];
}

export interface StateFlowReplStep {
  idx: number;
  elapsedMs?: number | null;
  datomic?: Record<string, StateFlowDatomicDelta>;
  newLogs?: number;
  events?: string[];
  newBindings?: string[];
}

export interface StateFlowReplState extends StateFlowWorldSummary {
  testVar?: string | null;
  staleCode?: boolean;
  bindings?: UiValueNode | null;
  activity?: StateFlowComponentActivity | null;
  replSteps?: StateFlowReplStep[];
}

export interface StateFlowSnapshot {
  watchEnabled?: boolean;
  timeline?: StateFlowTimeline | null;
  replState?: StateFlowReplState | null;
}

// ---------------------------------------------------------------------------
// Zero-dependency Clojure / EDN Structural Pretty-Printer (`formatEdnPretty`)
// ---------------------------------------------------------------------------

type EdnAstNode =
  | { type: 'atom'; text: string }
  | { type: 'tagged'; tag: string; value: EdnAstNode }
  | { type: 'coll'; open: '{' | '[' | '(' | '#{'; close: '}' | ']' | ')'; items: EdnAstNode[] };

function tokenizeEdn(input: string): string[] {
  const tokens: string[] = [];
  const n = input.length;
  let i = 0;
  while (i < n) {
    const ch = input[i];
    // Whitespace or commas
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',') {
      i++;
      continue;
    }
    // Comment
    if (ch === ';') {
      while (i < n && input[i] !== '\n') {
        i++;
      }
      continue;
    }
    // Dispatch reader macro: `#{`, `#_`, `#function[...]`, `#uuid`, `#nu/time`, etc.
    if (ch === '#') {
      if (input[i + 1] === '{') {
        tokens.push('#{');
        i += 2;
        continue;
      }
      // `#function[...]` or `#<...>`
      let j = i + 1;
      while (
        j < n &&
        input[j] !== ' ' &&
        input[j] !== '\t' &&
        input[j] !== '\n' &&
        input[j] !== '\r' &&
        input[j] !== ',' &&
        input[j] !== '{' &&
        input[j] !== '}' &&
        input[j] !== '(' &&
        input[j] !== ')' &&
        input[j] !== '"'
      ) {
        if (input[j] === '[') {
          let depth = 1;
          j++;
          while (j < n && depth > 0) {
            if (input[j] === '[') depth++;
            else if (input[j] === ']') depth--;
            j++;
          }
          break;
        }
        j++;
      }
      tokens.push(input.slice(i, j));
      i = j;
      continue;
    }
    // Delimiters
    if (ch === '{' || ch === '}' || ch === '[' || ch === ']' || ch === '(' || ch === ')') {
      tokens.push(ch);
      i++;
      continue;
    }
    // String literal
    if (ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (input[j] === '\\') {
          j += 2;
          continue;
        }
        if (input[j] === '"') {
          j++;
          break;
        }
        j++;
      }
      tokens.push(input.slice(i, j));
      i = j;
      continue;
    }
    // Atom (keyword, symbol, number, boolean)
    let j = i;
    while (
      j < n &&
      input[j] !== ' ' &&
      input[j] !== '\t' &&
      input[j] !== '\n' &&
      input[j] !== '\r' &&
      input[j] !== ',' &&
      input[j] !== '{' &&
      input[j] !== '}' &&
      input[j] !== '[' &&
      input[j] !== ']' &&
      input[j] !== '(' &&
      input[j] !== ')' &&
      input[j] !== '"'
    ) {
      j++;
    }
    tokens.push(input.slice(i, j));
    i = j;
  }
  return tokens;
}

function parseEdnTokens(tokens: string[]): EdnAstNode[] {
  let pos = 0;

  function parseOne(): EdnAstNode {
    const tok = tokens[pos++];
    if (tok === '{' || tok === '[' || tok === '(' || tok === '#{') {
      const close = tok === '{' || tok === '#{' ? '}' : tok === '[' ? ']' : ')';
      const items: EdnAstNode[] = [];
      while (pos < tokens.length && tokens[pos] !== close) {
        items.push(parseOne());
      }
      if (pos < tokens.length && tokens[pos] === close) {
        pos++;
      }
      return { type: 'coll', open: tok, close, items };
    }
    if (
      tok.startsWith('#') &&
      tok.length > 1 &&
      !tok.includes('[') &&
      !tok.startsWith('#<') &&
      pos < tokens.length &&
      tokens[pos] !== '}' &&
      tokens[pos] !== ']' &&
      tokens[pos] !== ')'
    ) {
      const val = parseOne();
      return { type: 'tagged', tag: tok, value: val };
    }
    return { type: 'atom', text: tok };
  }

  const roots: EdnAstNode[] = [];
  while (pos < tokens.length) {
    if (tokens[pos] === '}' || tokens[pos] === ']' || tokens[pos] === ')') {
      pos++;
      continue;
    }
    roots.push(parseOne());
  }
  return roots;
}

function singleLineEdn(node: EdnAstNode): string {
  if (node.type === 'atom') {
    return node.text;
  }
  if (node.type === 'tagged') {
    return `${node.tag} ${singleLineEdn(node.value)}`;
  }
  if (node.open === '{') {
    const pairs: string[] = [];
    for (let i = 0; i < node.items.length; i += 2) {
      const k = singleLineEdn(node.items[i]);
      const v = i + 1 < node.items.length ? singleLineEdn(node.items[i + 1]) : '';
      pairs.push(v ? `${k} ${v}` : k);
    }
    return `{${pairs.join(', ')}}`;
  }
  return `${node.open}${node.items.map(singleLineEdn).join(' ')}${node.close}`;
}

function printEdnNode(node: EdnAstNode, indent: number, maxWidth: number): string {
  const oneLine = singleLineEdn(node);
  if (indent + oneLine.length <= maxWidth && !oneLine.includes('\n')) {
    return oneLine;
  }
  if (node.type === 'atom') {
    return node.text;
  }
  if (node.type === 'tagged') {
    const prefix = `${node.tag} `;
    return prefix + printEdnNode(node.value, indent + prefix.length, maxWidth);
  }

  const childIndent = indent + node.open.length;
  const pad = ' '.repeat(childIndent);

  if (node.open === '{') {
    if (node.items.length === 0) {
      return '{}';
    }
    const pairLines: string[] = [];
    for (let i = 0; i < node.items.length; i += 2) {
      const kNode = node.items[i];
      const vNode = node.items[i + 1];
      const kStr = singleLineEdn(kNode);
      if (!vNode) {
        pairLines.push(kStr);
        continue;
      }
      const vOne = singleLineEdn(vNode);
      const sameLineLen = childIndent + kStr.length + 1 + vOne.length;
      if (sameLineLen <= maxWidth && !vOne.includes('\n')) {
        pairLines.push(`${kStr} ${vOne}`);
      } else if (kStr.length <= 22) {
        const vFormatted = printEdnNode(vNode, childIndent + kStr.length + 1, maxWidth);
        pairLines.push(`${kStr} ${vFormatted}`);
      } else {
        const nextIndent = childIndent + 2;
        const vFormatted = printEdnNode(vNode, nextIndent, maxWidth);
        pairLines.push(`${kStr}\n${' '.repeat(nextIndent)}${vFormatted}`);
      }
    }
    return `{${pairLines.join(`\n${pad}`)}}`;
  }

  // Vector, Set, or List
  if (node.items.length === 0) {
    return `${node.open}${node.close}`;
  }
  const elemLines = node.items.map((it) => printEdnNode(it, childIndent, maxWidth));
  return `${node.open}${elemLines.join(`\n${pad}`)}${node.close}`;
}

/**
 * Formats a compact/single-line Clojure EDN string into readable multi-line indentation.
 */
export function formatEdnPretty(rawEdn: string | undefined | null, maxWidth = 84): string {
  if (!rawEdn) {
    return '';
  }
  const trimmed = rawEdn.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const tokens = tokenizeEdn(trimmed);
    if (tokens.length === 0) {
      return trimmed;
    }
    const roots = parseEdnTokens(tokens);
    return roots.map((r) => printEdnNode(r, 0, maxWidth)).join('\n\n');
  } catch {
    return trimmed;
  }
}

export type StateFlowNodeIcon =
  | 'run-pass'
  | 'run-fail'
  | 'run-error'
  | 'section-state'
  | 'section-steps'
  | 'section-repl'
  | 'step'
  | 'match-pass'
  | 'match-fail'
  | 'clock'
  | 'datomic'
  | 'kafka'
  | 'http'
  | 'config'
  | 'fixture'
  | 'event'
  | 'event-warn'
  | 'system'
  | 'field'
  | 'generated'
  | 'collection'
  | 'warning'
  | 'info';

export interface StateFlowNodeSpec {
  id: string;
  label: string;
  description?: string;
  tooltipEdn?: string;
  tooltipHeader?: string;
  icon: StateFlowNodeIcon;
  collapsible: 'none' | 'collapsed' | 'expanded';
  contextValue?:
    | 'stateFlow.value'
    | 'stateFlow.step'
    | 'stateFlow.section'
    | 'stateFlow.datomicStep';
  file?: string | null;
  line?: number | null;
  edn?: string;
  datomicStepRange?: { svc: string; from: number; to: number };
  children?: StateFlowNodeSpec[];
}

/**
 * Clojure expression evaluated via nREPL to fetch a bounded JSON snapshot of both
 * `@cljdev.state-timeline/last-run` and `@cljdev.state-flow/state`.
 * Uses `cljdev.state-timeline/ui-snapshot-json` when present (newest cljdev), and
 * returns `"null"` cleanly when `cljdev` is not on the classpath.
 */
export const STATE_FLOW_SNAPSHOT_CLJ = `(try
  (if-let [f (when-let [ns-obj (find-ns 'cljdev.state-timeline)]
               (ns-resolve ns-obj 'ui-snapshot-json))]
    (f)
    (when-let [tl-ns (find-ns 'cljdev.state-timeline)]
      (let [lr (some-> (ns-resolve tl-ns 'last-run) deref deref)
            we (boolean (some-> (ns-resolve tl-ns 'watch-enabled?) deref deref))
            esc (fn [s] (str "\\"" (-> (str s)
                                      (clojure.string/replace "\\\\" "\\\\\\\\")
                                      (clojure.string/replace "\\"" "\\\\\\"")
                                      (clojure.string/replace "\\n" "\\\\n")
                                      (clojure.string/replace "\\r" "\\\\r")
                                      (clojure.string/replace "\\t" "\\\\t")) "\\""))
            to-json (fn to-json [x]
                      (cond
                        (nil? x) "null"
                        (boolean? x) (if x "true" "false")
                        (number? x) (str x)
                        (string? x) (esc x)
                        (keyword? x) (esc (if (namespace x) (str (namespace x) "/" (name x)) (name x)))
                        (map? x) (str "{" (clojure.string/join "," (map (fn [[k v]] (str (esc (if (keyword? k) (name k) (str k))) ":" (to-json v))) x)) "}")
                        (coll? x) (str "[" (clojure.string/join "," (map to-json x)) "]")
                        :else (esc (str x))))]
        (to-json {:watchEnabled we
                  :timeline (when lr
                              {:flow (:flow lr)
                               :status (some-> (:status lr) name)
                               :mode (some-> (:mode lr) name)
                               :bootMs (:boot-ms lr)
                               :totalMs (:total-ms lr)
                               :assertions (:assertions lr)
                               :cumulative (:cumulative lr)
                               :steps (mapv (fn [s]
                                              {:idx (:idx s)
                                               :flow (:flow s)
                                               :loc (:loc s)
                                               :depth (:depth s)
                                               :elapsedMs (:elapsed-ms s)
                                               :changes (:changes s)})
                                            (:steps lr))})}))))
  (catch Throwable _ nil))`;

/**
 * Parses the string value returned by nREPL `eval` of `STATE_FLOW_SNAPSHOT_CLJ`.
 * nREPL returns a printed Clojure string literal (`"{\"watchEnabled\":...}"`) or `"nil"`.
 */
export function parseStateFlowSnapshotEvalResult(
  evalValue: string | undefined | null
): StateFlowSnapshot | null {
  if (!evalValue) {
    return null;
  }
  const trimmed = evalValue.trim();
  if (!trimmed || trimmed === 'nil' || trimmed === 'null') {
    return null;
  }
  try {
    const first = JSON.parse(trimmed);
    const obj = typeof first === 'string' ? JSON.parse(first) : first;
    if (!obj || typeof obj !== 'object') {
      return null;
    }
    return obj as StateFlowSnapshot;
  } catch {
    return null;
  }
}

export function datastoreGroupLabel(systemKeys: string[] = []): string {
  const lower = systemKeys.map((k) => k.toLowerCase());
  const stores: string[] = [];
  const add = (label: string) => {
    if (!stores.includes(label)) {
      stores.push(label);
    }
  };
  if (lower.some((k) => k.includes('datomic'))) {
    add('Datomic');
  }
  if (lower.some((k) => k.includes('dynamo'))) {
    add('DynamoDB');
  }
  if (lower.some((k) => k.includes('sqlite'))) {
    add('SQLite');
  }
  if (lower.some((k) => k.includes('postgres'))) {
    add('PostgreSQL');
  }
  if (lower.some((k) => k.includes('xtdb') || k.includes('crux'))) {
    add('XTDB');
  }
  if (lower.some((k) => k.includes('eventstore'))) {
    add('EventStoreDB');
  }
  if (
    stores.length === 0 &&
    lower.some((k) => /(?:^|[./-])(?:sql|jdbc|hikari)(?:$|[./-])/.test(k))
  ) {
    add('SQL');
  }
  if (lower.some((k) => /(?:^|[./-])redis(?:$|[./-])/.test(k))) {
    add('Redis');
  }
  if (lower.some((k) => k.includes('mongo'))) {
    add('MongoDB');
  }
  if (lower.some((k) => k.includes('cassandra'))) {
    add('Cassandra');
  }
  return stores.length > 0 ? stores.join(' / ') : 'Datastore';
}

export function messagingGroupLabel(systemKeys: string[] = []): string {
  const lower = systemKeys.map((k) => k.toLowerCase());
  const queues: string[] = [];
  const add = (label: string) => {
    if (!queues.includes(label)) {
      queues.push(label);
    }
  };
  if (lower.some((k) => k.includes('kafka') || k.includes('producer') || k.includes('consumer'))) {
    add('Kafka');
  }
  if (lower.some((k) => k.includes('rabbitmq') || k.includes('amqp') || k.includes('langohr'))) {
    add('RabbitMQ');
  }
  if (lower.some((k) => /(?:^|[./-])sqs(?:$|[./-])/.test(k) || k.includes('aws-sqs'))) {
    add('Amazon SQS');
  }
  if (lower.some((k) => /(?:^|[./-])rq(?:$|[./-])/.test(k) || k.includes('redis-queue'))) {
    add('RQ');
  }
  if (lower.some((k) => /(?:^|[./-])nats(?:$|[./-])/.test(k))) {
    add('NATS');
  }
  if (queues.length === 0) {
    return 'Messages';
  }
  return queues.length === 1 && queues[0] === 'Kafka' ? 'Kafka / Messages' : queues.join(' / ');
}

export function inferFallbackComponent(node: UiValueNode): BindingComponent {
  if (
    node.component === 'datastore' ||
    node.component === 'kafka' ||
    node.component === 'http' ||
    node.component === 'config' ||
    node.component === 'fixture'
  ) {
    return node.component;
  }
  const key = (node.key ?? '').toLowerCase();
  const preview = node.preview ?? '';
  if (/:produced-messages|:consumed-messages|:deadletters|:topic\b/.test(preview)) {
    return 'kafka';
  }
  if (
    /:status\s+[1-5]\d\d/.test(preview) &&
    (/:body\b/.test(preview) || /:headers\b/.test(preview))
  ) {
    return 'http';
  }
  if (/(?:^|-)(?:persisted|stored|saved|datomic|dynamo|dynamodb|db|entity)(?:-|$)/.test(key)) {
    return 'datastore';
  }
  if (/(?:^|-)(?:kafka|delta|messages?|msgs?|events?|deadletters?)(?:-|$)/.test(key)) {
    return 'kafka';
  }
  if (/(?:^|-)(?:http|servlet)(?:-|$)/.test(key)) {
    return 'http';
  }
  if (/(?:^|-)(?:config|clock|flag|xp)(?:-|$)/.test(key)) {
    return 'config';
  }
  return 'fixture';
}

function buildGroupedComponentNodes(
  bindings: UiValueNode | null | undefined,
  activity: StateFlowComponentActivity | null | undefined,
  idPrefix: string,
  systemKeys: string[] = []
): StateFlowNodeSpec[] {
  const buckets: Record<BindingComponent, UiValueNode[]> = {
    datastore: [...(activity?.datastore?.children ?? [])],
    kafka: [...(activity?.kafka?.children ?? [])],
    http: [...(activity?.http?.children ?? [])],
    config: [],
    fixture: [],
  };
  for (const child of bindings?.children ?? []) {
    buckets[inferFallbackComponent(child)].push(child);
  }

  const totalCount =
    buckets.datastore.length +
    buckets.kafka.length +
    buckets.http.length +
    buckets.config.length +
    buckets.fixture.length;
  if (totalCount === 0) {
    return [];
  }

  const hasSideEffects =
    buckets.datastore.length > 0 ||
    buckets.kafka.length > 0 ||
    buckets.http.length > 0 ||
    buckets.config.length > 0;

  const lowerSys = systemKeys.map((k) => k.toLowerCase());
  const hasHttpSys = lowerSys.some(
    (k) =>
      k === 'servlet' ||
      k === 'http' ||
      k === 'webapp' ||
      k.endsWith('/http') ||
      k.endsWith('/api') ||
      k.endsWith('/servlet')
  );

  const specs: {
    key: BindingComponent;
    label: string;
    icon: StateFlowNodeIcon;
    defaultExpanded: boolean;
  }[] = [
    {
      key: 'datastore',
      label: datastoreGroupLabel(systemKeys),
      icon: 'datomic',
      defaultExpanded: true,
    },
    {
      key: 'kafka',
      label: messagingGroupLabel(systemKeys),
      icon: 'kafka',
      defaultExpanded: true,
    },
    {
      key: 'http',
      label: hasHttpSys ? 'HTTP / Servlet' : 'HTTP',
      icon: 'http',
      defaultExpanded: true,
    },
    {
      key: 'config',
      label: 'Config & Clock',
      icon: 'config',
      defaultExpanded: true,
    },
    {
      key: 'fixture',
      label: 'Fixtures & Locals',
      icon: 'fixture',
      defaultExpanded: !hasSideEffects || buckets.fixture.length <= 4,
    },
  ];

  const groups: StateFlowNodeSpec[] = [];
  for (const spec of specs) {
    const items = buckets[spec.key];
    if (items.length === 0) {
      continue;
    }
    const groupId = `${idPrefix}/${spec.key}`;
    const namesPreview = items
      .slice(0, 5)
      .map((it) => it.key ?? '')
      .filter(Boolean)
      .join(', ');
    const synthParent: UiValueNode = {
      kind: 'map',
      count: items.length,
      preview: namesPreview,
      edn: `{${items.map((it) => `${it.key} ${it.edn || it.preview}`).join(' ')}}`,
      children: items,
    };
    const itemNodes = buildValueNodes(synthParent, groupId).map((n, idx) => {
      const src = items[idx]?.source;
      if (src && n.tooltipHeader) {
        n.tooltipHeader = `${n.tooltipHeader}  (${src})`;
      }
      return n;
    });
    groups.push({
      id: groupId,
      label: `${spec.label} (${items.length})`,
      description: namesPreview + (items.length > 5 ? ', …' : ''),
      tooltipHeader: `${spec.label} (${items.length})`,
      tooltipEdn: synthParent.edn,
      edn: synthParent.edn,
      icon: spec.icon,
      collapsible: spec.defaultExpanded ? 'expanded' : 'collapsed',
      contextValue: 'stateFlow.section',
      children: itemNodes,
    });
  }
  return groups;
}

function buildValueNodes(node: UiValueNode, idPrefix: string): StateFlowNodeSpec[] {
  const children: StateFlowNodeSpec[] = [];
  for (let i = 0; i < (node.children?.length ?? 0); i++) {
    const child = node.children[i];
    const childId = `${idPrefix}/${i}`;
    const isContainer = Boolean(child.children && child.children.length > 0);
    const label = child.key ?? `#${i}`;
    const isGen = Boolean(child.generated);
    const baseDesc = isContainer
      ? `${child.kind === 'map' ? '{' : child.kind === 'set' ? '#{' : '['}${
          child.count ?? child.children.length
        }${child.kind === 'map' ? '}' : child.kind === 'set' ? '}' : ']'} ${child.preview}`
      : child.preview;
    const description = isGen ? `[generated] ${baseDesc}` : baseDesc;

    children.push({
      id: childId,
      label,
      description,
      tooltipHeader: isGen ? `${label} (generated fixture property)` : label,
      tooltipEdn: child.edn || child.preview,
      icon: isGen ? 'generated' : isContainer ? 'collection' : 'field',
      collapsible: isContainer ? 'collapsed' : 'none',
      contextValue: 'stateFlow.value',
      edn: child.edn || child.preview,
      children: isContainer ? buildValueNodes(child, childId) : undefined,
    });
  }
  if (node.truncated && node.truncated > 0) {
    children.push({
      id: `${idPrefix}/truncated`,
      label: `… ${node.truncated} more items`,
      icon: 'info',
      collapsible: 'none',
    });
  }
  return children;
}

function buildWorldNodes(
  world: StateFlowWorldSummary,
  idPrefix: string,
  datomicDeltas?: Record<string, StateFlowDatomicDelta>
): StateFlowNodeSpec[] {
  const nodes: StateFlowNodeSpec[] = [];

  if (world.clock) {
    nodes.push({
      id: `${idPrefix}/clock`,
      label: ':clock',
      description: world.clock,
      tooltipHeader: 'World Clock',
      tooltipEdn: `#inst "${world.clock}"`,
      icon: 'clock',
      collapsible: 'none',
      contextValue: 'stateFlow.value',
      edn: `#inst "${world.clock}"`,
    });
  }

  const dbEntries = Object.entries(world.datomic ?? {});
  if (dbEntries.length > 0) {
    const dbSummary = dbEntries
      .map(([k, t]) => {
        const d = datomicDeltas?.[k]?.delta;
        return d && d > 0 ? `:${k} t=${t} (+${d}tx)` : `:${k} t=${t}`;
      })
      .join(' · ');
    nodes.push({
      id: `${idPrefix}/datomic`,
      label: ':datomic',
      description: dbSummary,
      tooltipHeader: 'Datomic Basis-T',
      tooltipEdn: dbSummary,
      icon: 'datomic',
      collapsible: dbEntries.length > 1 ? 'collapsed' : 'none',
      children:
        dbEntries.length > 1
          ? dbEntries.map(([k, t]) => {
              const d = datomicDeltas?.[k];
              return {
                id: `${idPrefix}/datomic/${k}`,
                label: `:${k}`,
                description: d ? `t=${t} (+${d.delta}tx: ${d.from}→${d.to})` : `t=${t}`,
                icon: 'datomic' as const,
                collapsible: 'none' as const,
              };
            })
          : undefined,
    });
  }

  const sysKeys = world.systemKeys ?? [];
  if (sysKeys.length > 0) {
    nodes.push({
      id: `${idPrefix}/system`,
      label: `:system (${sysKeys.length})`,
      description:
        sysKeys
          .slice(0, 6)
          .map((k) => `:${k}`)
          .join(', ') + (sysKeys.length > 6 ? ', …' : ''),
      tooltipHeader: `System Components (${sysKeys.length})`,
      tooltipEdn: `[${sysKeys.map((k) => `:${k}`).join(' ')}]`,
      icon: 'system',
      collapsible: 'collapsed',
      children: sysKeys.map((k) => ({
        id: `${idPrefix}/system/${k}`,
        label: `:${k}`,
        icon: 'system' as const,
        collapsible: 'none' as const,
      })),
    });
  }

  if (world.custom && world.custom.children && world.custom.children.length > 0) {
    nodes.push(...buildValueNodes(world.custom, `${idPrefix}/custom`));
  }

  return nodes;
}

function buildStepDetailNodes(step: StateFlowStep, idPrefix: string): StateFlowNodeSpec[] {
  const details: StateFlowNodeSpec[] = [];
  const chg = step.changes;

  if (chg?.clock) {
    details.push({
      id: `${idPrefix}/clock`,
      label: 'clock',
      description: `${chg.clock.from ?? 'unset'} → ${chg.clock.to ?? ''}`,
      icon: 'clock',
      collapsible: 'none',
    });
  }

  if (chg?.datomic) {
    for (const [svc, d] of Object.entries(chg.datomic)) {
      details.push({
        id: `${idPrefix}/datomic/${svc}`,
        label: `datomic :${svc}`,
        description: `+${d.delta}tx (${d.from}→${d.to})`,
        icon: 'datomic',
        collapsible: 'none',
        contextValue: 'stateFlow.datomicStep',
        datomicStepRange: { svc, from: d.from, to: d.to },
      });
    }
  }

  if (chg?.events && chg.events.length > 0) {
    chg.events.forEach((ev, idx) => {
      const isHttpErr = /HTTP -> [45]\d\d/.test(ev);
      details.push({
        id: `${idPrefix}/event/${idx}`,
        label: ev,
        icon: isHttpErr ? 'event-warn' : 'event',
        collapsible: 'none',
        contextValue: 'stateFlow.value',
        edn: ev,
      });
    });
  }

  if (chg?.state) {
    for (const [k, sc] of Object.entries(chg.state)) {
      const desc = sc.added !== undefined ? `= ${sc.added}` : `${sc.from ?? ''} → ${sc.to ?? ''}`;
      details.push({
        id: `${idPrefix}/state-diff/${k}`,
        label: k,
        description: desc,
        tooltipHeader: `State mutation on ${k}`,
        tooltipEdn: desc,
        icon: 'field',
        collapsible: 'none',
        contextValue: 'stateFlow.value',
        edn: sc.added ?? sc.to ?? desc,
      });
    }
  }

  if (step.matches && step.matches.length > 0) {
    step.matches.forEach((m, idx) => {
      const ok = Boolean(m['ok?'] ?? m.ok);
      const ms = m['elapsed-ms'] ?? m.elapsedMs;
      details.push({
        id: `${idPrefix}/match/${idx}`,
        label: ok ? '✓ match?' : '✗ MISMATCH',
        description: [m.loc, ms !== undefined && ms !== null ? `[${ms}ms]` : '']
          .filter(Boolean)
          .join(' '),
        icon: ok ? 'match-pass' : 'match-fail',
        collapsible: 'none',
        contextValue: 'stateFlow.step',
        file: m.file ?? null,
        line: m.line ?? null,
      });
    });
  }

  if (step.bindings && step.bindings.children && step.bindings.children.length > 0) {
    details.push({
      id: `${idPrefix}/bindings`,
      label: `Bound vars (${step.bindings.count ?? step.bindings.children.length})`,
      description: step.bindings.preview,
      tooltipHeader: `Vars bound in "${step.flow}"`,
      tooltipEdn: step.bindings.edn,
      icon: 'field',
      collapsible: 'collapsed',
      contextValue: 'stateFlow.value',
      edn: step.bindings.edn,
      children: buildValueNodes(step.bindings, `${idPrefix}/bindings`),
    });
  }

  if (step.stateAfter && step.stateAfter.children && step.stateAfter.children.length > 0) {
    details.push({
      id: `${idPrefix}/state-after`,
      label: `State snapshot (${step.stateAfter.count ?? step.stateAfter.children.length} keys)`,
      description: step.stateAfter.preview,
      tooltipHeader: `Accumulated state after "${step.flow}"`,
      tooltipEdn: step.stateAfter.edn,
      icon: 'section-state',
      collapsible: 'collapsed',
      contextValue: 'stateFlow.value',
      edn: step.stateAfter.edn,
      children: buildValueNodes(step.stateAfter, `${idPrefix}/state-after`),
    });
  }

  return details;
}

function buildReplStepNodes(steps: StateFlowReplStep[]): StateFlowNodeSpec[] {
  return steps.map((st, idx) => {
    const id = `repl/step/${st.idx ?? idx}`;
    const badges: string[] = [];
    if (st.elapsedMs !== undefined && st.elapsedMs !== null) {
      badges.push(`${st.elapsedMs}ms`);
    }
    const tx = Object.values(st.datomic ?? {}).reduce((sum, d) => sum + (d.delta || 0), 0);
    if (tx > 0) {
      badges.push(`+${tx}tx`);
    }
    if (st.newBindings && st.newBindings.length > 0) {
      badges.push(`+${st.newBindings.length} vars`);
    }
    const label =
      st.newBindings && st.newBindings.length > 0
        ? `#${idx + 1} bind ${st.newBindings.slice(0, 4).join(', ')}${
            st.newBindings.length > 4 ? ', …' : ''
          }`
        : st.events && st.events.length > 0
        ? `#${idx + 1} ${st.events[0]}`
        : `#${idx + 1} run-flows!`;
    const children: StateFlowNodeSpec[] = [];
    for (const [svc, d] of Object.entries(st.datomic ?? {})) {
      children.push({
        id: `${id}/db/${svc}`,
        label: `datomic :${svc}`,
        description: `+${d.delta}tx (${d.from}→${d.to})`,
        icon: 'datomic',
        collapsible: 'none',
        contextValue: 'stateFlow.datomicStep',
        datomicStepRange: { svc, from: d.from, to: d.to },
      });
    }
    (st.events ?? []).forEach((ev, eIdx) => {
      children.push({
        id: `${id}/ev/${eIdx}`,
        label: ev,
        icon: /HTTP -> [45]\d\d/.test(ev) ? 'event-warn' : 'event',
        collapsible: 'none',
        contextValue: 'stateFlow.value',
        edn: ev,
      });
    });
    return {
      id,
      label,
      description: badges.join(' · '),
      icon: 'step',
      collapsible: children.length > 0 ? 'collapsed' : 'none',
      children: children.length > 0 ? children : undefined,
    };
  });
}

function summarizeStepBadge(step: StateFlowStep): string {
  const parts: string[] = [];
  if (step.loc) {
    parts.push(step.loc);
  }
  if (step.elapsedMs !== undefined && step.elapsedMs !== null) {
    parts.push(`${step.elapsedMs}ms`);
  }
  const db = step.changes?.datomic;
  if (db) {
    const totalTx = Object.values(db).reduce((sum, d) => sum + (d.delta || 0), 0);
    if (totalTx > 0) {
      parts.push(`+${totalTx}tx`);
    }
  }
  const fails = (step.matches ?? []).filter((m) => !(m['ok?'] ?? m.ok)).length;
  if (fails > 0) {
    parts.push(`${fails}✗`);
  }
  return parts.join(' · ');
}

export function buildStateFlowTree(snapshot: StateFlowSnapshot | null): StateFlowNodeSpec[] {
  if (!snapshot || (!snapshot.timeline && !snapshot.replState)) {
    return [];
  }

  const roots: StateFlowNodeSpec[] = [];

  // Interactive REPL State (shown FIRST when active so live `(nu/run-flows!)` vars are immediately visible!)
  if (snapshot.replState) {
    const rs = snapshot.replState;
    const replChildren: StateFlowNodeSpec[] = [];
    if (rs.staleCode) {
      replChildren.push({
        id: 'repl/stale',
        label: 'Stale code detected',
        description: 'Run (nu/refresh-and-reset!) to sync REPL state',
        icon: 'warning',
        collapsible: 'none',
      });
    }
    replChildren.push(
      ...buildGroupedComponentNodes(rs.bindings, rs.activity, 'repl/bindings', rs.systemKeys)
    );
    const worldNodes = buildWorldNodes(rs, 'repl/state');
    if (worldNodes.length > 0) {
      const hasAnyComp = Boolean(
        rs.bindings?.children?.length ||
          rs.activity?.datastore?.children?.length ||
          rs.activity?.kafka?.children?.length ||
          rs.activity?.http?.children?.length
      );
      replChildren.push({
        id: 'repl/world',
        label: 'World State',
        description: `${rs.custom?.count ?? 0} user keys · ${
          rs.systemKeys?.length ?? 0
        } components`,
        icon: 'section-state',
        collapsible: hasAnyComp ? 'collapsed' : 'expanded',
        contextValue: 'stateFlow.section',
        children: worldNodes,
      });
    }
    if (rs.replSteps && rs.replSteps.length > 0) {
      replChildren.push({
        id: 'repl/steps',
        label: `REPL Steps (${rs.replSteps.length})`,
        icon: 'section-steps',
        collapsible: 'collapsed',
        contextValue: 'stateFlow.section',
        children: buildReplStepNodes(rs.replSteps),
      });
    }
    const bindCount = rs.bindings?.count ?? rs.bindings?.children?.length ?? 0;
    const stepCount = rs.replSteps?.length ?? 0;
    const testName = rs.testVar ? rs.testVar.replace(/^#'/, '').split('/').pop() : 'REPL';
    const descParts = [
      testName,
      bindCount > 0 ? `${bindCount} vars` : '',
      stepCount > 0 ? `${stepCount} steps` : '',
    ].filter(Boolean);
    roots.push({
      id: 'repl/root',
      label: 'Interactive REPL State',
      description: descParts.join(' · '),
      icon: 'section-repl',
      collapsible: 'expanded',
      contextValue: 'stateFlow.section',
      children: replChildren,
    });
  }

  if (snapshot.timeline) {
    const tl = snapshot.timeline;
    const pass = tl.assertions?.pass ?? 0;
    const fail = tl.assertions?.fail ?? 0;
    const status = tl.status ?? (fail > 0 ? 'fail' : 'pass');
    const totalTx = Object.values(tl.cumulative?.datomic ?? {}).reduce(
      (sum, d) => sum + (d.delta || 0),
      0
    );
    const metaParts = [
      status.toUpperCase(),
      `${pass}✓${fail > 0 ? ` ${fail}✗` : ''}`,
      tl.totalMs !== undefined && tl.totalMs !== null ? `${tl.totalMs}ms` : '',
      totalTx > 0 ? `+${totalTx}tx` : '',
    ].filter(Boolean);

    const runChildren: StateFlowNodeSpec[] = [];

    // 1. Accumulated component data (persisted Datomic/Dynamo entities, Kafka messages, HTTP calls) + bound vars
    const compGroups = buildGroupedComponentNodes(
      tl.bindings,
      tl.activity,
      'timeline/bindings',
      tl.finalState?.systemKeys
    );
    if (compGroups.length > 0) {
      runChildren.push(...compGroups);
    }

    // 2. Accumulated World State (like Python Debugger "Variables")
    if (tl.finalState) {
      const worldChildren = buildWorldNodes(
        tl.finalState,
        'timeline/state',
        tl.cumulative?.datomic
      );
      if (worldChildren.length > 0) {
        runChildren.push({
          id: 'timeline/state',
          label: 'Accumulated State',
          description: `${tl.finalState.custom?.count ?? 0} user keys · ${
            tl.finalState.systemKeys?.length ?? 0
          } components`,
          icon: 'section-state',
          collapsible: compGroups.length > 0 ? 'collapsed' : 'expanded',
          contextValue: 'stateFlow.section',
          children: worldChildren,
        });
      }
    }

    // 3. Flow Stack & Mutations (like Python Debugger "Call Stack")
    const steps = (tl.steps ?? []).filter((s) => s.depth > 1 || (tl.steps?.length ?? 0) === 1);
    if (steps.length > 0) {
      runChildren.push({
        id: 'timeline/steps',
        label: `Flow Stack (${steps.length} steps)`,
        description: tl.bootMs ? `boot ${tl.bootMs}ms` : undefined,
        icon: 'section-steps',
        collapsible: 'expanded',
        contextValue: 'stateFlow.section',
        children: steps.map((step) => {
          const stepId = `timeline/step/${step.idx}`;
          const details = buildStepDetailNodes(step, stepId);
          const indent = '  '.repeat(Math.max(0, step.depth - 2));
          const hasFail = (step.matches ?? []).some((m) => !(m['ok?'] ?? m.ok));
          return {
            id: stepId,
            label: `${indent}${step.flow}`,
            description: summarizeStepBadge(step),
            tooltipHeader: step.flow,
            tooltipEdn: step.stateAfter?.edn ?? step.bindings?.edn,
            icon: hasFail ? 'match-fail' : 'step',
            collapsible: details.length > 0 ? (hasFail ? 'expanded' : 'collapsed') : 'none',
            contextValue: 'stateFlow.step',
            file: step.file ?? null,
            line: step.line ?? null,
            children: details.length > 0 ? details : undefined,
          };
        }),
      });
    }

    roots.push({
      id: 'timeline/root',
      label: tl.flow || 'Last defflow',
      description: metaParts.join(' · '),
      icon: status === 'pass' ? 'run-pass' : status === 'error' ? 'run-error' : 'run-fail',
      collapsible: 'expanded',
      contextValue: 'stateFlow.section',
      children: runChildren,
    });
  }

  return roots;
}
