export interface NsHeaderLocation {
  ns: string;
  line: number;
  character: number;
}

export interface ParsedNamespaceQuery {
  nsQuery: string;
  varQuery?: string;
  leadingQuote: string;
  trailingExt: string;
}

export interface DefLocation {
  name: string;
  line: number;
  character: number;
}

const NON_CLOJURE_EXTENSIONS = new Set([
  'edn',
  'json',
  'jsonc',
  'md',
  'txt',
  'yaml',
  'yml',
  'toml',
  'xml',
  'html',
  'css',
  'scss',
  'js',
  'jsx',
  'ts',
  'tsx',
  'py',
  'rb',
  'go',
  'java',
  'scala',
  'kt',
  'rs',
  'sh',
  'bash',
  'zsh',
  'fish',
  'sql',
  'lock',
  'png',
  'svg',
  'gitignore',
]);

const KNOWN_SOURCE_ROOTS = [
  'test/integration/',
  'test/unit/',
  'test/acceptance/',
  'test/architecture_fitness/',
  'src/clj/',
  'src/cljc/',
  'src/cljs/',
  'src/',
  'test/',
  'dev/',
];

function isWhitespaceOrComma(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === ',';
}

function isSymTerminator(ch: string): boolean {
  return (
    isWhitespaceOrComma(ch) ||
    ch === '(' ||
    ch === ')' ||
    ch === '[' ||
    ch === ']' ||
    ch === '{' ||
    ch === '}' ||
    ch === '"' ||
    ch === ';'
  );
}

function skipBalancedForm(text: string, start: number): number {
  const len = text.length;
  let i = start;
  const open = text[i];
  if (open === '"') {
    i++;
    while (i < len) {
      if (text[i] === '\\') {
        i += 2;
        continue;
      }
      if (text[i] === '"') {
        return i + 1;
      }
      i++;
    }
    return len;
  }
  if (open === '(' || open === '[' || open === '{') {
    const close = open === '(' ? ')' : open === '[' ? ']' : '}';
    let depth = 1;
    i++;
    while (i < len && depth > 0) {
      const c = text[i];
      if (c === ';') {
        while (i < len && text[i] !== '\n') {
          i++;
        }
        continue;
      }
      if (c === '"') {
        i = skipBalancedForm(text, i);
        continue;
      }
      if (c === open) {
        depth++;
      } else if (c === close) {
        depth--;
      }
      i++;
    }
    return i;
  }
  while (i < len && !isSymTerminator(text[i])) {
    i++;
  }
  return i;
}

function offsetToLineChar(text: string, offset: number): { line: number; character: number } {
  let line = 0;
  let lastNewline = -1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) {
    if (text[i] === '\n') {
      line++;
      lastNewline = i;
    }
  }
  return { line, character: end - (lastNewline + 1) };
}

/**
 * Extracts the namespace symbol and 0-based line/character from the top-level `(ns ...)` form.
 */
export function extractNamespaceFromSource(sourceHead: string): NsHeaderLocation | undefined {
  const len = sourceHead.length;
  let i = 0;

  while (i < len) {
    const ch = sourceHead[i];
    if (isWhitespaceOrComma(ch)) {
      i++;
      continue;
    }
    if (ch === ';') {
      while (i < len && sourceHead[i] !== '\n') {
        i++;
      }
      continue;
    }
    if (ch === '#' && sourceHead[i + 1] === '_') {
      i += 2;
      while (i < len && isWhitespaceOrComma(sourceHead[i])) {
        i++;
      }
      i = skipBalancedForm(sourceHead, i);
      continue;
    }
    if (ch === '(') {
      let j = i + 1;
      while (j < len && isWhitespaceOrComma(sourceHead[j])) {
        j++;
      }
      if (
        sourceHead[j] === 'n' &&
        sourceHead[j + 1] === 's' &&
        (j + 2 >= len || isSymTerminator(sourceHead[j + 2]))
      ) {
        j += 2;
        while (j < len) {
          while (j < len && isWhitespaceOrComma(sourceHead[j])) {
            j++;
          }
          if (j >= len || sourceHead[j] === ')') {
            break;
          }
          if (sourceHead[j] === ';') {
            while (j < len && sourceHead[j] !== '\n') {
              j++;
            }
            continue;
          }
          if (sourceHead[j] === '^') {
            j++;
            while (j < len && isWhitespaceOrComma(sourceHead[j])) {
              j++;
            }
            j = skipBalancedForm(sourceHead, j);
            continue;
          }
          if (sourceHead[j] === '#' && sourceHead[j + 1] === '_') {
            j += 2;
            while (j < len && isWhitespaceOrComma(sourceHead[j])) {
              j++;
            }
            j = skipBalancedForm(sourceHead, j);
            continue;
          }
          if (
            sourceHead[j] === '"' ||
            sourceHead[j] === '{' ||
            sourceHead[j] === '(' ||
            sourceHead[j] === '['
          ) {
            break;
          }
          const symStart = j;
          while (j < len && !isSymTerminator(sourceHead[j])) {
            j++;
          }
          const ns = sourceHead.slice(symStart, j);
          if (ns && !ns.startsWith(':')) {
            const pos = offsetToLineChar(sourceHead, symStart);
            return { ns, line: pos.line, character: pos.character };
          }
          break;
        }
      }
      i = skipBalancedForm(sourceHead, i);
      continue;
    }
    i = skipBalancedForm(sourceHead, i);
  }
  return undefined;
}

