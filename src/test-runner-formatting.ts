import * as cider from './nrepl/cider';
import * as string from './util/string';

const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*m/g;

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
      const headMatch = form.match(/^\(\s*([a-zA-Z0-9_?/-]+)/);
      const head = headMatch ? headMatch[1] : null;
      if (head === 'mismatch' || head === 'invalid-type') {
        const parts = splitListForms(form).slice(1);
        let expPart: string | null = null;
        let actPart: string | null = null;
        for (const sub of parts) {
          const sm = sub.match(/^\(\s*(expected|actual)(\s+)([\s\S]*)\)$/);
          if (sm && sm[1] === 'expected') {
            expPart = dedent(sm[3], sm[2]);
          }
          if (sm && sm[1] === 'actual') {
            actPart = dedent(sm[3], sm[2]);
          }
        }
        if (expPart !== null && actPart !== null) {
          out += side === 'expected' ? expPart : actPart;
          q = end;
          continue;
        }
      } else if (head === 'missing') {
        const parts = splitListForms(form).slice(1);
        if (parts.length >= 1) {
          out += side === 'expected' ? dedent(parts.join(' '), null) : '<missing>';
          q = end;
          continue;
        }
      } else if (head === 'unexpected') {
        const parts = splitListForms(form).slice(1);
        if (parts.length >= 1) {
          out += side === 'expected' ? '<unexpected>' : dedent(parts.join(' '), null);
          q = end;
          continue;
        }
      } else if (head === 'predicate' || head === 'failed-predicate') {
        const parts = splitListForms(form).slice(1);
        let actPart: string | null = null;
        const predParts: string[] = [];
        for (const sub of parts) {
          const sm = sub.match(/^\(\s*actual(\s+)([\s\S]*)\)$/);
          if (sm) {
            actPart = dedent(sm[2], sm[1]);
          } else {
            predParts.push(sub.trim());
          }
        }
        if (actPart !== null) {
          out += side === 'expected' ? `(${head} ${predParts.join(' ')})` : actPart;
          q = end;
          continue;
        }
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

const MATCHER_COMBINATORS_FORM_RE =
  /\((?:mismatch|missing|unexpected|invalid-type|predicate|failed-predicate)\b/;

export function cleanDiff(
  expectedRaw?: string,
  actualRaw?: string
): { expected: string; actual: string } {
  const exp = stripAnsi(expectedRaw).trim();
  const act = stripAnsi(actualRaw).trim();
  if (MATCHER_COMBINATORS_FORM_RE.test(act)) {
    return {
      expected: splitMatcherCombinatorsTree(act, 'expected').trim(),
      actual: splitMatcherCombinatorsTree(act, 'actual').trim(),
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

export function compactFailureOutput(result: cider.TestResult): string {
  const label = cleanStepLabel(result);
  const loc = cider.lineInformation(result);
  const lines = [`\x1b[31m✗ FAIL\x1b[0m \x1b[1m${label}\x1b[0m\x1b[90m${loc}\x1b[0m`];
  if (result.actual) {
    const actLines = String(result.actual).trim().split(/\r?\n/);
    if (actLines.length > 18) {
      const mismatchIdx = actLines.findIndex((x) => MATCHER_COMBINATORS_FORM_RE.test(x));
      if (mismatchIdx > 6) {
        lines.push(
          `  \x1b[90m… (${mismatchIdx} unchanged lines omitted — click failure on right for full side-by-side diff)\x1b[0m`
        );
        lines.push(
          ...actLines.slice(Math.max(0, mismatchIdx - 2), mismatchIdx + 14).map((x) => '  ' + x)
        );
      } else {
        lines.push(...actLines.slice(0, 18).map((x) => '  ' + x));
        lines.push(
          `  \x1b[90m… (${
            actLines.length - 18
          } more lines — click failure on right for full diff)\x1b[0m`
        );
      }
    } else {
      lines.push(...actLines.map((x) => '  ' + x));
    }
  }
  return lines.join('\n') + '\n';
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
