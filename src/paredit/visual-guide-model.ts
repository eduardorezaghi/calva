export type OsProfile = 'mac' | 'win' | 'linux' | 'emacs';

export type PareditCategoryId =
  | 'all'
  | 'essential'
  | 'slurp-barf'
  | 'depth-split'
  | 'wrap-rewrap'
  | 'navigation'
  | 'selection'
  | 'kill-delete';

export interface PareditCategoryMeta {
  id: PareditCategoryId;
  label: string;
  badge: string;
  description: string;
}

export interface PareditStepFrame {
  label: string;
  /**
   * Code state using `|` for the cursor position, or `«...»` for an active selection range.
   */
  code: string;
  note?: string;
}

export interface PareditShortcutMap {
  mac: string;
  win: string;
  linux: string;
  /** Canonical Taylor R. Campbell `paredit.el` v26 / Emacs CIDER binding */
  emacs: string;
  /** Canonical `paredit.el` v26 command symbol */
  emacsFn: string;
}

export interface PareditGuideEntry {
  id: string;
  command: string;
  commandArgs?: string;
  title: string;
  category: Exclude<PareditCategoryId, 'all' | 'essential'>;
  essential?: boolean;
  gif: string;
  secondaryGif?: string;
  summary: string;
  shortcuts: PareditShortcutMap;
  /**
   * Animated Before -> Keypress -> After frames (from joelittlejohn/paredit-cheatsheet & paredit.el v26).
   */
  steps: PareditStepFrame[];
  /**
   * Practice snippet with `|` (cursor) or `«...»` (selection) for the live Sandbox button.
   */
  sandboxSnippet: string;
}

export interface KeyCapToken {
  glyph: string;
  label: string;
  isModifier: boolean;
}

export interface KeyChordSequence {
  raw: string;
  chords: KeyCapToken[][];
}

export const PAREDIT_CATEGORIES: PareditCategoryMeta[] = [
  {
    id: 'all',
    label: 'All Commands',
    badge: '46',
    description: 'Complete visual reference across Calva Paredit, paredit-cheatsheet & paredit.el v26.',
  },
  {
    id: 'essential',
    label: '★ Top 10 Essentials',
    badge: '10',
    description: 'The highest-leverage structural editing shortcuts to master first.',
  },
  {
    id: 'slurp-barf',
    label: 'Slurp & Barf',
    badge: '6',
    description: 'Pull adjacent forms into a list/vector/map/string or push them out.',
  },
  {
    id: 'depth-split',
    label: 'Splice, Split, Join & Raise',
    badge: '9',
    description: 'Change nesting depth: unwrap brackets, split/join forms, raise, convolute & transpose.',
  },
  {
    id: 'wrap-rewrap',
    label: 'Wrap & Rewrap () [] {} ""',
    badge: '10',
    description: 'Enclose expressions in parens, vectors, maps, sets, or quotes — or swap bracket types.',
  },
  {
    id: 'navigation',
    label: 'Structural Navigation',
    badge: '13',
    description: 'Jump across whole s-expressions, dive into/out of lists, and drag forms or pairs.',
  },
  {
    id: 'selection',
    label: 'Structural Selection',
    badge: '11',
    description: 'Grow/shrink selection by s-expression, select top-level defun, or select across lists.',
  },
  {
    id: 'kill-delete',
    label: 'Kill & Strict Delete',
    badge: '12',
    description: 'Balanced deletion and structural cutting that never leaves unmatched brackets.',
  },
];

