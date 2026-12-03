export interface DatomicDatabaseSummary {
  id: string;
  label: string;
  shortKey?: string | null;
  source: 'live' | 'defflow' | 'repl' | string;
  t0: number;
  tLatest: number;
  txCount: number;
}

export interface DatomicStepPreset {
  id: string;
  label: string;
  tBefore: number;
  tAfter: number;
  delta: number;
  file?: string | null;
  line?: number | null;
}

export interface DatomicTransactionSummary {
  t: number;
  txInstant?: string | null;
  datomCount: number;
}

export interface DatomRow {
  e: string;
  entityLabel?: string | null;
  a: string;
  v: string;
  tx: number;
  added: boolean;
  txInstant?: string | null;
}

export interface EntityDiffRow {
  e: string;
  entityLabel?: string | null;
  prevE?: string | null;
  prevTx?: number | null;
  a: string;
  change: 'added' | 'modified' | 'retracted' | string;
  before?: string | null;
  after?: string | null;
  tx: number;
  txInstant?: string | null;
}

export interface UnchangedAttrRow {
  a: string;
  v: string;
}

export interface EntityDiffHunk {
  e: string;
  entityLabel?: string | null;
  prevE?: string | null;
  prevTx?: number | null;
  tx: number;
  txInstant?: string | null;
  changes: EntityDiffRow[];
  unchanged: UnchangedAttrRow[];
}

export interface BoundedRows<T> {
  rows: T[];
  total: number;
  truncated: number;
}

export interface DatomicSuggestedQuery {
  label: string;
  query: string;
}

export interface DatomicClauseStep {
  step: number;
  clause: string;
  index: string;
  strategy: string;
  warning: boolean;
  attrIdent?: string | null;
  schemaBadge?: string | null;
  vars: string[];
  boundVars: string[];
  rowCount?: number;
  deltaRows?: number;
  droppedToZero?: boolean;
  samples?: Array<Record<string, string>>;
  error?: string | null;
}

export interface DatomicProjectedCell {
  value: string;
  display: string;
  entityId?: string | null;
  entityLabel?: string | null;
}

export interface DatomicProjectedRow {
  diff: 'added' | 'removed' | 'unchanged' | string;
  cells: DatomicProjectedCell[];
}

export interface DatomicQueryProjection {
  ok: boolean;
  query: string;
  error?: string | null;
  columns?: string[];
  findMode?: string;
  elapsedMs?: number;
  clauses?: DatomicClauseStep[];
  totalRows?: number;
  truncatedRows?: number;
  diffCounts?: { added: number; removed: number; unchanged: number };
  rows?: DatomicProjectedRow[];
  matchedDatoms?: BoundedRows<DatomRow>;
}

export interface DatomicPanelSnapshot {
  available: boolean;
  reason?: string;
  databases?: DatomicDatabaseSummary[];
  selectedDb?: string;
  source?: string;
  t0?: number;
  tLatest?: number;
  tBefore?: number;
  tAfter?: number;
  tableTarget?: 'after' | 'before' | string;
  tPoints?: number[];
  transactions?: DatomicTransactionSummary[];
  presets?: DatomicStepPreset[];
  diffCounts?: { added: number; modified: number; retracted: number; unchanged?: number };
  entityHunks?: EntityDiffHunk[];
  entityDiffs?: BoundedRows<EntityDiffRow>;
  txDatoms?: BoundedRows<DatomRow>;
  datomsTable?: BoundedRows<DatomRow>;
  suggestedQueries?: DatomicSuggestedQuery[];
  queryProjection?: DatomicQueryProjection | null;
}

export interface DatomicQueryOptions {
  dbId?: string;
  presetId?: string;
  tBefore?: number;
  tAfter?: number;
  tableTarget?: 'after' | 'before';
  filter?: string;
  includeSchema?: boolean;
  includeTxMeta?: boolean;
  datalogQuery?: string;
  queryArgs?: string;
  maxRows?: number;
}

export interface InlineDiffSegments {
  prefix: string;
  beforeChanged: string;
  afterChanged: string;
  suffix: string;
}

function ednEscapeString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/**
 * Builds the zero-dependency Clojure expression evaluated over nREPL to query
 * `cljdev.datomic-inspector/query-snapshot-json`.
 */
