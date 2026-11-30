import * as cider from './nrepl/cider';
import * as string from './util/string';

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*m/g;
const MATCHER_COMBINATORS_HEADS = new Set([
  'mismatch',
  'missing',
  'unexpected',
  'invalid-type',
  'predicate',
  'failed-predicate',
]);
const MATCHER_COMBINATORS_FORM_RE =
  /\((?:mismatch|missing|unexpected|invalid-type|predicate|failed-predicate)\b/;
const GENERATED_TOKEN_RE =
  /(?:(?::[A-Za-z0-9_.-]+\/)?:?__generated[A-Za-z0-9_-]*|"__generated[^"]*")/g;
const GENERATED_KEY_RE = /^:(?:[A-Za-z0-9_.-]+\/)?__generated[A-Za-z0-9_-]*$/;
const GENERATED_VAL_RE =
  /^(?::(?:[A-Za-z0-9_.-]+\/)?__generated[A-Za-z0-9_-]*|"__generated[^"]*")$/;

export function stripAnsi(value: string | undefined | null): string {
  return typeof value === 'string' ? value.replace(ANSI_ESCAPE_RE, '') : '';
}

function readBalancedForm(str: string, pos: number): [string | null, number] {
  const n = str.length;
  while (pos < n && /[\s,]/.test(str[pos])) {
    pos++;
  }
  if (pos >= n) {
    return [null, pos];
  }
  const ch = str[pos];
  if (ch === '#') {
    let q = pos + 1;
    if (str[q] === '{') {
      const [inner, end] = readBalancedForm(str, q);
      return ['#' + (inner ?? ''), end];
    }
    if (str[q] === ':') {
      // Namespaced map literal: #:my.ns{:a 1 ...}
      while (q < n && !/[\s()[\]{}",;]/.test(str[q])) {
        q++;
      }
      const prefix = str.slice(pos, q);
      const [mapForm, end] = readBalancedForm(str, q);
      return [prefix + (mapForm ?? ''), end];
    }
    while (q < n && !/[\s()[\]{}",;]/.test(str[q])) {
      q++;
    }
    const tag = str.slice(pos, q);
    const [val, end] = readBalancedForm(str, q);
    return [tag + ' ' + (val ?? ''), end];
  }
  if (ch === '"') {
    let q = pos + 1;
    while (q < n) {
      if (str[q] === '\\') {
        q += 2;
        continue;
      }
      if (str[q] === '"') {
        return [str.slice(pos, q + 1), q + 1];
      }
      q++;
    }
    return [str.slice(pos), n];
  }
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
  if (pairs[ch]) {
    const close = pairs[ch];
    let q = pos + 1;
    let depth = 1;
    while (q < n && depth > 0) {
      const c = str[q];
      if (c === '"') {
        q++;
        while (q < n) {
          if (str[q] === '\\') {
            q += 2;
          } else if (str[q] === '"') {
            q++;
            break;
          } else {
            q++;
          }
        }
        continue;
      }
      if (c === ';') {
        while (q < n && str[q] !== '\n') {
          q++;
        }
        continue;
      }
      if (c === ch) {
        depth++;
      } else if (c === close) {
        depth--;
      }
      q++;
    }
    return [str.slice(pos, q), q];
  }
  let q = pos;
  while (q < n && !/[\s()[\]{}",;]/.test(str[q])) {
    q++;
  }
  return [str.slice(pos, q), q];
}

function splitListForms(listStr: string): string[] {
  const inner = listStr.slice(1, -1);
  const forms: string[] = [];
  let q = 0;
  while (q < inner.length) {
    while (q < inner.length && /[\s,]/.test(inner[q])) {
      q++;
    }
    if (q >= inner.length) {
      break;
    }
    const [form, next] = readBalancedForm(inner, q);
    if (form !== null) {
      forms.push(form);
    }
    if (next <= q) {
      break;
    }
    q = next;
  }
  return forms;
}

function dedent(body: string, leadWs: string | null): string {
  const lines = body.split('\n');
  if (lines.length <= 1) {
    return body.trim();
  }
  let base = 0;
  if (leadWs && leadWs.includes('\n')) {
    base = leadWs.slice(leadWs.lastIndexOf('\n') + 1).length;
  } else {
    const indents = lines
      .slice(1)
      .filter((x) => x.trim().length > 0)
      .map((x) => x.match(/^\s*/)[0].length);
    base = indents.length > 0 ? Math.min(...indents) : 0;
  }
  const pad = ' '.repeat(base);
  return [
    lines[0].trim(),
    ...lines.slice(1).map((x) => (x.startsWith(pad) ? x.slice(base) : x)),
  ].join('\n');
}

interface ParsedMarker {
  kind: 'mismatch' | 'missing' | 'unexpected' | 'invalid-type' | 'predicate' | 'failed-predicate';
  start: number;
  end: number;
  startLine: number;
  endLine: number;
  expected?: string;
  actual?: string;
}

function offsetToLine(lineStarts: number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(0, hi);
}

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      starts.push(i + 1);
    }
  }
  return starts;
}

function parseMarkerForm(form: string): Pick<ParsedMarker, 'kind' | 'expected' | 'actual'> | null {
  const headMatch = form.match(/^\(\s*([a-zA-Z0-9_?/-]+)/);
  const head = headMatch ? headMatch[1] : null;
  if (!head || !MATCHER_COMBINATORS_HEADS.has(head)) {
    return null;
  }
  const parts = splitListForms(form).slice(1);
  if (head === 'mismatch' || head === 'invalid-type') {
    let expPart: string | undefined;
    let actPart: string | undefined;
    for (const sub of parts) {
      const sm = sub.match(/^\(\s*(expected|actual)(\s+)([\s\S]*)\)$/);
      if (sm && sm[1] === 'expected') {
        expPart = dedent(sm[3], sm[2]);
      }
      if (sm && sm[1] === 'actual') {
        actPart = dedent(sm[3], sm[2]);
      }
    }
    if (expPart !== undefined && actPart !== undefined) {
      return { kind: head, expected: expPart, actual: actPart };
    }
  } else if (head === 'missing' && parts.length >= 1) {
    return { kind: 'missing', expected: dedent(parts.join(' '), null), actual: '<missing>' };
  } else if (head === 'unexpected' && parts.length >= 1) {
    return { kind: 'unexpected', expected: '<unexpected>', actual: dedent(parts.join(' '), null) };
  } else if (head === 'predicate' || head === 'failed-predicate') {
    let actPart: string | undefined;
    const predParts: string[] = [];
    for (const sub of parts) {
      const sm = sub.match(/^\(\s*actual(\s+)([\s\S]*)\)$/);
      if (sm) {
        actPart = dedent(sm[2], sm[1]);
      } else {
        predParts.push(sub.trim());
      }
    }
    if (actPart !== undefined) {
      return { kind: head, expected: `(${head} ${predParts.join(' ')})`, actual: actPart };
    }
  }
  return null;
}

function findMarkerSpans(text: string): ParsedMarker[] {
  const lineStarts = computeLineStarts(text);
  const markers: ParsedMarker[] = [];
  let q = 0;
  const n = text.length;
  while (q < n) {
    const c = text[q];
    if (c === '"') {
      const [, end] = readBalancedForm(text, q);
      q = end;
      continue;
    }
    if (c === ';') {
      while (q < n && text[q] !== '\n') {
        q++;
      }
      continue;
    }
    if (c === '(') {
      const [form, end] = readBalancedForm(text, q);
      if (form) {
        const parsed = parseMarkerForm(form);
        if (parsed) {
          markers.push({
            ...parsed,
            start: q,
            end,
            startLine: offsetToLine(lineStarts, q),
            endLine: offsetToLine(lineStarts, Math.max(q, end - 1)),
          });
          q = end;
          continue;
        }
      }
    }
    q++;
  }
  return markers;
}

function splitMatcherCombinatorsTree(text: string, side: 'expected' | 'actual'): string {
  let out = '';
  let q = 0;
  const n = text.length;
  while (q < n) {
    const c = text[q];
    if (c === '"') {
      const [s, end] = readBalancedForm(text, q);
      out += s ?? '';
      q = end;
      continue;
    }
    if (c === '(') {
      const [form, end] = readBalancedForm(text, q);
      if (!form) {
        break;
      }
      const parsed = parseMarkerForm(form);
      if (parsed) {
        out += side === 'expected' ? parsed.expected ?? '' : parsed.actual ?? '';
        q = end;
        continue;
      }
      out += '(' + splitMatcherCombinatorsTree(form.slice(1, -1), side) + ')';
      q = end;
      continue;
    }
    out += c;
    q++;
  }
  return out;
}

function mergeLineWindows(
  windows: [number, number][],
  totalLines: number,
  minGapToCollapse: number
): [number, number][] {
  if (windows.length === 0) {
    return [];
  }
  const sorted = windows
    .map(([a, b]): [number, number] => [Math.max(0, a), Math.min(totalLines - 1, b)])
    .sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [sorted[0]];
  for (let idx = 1; idx < sorted.length; idx++) {
    const prev = merged[merged.length - 1];
    const cur = sorted[idx];
    if (cur[0] <= prev[1] + minGapToCollapse) {
      prev[1] = Math.max(prev[1], cur[1]);
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

/**
 * Collapses long runs of unchanged lines outside +-contextLines of every mismatch marker
 * when the total structure exceeds maxLines, keeping every difference visible without scrolling.
 */
export function compactMatcherTreeForDiff(
  actClean: string,
  maxLines = 28,
  contextLines = 2
): string {
  const lines = actClean.split(/\r?\n/);
  if (lines.length <= maxLines) {
    return actClean;
  }
  const markers = findMarkerSpans(actClean);
  if (markers.length === 0) {
    return actClean;
  }
  const windows: [number, number][] = markers.map((m) => [
    m.startLine - contextLines,
    m.endLine + contextLines,
  ]);
  const merged = mergeLineWindows(windows, lines.length, 4);
  const out: string[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) {
      const skipped = start - cursor;
      if (skipped > 2) {
        out.push(`; … ${skipped} unchanged lines …`);
      } else {
        out.push(...lines.slice(cursor, start));
      }
    }
    out.push(...lines.slice(start, end + 1));
    cursor = end + 1;
  }
  if (cursor < lines.length) {
    const skipped = lines.length - cursor;
    if (skipped > 2) {
      out.push(`; … ${skipped} unchanged lines …`);
    } else {
      out.push(...lines.slice(cursor));
    }
  }
  return out.join('\n');
}

export function cleanDiff(
  expectedRaw?: string,
  actualRaw?: string
): { expected: string; actual: string } {
  const exp = stripAnsi(expectedRaw).trim();
  const act = stripAnsi(actualRaw).trim();
  if (MATCHER_COMBINATORS_FORM_RE.test(act)) {
    const compacted = compactMatcherTreeForDiff(act);
    return {
      expected: splitMatcherCombinatorsTree(compacted, 'expected').trim(),
      actual: splitMatcherCombinatorsTree(compacted, 'actual').trim(),
    };
  }
  if (act.startsWith('(not (=')) {
    const outer = splitListForms(act);
    if (outer.length === 2 && outer[1].startsWith('(=')) {
      const eq = splitListForms(outer[1]);
      if (eq.length === 3) {
        return { expected: eq[1].trim(), actual: eq[2].trim() };
      }
    }
  }
  return { expected: exp, actual: act };
}

export function cleanStepLabel(result: cider.TestResult): string {
  if (string.isNonEmptyString(result.context) && result.context !== 'false') {
    return result.context;
  }
  if (string.isNonEmptyString(result.message)) {
    let label = stripAnsi(result.message).trim().split(/\r?\n/).pop().trim();
    label = label.replace(/\s*->\s*\(cats\.core\/do-let\s+\.\.\.\)\s*$/, '');
    if (result.var && label.startsWith(`${result.var} -> `)) {
      label = label.slice(result.var.length + 4);
    }
    const parts = label.split(/\s*->\s*/).filter(Boolean);
    if (parts.length > 1) {
      const last = parts[parts.length - 1];
      if (/^match\?\s*\(/.test(last)) {
        label = `${parts[parts.length - 2]} — ${last}`;
      } else {
        label = parts.slice(-2).join(' → ');
      }
    }
    if (label) {
      return label.length > 95 ? label.slice(0, 92) + '…' : label;
    }
  }
  return 'assertion';
}

/**
 * Highlights the exact differing middle span of two single-line values that look alike
 * (e.g. `1000` vs `1000M`, `"strategy/monthly"` vs `:strategy/monthly`, look-alike UUIDs/dates).
 */
export function highlightInlineCharDiff(
  exp: string,
  act: string
): { expectedAnsi: string; actualAnsi: string } {
  if (exp.includes('\n') || act.includes('\n')) {
    return {
      expectedAnsi: `\x1b[1;32m${exp}\x1b[0m`,
      actualAnsi: `\x1b[1;31m${act}\x1b[0m`,
    };
  }
  let pre = 0;
  const minLen = Math.min(exp.length, act.length);
  while (pre < minLen && exp[pre] === act[pre]) {
    pre++;
  }
  let suf = 0;
  while (suf < minLen - pre && exp[exp.length - 1 - suf] === act[act.length - 1 - suf]) {
    suf++;
  }
  const hasSharedContext = pre + suf >= 3;
  if (!hasSharedContext) {
    return {
      expectedAnsi: `\x1b[1;32m${exp}\x1b[0m`,
      actualAnsi: `\x1b[1;31m${act}\x1b[0m`,
    };
  }
  const expMid = exp.slice(pre, exp.length - suf);
  const actMid = act.slice(pre, act.length - suf);
  const expPrefix = exp.slice(0, pre);
  const expSuffix = suf > 0 ? exp.slice(exp.length - suf) : '';
  const actPrefix = act.slice(0, pre);
  const actSuffix = suf > 0 ? act.slice(act.length - suf) : '';
  return {
    expectedAnsi:
      `\x1b[32m${expPrefix}` +
      (expMid ? `\x1b[1;7;32m${expMid}\x1b[0;32m` : '') +
      `${expSuffix}\x1b[0m`,
    actualAnsi:
      `\x1b[31m${actPrefix}` +
      (actMid ? `\x1b[1;7;31m${actMid}\x1b[0;31m` : '') +
      `${actSuffix}\x1b[0m`,
  };
}

function colorizeGeneratedContextLine(line: string): string {
  // Highlight generated keys/values in dim theme purple (\x1b[2;35m) — follows terminal.ansiMagenta.
  if (/__generated/.test(line)) {
    return `\x1b[2;35m${line}\x1b[0m`;
  }
  return `\x1b[90m${line}\x1b[0m`;
}

function formatMarkerBlockForTerminal(marker: ParsedMarker, indent: string): string[] {
  const pad = ' '.repeat(Math.min(indent.length, 16));
  if (marker.kind === 'mismatch' || marker.kind === 'invalid-type') {
    const exp = marker.expected ?? '';
    const act = marker.actual ?? '';
    const tag = marker.kind === 'invalid-type' ? 'TYPE MISMATCH' : 'MISMATCH';
    if (!exp.includes('\n') && !act.includes('\n')) {
      const { expectedAnsi, actualAnsi } = highlightInlineCharDiff(exp, act);
      return [
        `${pad}\x1b[1;43;30m ${tag} \x1b[0m`,
        `${pad}\x1b[1;32m- expected:\x1b[0m ${expectedAnsi}`,
        `${pad}\x1b[1;31m+ actual:  \x1b[0m ${actualAnsi}`,
      ];
    }
    return [
      `${pad}\x1b[1;43;30m ${tag} \x1b[0m`,
      ...exp
        .split('\n')
        .map((l, idx) =>
          idx === 0
            ? `${pad}\x1b[1;32m- expected:\x1b[0m \x1b[32m${l}\x1b[0m`
            : `${pad}            \x1b[32m${l}\x1b[0m`
        ),
      ...act
        .split('\n')
        .map((l, idx) =>
          idx === 0
            ? `${pad}\x1b[1;31m+ actual:  \x1b[0m \x1b[31m${l}\x1b[0m`
            : `${pad}            \x1b[31m${l}\x1b[0m`
        ),
    ];
  }
  if (marker.kind === 'missing') {
    const expLines = (marker.expected ?? '').split('\n');
    return [
      `${pad}\x1b[1;43;30m MISSING \x1b[0m`,
      ...expLines.map((l) => `${pad}\x1b[1;33m- ${l}\x1b[0m`),
    ];
  }
  if (marker.kind === 'unexpected') {
    const actLines = (marker.actual ?? '').split('\n');
    return [
      `${pad}\x1b[1;41;97m UNEXPECTED \x1b[0m`,
      ...actLines.map((l) => `${pad}\x1b[1;31m+ ${l}\x1b[0m`),
    ];
  }
  return [
    `${pad}\x1b[1;43;30m PREDICATE \x1b[0m`,
    `${pad}\x1b[1;32m- expected:\x1b[0m \x1b[32m${marker.expected ?? ''}\x1b[0m`,
    `${pad}\x1b[1;31m+ actual:  \x1b[0m \x1b[31m${marker.actual ?? ''}\x1b[0m`,
  ];
}

export function compactFailureOutput(result: cider.TestResult): string {
  const label = cleanStepLabel(result);
  const loc = cider.lineInformation(result);
  const out: string[] = [`\x1b[1;31m✗ FAIL\x1b[0m \x1b[1m${label}\x1b[0m\x1b[90m${loc}\x1b[0m`];

  const actClean = stripAnsi(result.actual).trim();
  if (!actClean) {
    return out.join('\n') + '\n';
  }

  const markers = findMarkerSpans(actClean);
  if (markers.length === 0) {
    const { expected, actual } = cleanDiff(result.expected, result.actual);
    if (expected && actual && expected !== actual) {
      const { expectedAnsi, actualAnsi } = highlightInlineCharDiff(expected, actual);
      out.push(`  \x1b[1;32m- expected:\x1b[0m ${expectedAnsi}`);
      out.push(`  \x1b[1;31m+ actual:  \x1b[0m ${actualAnsi}`);
    } else {
      const actLines = actClean.split(/\r?\n/);
      out.push(...actLines.slice(0, 18).map((l) => '  ' + colorizeGeneratedContextLine(l)));
      if (actLines.length > 18) {
        out.push(
          `  \x1b[90m… (${
            actLines.length - 18
          } more lines — click failure on right for full diff)\x1b[0m`
        );
      }
    }
    return out.join('\n') + '\n';
  }

  const lines = actClean.split(/\r?\n/);
  const markerByStartLine = new Map<number, ParsedMarker[]>();
  for (const m of markers) {
    const list = markerByStartLine.get(m.startLine) ?? [];
    list.push(m);
    markerByStartLine.set(m.startLine, list);
  }

  const windows: [number, number][] = markers.map((m) => [m.startLine - 1, m.endLine + 1]);
  const merged = mergeLineWindows(windows, lines.length, 3);
  let cursor = 0;

  for (const [start, end] of merged) {
    if (start > cursor) {
      const skipped = start - cursor;
      out.push(`  \x1b[90m… (${skipped} unchanged lines omitted)\x1b[0m`);
    }
    let ln = start;
    while (ln <= end) {
      const lineMarkers = markerByStartLine.get(ln);
      if (lineMarkers && lineMarkers.length > 0) {
        const lineText = lines[ln];
        const indent = lineText.match(/^\s*/)?.[0] ?? '';
        // If there is a leading map key on the same line (e.g. `:credit/principal (unexpected 1000M)`),
        // print the key prefix cleanly right above the highlighted marker block.
        const firstMarkerPrefix = lineText.slice(0, lineText.indexOf('(')).trim();
        if (firstMarkerPrefix) {
          out.push(`  ${indent}\x1b[1m${firstMarkerPrefix}\x1b[0m`);
        }
        let maxEndLine = ln;
        for (const m of lineMarkers) {
          out.push(...formatMarkerBlockForTerminal(m, '  ' + indent));
          if (m.endLine > maxEndLine) {
            maxEndLine = m.endLine;
          }
        }
        ln = maxEndLine + 1;
      } else {
        out.push('  ' + colorizeGeneratedContextLine(lines[ln]));
        ln++;
      }
    }
    cursor = end + 1;
  }

  if (cursor < lines.length) {
    const skipped = lines.length - cursor;
    out.push(`  \x1b[90m… (${skipped} unchanged lines omitted)\x1b[0m`);
  }

  return out.join('\n') + '\n';
}

export interface TextSpan {
  start: number;
  end: number;
}

/**
 * Finds character spans of generated properties (`:__generated*`, `"__generated*"`) in Clojure
 * data output (including key+value pairs when either the key or value is generated) so editors
 * can render them in a distinct theme-aware color (e.g. terminal.ansiMagenta / dark purple).
 */
export function findGeneratedPropertySpans(text: string): TextSpan[] {
  if (!text || !text.includes('__generated')) {
    return [];
  }
  const spans: TextSpan[] = [];
  let q = 0;
  const n = text.length;

  while (q < n) {
    const c = text[q];
    if (c === ';') {
      while (q < n && text[q] !== '\n') {
        q++;
      }
      continue;
    }
    if (c === ':') {
      const keyStart = q;
      const [keyToken, afterKey] = readBalancedForm(text, q);
      if (keyToken) {
        if (GENERATED_KEY_RE.test(keyToken)) {
          // Generated key -> highlight both the key and its entire balanced value!
          const [valForm, afterVal] = readBalancedForm(text, afterKey);
          spans.push({ start: keyStart, end: valForm ? afterVal : afterKey });
          q = valForm ? afterVal : afterKey;
          continue;
        }
        // Regular map key -> check if its immediate value is a generated literal token
        let ws = afterKey;
        while (ws < n && /[\s,]/.test(text[ws])) {
          ws++;
        }
        const [valForm, afterVal] = readBalancedForm(text, ws);
        if (valForm && GENERATED_VAL_RE.test(valForm)) {
          spans.push({ start: keyStart, end: afterVal });
          q = afterVal;
          continue;
        }
        q = afterKey;
        continue;
      }
    }
    if (c === '"') {
      const strStart = q;
      const [strToken, afterStr] = readBalancedForm(text, q);
      if (strToken && GENERATED_VAL_RE.test(strToken)) {
        spans.push({ start: strStart, end: afterStr });
      }
      q = afterStr;
      continue;
    }
    q++;
  }

  // Catch any standalone generated token that wasn't already covered above.
  GENERATED_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = GENERATED_TOKEN_RE.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (!spans.some((sp) => s >= sp.start && e <= sp.end)) {
      spans.push({ start: s, end: e });
    }
  }

  return spans.sort((a, b) => a.start - b.start);
}

export function colorizeTimelineLine(line: string): string {
  if (/\x1b\[/.test(line)) {
    return line;
  }
  if (/^\s*═══.*FAIL/.test(line)) {
    return `\x1b[1;31m${line}\x1b[0m`;
  }
  if (/^\s*═══.*PASS/.test(line)) {
    return `\x1b[1;32m${line}\x1b[0m`;
  }
  if (/^\s*═══/.test(line)) {
    return `\x1b[1;36m${line}\x1b[0m`;
  }
  if (/^\s*✗/.test(line)) {
    return `\x1b[31m${line}\x1b[0m`;
  }
  if (/^\s*✓/.test(line)) {
    return `\x1b[32m${line}\x1b[0m`;
  }
  if (/^\s*│\s*(?:datomic|events|clock):/.test(line)) {
    return `\x1b[90m${line.replace(/(HTTP -> [45]\d\d)/g, '\x1b[33m$1\x1b[90m')}\x1b[0m`;
  }
  if (/^\s*▸/.test(line)) {
    return line.replace(
      /^(\s*▸\s*)(.*?)(\s+\([^)]+:\d+\))?$/,
      (_m, prefix: string, title: string, loc?: string) =>
        `${prefix}\x1b[1m${title}\x1b[0m${loc ? `\x1b[90m${loc}\x1b[0m` : ''}`
    );
  }
  return line;
}

export interface DiscoveredFlow {
  name: string;
  line: number;
  endCol: number;
  metaTags: string[];
}

const NS_FORM_RE = /\(\s*ns\s+(?:(?:\^\{[^}]*\}|\^[^\s(]+)\s+)*([A-Za-z0-9*+!_?.-]+)/;
const DEFFLOW_LINE_RE =
  /^\((?:[A-Za-z0-9_.-]+\/)?defflow[A-Za-z0-9_*+!?-]*\s+((?:(?:\^\{[^}]*\}|\^[^\s(]+)\s+)*)([A-Za-z0-9*+!_?-]+)/;

function extractMetaKeywords(metaPrefix: string): string[] {
  if (!metaPrefix) {
    return [];
  }
  const tags = new Set<string>();
  const singleRe = /\^:([A-Za-z0-9*+!_?./-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = singleRe.exec(metaPrefix)) !== null) {
    tags.add(m[1]);
  }
  const mapRe = /\^\{([^}]*)\}/g;
  while ((m = mapRe.exec(metaPrefix)) !== null) {
    const body = m[1];
    const kvRe = /:([A-Za-z0-9*+!_?./-]+)\s+([^\s,}]+)/g;
    let km: RegExpExecArray | null;
    while ((km = kvRe.exec(body)) !== null) {
      if (km[2] === 'true') {
        tags.add(km[1]);
      }
    }
  }
  return Array.from(tags);
}

export function parseDefflowLocations(
  text: string
): { ns: string; flows: DiscoveredFlow[] } | null {
  if (!text || !/\bdefflow/.test(text)) {
    return null;
  }
  const nsMatch = text.match(NS_FORM_RE);
  if (!nsMatch) {
    return null;
  }
  const lines = text.split(/\r?\n/);
  const flows: DiscoveredFlow[] = [];
  for (let ln = 0; ln < lines.length; ln++) {
    const match = lines[ln].match(DEFFLOW_LINE_RE);
    if (match) {
      flows.push({
        name: match[2],
        line: ln,
        endCol: lines[ln].length,
        metaTags: extractMetaKeywords(match[1]),
      });
    }
  }
  return { ns: nsMatch[1], flows };
}

const SUITE_GROUP_PATH_RE = /(?:^|\/)test\/(unit|integration|acceptance|e2e|contract)\//i;

export function inferSuiteGroup(uriPath: string | undefined, nsName?: string): string | null {
  if (uriPath) {
    const normalized = uriPath.replace(/\\/g, '/');
    const match = normalized.match(SUITE_GROUP_PATH_RE);
    if (match) {
      return match[1].toLowerCase();
    }
    if (/\/(?:product|eng)_acceptance_tests\//i.test(normalized)) {
      return 'acceptance';
    }
  }
  if (nsName && nsName.startsWith('integration.')) {
    return 'integration';
  }
  return null;
}

export function inferTestTags(
  uriPath: string | undefined,
  nsName: string,
  kind: 'deftest' | 'defflow',
  metaTags: string[] = []
): string[] {
  const tags = new Set<string>([kind]);
  const group = inferSuiteGroup(uriPath, nsName);
  if (group) {
    tags.add(group);
  }
  for (const t of metaTags) {
    if (t) {
      tags.add(t);
    }
  }
  return Array.from(tags);
}