export const PAREDIT_GUIDE_ENTRIES: PareditGuideEntry[] = [
  // ── SLURP & BARF ──────────────────────────────────────────────────────────
  {
    id: 'slurp-forward',
    command: 'paredit.slurpSexpForward',
    title: 'Slurp Forward',
    category: 'slurp-barf',
    essential: true,
    gif: 'slurp-forward.gif',
    summary:
      'Moves the closing bracket forward past the next expression, pulling it inside the current form.',
    shortcuts: {
      mac: 'ctrl+alt+right',
      win: 'ctrl+alt+right',
      linux: 'ctrl+alt+.',
      emacs: 'C-)  /  C-<right>',
      emacsFn: 'paredit-forward-slurp-sexp',
    },
    steps: [
      { label: 'Before', code: '(foo (bar |baz) quux zot)' },
      { label: 'After 1×', code: '(foo (bar |baz quux) zot)' },
      { label: 'After 2×', code: '(foo (bar |baz quux zot))' },
    ],
    sandboxSnippet: '(foo (bar |baz) quux zot)',
  },
  {
    id: 'barf-forward',
    command: 'paredit.barfSexpForward',
    title: 'Barf Forward',
    category: 'slurp-barf',
    essential: true,
    gif: 'barf-forward.gif',
    summary:
      'Moves the closing bracket backward past the last element of the current form, pushing it out.',
    shortcuts: {
      mac: 'ctrl+alt+left',
      win: 'ctrl+alt+left',
      linux: 'ctrl+alt+,',
      emacs: 'C-}  /  C-<left>',
      emacsFn: 'paredit-forward-barf-sexp',
    },
    steps: [
      { label: 'Before', code: '(foo (bar |baz quux) zot)' },
      { label: 'After 1×', code: '(foo (bar |baz) quux zot)' },
      { label: 'After 2×', code: '(foo (bar|) baz quux zot)' },
    ],
    sandboxSnippet: '(foo (bar |baz quux) zot)',
  },
  {
    id: 'slurp-backward',
    command: 'paredit.slurpSexpBackward',
    title: 'Slurp Backward',
    category: 'slurp-barf',
    gif: 'slurp-backward.gif',
    summary:
      'Moves the opening bracket backward past the preceding expression, pulling it into the front of the form.',
    shortcuts: {
      mac: 'ctrl+alt+shift+left',
      win: 'ctrl+alt+shift+left',
      linux: 'ctrl+alt+shift+left',
      emacs: 'C-(  /  C-M-<left>',
      emacsFn: 'paredit-backward-slurp-sexp',
    },
    steps: [
      { label: 'Before', code: '(foo bar (baz| quux) zot)' },
      { label: 'After 1×', code: '(foo (bar baz| quux) zot)' },
      { label: 'After 2×', code: '((foo bar baz| quux) zot)' },
    ],
    sandboxSnippet: '(foo bar (baz| quux) zot)',
  },
  {
    id: 'barf-backward',
    command: 'paredit.barfSexpBackward',
    title: 'Barf Backward',
    category: 'slurp-barf',
    gif: 'barf-backward.gif',
    summary:
      'Moves the opening bracket forward past the first element of the current form, ejecting it to the left.',
    shortcuts: {
      mac: 'ctrl+alt+shift+right',
      win: 'ctrl+alt+shift+right',
      linux: 'ctrl+alt+shift+right',
      emacs: 'C-{  /  C-M-<right>',
      emacsFn: 'paredit-backward-barf-sexp',
    },
    steps: [
      { label: 'Before', code: '((foo bar |baz) quux)' },
      { label: 'After 1×', code: '(foo (bar |baz) quux)' },
      { label: 'After 2×', code: '(foo bar (|baz) quux)' },
    ],
    sandboxSnippet: '((foo bar |baz) quux)',
  },
  {
    id: 'string-as-list',
    command: 'paredit.slurpSexpForward',
    title: 'Strings as Lists (Slurp / Barf / Expand)',
    category: 'slurp-barf',
    gif: 'string-as-list.gif',
    summary:
      'Calva Paredit treats double-quoted strings like lists: you can Slurp/Barf words or forms into/out of strings and Expand Selection inside strings.',
    shortcuts: {
      mac: 'ctrl+alt+right',
      win: 'ctrl+alt+right',
      linux: 'ctrl+alt+.',
      emacs: 'C-)',
      emacsFn: 'paredit-forward-slurp-sexp',
    },
    steps: [
      { label: 'Before', code: '(str "hello|" world :!)' },
      { label: 'After Slurp', code: '(str "hello| world" :!)' },
      { label: 'After Barf', code: '(str "hello|" world :!)' },
    ],
    sandboxSnippet: '(str "hello|" world :!)',
  },

  // ── SPLICE, SPLIT, JOIN, RAISE, CONVOLUTE & TRANSPOSE ─────────────────────
  {
    id: 'raise-sexp',
    command: 'paredit.raiseSexp',
    title: 'Raise Sexp',
    category: 'depth-split',
    essential: true,
    gif: 'raise.gif',
    secondaryGif: 'raise-sexp.gif',
    summary:
      'Replaces the entire enclosing parent form with the expression at the cursor — great for unwrapping a branch or debugging a subexpression.',
    shortcuts: {
      mac: 'ctrl+alt+p ctrl+alt+r',
      win: 'ctrl+alt+p ctrl+alt+r',
      linux: 'ctrl+alt+p ctrl+alt+r',
      emacs: 'M-r',
      emacsFn: 'paredit-raise-sexp',
    },
    steps: [
      { label: 'Before', code: '(dynamic-wind in (lambda () |body) out)' },
      { label: 'After 1×', code: '(dynamic-wind in |body out)' },
      { label: 'After 2×', code: '|body' },
    ],
    sandboxSnippet: '(when (valid? x)\n  |(process-order x)\n  (log-event :done))',
  },
  {
    id: 'splice-sexp',
    command: 'paredit.spliceSexp',
    title: 'Splice Sexp (Unwrap)',
    category: 'depth-split',
    essential: true,
    gif: 'splice.gif',
    summary:
      'Removes the enclosing pair of brackets around the current list/vector/map while keeping all of its inner elements in place.',
    shortcuts: {
      mac: 'ctrl+alt+s',
      win: 'ctrl+alt+s',
      linux: 'ctrl+alt+s',
      emacs: 'M-s',
      emacsFn: 'paredit-splice-sexp',
    },
    steps: [
      { label: 'Before', code: '(foo (bar |baz) quux)' },
      { label: 'After', code: '(foo bar |baz quux)' },
    ],
    sandboxSnippet: '(foo (bar |baz) quux)',
  },
  {
    id: 'split-sexp',
    command: 'paredit.splitSexp',
    title: 'Split Sexp',
    category: 'depth-split',
    gif: 'split.gif',
    summary:
      'Splits the current list, vector, or string in two right at the cursor position.',
    shortcuts: {
      mac: 'ctrl+shift+s',
      win: 'ctrl+shift+s',
      linux: 'ctrl+shift+s',
      emacs: 'M-S',
      emacsFn: 'paredit-split-sexp',
    },
    steps: [
      { label: 'List Before', code: '(hello |world)' },
      { label: 'List After', code: '(hello) |(world)' },
      { label: 'String Before', code: '"Hello, |world!"' },
      { label: 'String After', code: '"Hello, " |"world!"' },
    ],
    sandboxSnippet: '(hello |world)',
  },
  {
    id: 'join-sexp',
    command: 'paredit.joinSexp',
    title: 'Join Sexps / Forms',
    category: 'depth-split',
    gif: 'join.gif',
    summary:
      'Joins two adjacent lists, vectors, maps, or strings of the same type surrounding the cursor into one.',
    shortcuts: {
      mac: 'ctrl+shift+j',
      win: 'ctrl+shift+j',
      linux: 'ctrl+shift+j',
      emacs: 'M-J',
      emacsFn: 'paredit-join-sexps',
    },
    steps: [
      { label: 'Before', code: '(hello)| (world)' },
      { label: 'After', code: '(hello |world)' },
    ],
    sandboxSnippet: '(hello) |(world)',
  },
  {
    id: 'transpose-sexp',
    command: 'paredit.transpose',
    title: 'Transpose Sexps',
    category: 'depth-split',
    gif: 'transpose.gif',
    summary:
      'Swaps the two s-expressions immediately before and after the cursor.',
    shortcuts: {
      mac: 'ctrl+alt+t',
      win: 'ctrl+alt+t',
      linux: 'ctrl+alt+t',
      emacs: 'C-M-t',
      emacsFn: 'transpose-sexps',
    },
    steps: [
      { label: 'Before', code: '(:first-item |:second-item)' },
      { label: 'After', code: '(:second-item :first-item|)' },
    ],
    sandboxSnippet: '(:first-item |:second-item)',
  },
  {
    id: 'convolute-sexp',
    command: 'paredit.convolute',
    title: 'Convolute Sexp',
    category: 'depth-split',
    gif: 'convolute.gif',
    summary:
      'Splits the enclosing form at the cursor and swaps the outer and inner wrappers (e.g. swapping a `let` and an `if`/`when`).',
    shortcuts: {
      mac: 'ctrl+shift+c',
      win: 'ctrl+shift+c',
      linux: 'ctrl+shift+c',
      emacs: 'M-?',
      emacsFn: 'paredit-convolute-sexp',
    },
    steps: [
      { label: 'Before', code: '(let [x 5] (when (pos? x) |(println x)))' },
      { label: 'After', code: '(when (pos? x) (let [x 5] |(println x)))' },
    ],
    sandboxSnippet: '(let [x 5]\n  (when (pos? x)\n    |(println x)))',
  },
  {
    id: 'squeeze-sexp',
    command: 'paredit.squeeze',
    title: 'Squeeze',
    category: 'depth-split',
    gif: 'raise-sexp.gif',
    summary:
      'Replaces the current list with the form at cursor while copying the discarded siblings to the clipboard.',
    shortcuts: {
      mac: 'ctrl+alt+p s',
      win: 'ctrl+alt+p s',
      linux: 'ctrl+alt+p s',
      emacs: 'M-r',
      emacsFn: 'paredit-raise-sexp',
    },
    steps: [
      { label: 'Before', code: '(outer (inner |target sibling))' },
      { label: 'After', code: '(outer |target)' },
    ],
    sandboxSnippet: '(outer (inner |target sibling))',
  },
  {
    id: 'toggle-structural-comment',
    command: 'calva.toggleLineComment',
    title: 'Toggle Structural Ignore (#_) / Comment',
    category: 'depth-split',
    essential: true,
    gif: 'rewrap.gif',
    summary:
      'Toggles `#_` reader discard on the enclosing form when nothing is selected, or structural `;;` line comments when a region is selected.',
    shortcuts: {
      mac: 'cmd+/',
      win: 'ctrl+/',
      linux: 'ctrl+/',
      emacs: 'C-;  /  M-;',
      emacsFn: 'clojure-toggle-ignore / paredit-comment-dwim',
    },
    steps: [
      { label: 'Before', code: '(assoc user |:debug-flag true)' },
      { label: 'After 1×', code: '#_(assoc user |:debug-flag true)' },
      { label: 'After 2×', code: '(assoc user |:debug-flag true)' },
    ],
    sandboxSnippet: '(-> {:id 101}\n    (assoc |:debug-flag true)\n    (assoc :active true))',
  },
  {
    id: 'add-rich-comment',
    command: 'paredit.addRichComment',
    title: 'Add Rich (comment ...) Block',
    category: 'depth-split',
    gif: 'open-list.gif',
    summary:
      'Inserts a top-level `(comment ...)` playground below the current defun and places the cursor inside it.',
    shortcuts: {
      mac: 'ctrl+alt+c c',
      win: 'ctrl+alt+c c',
      linux: 'ctrl+alt+c c',
      emacs: 'C-c C-r c',
      emacsFn: 'cider-insert-defun-in-repl',
    },
    steps: [
      { label: 'Before', code: '(defn |double-it [x] (* x 2))' },
      { label: 'After', code: '(defn double-it [x] (* x 2))\n\n(comment\n  |\n  )' },
    ],
    sandboxSnippet: '(defn |double-it [x]\n  (* x 2))',
  },

  // ── WRAP & REWRAP ─────────────────────────────────────────────────────────
  {
    id: 'wrap-parens',
    command: 'paredit.wrapAroundParens',
    title: 'Wrap Around ( )',
    category: 'wrap-rewrap',
    essential: true,
    gif: 'wrap-around-parens.gif',
    summary:
      'Wraps the expression at the cursor (or the current selection) with round parentheses `(...)`.',
    shortcuts: {
      mac: 'ctrl+alt+shift+p',
      win: 'ctrl+alt+shift+p',
      linux: 'ctrl+alt+shift+p',
      emacs: 'M-(',
      emacsFn: 'paredit-wrap-round',
    },
    steps: [
      { label: 'Before', code: '(foo |bar baz)' },
      { label: 'After', code: '(foo (|bar) baz)' },
    ],
    sandboxSnippet: '(foo |bar baz)',
  },
  {
    id: 'wrap-square',
    command: 'paredit.wrapAroundSquare',
    title: 'Wrap Around [ ]',
    category: 'wrap-rewrap',
    gif: 'wrap-around-brackets.gif',
    summary: 'Wraps the expression at the cursor (or active selection) with square brackets `[...]`.',
    shortcuts: {
      mac: 'ctrl+alt+shift+s',
      win: 'ctrl+alt+shift+s',
      linux: 'ctrl+alt+shift+s',
      emacs: 'M-[',
      emacsFn: 'paredit-wrap-square',
    },
    steps: [
      { label: 'Before', code: '(let |a 1 (inc a))' },
      { label: 'After', code: '(let [|a] 1 (inc a))' },
    ],
    sandboxSnippet: '(let |a 1 (inc a))',
  },
  {
    id: 'wrap-curly',
    command: 'paredit.wrapAroundCurly',
    title: 'Wrap Around { }',
    category: 'wrap-rewrap',
    gif: 'wrap-around-curlies.gif',
    summary: 'Wraps the expression at the cursor (or active selection) with curly map braces `{...}`.',
    shortcuts: {
      mac: 'ctrl+alt+shift+c',
      win: 'ctrl+alt+shift+c',
      linux: 'ctrl+alt+shift+c',
      emacs: 'M-{',
      emacsFn: 'paredit-wrap-curly',
    },
    steps: [
      { label: 'Before', code: '|:id 101' },
      { label: 'After', code: '{|:id} 101' },
    ],
    sandboxSnippet: '|:id 101',
  },
  {
    id: 'wrap-set',
    command: 'paredit.wrapAroundSet',
    title: 'Wrap Around #{ }',
    category: 'wrap-rewrap',
    gif: 'wrap-around-curlies.gif',
    summary: 'Wraps the expression at the cursor (or active selection) in a Clojure set literal `#{...}`.',
    shortcuts: {
      mac: 'ctrl+alt+shift+e',
      win: 'ctrl+alt+shift+e',
      linux: 'ctrl+alt+shift+e',
      emacs: 'C-c #',
      emacsFn: 'clojure-Wrap-set',
    },
    steps: [
      { label: 'Before', code: '|:admin' },
      { label: 'After', code: '#{|:admin}' },
    ],
    sandboxSnippet: '|:admin',
  },
  {
    id: 'wrap-quote',
    command: 'paredit.wrapAroundQuote',
    title: 'Wrap Around " "',
    category: 'wrap-rewrap',
    gif: 'wrap-around-quotes.gif',
    summary:
      'Wraps the current form or selection in double quotes `"..."` (escaping inner quotes when inside a string).',
    shortcuts: {
      mac: 'ctrl+alt+shift+q',
      win: 'ctrl+alt+shift+q',
      linux: 'ctrl+alt+shift+q',
      emacs: 'M-"',
      emacsFn: 'paredit-meta-doublequote',
    },
    steps: [
      { label: 'Before', code: '(println |hello-world)' },
      { label: 'After', code: '(println "|hello-world")' },
    ],
    sandboxSnippet: '(println |hello-world)',
  },
  {
    id: 'rewrap-parens',
    command: 'paredit.rewrapParens',
    title: 'Rewrap Enclosing Brackets → ( )',
    category: 'wrap-rewrap',
    gif: 'rewrap.gif',
    summary: 'Changes the enclosing `[...]`, `{...}`, `#{...}`, or `"..."` around the cursor into `(...)`.',
    shortcuts: {
      mac: 'ctrl+alt+r ctrl+alt+p',
      win: 'ctrl+alt+r ctrl+alt+p',
      linux: 'ctrl+alt+r ctrl+alt+p',
      emacs: 'C-c C-r (',
      emacsFn: 'clojure-convert-collection-to-list',
    },
    steps: [
      { label: 'Before', code: '[foo |bar baz]' },
      { label: 'After', code: '(foo |bar baz)' },
    ],
    sandboxSnippet: '[foo |bar baz]',
  },
  {
    id: 'rewrap-square',
    command: 'paredit.rewrapSquare',
    title: 'Rewrap Enclosing Brackets → [ ]',
    category: 'wrap-rewrap',
    gif: 'rewrap.gif',
    summary: 'Changes the enclosing `(...)`, `{...}`, or `#{...}` around the cursor into a vector `[...]`.',
    shortcuts: {
      mac: 'ctrl+alt+r ctrl+alt+s',
      win: 'ctrl+alt+r ctrl+alt+s',
      linux: 'ctrl+alt+r ctrl+alt+s',
      emacs: 'C-c C-r [',
      emacsFn: 'clojure-convert-collection-to-vector',
    },
    steps: [
      { label: 'Before', code: '(foo |bar baz)' },
      { label: 'After', code: '[foo |bar baz]' },
    ],
    sandboxSnippet: '(foo |bar baz)',
  },
  {
    id: 'rewrap-curly',
    command: 'paredit.rewrapCurly',
    title: 'Rewrap Enclosing Brackets → { }',
    category: 'wrap-rewrap',
    gif: 'rewrap.gif',
    summary: 'Changes the enclosing brackets around the cursor into a map `{...}`.',
    shortcuts: {
      mac: 'ctrl+alt+r ctrl+alt+c',
      win: 'ctrl+alt+r ctrl+alt+c',
      linux: 'ctrl+alt+r ctrl+alt+c',
      emacs: 'C-c C-r {',
      emacsFn: 'clojure-convert-collection-to-map',
    },
    steps: [
      { label: 'Before', code: '[:a |1 :b 2]' },
      { label: 'After', code: '{:a |1 :b 2}' },
    ],
    sandboxSnippet: '[:a |1 :b 2]',
  },
  {
    id: 'rewrap-set',
    command: 'paredit.rewrapSet',
    title: 'Rewrap Enclosing Brackets → #{ }',
    category: 'wrap-rewrap',
    gif: 'rewrap.gif',
    summary: 'Changes the enclosing brackets around the cursor into a set `#{...}`.',
    shortcuts: {
      mac: 'ctrl+alt+r ctrl+alt+e',
      win: 'ctrl+alt+r ctrl+alt+e',
      linux: 'ctrl+alt+r ctrl+alt+e',
      emacs: 'C-c C-r #',
      emacsFn: 'clojure-convert-collection-to-set',
    },
    steps: [
      { label: 'Before', code: '[:a |:b :c]' },
      { label: 'After', code: '#{:a |:b :c}' },
    ],
    sandboxSnippet: '[:a |:b :c]',
  },
  {
    id: 'rewrap-quote',
    command: 'paredit.rewrapQuote',
    title: 'Rewrap Enclosing Brackets → " "',
    category: 'wrap-rewrap',
    gif: 'rewrap.gif',
    summary: 'Changes the enclosing brackets around the cursor into double quotes `"..."`.',
    shortcuts: {
      mac: 'ctrl+alt+r ctrl+alt+q',
      win: 'ctrl+alt+r ctrl+alt+q',
      linux: 'ctrl+alt+r ctrl+alt+q',
      emacs: 'C-c C-r "',
      emacsFn: 'clojure-convert-collection-to-Quoted',
    },
    steps: [
      { label: 'Before', code: '(hello |world)' },
      { label: 'After', code: '"hello |world"' },
    ],
    sandboxSnippet: '(hello |world)',
  },

  // ── STRUCTURAL NAVIGATION & DRAGGING ──────────────────────────────────────
  {
    id: 'forward-sexp',
    command: 'paredit.forwardSexp',
    title: 'Forward Sexp',
    category: 'navigation',
    essential: true,
    gif: 'forward-sexp.gif',
    summary:
      'Jumps forward across one entire s-expression (symbol, string, vector, map, or nested list) without leaving the current list.',
    shortcuts: {
      mac: 'alt+right',
      win: 'ctrl+right',
      linux: 'ctrl+right',
      emacs: 'C-M-f',
      emacsFn: 'paredit-forward',
    },
    steps: [
      { label: 'Start', code: '|(foo (bar baz) quux)' },
      { label: 'Inside List', code: '(|foo (bar baz) quux)' },
      { label: 'After 1×', code: '(foo| (bar baz) quux)' },
      { label: 'After 2×', code: '(foo (bar baz)| quux)' },
    ],
    sandboxSnippet: '(|foo (bar baz) quux)',
  },
  {
    id: 'backward-sexp',
    command: 'paredit.backwardSexp',
    title: 'Backward Sexp',
    category: 'navigation',
    essential: true,
    gif: 'backward-sexp.gif',
    summary:
      'Jumps backward across one entire s-expression, staying inside the current list.',
    shortcuts: {
      mac: 'alt+left',
      win: 'ctrl+left',
      linux: 'ctrl+left',
      emacs: 'C-M-b',
      emacsFn: 'paredit-backward',
    },
    steps: [
      { label: 'Before', code: '(foo (bar baz) |quux)' },
      { label: 'After 1×', code: '(foo |(bar baz) quux)' },
      { label: 'After 2×', code: '(|foo (bar baz) quux)' },
    ],
    sandboxSnippet: '(foo (bar baz) |quux)',
  },
  {
    id: 'drag-sexp-forward',
    command: 'paredit.dragSexprForward',
    title: 'Drag Sexp / Pair Forward',
    category: 'navigation',
    essential: true,
    gif: 'drag-backward-forward.gif',
    secondaryGif: 'drag-pairs-in-maps.gif',
    summary:
      'Moves the current form forward past the next sibling. Inside `let` bindings, `cond`, and `{:k v}` maps, automatically drags the entire pair together!',
    shortcuts: {
      mac: 'alt+down',
      win: 'alt+down',
      linux: 'alt+down',
      emacs: 'M-<down>',
      emacsFn: 'clojure-move-to-next-element',
    },
    steps: [
      { label: 'List Before', code: '(+ |1 2 3)' },
      { label: 'List After', code: '(+ 2 |1 3)' },
      { label: 'Map Pair Before', code: '{|:a 1 :b 2 :c 3}' },
      { label: 'Map Pair After', code: '{:b 2 |:a 1 :c 3}' },
    ],
    sandboxSnippet: '(let [|first-pair 10\n      second-pair 20\n      third-pair 30]\n  (+ first-pair second-pair third-pair))',
  },
  {
    id: 'drag-sexp-backward',
    command: 'paredit.dragSexprBackward',
    title: 'Drag Sexp / Pair Backward',
    category: 'navigation',
     gif: 'drag-pairs-in-binding-box.gif',
    summary:
      'Moves the current form (or binding/map key-value pair) backward before the previous sibling.',
    shortcuts: {
      mac: 'alt+up',
      win: 'alt+up',
      linux: 'alt+up',
      emacs: 'M-<up>',
      emacsFn: 'clojure-move-to-prev-element',
    },
    steps: [
      { label: 'Before', code: '{:a 1 |:b 2 :c 3}' },
      { label: 'After', code: '{|:b 2 :a 1 :c 3}' },
    ],
    sandboxSnippet: '{:a 1\n |:b 2\n :c 3}',
  },
  {
    id: 'forward-down-sexp',
    command: 'paredit.forwardDownSexp',
    title: 'Forward Down Sexp (Dive In)',
    category: 'navigation',
    gif: 'forward-down-sexp.gif',
    summary: 'Moves the cursor forward and down one level into the next nested list/vector/map.',
    shortcuts: {
      mac: 'ctrl+down',
      win: 'ctrl+down',
      linux: 'ctrl+down',
      emacs: 'C-M-d',
      emacsFn: 'paredit-forward-down',
    },
    steps: [
      { label: 'Before', code: '(foo |(bar (baz quux)))' },
      { label: 'After 1×', code: '(foo (|bar (baz quux)))' },
      { label: 'After 2×', code: '(foo (bar (|baz quux)))' },
    ],
    sandboxSnippet: '(foo |(bar (baz quux)))',
  },
  {
    id: 'backward-up-sexp',
    command: 'paredit.backwardUpSexp',
    title: 'Backward Up Sexp (Climb Out Left)',
    category: 'navigation',
    gif: 'backward-up-sexp.gif',
    summary: 'Moves the cursor backward and up one level out of the enclosing list.',
    shortcuts: {
      mac: 'ctrl+up',
      win: 'ctrl+up',
      linux: 'ctrl+up',
      emacs: 'C-M-u',
      emacsFn: 'paredit-backward-up',
    },
    steps: [
      { label: 'Before', code: '(foo (bar (|baz quux)))' },
      { label: 'After 1×', code: '(foo |(bar (baz quux)))' },
      { label: 'After 2×', code: '|(foo (bar (baz quux)))' },
    ],
    sandboxSnippet: '(foo (bar (|baz quux)))',
  },
  {
    id: 'forward-up-sexp',
    command: 'paredit.forwardUpSexp',
    title: 'Forward Up Sexp (Climb Out Right)',
    category: 'navigation',
    gif: 'forward-up-sexp.gif',
    summary: 'Moves the cursor forward and up one level, landing right after the closing bracket.',
    shortcuts: {
      mac: 'ctrl+alt+down',
      win: 'ctrl+alt+down',
      linux: 'ctrl+alt+down',
      emacs: 'C-M-n',
      emacsFn: 'paredit-forward-up',
    },
    steps: [
      { label: 'Before', code: '(foo (bar |baz) quux)' },
      { label: 'After 1×', code: '(foo (bar baz)| quux)' },
      { label: 'After 2×', code: '(foo (bar baz) quux)|' },
    ],
    sandboxSnippet: '(foo (bar |baz) quux)',
  },
  {
    id: 'backward-down-sexp',
    command: 'paredit.backwardDownSexp',
    title: 'Backward Down Sexp',
    category: 'navigation',
    gif: 'backward-down-sexp.gif',
    summary: 'Moves the cursor backward and down into the end of the preceding list.',
    shortcuts: {
      mac: 'ctrl+alt+up',
      win: 'ctrl+alt+up',
      linux: 'ctrl+alt+up',
      emacs: 'C-M-p',
      emacsFn: 'paredit-backward-down',
    },
    steps: [
      { label: 'Before', code: '(foo (bar baz) |quux)' },
      { label: 'After', code: '(foo (bar baz|) quux)' },
    ],
    sandboxSnippet: '(foo (bar baz) |quux)',
  },
  {
    id: 'close-list',
    command: 'paredit.closeList',
    title: 'Forward to List End / Close',
    category: 'navigation',
    gif: 'close-list.gif',
    summary: 'Jumps forward to the closing bracket inside the current list.',
    shortcuts: {
      mac: 'ctrl+end',
      win: 'ctrl+end',
      linux: 'ctrl+end',
      emacs: 'C-M-f (to end)',
      emacsFn: 'paredit-close-round',
    },
    steps: [
      { label: 'Before', code: '(foo |bar baz quux)' },
      { label: 'After', code: '(foo bar baz quux|)' },
    ],
    sandboxSnippet: '(foo |bar baz quux)',
  },
  {
    id: 'open-list',
    command: 'paredit.openList',
    title: 'Backward to List Start / Open',
    category: 'navigation',
    gif: 'open-list.gif',
    summary: 'Jumps backward to the opening bracket inside the current list.',
    shortcuts: {
      mac: 'ctrl+home',
      win: 'ctrl+home',
      linux: 'ctrl+home',
      emacs: 'C-M-b (to start)',
      emacsFn: 'backward-up-list',
    },
    steps: [
      { label: 'Before', code: '(foo bar baz |quux)' },
      { label: 'After', code: '(|foo bar baz quux)' },
    ],
    sandboxSnippet: '(foo bar baz |quux)',
  },
  {
    id: 'drag-backward-up',
    command: 'paredit.dragSexprBackwardUp',
    title: 'Drag Sexp Backward Up / Forward Down',
    category: 'navigation',
    gif: 'drag-backward-up-forward-down.gif',
    summary: 'Moves the current s-expression up and out before the enclosing list (`ctrl+alt+shift+u`), or forward into the next list (`ctrl+alt+shift+d`).',
    shortcuts: {
      mac: 'ctrl+alt+shift+u',
      win: 'ctrl+alt+shift+u',
      linux: 'ctrl+alt+shift+u',
      emacs: 'M-U',
      emacsFn: 'paredit-Drag-backward-up',
    },
    steps: [
      { label: 'Before', code: '(outer (inner |item rest))' },
      { label: 'After Up', code: '(outer |item (inner rest))' },
    ],
    sandboxSnippet: '(outer (inner |item rest))',
  },
  {
    id: 'drag-forward-up',
    command: 'paredit.dragSexprForwardUp',
    title: 'Drag Sexp Forward Up / Backward Down',
    category: 'navigation',
    gif: 'drag-forward-up-backward-down.gif',
    summary: 'Moves the current s-expression up and out after the enclosing list (`ctrl+alt+shift+k`), or backward into the preceding list (`ctrl+alt+shift+j`).',
    shortcuts: {
      mac: 'ctrl+alt+shift+k',
      win: 'ctrl+alt+shift+k',
      linux: 'ctrl+alt+shift+k',
      emacs: 'M-K',
      emacsFn: 'paredit-Drag-forward-up',
    },
    steps: [
      { label: 'Before', code: '(outer (inner first |item))' },
      { label: 'After Up', code: '(outer (inner first) |item)' },
    ],
    sandboxSnippet: '(outer (inner first |item))',
  },

  // ── STRUCTURAL SELECTION ──────────────────────────────────────────────────
  {
    id: 'expand-selection',
    command: 'paredit.sexpRangeExpansion',
    title: 'Expand Selection (Grow Sexp)',
    category: 'selection',
    essential: true,
    gif: 'grow-selection.gif',
    summary:
      'Selects the current token/sexp at cursor, and each repeat expands the selection outward to the next enclosing pair or form.',
    shortcuts: {
      mac: 'ctrl+w',
      win: 'shift+alt+right',
      linux: 'shift+alt+right',
      emacs: 'M-<up>  /  C-M-SPC',
      emacsFn: 'er/expand-region',
    },
    steps: [
      { label: 'Start', code: '(defn greet [x] (str "Hi " |x))' },
      { label: 'Press 1×', code: '(defn greet [x] (str "Hi " «x»))' },
      { label: 'Press 2×', code: '(defn greet [x] «(str "Hi " x)»)' },
      { label: 'Press 3×', code: '«(defn greet [x] (str "Hi " x))»' },
    ],
    sandboxSnippet: '(defn greet [x]\n  (str "Hi " |x))',
  },
  {
    id: 'shrink-selection',
    command: 'paredit.sexpRangeContraction',
    title: 'Shrink Selection (Contract Sexp)',
    category: 'selection',
    essential: true,
    gif: 'shrink-selection.gif',
    summary:
      'Contracts a structurally expanded selection back down step-by-step to the previous inner form.',
    shortcuts: {
      mac: 'ctrl+shift+w',
      win: 'shift+alt+left',
      linux: 'shift+alt+left',
      emacs: 'M-<down>',
      emacsFn: 'er/contract-region',
    },
    steps: [
      { label: 'Expanded', code: '«(defn greet [x] (str "Hi " x))»' },
      { label: 'After 1×', code: '(defn greet [x] «(str "Hi " x)»)' },
      { label: 'After 2×', code: '(defn greet [x] (str "Hi " «x»))' },
    ],
    sandboxSnippet: '(defn greet [x]\n  (str "Hi " |x))',
  },
  {
    id: 'select-top-level',
    command: 'paredit.rangeForDefun',
    title: 'Select Top-Level Form (Defun)',
    category: 'selection',
    gif: 'select-top-level-form.gif',
    summary:
      'Selects the entire enclosing top-level `(defn ...)` / `(deftest ...)` form (treating `(comment ...)` children as top-level!).',
    shortcuts: {
      mac: 'ctrl+alt+w space',
      win: 'ctrl+alt+w space',
      linux: 'ctrl+alt+w space',
      emacs: 'C-M-h',
      emacsFn: 'mark-defun',
    },
    steps: [
      { label: 'Before', code: '(defn calc [x]\n  (+ |x 10))' },
      { label: 'After', code: '«(defn calc [x]\n  (+ x 10))»' },
    ],
    sandboxSnippet: '(defn calc [x]\n  (+ |x 10))',
  },
  {
    id: 'select-forward-sexp',
    command: 'paredit.selectForwardSexp',
    title: 'Select Forward Sexp',
    category: 'selection',
    gif: 'select-forward-sexp.gif',
    summary: 'Extends selection forward one full s-expression at a time.',
    shortcuts: {
      mac: 'shift+alt+right',
      win: 'shift+ctrl+right',
      linux: 'shift+ctrl+right',
      emacs: 'C-M-S-f  /  C-M-SPC',
      emacsFn: 'paredit-forward (with shift)',
    },
    steps: [
      { label: 'Before', code: '(|foo (bar baz) quux)' },
      { label: 'After 1×', code: '(«foo» (bar baz) quux)' },
      { label: 'After 2×', code: '(«foo (bar baz)» quux)' },
    ],
    sandboxSnippet: '(|foo (bar baz) quux)',
  },
  {
    id: 'select-backward-sexp',
    command: 'paredit.selectBackwardSexp',
    title: 'Select Backward Sexp',
    category: 'selection',
    gif: 'select-backward-sexp.gif',
    summary: 'Extends selection backward one full s-expression at a time.',
    shortcuts: {
      mac: 'shift+alt+left',
      win: 'shift+ctrl+left',
      linux: 'shift+ctrl+left',
      emacs: 'C-M-S-b',
      emacsFn: 'paredit-backward (with shift)',
    },
    steps: [
      { label: 'Before', code: '(foo (bar baz) quux|)' },
      { label: 'After 1×', code: '(foo (bar baz) «quux»)' },
      { label: 'After 2×', code: '(foo «(bar baz) quux»)' },
    ],
    sandboxSnippet: '(foo (bar baz) quux|)',
  },
  {
    id: 'select-right',
    command: 'paredit.selectRight',
    title: 'Select Right (Hybrid to End of Form/Line)',
    category: 'selection',
    gif: 'select-right.gif',
    summary:
      'Selects from cursor to the end of the current line or closing bracket (previewing what Kill Right would delete).',
    shortcuts: {
      mac: 'ctrl+shift+k',
      win: 'ctrl+k ctrl+shift+k',
      linux: 'ctrl+k ctrl+shift+k',
      emacs: 'C-SPC C-e',
      emacsFn: 'paredit-kill (preview)',
    },
    steps: [
      { label: 'Before', code: '(foo |bar (baz quux))' },
      { label: 'After', code: '(foo «bar (baz quux)»)' },
    ],
    sandboxSnippet: '(foo |bar (baz quux))',
  },
  {
    id: 'select-close-list',
    command: 'paredit.selectCloseList',
    title: 'Select Forward to List End',
    category: 'selection',
    gif: 'select-close-list.gif',
    summary: 'Selects everything from the cursor to the closing bracket of the current list.',
    shortcuts: {
      mac: 'ctrl+shift+end',
      win: 'ctrl+shift+end',
      linux: 'ctrl+shift+end',
      emacs: 'C-M-S-n',
      emacsFn: 'paredit-select-close-list',
    },
    steps: [
      { label: 'Before', code: '(foo |bar baz quux)' },
      { label: 'After', code: '(foo «bar baz quux»)' },
    ],
    sandboxSnippet: '(foo |bar baz quux)',
  },
  {
    id: 'select-open-list',
    command: 'paredit.selectOpenList',
    title: 'Select Backward to List Start',
    category: 'selection',
    gif: 'select-open-list.gif',
    summary: 'Selects everything from the cursor back to the opening bracket of the current list.',
    shortcuts: {
      mac: 'ctrl+shift+home',
      win: 'ctrl+shift+home',
      linux: 'ctrl+shift+home',
      emacs: 'C-M-S-u',
      emacsFn: 'paredit-select-open-list',
    },
    steps: [
      { label: 'Before', code: '(foo bar baz |quux)' },
      { label: 'After', code: '(«foo bar baz »quux)' },
    ],
    sandboxSnippet: '(foo bar baz |quux)',
  },

  // ── KILL & STRICT DELETE ──────────────────────────────────────────────────
  {
    id: 'kill-right',
    command: 'paredit.killRight',
    title: 'Kill Right (Structural C-k)',
    category: 'kill-delete',
    essential: true,
    gif: 'kill-right.gif',
    summary:
      'Deletes forward to the end of the line or closing bracket while keeping all expressions balanced (never deletes an unmatched closing bracket!).',
    shortcuts: {
      mac: 'ctrl+k',
      win: 'ctrl+k ctrl+k',
      linux: 'ctrl+k ctrl+k',
      emacs: 'C-k',
      emacsFn: 'paredit-kill',
    },
    steps: [
      { label: 'Before', code: '(foo |bar (baz\n          quux)) zot' },
      { label: 'After', code: '(foo |) zot' },
    ],
    sandboxSnippet: '(foo |bar (baz\n          quux)) zot',
  },
  {
    id: 'kill-left',
    command: 'paredit.killLeft',
    title: 'Kill Left',
    category: 'kill-delete',
    gif: 'kill-left.gif',
    summary: 'Deletes backward to the start of the enclosing list or start of the line without breaking structure.',
    shortcuts: {
      mac: 'cmd+backspace',
      win: 'ctrl+k ctrl+h',
      linux: 'ctrl+k ctrl+h',
      emacs: 'C-u 0 C-k',
      emacsFn: 'paredit-backward-kill',
    },
    steps: [
      { label: 'Before', code: '(foo bar baz| quux)' },
      { label: 'After', code: '(| quux)' },
    ],
    sandboxSnippet: '(foo bar baz| quux)',
  },
  {
    id: 'kill-sexp-forward',
    command: 'paredit.killSexpForward',
    title: 'Kill Sexp Forward',
    category: 'kill-delete',
    gif: 'kill-forward-sexp.gif',
    summary: 'Deletes the entire s-expression immediately following the cursor.',
    shortcuts: {
      mac: 'ctrl+shift+delete',
      win: 'ctrl+shift+delete',
      linux: 'ctrl+shift+delete',
      emacs: 'C-M-k',
      emacsFn: 'kill-sexp',
    },
    steps: [
      { label: 'Before', code: '(foo |(bar baz) quux)' },
      { label: 'After', code: '(foo | quux)' },
    ],
    sandboxSnippet: '(foo |(bar baz) quux)',
  },
  {
    id: 'kill-sexp-backward',
    command: 'paredit.killSexpBackward',
    title: 'Kill Sexp Backward',
    category: 'kill-delete',
    gif: 'kill-backward-sexp.gif',
    summary: 'Deletes the entire s-expression immediately preceding the cursor.',
    shortcuts: {
      mac: 'ctrl+alt+backspace',
      win: 'ctrl+alt+backspace',
      linux: 'ctrl+alt+backspace',
      emacs: 'C-M-<backspace>',
      emacsFn: 'backward-kill-sexp',
    },
    steps: [
      { label: 'Before', code: '(foo (bar baz)| quux)' },
      { label: 'After', code: '(foo | quux)' },
    ],
    sandboxSnippet: '(foo (bar baz)| quux)',
  },
  {
    id: 'kill-list-forward',
    command: 'paredit.killListForward',
    title: 'Kill List Forward (to Closing Bracket)',
    category: 'kill-delete',
    gif: 'kill-close-list.gif',
    summary: 'Deletes all remaining expressions from the cursor to the closing bracket of the enclosing list.',
    shortcuts: {
      mac: 'ctrl+delete',
      win: 'ctrl+delete',
      linux: 'ctrl+delete',
      emacs: 'C-k (inside list)',
      emacsFn: 'paredit-kill',
    },
    steps: [
      { label: 'Before', code: '(a b |c d e)' },
      { label: 'After', code: '(a b |)' },
    ],
    sandboxSnippet: '(a b |c d e)',
  },
  {
    id: 'kill-list-backward',
    command: 'paredit.killListBackward',
    title: 'Kill List Backward (to Opening Bracket)',
    category: 'kill-delete',
    gif: 'kill-open-list.gif',
    summary: 'Deletes all expressions from the cursor back to the opening bracket of the enclosing list.',
    shortcuts: {
      mac: 'ctrl+backspace',
      win: 'ctrl+backspace',
      linux: 'ctrl+backspace',
      emacs: 'M-0 C-k',
      emacsFn: 'paredit-backward-kill-list',
    },
    steps: [
      { label: 'Before', code: '(a b c| d e)' },
      { label: 'After', code: '(| d e)' },
    ],
    sandboxSnippet: '(a b c| d e)',
  },
  {
    id: 'splice-kill-forward',
    command: 'paredit.spliceSexpKillForward',
    title: 'Splice Killing Forward',
    category: 'kill-delete',
    gif: 'splice-killing-forward.gif',
    summary: 'Deletes everything after the cursor in the current list and then unwraps (splices) the remaining elements.',
    shortcuts: {
      mac: 'ctrl+alt+shift+delete',
      win: 'ctrl+alt+shift+delete',
      linux: 'ctrl+alt+shift+delete',
      emacs: 'M-<down>',
      emacsFn: 'paredit-splice-sexp-killing-forward',
    },
    steps: [
      { label: 'Before', code: '(a (b c| d e) f)' },
      { label: 'After', code: '(a b c| f)' },
    ],
    sandboxSnippet: '(a (b c| d e) f)',
  },
  {
    id: 'splice-kill-backward',
    command: 'paredit.spliceSexpKillBackward',
    title: 'Splice Killing Backward',
    category: 'kill-delete',
    gif: 'splice-killing-backward.gif',
    summary:
      'Deletes everything before the cursor in the current list (such as the function symbol) and unwraps the remaining arguments!',
    shortcuts: {
      mac: 'ctrl+alt+shift+backspace',
      win: 'ctrl+alt+shift+backspace',
      linux: 'ctrl+alt+shift+backspace',
      emacs: 'M-<up>',
      emacsFn: 'paredit-splice-sexp-killing-backward',
    },
    steps: [
      { label: 'Before', code: '(foo (let ((x 5)) |(sqrt n)) bar)' },
      { label: 'After', code: '(foo |(sqrt n) bar)' },
    ],
    sandboxSnippet: '(foo (let [x 5] |(sqrt n)) bar)',
  },
  {
    id: 'strict-backspace',
    command: 'paredit.deleteBackward',
    title: 'Strict Backspace (Balanced Delete Backward)',
    category: 'kill-delete',
    gif: 'strict-backspace.gif',
    summary:
      'In Strict Mode `[λ]`, Backspace never deletes an unmatched bracket — it steps over closing brackets and removes both `()` when a list is empty.',
    shortcuts: {
      mac: 'backspace',
      win: 'backspace',
      linux: 'backspace',
      emacs: 'DEL (Backspace)',
      emacsFn: 'paredit-backward-delete',
    },
    steps: [
      { label: 'Non-empty List', code: '(foo bar)|  →  (foo bar|)' },
      { label: 'Empty List', code: '(|)  →  |' },
    ],
    sandboxSnippet: '(foo bar)|',
  },
  {
    id: 'strict-delete',
    command: 'paredit.deleteForward',
    title: 'Strict Delete (Balanced Delete Forward)',
    category: 'kill-delete',
    gif: 'strict-delete.gif',
    summary:
      'In Strict Mode `[λ]`, Delete steps safely inside opening brackets without breaking balance, and deletes empty `()` pairs as a unit.',
    shortcuts: {
      mac: 'delete',
      win: 'delete',
      linux: 'delete',
      emacs: 'C-d / <delete>',
      emacsFn: 'paredit-forward-delete',
    },
    steps: [
      { label: 'Before Opening (', code: '|(foo bar)  →  (|foo bar)' },
      { label: 'Empty List', code: '(|)  →  |' },
    ],
    sandboxSnippet: '|(foo bar)',
  },
  {
    id: 'force-backspace',
    command: 'paredit.forceDeleteBackward',
    title: 'Force Delete Backward (Bypass Strict Mode)',
    category: 'kill-delete',
    gif: 'force-backspace.gif',
    summary: 'Deletes one character backward unconditionally, even if it unbalances a bracket or quote.',
    shortcuts: {
      mac: 'alt+backspace',
      win: 'alt+backspace',
      linux: 'alt+backspace',
      emacs: 'C-q DEL',
      emacsFn: 'backward-delete-char',
    },
    steps: [
      { label: 'Before', code: '(foo bar)|' },
      { label: 'After', code: '(foo bar|' },
    ],
    sandboxSnippet: '(foo bar)|',
  },
  {
    id: 'force-delete',
    command: 'paredit.forceDeleteForward',
    title: 'Force Delete Forward (Bypass Strict Mode)',
    category: 'kill-delete',
    gif: 'force-delete.gif',
    summary: 'Deletes one character forward unconditionally, bypassing Paredit Strict Mode protection.',
    shortcuts: {
      mac: 'alt+delete',
      win: 'alt+delete',
      linux: 'alt+delete',
      emacs: 'C-q C-d',
      emacsFn: 'delete-char',
    },
    steps: [
      { label: 'Before', code: '|(foo bar)' },
      { label: 'After', code: '|foo bar)' },
    ],
    sandboxSnippet: '|(foo bar)',
  },
];