export function buildDatomicQueryClj(opts: DatomicQueryOptions = {}, captureStar1 = false): string {
  const entries: string[] = [];
  if (opts.dbId) {
    entries.push(`:dbId "${ednEscapeString(opts.dbId)}"`);
  }
  if (typeof opts.tBefore === 'number' && Number.isFinite(opts.tBefore)) {
    entries.push(`:tBefore ${Math.trunc(opts.tBefore)}`);
  }
  if (typeof opts.tAfter === 'number' && Number.isFinite(opts.tAfter)) {
    entries.push(`:tAfter ${Math.trunc(opts.tAfter)}`);
  }
  if (opts.tableTarget === 'before' || opts.tableTarget === 'after') {
    entries.push(`:tableTarget "${opts.tableTarget}"`);
  }
  if (opts.filter && opts.filter.trim().length > 0) {
    entries.push(`:filter "${ednEscapeString(opts.filter.trim())}"`);
  }
  if (opts.includeSchema) {
    entries.push(':includeSchema true');
  }
  if (opts.includeTxMeta) {
    entries.push(':includeTxMeta true');
  }
  if (opts.datalogQuery && opts.datalogQuery.trim().length > 0) {
    entries.push(`:datalogQuery "${ednEscapeString(opts.datalogQuery.trim())}"`);
  }
  if (opts.queryArgs && opts.queryArgs.trim().length > 0) {
    entries.push(`:queryArgs "${ednEscapeString(opts.queryArgs.trim())}"`);
  }
  entries.push(`:maxRows ${opts.maxRows ?? 500}`);

  const star1Hook = captureStar1
    ? `(when-let [cap (when-let [ns-obj (find-ns 'cljdev.datomic-inspector)]
                        (ns-resolve ns-obj 'maybe-capture-star1!))]
         (cap *1))`
    : '';

  return `(try
  ${star1Hook}
  (if-let [q (try (requiring-resolve 'cljdev.datomic-inspector/query-snapshot-json)
                  (catch Throwable _ nil))]
    (q {${entries.join(' ')}})
    "{\\"available\\":false,\\"reason\\":\\"cljdev.datomic-inspector is not loaded in this REPL session yet.\\"}")
  (catch Throwable e
    (str "{\\"available\\":false,\\"reason\\":\\""
         (-> (.getMessage e) str (clojure.string/replace "\\"" "'"))
         "\\"}")))`;
}

/**
 * Parses an nREPL eval result string (which is EDN-quoted `"\"...\""` or raw JSON) into
 * a `DatomicPanelSnapshot`.
 */