/**
 * Fallback namespace derivation from a workspace-relative path when a file lacks an `(ns ...)` header.
 */
export function inferNamespaceFromRelativePath(relPath: string): string | undefined {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const extMatch = normalized.match(/\.(clj|cljc|cljs)$/);
  if (!extMatch) {
    return undefined;
  }
  let withoutExt = normalized.slice(0, -extMatch[0].length);

  // Strip optional MST `repositories/<service>/` prefix first
  const repoPrefix = withoutExt.match(/^repositories\/[^/]+\/(.+)$/);
  if (repoPrefix) {
    withoutExt = repoPrefix[1];
  }

  for (const root of KNOWN_SOURCE_ROOTS) {
    if (withoutExt.startsWith(root)) {
      withoutExt = withoutExt.slice(root.length);
      break;
    }
  }

  if (!withoutExt || withoutExt.includes(' ')) {
    return undefined;
  }
  return withoutExt.replace(/\//g, '.').replace(/_/g, '-');
}

/**
 * Determines whether a Quick Open (`Cmd+P`) / workspace symbol query is searching for a Clojure
 * namespace (e.g. `integration.account-event.successful-account-event-test`, `account-event.foo`,
 * `successful-account-event-test`, or `my.ns/my-var`) rather than an ordinary filename/path.
 */
export function parseNamespaceQuery(rawQuery: string): ParsedNamespaceQuery | undefined {
  if (!rawQuery) {
    return undefined;
  }
  const trimmed = rawQuery.trim();
  if (!trimmed || trimmed.includes('_') || trimmed.includes('\\')) {
    return undefined;
  }

  let leadingQuote = '';
  let rest = trimmed;
  if (rest.startsWith("#'")) {
    leadingQuote = "#'";
    rest = rest.slice(2);
  } else if (rest.startsWith("'")) {
    leadingQuote = "'";
    rest = rest.slice(1);
  }

  let trailingExt = '';
  const cljExtMatch = rest.match(/\.(clj|cljc|cljs)$/i);
  if (cljExtMatch) {
    trailingExt = cljExtMatch[0];
    rest = rest.slice(0, -trailingExt.length);
  } else {
    const otherExtMatch = rest.match(/^[^.]+(?:\.([a-z0-9]{1,8}))$/i);
    if (otherExtMatch && NON_CLOJURE_EXTENSIONS.has(otherExtMatch[1].toLowerCase())) {
      return undefined;
    }
  }

  // Allow at most a single `/` for var-qualified `my.namespace/some-var` lookups;
  // multi-slash inputs like `test/integration/foo` are directory paths handled by file search.
  const slashIdx = rest.indexOf('/');
  let nsPart = rest;
  let varQuery: string | undefined;
  if (slashIdx !== -1) {
    if (rest.indexOf('/', slashIdx + 1) !== -1 || slashIdx === 0) {
      return undefined;
    }
    nsPart = rest.slice(0, slashIdx);
    varQuery = rest.slice(slashIdx + 1);
    if (!nsPart.includes('.') && !nsPart.includes('-')) {
      return undefined;
    }
  }

  if (!nsPart.includes('.') && !nsPart.includes('-')) {
    return undefined;
  }

  return {
    nsQuery: nsPart,
    varQuery,
    leadingQuote,
    trailingExt,
  };
}

/**
 * Scores `queryLower` as a subsequence of `candidateLower` (lower score = better rank; null = no match).
 */
export function scoreNamespaceCandidate(queryLower: string, candidateLower: string): number | null {
  if (!queryLower) {
    return 100;
  }
  if (candidateLower === queryLower) {
    return 0;
  }
  if (candidateLower.endsWith('.' + queryLower) || candidateLower.startsWith(queryLower + '.')) {
    return 1;
  }
  if (candidateLower.startsWith(queryLower)) {
    return 2;
  }
  const subIdx = candidateLower.indexOf(queryLower);
  if (subIdx !== -1) {
    const prev = subIdx > 0 ? candidateLower[subIdx - 1] : '.';
    return prev === '.' || prev === '-' ? 3 : 4;
  }

  // Fuzzy character subsequence check with boundary bonus
  let qi = 0;
  let boundaryHits = 0;
  for (let ci = 0; ci < candidateLower.length && qi < queryLower.length; ci++) {
    if (candidateLower[ci] === queryLower[qi]) {
      if (ci === 0 || candidateLower[ci - 1] === '.' || candidateLower[ci - 1] === '-') {
        boundaryHits++;
      }
      qi++;
    }
  }
  if (qi < queryLower.length) {
    return null;
  }
  return 10 + (candidateLower.length - boundaryHits);
}

export function rankNamespaceEntries<T extends { ns: string; nsLower: string }>(
  entries: Iterable<T>,
  nsQuery: string,
  limit = 60
): T[] {
  const tokens = nsQuery.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return [];
  }

  const scored: Array<{ entry: T; score: number }> = [];
  for (const entry of entries) {
    let totalScore = 0;
    let matchedAll = true;
    for (const tok of tokens) {
      const s = scoreNamespaceCandidate(tok, entry.nsLower);
      if (s === null) {
        matchedAll = false;
        break;
      }
      totalScore += s;
    }
    if (matchedAll) {
      scored.push({ entry, score: totalScore });
    }
  }

  scored.sort(
    (a, b) =>
      a.score - b.score ||
      a.entry.ns.length - b.entry.ns.length ||
      a.entry.ns.localeCompare(b.entry.ns)
  );
  return scored.slice(0, limit).map((s) => s.entry);
}