export function detectDefaultOsProfile(nodePlatform: string = process.platform): OsProfile {
  if (nodePlatform === 'darwin') {
    return 'mac';
  }
  if (nodePlatform === 'win32') {
    return 'win';
  }
  return 'linux';
}

const MAC_KEY_GLYPHS: Record<string, { glyph: string; label: string; isModifier: boolean }> = {
  cmd: { glyph: '⌘', label: 'Cmd', isModifier: true },
  meta: { glyph: '⌘', label: 'Cmd', isModifier: true },
  super: { glyph: '⌘', label: 'Cmd', isModifier: true },
  alt: { glyph: '⌥', label: 'Opt', isModifier: true },
  opt: { glyph: '⌥', label: 'Opt', isModifier: true },
  option: { glyph: '⌥', label: 'Opt', isModifier: true },
  ctrl: { glyph: '⌃', label: 'Ctrl', isModifier: true },
  control: { glyph: '⌃', label: 'Ctrl', isModifier: true },
  shift: { glyph: '⇧', label: 'Shift', isModifier: true },
  backspace: { glyph: '⌫', label: 'Backspace', isModifier: false },
  delete: { glyph: '⌦', label: 'Delete', isModifier: false },
  enter: { glyph: '↵', label: 'Enter', isModifier: false },
  return: { glyph: '↵', label: 'Return', isModifier: false },
  space: { glyph: '␣', label: 'Space', isModifier: false },
  up: { glyph: '↑', label: 'Up', isModifier: false },
  down: { glyph: '↓', label: 'Down', isModifier: false },
  left: { glyph: '←', label: 'Left', isModifier: false },
  right: { glyph: '→', label: 'Right', isModifier: false },
  home: { glyph: '↖', label: 'Home', isModifier: false },
  end: { glyph: '↘', label: 'End', isModifier: false },
};