export function parseDatomicSnapshotEvalResult(
  raw: string | undefined | null
): DatomicPanelSnapshot | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'nil' || trimmed === 'null') {
    return null;
  }
  try {
    const unwrapped = trimmed.startsWith('"') ? JSON.parse(trimmed) : trimmed;
    if (typeof unwrapped === 'string') {
      return JSON.parse(unwrapped) as DatomicPanelSnapshot;
    }
    if (unwrapped && typeof unwrapped === 'object') {
      return unwrapped as DatomicPanelSnapshot;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Extracts a Datalog query string (and optional literal `:in` args) from a Clojure
 * selection or form at cursor.
 */
export function extractDatalogQueryFromText(
  rawText: string | undefined | null
): { query: string; args?: string } | null {
  if (!rawText) {
    return null;
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.includes(':find') || /\(\s*(?:[\w.]+\/)?q\b/.test(trimmed)) {
    return { query: trimmed };
  }
  return null;
}

/**
 * Given full document text and a cursor offset, finds the smallest enclosing balanced
 * `[...]`, `{...}`, or `(d/q ...)` form containing `:find` or a `d/q` call.
 */
export function findEnclosingDatalogFormAtCursor(text: string, offset: number): string | null {
  if (!text || offset < 0 || offset > text.length) {
    return null;
  }
  const openChars = new Set(['[', '(', '{']);
  const closeMap: Record<string, string> = { '[': ']', '(': ')', '{': '}' };

  const extractBalanced = (startIdx: number): string | null => {
    const firstCh = text[startIdx];
    const targetClose = closeMap[firstCh];
    if (!targetClose) {
      return null;
    }
    const stack: string[] = [targetClose];
    let inString = false;
    let inComment = false;
    for (let i = startIdx + 1; i < text.length; i++) {
      const ch = text[i];
      if (inComment) {
        if (ch === '\n') {
          inComment = false;
        }
        continue;
      }
      if (inString) {
        if (ch === '\\') {
          i++;
          continue;
        }
        if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === ';') {
        inComment = true;
        continue;
      }
      if (ch === '"') {
        inString = true;
        continue;
      }
      if (openChars.has(ch)) {
        stack.push(closeMap[ch]);
      } else if (ch === stack[stack.length - 1]) {
        stack.pop();
        if (stack.length === 0) {
          return text.slice(startIdx, i + 1);
        }
      }
    }
    return null;
  };

  // Walk backward from cursor to find candidate opening brackets/parens that enclose `offset`
  const candidates: string[] = [];
  for (let pos = Math.min(offset, text.length - 1); pos >= 0; pos--) {
    const ch = text[pos];
    if (openChars.has(ch)) {
      const slice = extractBalanced(pos);
      if (
        slice &&
        pos + slice.length >= offset &&
        (slice.includes(':find') || /\(\s*(?:[\w.]+\/)?q\b/.test(slice))
      ) {
        const prefixQuote = pos > 0 && text[pos - 1] === "'" ? "'" : '';
        candidates.push(prefixQuote + slice);
        // If we found a `(d/q ...)` or `(q ...)` call, prefer it and stop
        if (/^\(\s*(?:[\w.]+\/)?q\b/.test(slice)) {
          return slice;
        }
      }
    }
  }
  return candidates[0] ?? null;
}

/**
 * Splits two EDN strings (`before` and `after`) into shared prefix, changed middle span,
 * and shared suffix for crisp inline diff highlighting.
 */
export function computeInlineDiffSegments(before: string, after: string): InlineDiffSegments {
  if (before === after) {
    return { prefix: before, beforeChanged: '', afterChanged: '', suffix: '' };
  }
  const minLen = Math.min(before.length, after.length);
  let p = 0;
  while (p < minLen && before.charCodeAt(p) === after.charCodeAt(p)) {
    p++;
  }
  let s = 0;
  const maxSuffix = minLen - p;
  while (
    s < maxSuffix &&
    before.charCodeAt(before.length - 1 - s) === after.charCodeAt(after.length - 1 - s)
  ) {
    s++;
  }
  return {
    prefix: before.slice(0, p),
    beforeChanged: before.slice(p, before.length - s),
    afterChanged: after.slice(p, after.length - s),
    suffix: s > 0 ? before.slice(before.length - s) : '',
  };
}

function compareEntityIds(a: string, b: string): number {
  if (a === b) {
    return 0;
  }
  if (a.length !== b.length && /^\d+$/.test(a) && /^\d+$/.test(b)) {
    return a.length - b.length;
  }
  return a.localeCompare(b);
}

export type SortColumn = 'e' | 'a' | 'v' | 'tx' | 'change';

export function sortDatomRows(rows: DatomRow[], col: SortColumn, asc = true): DatomRow[] {
  const dir = asc ? 1 : -1;
  return [...rows].sort((r1, r2) => {
    let cmp = 0;
    switch (col) {
      case 'e':
        cmp = compareEntityIds(r1.e, r2.e) || r1.a.localeCompare(r2.a) || r1.tx - r2.tx;
        break;
      case 'a':
        cmp = r1.a.localeCompare(r2.a) || compareEntityIds(r1.e, r2.e) || r1.tx - r2.tx;
        break;
      case 'v':
        cmp = r1.v.localeCompare(r2.v) || r1.a.localeCompare(r2.a);
        break;
      case 'tx':
        cmp = r1.tx - r2.tx || compareEntityIds(r1.e, r2.e) || r1.a.localeCompare(r2.a);
        break;
      default:
        cmp = compareEntityIds(r1.e, r2.e);
    }
    return cmp * dir;
  });
}

const CHANGE_RANK: Record<string, number> = {
  modified: 0,
  added: 1,
  retracted: 2,
};

export function sortEntityDiffRows(
  rows: EntityDiffRow[],
  col: SortColumn,
  asc = true
): EntityDiffRow[] {
  const dir = asc ? 1 : -1;
  return [...rows].sort((r1, r2) => {
    let cmp = 0;
    switch (col) {
      case 'change':
        cmp =
          (CHANGE_RANK[r1.change] ?? 9) - (CHANGE_RANK[r2.change] ?? 9) ||
          compareEntityIds(r1.e, r2.e) ||
          r1.a.localeCompare(r2.a);
        break;
      case 'e':
        cmp = compareEntityIds(r1.e, r2.e) || r1.a.localeCompare(r2.a) || r1.tx - r2.tx;
        break;
      case 'a':
        cmp = r1.a.localeCompare(r2.a) || compareEntityIds(r1.e, r2.e) || r1.tx - r2.tx;
        break;
      case 'tx':
        cmp = r1.tx - r2.tx || compareEntityIds(r1.e, r2.e) || r1.a.localeCompare(r2.a);
        break;
      case 'v':
        cmp = (r1.after ?? r1.before ?? '').localeCompare(r2.after ?? r2.before ?? '');
        break;
    }
    return cmp * dir;
  });
}