const DEF_HEAD_RE =
  /\(\s*(?:[\w.*+-]+\/)?(?:defn-?|def|deftest|defflow(?:-[\w-]+)?|defmacro|defmulti|defonce|defprotocol|defrecord|deftype)\b/g;

/**
 * Scans a Clojure source file for top-level `def*` / `deftest` / `defflow` definitions matching `varQuery`.
 */
export function findTopLevelDefLocations(
  source: string,
  varQuery: string,
  limit = 10
): DefLocation[] {
  const results: DefLocation[] = [];
  const qLower = varQuery.toLowerCase();
  DEF_HEAD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = DEF_HEAD_RE.exec(source)) !== null) {
    const formStart = m.index;
    // Only consider top-level or column-0..2 forms for speed & accuracy
    if (formStart > 0 && source[formStart - 1] !== '\n' && source[formStart - 1] !== '\r') {
      continue;
    }
    let j = formStart + m[0].length;
    const len = source.length;
    while (j < len) {
      while (j < len && isWhitespaceOrComma(source[j])) {
        j++;
      }
      if (source[j] === '^') {
        j++;
        while (j < len && isWhitespaceOrComma(source[j])) {
          j++;
        }
        j = skipBalancedForm(source, j);
        continue;
      }
      break;
    }
    const symStart = j;
    while (j < len && !isSymTerminator(source[j])) {
      j++;
    }
    const symName = source.slice(symStart, j);
    if (!symName || symName.startsWith(':')) {
      continue;
    }
    if (!qLower || scoreNamespaceCandidate(qLower, symName.toLowerCase()) !== null) {
      const pos = offsetToLineChar(source, symStart);
      results.push({ name: symName, line: pos.line, character: pos.character });
      if (results.length >= limit) {
        break;
      }
    }
  }
  return results;
}