const PC_KEY_GLYPHS: Record<string, { glyph: string; label: string; isModifier: boolean }> = {
  cmd: { glyph: 'Win', label: 'Super', isModifier: true },
  meta: { glyph: 'Win', label: 'Super', isModifier: true },
  ctrl: { glyph: 'Ctrl', label: 'Ctrl', isModifier: true },
  control: { glyph: 'Ctrl', label: 'Ctrl', isModifier: true },
  alt: { glyph: 'Alt', label: 'Alt', isModifier: true },
  shift: { glyph: 'Shift', label: 'Shift', isModifier: true },
  backspace: { glyph: '⌫ Bksp', label: 'Backspace', isModifier: false },
  delete: { glyph: 'Del', label: 'Delete', isModifier: false },
  enter: { glyph: '↵ Enter', label: 'Enter', isModifier: false },
  space: { glyph: 'Space', label: 'Space', isModifier: false },
  up: { glyph: '↑', label: 'Up', isModifier: false },
  down: { glyph: '↓', label: 'Down', isModifier: false },
  left: { glyph: '←', label: 'Left', isModifier: false },
  right: { glyph: '→', label: 'Right', isModifier: false },
  home: { glyph: 'Home', label: 'Home', isModifier: false },
  end: { glyph: 'End', label: 'End', isModifier: false },
};

function parseSingleChord(chordStr: string, os: OsProfile): KeyCapToken[] {
  const trimmed = chordStr.trim();
  if (!trimmed) {
    return [];
  }
  if (os === 'emacs') {
    // Handle Emacs notation like `C-M-f`, `C-)`, `M-<up>`
    const tokens: KeyCapToken[] = [];
    let rest = trimmed;
    while (/^(C-|M-|S-|s-)/.test(rest)) {
      const prefix = rest.slice(0, 2);
      rest = rest.slice(2);
      if (prefix === 'C-') {
        tokens.push({ glyph: 'Ctrl', label: 'C-', isModifier: true });
      } else if (prefix === 'M-') {
        tokens.push({ glyph: 'Meta/Alt', label: 'M-', isModifier: true });
      } else if (prefix === 'S-') {
        tokens.push({ glyph: 'Shift', label: 'S-', isModifier: true });
      } else if (prefix === 's-') {
        tokens.push({ glyph: 'Super', label: 's-', isModifier: true });
      }
    }
    if (rest) {
      tokens.push({ glyph: rest, label: rest, isModifier: false });
    }
    return tokens;
  }

  const table = os === 'mac' ? MAC_KEY_GLYPHS : PC_KEY_GLYPHS;
  const parts = trimmed.split('+').map((p) => p.trim()).filter(Boolean);
  return parts.map((part) => {
    const lower = part.toLowerCase();
    const mapped = table[lower];
    if (mapped) {
      return { ...mapped };
    }
    const upper = part.length === 1 ? part.toUpperCase() : part;
    return {
      glyph: upper,
      label: upper,
      isModifier: false,
    };
  });
}

/**
 * Formats a VS Code or Emacs keybinding string into structured keycap tokens for the chosen OS.
 */
export function formatKeyChordForOs(bindingStr: string, os: OsProfile): KeyChordSequence {
  const primary = (bindingStr || '').split(/\s+\/\s+/)[0].trim();
  if (!primary) {
    return { raw: '', chords: [] };
  }
  const chordStrings = primary.split(/\s+/).filter(Boolean);
  return {
    raw: bindingStr,
    chords: chordStrings.map((c) => parseSingleChord(c, os)),
  };
}

/**
 * Strips `//` and `/* ... * /` comments from a VS Code `keybindings.json` file (JSONC)
 * and returns a map of `command -> custom key[]`.
 */
export function parseUserKeybindingsJson(rawJsonc: string): Record<string, string[]> {
  if (!rawJsonc || !rawJsonc.trim()) {
    return {};
  }
  try {
    // Strip comments safely while preserving string literals
    let out = '';
    let inStr = false;
    let esc = false;
    let i = 0;
    while (i < rawJsonc.length) {
      const ch = rawJsonc[i];
      const next = rawJsonc[i + 1];
      if (inStr) {
        out += ch;
        if (esc) {
          esc = false;
        } else if (ch === '\\') {
          esc = true;
        } else if (ch === '"') {
          inStr = false;
        }
        i++;
      } else if (ch === '"') {
        inStr = true;
        out += ch;
        i++;
      } else if (ch === '/' && next === '/') {
        i += 2;
        while (i < rawJsonc.length && rawJsonc[i] !== '\n') {
          i++;
        }
      } else if (ch === '/' && next === '*') {
        i += 2;
        while (i < rawJsonc.length && !(rawJsonc[i] === '*' && rawJsonc[i + 1] === '/')) {
          i++;
        }
        i += 2;
      } else {
        out += ch;
        i++;
      }
    }
    // Remove trailing commas before `]` or `}`
    const cleaned = out.replace(/,\s*([\]}])/g, '$1');
    const parsed = JSON.parse(cleaned);
    if (!Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string[]> = {};
    for (const item of parsed) {
      if (
        item &&
        typeof item.command === 'string' &&
        typeof item.key === 'string' &&
        !item.command.startsWith('-') &&
        (item.command.startsWith('paredit.') || item.command === 'calva.toggleLineComment')
      ) {
        const key = item.key.trim();
        if (key) {
          if (!result[item.command]) {
            result[item.command] = [];
          }
          if (!result[item.command].includes(key)) {
            result[item.command].push(key);
          }
        }
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function filterGuideEntries(
  entries: PareditGuideEntry[],
  opts: {
    category?: PareditCategoryId;
    query?: string;
    userBindings?: Record<string, string[]>;
  }
): PareditGuideEntry[] {
  const cat = opts.category || 'all';
  const q = (opts.query || '').trim().toLowerCase();
  const userBindings = opts.userBindings || {};

  return entries.filter((entry) => {
    if (cat === 'essential' && !entry.essential) {
      return false;
    }
    if (cat !== 'all' && cat !== 'essential' && entry.category !== cat) {
      return false;
    }
    if (!q) {
      return true;
    }
    const customKeys = (userBindings[entry.command] || []).join(' ').toLowerCase();
    const haystack = [
      entry.title,
      entry.command,
      entry.summary,
      entry.shortcuts.mac,
      entry.shortcuts.win,
      entry.shortcuts.linux,
      entry.shortcuts.emacs,
      entry.shortcuts.emacsFn,
      customKeys,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Parses a sandbox snippet containing `|` (cursor) or `«...»` (selection)
 * into clean Clojure text and selection offsets `{ text, anchorOffset, activeOffset }`.
 */
export function parseSandboxSnippet(snippet: string): {
  text: string;
  anchorOffset: number;
  activeOffset: number;
} {
  const selStart = snippet.indexOf('«');
  const selEnd = snippet.indexOf('»');
  if (selStart !== -1 && selEnd !== -1 && selEnd > selStart) {
    const before = snippet.slice(0, selStart);
    const middle = snippet.slice(selStart + 1, selEnd);
    const after = snippet.slice(selEnd + 1);
    return {
      text: before + middle + after,
      anchorOffset: before.length,
      activeOffset: before.length + middle.length,
    };
  }
  const cursorIdx = snippet.indexOf('|');
  if (cursorIdx !== -1) {
    const text = snippet.slice(0, cursorIdx) + snippet.slice(cursorIdx + 1);
    return {
      text,
      anchorOffset: cursorIdx,
      activeOffset: cursorIdx,
    };
  }
  return {
    text: snippet,
    anchorOffset: 0,
    activeOffset: 0,
  };
}
