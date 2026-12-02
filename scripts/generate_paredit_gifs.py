#!/usr/bin/env python3
"""
Generate clean, high-contrast animated Paredit demonstration GIFs
inspired by John Feng's "My favorite Vim combos" GIF style:
- Tightly cropped dark editor canvas (no IDE chrome/sidebars/tabs)
- Realistic multi-line Clojure code with VS Code Dark+ syntax highlighting
- Translucent block/beam cursor, selection highlights, and subtle structural-move flash
- Floating rounded dark Keystroke Visualizer overlay badge at the bottom
  showing the exact key combo pressed and the Undo reset before looping.
"""

import os
import re
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

WIDTH = 640
HEIGHT = 300

# Colors (VS Code Dark+ / Monokai clean high-contrast palette)
BG_COLOR = (30, 30, 30)              # #1e1e1e
ACTIVE_LINE_BG = (38, 39, 44)        # subtle active line highlight
INDENT_GUIDE_COLOR = (58, 58, 66)    # vertical indentation guide
GUTTER_DIVIDER = (45, 45, 52)

# Syntax Highlighting Colors
COL_KEYWORD_FORM = (86, 156, 214)    # #569cd6 blue (defn, let, when, if, ->, comment)
COL_FN_CALL = (220, 220, 170)        # #dcdcaa gold/yellow (function calls & defn name)
COL_SYMBOL = (156, 220, 254)         # #9cdcfe light blue/white (vars/symbols)
COL_CLJ_KW = (79, 193, 255)          # #4fc1ff cyan (:keywords)
COL_STRING = (206, 145, 120)         # #ce9178 orange/salmon ("strings")
COL_NUMBER = (181, 206, 168)         # #b5cea8 mint green (numbers)
COL_COMMENT = (106, 153, 85)         # #6a9955 sage green (comments & #_ discarded forms)
COL_DEFAULT = (212, 212, 212)        # #d4d4d4

RAINBOW_BRACKETS = [
    (255, 215, 0),    # Gold
    (218, 112, 214),  # Orchid / Pink
    (23, 159, 255),   # Bright Blue
]

# Cursor & Selection Colors
CURSOR_FILL = (200, 205, 220, 115)   # translucent block cursor
CURSOR_BAR = (245, 245, 255, 255)    # crisp left beam on block cursor
SEL_FILL = (38, 79, 120, 185)        # VS Code selection blue
SEL_BORDER = (55, 148, 255, 220)
FLASH_FILL = (255, 215, 0, 58)       # subtle highlight on moved tokens
FLASH_BORDER = (255, 215, 0, 150)

# Keystroke Visualizer Overlay Colors (John Feng style)
OVERLAY_BG = (14, 15, 20, 232)
OVERLAY_BORDER = (68, 72, 88, 220)
KEYCAP_BG = (48, 52, 64, 255)
KEYCAP_ACTIVE_BG = (76, 82, 102, 255)
KEYCAP_BORDER = (98, 104, 124, 255)
KEYCAP_TEXT = (248, 249, 252, 255)
OVERLAY_SUBTEXT = (175, 182, 202, 255)

SPECIAL_FORMS = {
    "defn", "defn-", "def", "let", "when", "if", "cond", "->", "->>",
    "fn", "comment", "do", "loop", "recur", "ns", "require", "try", "catch"
}

KNOWN_FNS = {
    "assoc", "update", "dissoc", "get", "str", "println", "prn", "map",
    "filter", "reduce", "inc", "dec", "pos?", "valid?", "sqrt", "+", "-",
    "*", "/", "=", "not=", "process-order", "log-event", "dynamic-wind",
    "lambda", "foo", "bar", "hello", "outer", "inner", "calc", "greet",
    "double-it", "check-user", "handle-tx", "build-card", "format-msg"
}


def load_fonts():
    home = Path.home()
    mono_candidates = [
        home / "Library/Fonts/MesloLGLNerdFontMono-Regular.ttf",
        Path("/System/Library/Fonts/SFNSMono.ttf"),
        Path("/System/Library/Fonts/Menlo.ttc"),
    ]
    mono_bold_candidates = [
        home / "Library/Fonts/MesloLGLNerdFontMono-Bold.ttf",
        Path("/System/Library/Fonts/Menlo.ttc"),
        Path("/System/Library/Fonts/SFNSMono.ttf"),
    ]
    sans_candidates = [
        Path("/System/Library/Fonts/SFNS.ttf"),
        Path("/System/Library/Fonts/HelveticaNeue.ttc"),
        Path("/System/Library/Fonts/Helvetica.ttc"),
    ]

    mono_path = next((p for p in mono_candidates if p.exists()), None)
    mono_bold_path = next((p for p in mono_bold_candidates if p.exists()), mono_path)
    sans_path = next((p for p in sans_candidates if p.exists()), mono_path)

    font_code = ImageFont.truetype(str(mono_path), 17)
    font_code_bold = ImageFont.truetype(str(mono_bold_path), 17)
    font_key = ImageFont.truetype(str(sans_path), 19)
    font_key_sub = ImageFont.truetype(str(sans_path), 14)
    font_gutter = ImageFont.truetype(str(mono_path), 13)
    return font_code, font_code_bold, font_key, font_key_sub, font_gutter


def parse_annotated_code(raw_code: str):
    """
    Parses code containing:
      - `|` for cursor position (line, col)
      - `«...»` for active selection span(s)
      - `⟪...⟫` for subtle flash highlight on newly moved/changed characters
    Returns:
      lines: list[str]
      cursor_pos: (line_idx, col_idx) or None
      selections: list[(line_idx, start_col, end_col)]
      flashes: list[(line_idx, start_col, end_col)]
    """
    lines = []
    cursor_pos = None
    selections = []
    flashes = []

    raw_lines = raw_code.split("\n")
    in_sel = False
    in_flash = False

    for line_idx, rline in enumerate(raw_lines):
        clean_chars = []
        col = 0
        sel_start = 0 if in_sel else None
        flash_start = 0 if in_flash else None

        for ch in rline:
            if ch == "|":
                cursor_pos = (line_idx, col)
            elif ch == "«":
                in_sel = True
                sel_start = col
            elif ch == "»":
                if in_sel and sel_start is not None:
                    selections.append((line_idx, sel_start, col))
                in_sel = False
                sel_start = None
            elif ch == "⟪":
                in_flash = True
                flash_start = col
            elif ch == "⟫":
                if in_flash and flash_start is not None:
                    flashes.append((line_idx, flash_start, col))
                in_flash = False
                flash_start = None
            else:
                clean_chars.append(ch)
                col += 1

        if in_sel and sel_start is not None:
            selections.append((line_idx, sel_start, col))
            if cursor_pos is None:
                cursor_pos = (line_idx, col)
        if in_flash and flash_start is not None:
            flashes.append((line_idx, flash_start, col))

        lines.append("".join(clean_chars))

    return lines, cursor_pos, selections, flashes


TOKEN_RE = re.compile(
    r'(;;.*$|#_\s*|#\{|"(?:\\.|[^"\\])*"|:[a-zA-Z0-9_*+!\-?<>=$]+|[\(\[\{\)\]\}]|\s+|[^\s\(\[\{\)\]\}"]+)'
)


def colorize_clojure_lines(lines):
    """
    Returns per-line list of (col_start, text, rgb_color, is_bold)
    """
    colored_lines = []
    bracket_depth = 0

    for line in lines:
        col = 0
        line_tokens = []
        prev_non_ws = ""
        in_discard = False

        for match in TOKEN_RE.finditer(line):
            tok = match.group(0)
            length = len(tok)

            if tok.isspace():
                col += length
                continue

            if tok.startswith(";;"):
                line_tokens.append((col, tok, COL_COMMENT, False))
                col += length
                continue

            if tok.startswith("#_"):
                in_discard = True
                line_tokens.append((col, tok, COL_COMMENT, True))
                col += length
                continue

            if in_discard:
                line_tokens.append((col, tok, COL_COMMENT, False))
                col += length
                continue

            if tok in ("(", "[", "{", "#{"):
                color = RAINBOW_BRACKETS[bracket_depth % len(RAINBOW_BRACKETS)]
                bracket_depth += 1
                line_tokens.append((col, tok, color, True))
            elif tok in (")", "]", "}"):
                bracket_depth = max(0, bracket_depth - 1)
                color = RAINBOW_BRACKETS[bracket_depth % len(RAINBOW_BRACKETS)]
                line_tokens.append((col, tok, color, True))
            elif tok.startswith('"'):
                line_tokens.append((col, tok, COL_STRING, False))
            elif tok.startswith(":"):
                line_tokens.append((col, tok, COL_CLJ_KW, False))
            elif re.match(r"^-?\d+(\.\d+)?$", tok):
                line_tokens.append((col, tok, COL_NUMBER, False))
            elif tok in ("true", "false", "nil"):
                line_tokens.append((col, tok, COL_KEYWORD_FORM, False))
            elif tok in SPECIAL_FORMS:
                line_tokens.append((col, tok, COL_KEYWORD_FORM, True))
            elif prev_non_ws in ("(", "defn", "defn-") or tok in KNOWN_FNS:
                line_tokens.append((col, tok, COL_FN_CALL, False))
            else:
                line_tokens.append((col, tok, COL_SYMBOL, False))

            prev_non_ws = tok
            col += length

        colored_lines.append(line_tokens)
    return colored_lines


def draw_lightbulb_icon(draw: ImageDraw.ImageDraw, cx: int, cy: int):
    """Draws the subtle VS Code yellow quick-fix lightbulb in the left gutter."""
    bulb_col = (255, 204, 0, 230)
    base_col = (180, 180, 190, 220)
    draw.ellipse([cx - 5, cy - 6, cx + 5, cy + 4], fill=bulb_col)
    draw.rectangle([cx - 3, cy + 3, cx + 3, cy + 6], fill=bulb_col)
    draw.rectangle([cx - 2, cy + 7, cx + 2, cy + 9], fill=base_col)


def render_editor_frame(
    raw_code: str,
    overlay_keys: list[str] | None,
    overlay_label: str | None,
    fonts,
    key_pressed: bool = False,
) -> Image.Image:
    font_code, font_code_bold, font_key, font_key_sub, _ = fonts
    img = Image.new("RGBA", (WIDTH, HEIGHT), (*BG_COLOR, 255))
    draw = ImageDraw.Draw(img, "RGBA")

    lines, cursor_pos, selections, flashes = parse_annotated_code(raw_code)
    colored_lines = colorize_clojure_lines(lines)

    # Measure character metrics
    bbox = font_code.getbbox("M")
    char_w = font_code.getlength("M")
    line_h = 30
    code_x0 = 48
    # Center the code vertically in the upper 72% of the canvas
    total_code_h = len(lines) * line_h
    code_y0 = max(24, (205 - total_code_h) // 2)

    active_line = cursor_pos[0] if cursor_pos else 0

    # 1. Active line background band & lightbulb gutter icon
    ay0 = code_y0 + active_line * line_h - 3
    ay1 = ay0 + line_h
    draw.rectangle([0, ay0, WIDTH, ay1], fill=(*ACTIVE_LINE_BG, 255))
    draw_lightbulb_icon(draw, 22, ay0 + line_h // 2)

    # 2. Vertical indentation guide lines (at 2 and 4 spaces when multi-line)
    if len(lines) > 1:
        guide_x = int(code_x0 + 2 * char_w)
        draw.line(
            [(guide_x, code_y0 + 4), (guide_x, code_y0 + total_code_h - 4)],
            fill=(*INDENT_GUIDE_COLOR, 180),
            width=1,
        )

    # 3. Flash highlights for newly moved brackets/tokens
    for fl_line, fl_start, fl_end in flashes:
        x0 = int(code_x0 + fl_start * char_w) - 2
        x1 = int(code_x0 + fl_end * char_w) + 2
        y0 = code_y0 + fl_line * line_h - 1
        y1 = y0 + line_h - 4
        draw.rounded_rectangle([x0, y0, x1, y1], radius=4, fill=FLASH_FILL, outline=FLASH_BORDER, width=1)

    # 4. Selection rectangles
    for sel_line, sel_start, sel_end in selections:
        x0 = int(code_x0 + sel_start * char_w) - 1
        x1 = int(code_x0 + sel_end * char_w) + 1
        y0 = code_y0 + sel_line * line_h - 1
        y1 = y0 + line_h - 4
        draw.rounded_rectangle([x0, y0, x1, y1], radius=3, fill=SEL_FILL, outline=SEL_BORDER, width=1)

    # 5. Block cursor (drawn behind text so character remains crisp and readable)
    if cursor_pos is not None:
        c_line, c_col = cursor_pos
        cx0 = int(code_x0 + c_col * char_w)
        cx1 = int(cx0 + max(char_w, 10))
        cy0 = code_y0 + c_line * line_h - 1
        cy1 = cy0 + line_h - 4
        draw.rectangle([cx0, cy0, cx1, cy1], fill=CURSOR_FILL)
        draw.rectangle([cx0, cy0, cx0 + 2, cy1], fill=CURSOR_BAR)

    # 6. Render syntax-highlighted Clojure code tokens
    for line_idx, tokens in enumerate(colored_lines):
        y = code_y0 + line_idx * line_h
        for col_start, text, color, is_bold in tokens:
            x = int(code_x0 + col_start * char_w)
            f = font_code_bold if is_bold else font_code
            draw.text((x, y), text, font=f, fill=(*color, 255))

    # 7. Floating Keystroke Visualizer Overlay (John Feng style rounded dark pill)
    if overlay_keys:
        cap_Gap = 8
        cap_pad_x = 12
        cap_h = 34
        cap_widths = []
        for k in overlay_keys:
            tw = font_key.getlength(k)
            cap_widths.append(max(36, int(tw + cap_pad_x * 2)))

        total_caps_w = sum(cap_widths) + cap_Gap * (len(cap_widths) - 1)
        label_w = int(font_key_sub.getlength(overlay_label)) + 18 if overlay_label else 0
        pill_pad_x = 16
        pill_w = total_caps_w + label_w + pill_pad_x * 2
        pill_h = 52

        # Position cleanly at bottom-left / bottom-center
        pill_x0 = 48
        pill_y0 = HEIGHT - pill_h - 18
        pill_x1 = pill_x0 + pill_w
        pill_y1 = pill_y0 + pill_h

        # Subtle drop shadow
        draw.rounded_rectangle(
            [pill_x0 + 2, pill_y0 + 3, pill_x1 + 2, pill_y1 + 3],
            radius=10,
            fill=(0, 0, 0, 120),
        )
        draw.rounded_rectangle(
            [pill_x0, pill_y0, pill_x1, pill_y1],
            radius=10,
            fill=OVERLAY_BG,
            outline=OVERLAY_BORDER,
            width=1,
        )

        cur_x = pill_x0 + pill_pad_x
        cap_y0 = pill_y0 + (pill_h - cap_h) // 2 + (1 if key_pressed else 0)
        cap_y1 = cap_y0 + cap_h

        for k, cw in zip(overlay_keys, cap_widths):
            c_bg = KEYCAP_ACTIVE_BG if key_pressed else KEYCAP_BG
            c_border = (255, 215, 0, 235) if key_pressed else KEYCAP_BORDER
            draw.rounded_rectangle(
                [cur_x, cap_y0, cur_x + cw, cap_y1],
                radius=6,
                fill=c_bg,
                outline=c_border,
                width=1,
            )
            tw = font_key.getlength(k)
            tx = cur_x + (cw - tw) / 2
            ty = cap_y0 + 5
            draw.text((tx, ty), k, font=font_key, fill=KEYCAP_TEXT)
            cur_x += cw + cap_Gap

        if overlay_label:
            ly = pill_y0 + (pill_h - 16) // 2
            draw.text((cur_x + 6, ly), overlay_label, font=font_key_sub, fill=OVERLAY_SUBTEXT)

    return img.convert("RGB")


# ---------------------------------------------------------------------------
# All 46 Unique Paredit Scenarios (Multi-Line Clojure + Step-by-Step Frames)
# ---------------------------------------------------------------------------
SCENARIOS = [
    # ── 1. SLURP & BARF ─────────────────────────────────────────────────────
    {
        "id": "slurp-forward",
        "filename": "slurp-forward.gif",
        "keys": ["Ctrl", "Alt", "→"],
        "label": "Slurp Forward",
        "steps": [
            "(defn handle-tx [tx]\n  (foo (bar |baz) quux zot)\n  (:status tx))",
            "(defn handle-tx [tx]\n  (foo (bar |baz ⟪quux)⟫ zot)\n  (:status tx))",
            "(defn handle-tx [tx]\n  (foo (bar |baz quux ⟪zot)⟫)\n  (:status tx))",
        ],
    },
    {
        "id": "barf-forward",
        "filename": "barf-forward.gif",
        "keys": ["Ctrl", "Alt", "←"],
        "label": "Barf Forward",
        "steps": [
            "(defn handle-tx [tx]\n  (foo (bar |baz quux) zot)\n  (:status tx))",
            "(defn handle-tx [tx]\n  (foo (bar |baz⟪) quux⟫ zot)\n  (:status tx))",
            "(defn handle-tx [tx]\n  (foo (bar|⟪) baz⟫ quux zot)\n  (:status tx))",
        ],
    },
    {
        "id": "slurp-backward",
        "filename": "slurp-backward.gif",
        "keys": ["Ctrl", "Alt", "Shift", "←"],
        "label": "Slurp Backward",
        "steps": [
            "(defn handle-tx [tx]\n  (foo bar (baz| quux) zot)\n  (:status tx))",
            "(defn handle-tx [tx]\n  (foo ⟪(bar⟫ baz| quux) zot)\n  (:status tx))",
            "(defn handle-tx [tx]\n  (⟪(foo⟫ bar baz| quux) zot)\n  (:status tx))",
        ],
    },
    {
        "id": "barf-backward",
        "filename": "barf-backward.gif",
        "keys": ["Ctrl", "Alt", "Shift", "→"],
        "label": "Barf Backward",
        "steps": [
            "(defn handle-tx [tx]\n  ((foo bar |baz) quux)\n  (:status tx))",
            "(defn handle-tx [tx]\n  (⟪foo (⟫bar |baz) quux)\n  (:status tx))",
            "(defn handle-tx [tx]\n  (foo ⟪bar (⟫|baz) quux)\n  (:status tx))",
        ],
    },
    {
        "id": "string-as-list",
        "filename": "string-as-list.gif",
        "keys": ["Ctrl", "Alt", "→"],
        "label": "Slurp into String",
        "steps": [
            "(defn greet [user]\n  (str \"hello|\" world :!)\n  (:name user))",
            "(defn greet [user]\n  (str \"hello| ⟪world\"⟫ :!)\n  (:name user))",
            "(defn greet [user]\n  (str \"hello| world ⟪:!\"⟫)\n  (:name user))",
        ],
    },

    # ── 2. SPLICE, SPLIT, JOIN, RAISE, CONVOLUTE & TRANSPOSE ────────────────
    {
        "id": "raise-sexp",
        "filename": "raise-sexp.gif",
        "keys": ["Ctrl+Alt+P", "Ctrl+Alt+R"],
        "label": "Raise Sexp (M-r)",
        "steps": [
            "(defn process [x]\n  (when (valid? x)\n    |(process-order x)))",
            "(defn process [x]\n  |⟪(process-order x)⟫)",
        ],
    },
    {
        "id": "splice-sexp",
        "filename": "splice.gif",
        "keys": ["Ctrl", "Alt", "S"],
        "label": "Splice / Unwrap (M-s)",
        "steps": [
            "(defn calc [x]\n  (foo (bar |baz) quux)\n  (+ x 1))",
            "(defn calc [x]\n  (foo ⟪bar |baz⟫ quux)\n  (+ x 1))",
        ],
    },
    {
        "id": "split-sexp",
        "filename": "split.gif",
        "keys": ["Ctrl", "Shift", "S"],
        "label": "Split Sexp (M-S)",
        "steps": [
            "(defn tokens []\n  (hello |world)\n  [:done :ok])",
            "(defn tokens []\n  ⟪(hello) |(world)⟫\n  [:done :ok])",
        ],
    },
    {
        "id": "join-sexp",
        "filename": "join.gif",
        "keys": ["Ctrl", "Shift", "J"],
        "label": "Join Sexps (M-J)",
        "steps": [
            "(defn tokens []\n  (hello) |(world)\n  [:done :ok])",
            "(defn tokens []\n  ⟪(hello |world)⟫\n  [:done :ok])",
        ],
    },
    {
        "id": "transpose-sexp",
        "filename": "transpose.gif",
        "keys": ["Ctrl", "Alt", "T"],
        "label": "Transpose Sexps (C-M-t)",
        "steps": [
            "(defn pair-order []\n  [:first-item |:second-item]\n  {:ok true})",
            "(defn pair-order []\n  [⟪:second-item :first-item⟫|]\n  {:ok true})",
        ],
    },
    {
        "id": "convolute-sexp",
        "filename": "convolute.gif",
        "keys": ["Ctrl", "Shift", "C"],
        "label": "Convolute Sexp (M-?)",
        "steps": [
            "(defn check [n]\n  (let [x 5]\n    (when (pos? x) |(println x))))",
            "(defn check [n]\n  ⟪(when (pos? x)⟫\n    ⟪(let [x 5] |(println x)))⟫)",
        ],
    },
    {
        "id": "squeeze-sexp",
        "filename": "squeeze-sexp.gif",
        "keys": ["Ctrl+Alt+P", "S"],
        "label": "Squeeze Sexp",
        "steps": [
            "(defn run-step [x]\n  (outer (inner |target sibling))\n  (:ok x))",
            "(defn run-step [x]\n  (outer ⟪|target⟫)\n  (:ok x))",
        ],
    },
    {
        "id": "toggle-structural-comment",
        "filename": "toggle-structural-comment.gif",
        "keys": ["⌘", "/"],
        "label": "Toggle #_ Reader Discard",
        "steps": [
            "(-> {:id 101}\n    (assoc |:debug-flag true)\n    (assoc :active true))",
            "(-> {:id 101}\n    ⟪#_(assoc |:debug-flag true)⟫\n    (assoc :active true))",
        ],
    },
    {
        "id": "add-rich-comment",
        "filename": "add-rich-comment.gif",
        "keys": ["Ctrl+Alt+C", "C"],
        "label": "Add Rich (comment ...)",
        "steps": [
            "(defn |double-it [x]\n  (* x 2))",
            "(defn double-it [x]\n  (* x 2))\n⟪(comment |)⟫",
        ],
    },

    # ── 3. WRAP & REWRAP ────────────────────────────────────────────────────
    {
        "id": "wrap-parens",
        "filename": "wrap-around-parens.gif",
        "keys": ["Ctrl", "Alt", "Shift", "P"],
        "label": "Wrap Around ( )",
        "steps": [
            "(defn calc [x]\n  (foo |bar baz)\n  (+ x 1))",
            "(defn calc [x]\n  (foo ⟪(|bar)⟫ baz)\n  (+ x 1))",
        ],
    },
    {
        "id": "wrap-square",
        "filename": "wrap-around-brackets.gif",
        "keys": ["Ctrl", "Alt", "Shift", "S"],
        "label": "Wrap Around [ ]",
        "steps": [
            "(defn calc []\n  (let |a 1\n    (inc a)))",
            "(defn calc []\n  (let ⟪[|a]⟫ 1\n    (inc a)))",
        ],
    },
    {
        "id": "wrap-curly",
        "filename": "wrap-around-curlies.gif",
        "keys": ["Ctrl", "Alt", "Shift", "C"],
        "label": "Wrap Around { }",
        "steps": [
            "(defn user-map []\n  |:id 101\n  :active true)",
            "(defn user-map []\n  ⟪{|:id}⟫ 101\n  :active true)",
        ],
    },
    {
        "id": "wrap-set",
        "filename": "wrap-around-set.gif",
        "keys": ["Ctrl", "Alt", "Shift", "E"],
        "label": "Wrap Around #{ }",
        "steps": [
            "(defn roles []\n  |:admin\n  :member)",
            "(defn roles []\n  ⟪#{|:admin}⟫\n  :member)",
        ],
    },
    {
        "id": "wrap-quote",
        "filename": "wrap-around-quotes.gif",
        "keys": ["Ctrl", "Alt", "Shift", "Q"],
        "label": "Wrap Around \" \"",
        "steps": [
            "(defn log-msg []\n  (println |hello-world)\n  :ok)",
            "(defn log-msg []\n  (println ⟪\"|hello-world\"⟫)\n  :ok)",
        ],
    },
    {
        "id": "rewrap-parens",
        "filename": "rewrap-parens.gif",
        "keys": ["Ctrl+Alt+R", "Ctrl+Alt+P"],
        "label": "Rewrap [ ] → ( )",
        "steps": [
            "(defn call-fn []\n  [foo |bar baz]\n  :done)",
            "(defn call-fn []\n  ⟪(foo |bar baz)⟫\n  :done)",
        ],
    },
    {
        "id": "rewrap-square",
        "filename": "rewrap-square.gif",
        "keys": ["Ctrl+Alt+R", "Ctrl+Alt+S"],
        "label": "Rewrap ( ) → [ ]",
        "steps": [
            "(defn vec-items []\n  (foo |bar baz)\n  :done)",
            "(defn vec-items []\n  ⟪[foo |bar baz]⟫\n  :done)",
        ],
    },
    {
        "id": "rewrap-curly",
        "filename": "rewrap-curly.gif",
        "keys": ["Ctrl+Alt+R", "Ctrl+Alt+C"],
        "label": "Rewrap [ ] → { }",
        "steps": [
            "(defn as-map []\n  [:a |1 :b 2]\n  :done)",
            "(defn as-map []\n  ⟪{:a |1 :b 2}⟫\n  :done)",
        ],
    },
    {
        "id": "rewrap-set",
        "filename": "rewrap-set.gif",
        "keys": ["Ctrl+Alt+R", "Ctrl+Alt+E"],
        "label": "Rewrap [ ] → #{ }",
        "steps": [
            "(defn unique-tags []\n  [:a |:b :c]\n  :done)",
            "(defn unique-tags []\n  ⟪#{:a |:b :c}⟫\n  :done)",
        ],
    },
    {
        "id": "rewrap-quote",
        "filename": "rewrap-quote.gif",
        "keys": ["Ctrl+Alt+R", "Ctrl+Alt+Q"],
        "label": "Rewrap ( ) → \" \"",
        "steps": [
            "(defn greeting []\n  (hello |world)\n  :done)",
            "(defn greeting []\n  ⟪\"hello |world\"⟫\n  :done)",
        ],
    },

    # ── 4. STRUCTURAL NAVIGATION & DRAGGING ─────────────────────────────────
    {
        "id": "forward-sexp",
        "filename": "forward-sexp.gif",
        "keys": ["Alt", "→"],
        "label": "Forward Sexp",
        "steps": [
            "(defn nav [x]\n  (|foo (bar baz) quux)\n  (:id x))",
            "(defn nav [x]\n  (⟪foo⟫| (bar baz) quux)\n  (:id x))",
            "(defn nav [x]\n  (foo ⟪(bar baz)⟫| quux)\n  (:id x))",
        ],
    },
    {
        "id": "backward-sexp",
        "filename": "backward-sexp.gif",
        "keys": ["Alt", "←"],
        "label": "Backward Sexp",
        "steps": [
            "(defn nav [x]\n  (foo (bar baz) |quux)\n  (:id x))",
            "(defn nav [x]\n  (foo |⟪(bar baz)⟫ quux)\n  (:id x))",
            "(defn nav [x]\n  (|⟪foo⟫ (bar baz) quux)\n  (:id x))",
        ],
    },
    {
        "id": "drag-sexp-forward",
        "filename": "drag-backward-forward.gif",
        "keys": ["Alt", "↓"],
        "label": "Drag Sexp / Pair Forward",
        "steps": [
            "(defn user-map []\n  {|:a 1 :b 2 :c 3}\n  :ok)",
            "(defn user-map []\n  {:b 2 ⟪|:a 1⟫ :c 3}\n  :ok)",
            "(defn user-map []\n  {:b 2 :c 3 ⟪|:a 1⟫}\n  :ok)",
        ],
    },
    {
        "id": "drag-sexp-backward",
        "filename": "drag-pairs-in-binding-box.gif",
        "keys": ["Alt", "↑"],
        "label": "Drag Sexp / Pair Backward",
        "steps": [
            "(defn user-map []\n  {:a 1 :b 2 |:c 3}\n  :ok)",
            "(defn user-map []\n  {:a 1 ⟪|:c 3⟫ :b 2}\n  :ok)",
            "(defn user-map []\n  {⟪|:c 3⟫ :a 1 :b 2}\n  :ok)",
        ],
    },
    {
        "id": "forward-down-sexp",
        "filename": "forward-down-sexp.gif",
        "keys": ["Ctrl", "↓"],
        "label": "Forward Down Sexp (Dive In)",
        "steps": [
            "(defn dive [x]\n  (foo |(bar (baz quux)))\n  (:id x))",
            "(defn dive [x]\n  (foo (|⟪bar⟫ (baz quux)))\n  (:id x))",
            "(defn dive [x]\n  (foo (bar (|⟪baz⟫ quux)))\n  (:id x))",
        ],
    },
    {
        "id": "backward-up-sexp",
        "filename": "backward-up-sexp.gif",
        "keys": ["Ctrl", "↑"],
        "label": "Backward Up Sexp (Climb Out)",
        "steps": [
            "(defn climb [x]\n  (foo (bar (|baz quux)))\n  (:id x))",
            "(defn climb [x]\n  (foo |⟪(bar (baz quux))⟫)\n  (:id x))",
            "(defn climb [x]\n  |⟪(foo (bar (baz quux)))⟫\n  (:id x))",
        ],
    },
    {
        "id": "forward-up-sexp",
        "filename": "forward-up-sexp.gif",
        "keys": ["Ctrl", "Alt", "↓"],
        "label": "Forward Up Sexp",
        "steps": [
            "(defn climb-right [x]\n  (foo (bar |baz) quux)\n  (:id x))",
            "(defn climb-right [x]\n  (foo ⟪(bar baz)⟫| quux)\n  (:id x))",
            "(defn climb-right [x]\n  ⟪(foo (bar baz) quux)⟫|\n  (:id x))",
        ],
    },
    {
        "id": "backward-down-sexp",
        "filename": "backward-down-sexp.gif",
        "keys": ["Ctrl", "Alt", "↑"],
        "label": "Backward Down Sexp",
        "steps": [
            "(defn enter-prev [x]\n  (foo (bar baz) |quux)\n  (:id x))",
            "(defn enter-prev [x]\n  (foo (bar ⟪baz⟫|) quux)\n  (:id x))",
        ],
    },
    {
        "id": "close-list",
        "filename": "close-list.gif",
        "keys": ["Ctrl", "End"],
        "label": "Jump to List End",
        "steps": [
            "(defn jump-end [x]\n  (foo |bar baz quux)\n  (:id x))",
            "(defn jump-end [x]\n  (foo bar baz ⟪quux⟫|)\n  (:id x))",
        ],
    },
    {
        "id": "open-list",
        "filename": "open-list.gif",
        "keys": ["Ctrl", "Home"],
        "label": "Jump to List Start",
        "steps": [
            "(defn jump-start [x]\n  (foo bar baz |quux)\n  (:id x))",
            "(defn jump-start [x]\n  (|⟪foo⟫ bar baz quux)\n  (:id x))",
        ],
    },
    {
        "id": "drag-backward-up",
        "filename": "drag-backward-up-forward-down.gif",
        "keys": ["Ctrl", "Alt", "Shift", "U"],
        "label": "Drag Sexp Backward Up",
        "steps": [
            "(defn hoist [x]\n  (outer (inner |item rest))\n  (:id x))",
            "(defn hoist [x]\n  (outer ⟪|item⟫ (inner rest))\n  (:id x))",
        ],
    },
    {
        "id": "drag-forward-up",
        "filename": "drag-forward-up-backward-down.gif",
        "keys": ["Ctrl", "Alt", "Shift", "K"],
        "label": "Drag Sexp Forward Up",
        "steps": [
            "(defn eject [x]\n  (outer (inner first |item))\n  (:id x))",
            "(defn eject [x]\n  (outer (inner first) ⟪|item⟫)\n  (:id x))",
        ],
    },

    # ── 5. STRUCTURAL SELECTION ─────────────────────────────────────────────
    {
        "id": "expand-selection",
        "filename": "grow-selection.gif",
        "keys": ["Ctrl", "W"],
        "label": "Expand Selection (Grow Sexp)",
        "steps": [
            "(defn greet [x]\n  (str \"Hi \" |x)\n  :ok)",
            "(defn greet [x]\n  (str \"Hi \" «x»)\n  :ok)",
            "(defn greet [x]\n  «(str \"Hi \" x)»\n  :ok)",
            "«(defn greet [x]\n  (str \"Hi \" x)\n  :ok)»",
        ],
    },
    {
        "id": "shrink-selection",
        "filename": "shrink-selection.gif",
        "keys": ["Ctrl", "Shift", "W"],
        "label": "Shrink Selection",
        "steps": [
            "«(defn greet [x]\n  (str \"Hi \" x)\n  :ok)»",
            "(defn greet [x]\n  «(str \"Hi \" x)»\n  :ok)",
            "(defn greet [x]\n  (str \"Hi \" «x»)\n  :ok)",
        ],
    },
    {
        "id": "select-top-level",
        "filename": "select-top-level-form.gif",
        "keys": ["Ctrl+Alt+W", "Space"],
        "label": "Select Top-Level Form",
        "steps": [
            "(defn calc [x]\n  (+ |x 10)\n  (* x 2))",
            "«(defn calc [x]\n  (+ x 10)\n  (* x 2))»",
        ],
    },
    {
        "id": "select-forward-sexp",
        "filename": "select-forward-sexp.gif",
        "keys": ["Shift", "Alt", "→"],
        "label": "Select Forward Sexp",
        "steps": [
            "(defn sel-fwd [x]\n  (|foo (bar baz) quux)\n  (:id x))",
            "(defn sel-fwd [x]\n  («foo» (bar baz) quux)\n  (:id x))",
            "(defn sel-fwd [x]\n  («foo (bar baz)» quux)\n  (:id x))",
        ],
    },
    {
        "id": "select-backward-sexp",
        "filename": "select-backward-sexp.gif",
        "keys": ["Shift", "Alt", "←"],
        "label": "Select Backward Sexp",
        "steps": [
            "(defn sel-bwd [x]\n  (foo (bar baz) quux|)\n  (:id x))",
            "(defn sel-bwd [x]\n  (foo (bar baz) «quux»)\n  (:id x))",
            "(defn sel-bwd [x]\n  (foo «(bar baz) quux»)\n  (:id x))",
        ],
    },
    {
        "id": "select-right",
        "filename": "select-right.gif",
        "keys": ["Ctrl", "Shift", "K"],
        "label": "Select Right (Hybrid)",
        "steps": [
            "(defn sel-right [x]\n  (foo |bar (baz quux))\n  (:id x))",
            "(defn sel-right [x]\n  (foo «bar (baz quux)»)\n  (:id x))",
        ],
    },
    {
        "id": "select-close-list",
        "filename": "select-close-list.gif",
        "keys": ["Ctrl", "Shift", "End"],
        "label": "Select to List End",
        "steps": [
            "(defn sel-end [x]\n  (foo |bar baz quux)\n  (:id x))",
            "(defn sel-end [x]\n  (foo «bar baz quux»)\n  (:id x))",
        ],
    },
    {
        "id": "select-open-list",
        "filename": "select-open-list.gif",
        "keys": ["Ctrl", "Shift", "Home"],
        "label": "Select to List Start",
        "steps": [
            "(defn sel-start [x]\n  (foo bar baz |quux)\n  (:id x))",
            "(defn sel-start [x]\n  («foo bar baz »quux)\n  (:id x))",
        ],
    },

    # ── 6. KILL & STRICT DELETE ─────────────────────────────────────────────
    {
        "id": "kill-right",
        "filename": "kill-right.gif",
        "keys": ["Ctrl", "K"],
        "label": "Kill Right (Balanced C-k)",
        "steps": [
            "(defn clean [x]\n  (foo |bar (baz quux)) zot\n  (:id x))",
            "(defn clean [x]\n  (foo «bar (baz quux)») zot\n  (:id x))",
            "(defn clean [x]\n  ⟪(foo |)⟫ zot\n  (:id x))",
        ],
    },
    {
        "id": "kill-left",
        "filename": "kill-left.gif",
        "keys": ["⌘", "⌫"],
        "label": "Kill Left (Balanced)",
        "steps": [
            "(defn clean [x]\n  (foo bar baz| quux)\n  (:id x))",
            "(defn clean [x]\n  («foo bar baz»| quux)\n  (:id x))",
            "(defn clean [x]\n  ⟪(| quux)⟫\n  (:id x))",
        ],
    },
    {
        "id": "kill-sexp-forward",
        "filename": "kill-forward-sexp.gif",
        "keys": ["Ctrl", "Shift", "⌦"],
        "label": "Kill Sexp Forward",
        "steps": [
            "(defn drop-next [x]\n  (foo |(bar baz) quux)\n  (:id x))",
            "(defn drop-next [x]\n  (foo «(bar baz)» quux)\n  (:id x))",
            "(defn drop-next [x]\n  ⟪(foo | quux)⟫\n  (:id x))",
        ],
    },
    {
        "id": "kill-sexp-backward",
        "filename": "kill-backward-sexp.gif",
        "keys": ["Ctrl", "Alt", "⌫"],
        "label": "Kill Sexp Backward",
        "steps": [
            "(defn drop-prev [x]\n  (foo (bar baz)| quux)\n  (:id x))",
            "(defn drop-prev [x]\n  (foo «(bar baz)»| quux)\n  (:id x))",
            "(defn drop-prev [x]\n  ⟪(foo | quux)⟫\n  (:id x))",
        ],
    },
    {
        "id": "kill-list-forward",
        "filename": "kill-close-list.gif",
        "keys": ["Ctrl", "⌦"],
        "label": "Kill List Forward",
        "steps": [
            "(defn trim-tail [x]\n  (a b |c d e)\n  (:id x))",
            "(defn trim-tail [x]\n  (a b «c d e»)\n  (:id x))",
            "(defn trim-tail [x]\n  ⟪(a b |)⟫\n  (:id x))",
        ],
    },
    {
        "id": "kill-list-backward",
        "filename": "kill-open-list.gif",
        "keys": ["Ctrl", "⌫"],
        "label": "Kill List Backward",
        "steps": [
            "(defn trim-head [x]\n  (a b c| d e)\n  (:id x))",
            "(defn trim-head [x]\n  («a b c»| d e)\n  (:id x))",
            "(defn trim-head [x]\n  ⟪(| d e)⟫\n  (:id x))",
        ],
    },
    {
        "id": "splice-kill-forward",
        "filename": "splice-killing-forward.gif",
        "keys": ["Ctrl", "Alt", "Shift", "⌦"],
        "label": "Splice Killing Forward",
        "steps": [
            "(defn keep-head [x]\n  (a (b c| d e) f)\n  (:id x))",
            "(defn keep-head [x]\n  (a (b c| «d e») f)\n  (:id x))",
            "(defn keep-head [x]\n  (a ⟪b c|⟫ f)\n  (:id x))",
        ],
    },
    {
        "id": "splice-kill-backward",
        "filename": "splice-killing-backward.gif",
        "keys": ["Ctrl", "Alt", "Shift", "⌫"],
        "label": "Splice Killing Backward",
        "steps": [
            "(defn unwrap-let [n]\n  (foo (let [x 5] |(sqrt n)) bar)\n  :ok)",
            "(defn unwrap-let [n]\n  (foo («let [x 5] »|(sqrt n)) bar)\n  :ok)",
            "(defn unwrap-let [n]\n  (foo ⟪|(sqrt n)⟫ bar)\n  :ok)",
        ],
    },
    {
        "id": "strict-backspace",
        "filename": "strict-backspace.gif",
        "keys": ["⌫ Backspace"],
        "label": "Strict Backspace [λ]",
        "steps": [
            "(defn safe-del []\n  (foo bar)|\n  (|))",
            "(defn safe-del []\n  (foo ⟪bar|⟫)\n  (|))",
            "(defn safe-del []\n  (foo bar)\n  ⟪|⟫)",
        ],
    },
    {
        "id": "strict-delete",
        "filename": "strict-delete.gif",
        "keys": ["⌦ Delete"],
        "label": "Strict Delete [λ]",
        "steps": [
            "(defn safe-fwd []\n  |(foo bar)\n  (|))",
            "(defn safe-fwd []\n  (|⟪foo⟫ bar)\n  (|))",
            "(defn safe-fwd []\n  (foo bar)\n  ⟪|⟫)",
        ],
    },
    {
        "id": "force-backspace",
        "filename": "force-backspace.gif",
        "keys": ["Alt", "⌫"],
        "label": "Force Delete Backward",
        "steps": [
            "(defn force-bwd []\n  (foo bar)|\n  :unbalanced)",
            "(defn force-bwd []\n  ⟪(foo bar|⟫\n  :unbalanced)",
        ],
    },
    {
        "id": "force-delete",
        "filename": "force-delete.gif",
        "keys": ["Alt", "⌦"],
        "label": "Force Delete Forward",
        "steps": [
            "(defn force-fwd []\n  |(foo bar)\n  :unbalanced)",
            "(defn force-fwd []\n  ⟪|foo bar)⟫\n  :unbalanced)",
        ],
    },
]


def build_gif_frames(scenario: dict, fonts):
    steps = scenario["steps"]
    keys = scenario["keys"]
    label = scenario["label"]

    frames = []
    durations = []

    # 1. Initial resting state (no overlay yet, so reader sees the initial code)
    initial_clean = re.sub(r"[⟪⟫]", "", steps[0])
    frames.append(render_editor_frame(initial_clean, None, None, fonts, key_pressed=False))
    durations.append(750)

    # 2. Step through each transformation
    for idx in range(1, len(steps)):
        prev_code = re.sub(r"[⟪⟫]", "", steps[idx - 1])
        cur_code_with_flash = steps[idx]
        cur_code_clean = re.sub(r"[⟪⟫]", "", steps[idx])
        step_label = label if len(steps) == 2 else f"{label} ({idx}/{len(steps)-1})"

        # Key press overlay appears on previous code (key depressed)
        frames.append(render_editor_frame(prev_code, keys, step_label, fonts, key_pressed=True))
        durations.append(380)

        # Transformation occurs with subtle flash on moved tokens + key released
        frames.append(render_editor_frame(cur_code_with_flash, keys, step_label, fonts, key_pressed=False))
        durations.append(520)

        # Hold cleanly on the resulting state
        frames.append(render_editor_frame(cur_code_clean, keys, step_label, fonts, key_pressed=False))
        durations.append(850)

    # 3. Undo / Reset frame (just like `Escape u` in John Feng's Vim GIFs)
    last_clean = re.sub(r"[⟪⟫]", "", steps[-1])
    frames.append(render_editor_frame(last_clean, ["⌘", "Z"], "Undo", fonts, key_pressed=True))
    durations.append(420)

    return frames, durations


def main():
    fonts = load_fonts()
    repo_assets = Path("/Users/eduardo.rezaghi/dev/calva/assets/paredit")
    ext_assets = Path.home() / ".vscode-oss/extensions/betterthantomorrow.calva-2.0.612-universal/assets/paredit"
    repo_assets.mkdir(parents=True, exist_ok=True)
    ext_assets.mkdir(parents=True, exist_ok=True)

    for sc in SCENARIOS:
        frames, durations = build_gif_frames(sc, fonts)
        quantized = [f.quantize(colors=128, method=Image.Quantize.MEDIANCUT) for f in frames]

        for out_dir in (repo_assets, ext_assets):
            out_path = out_dir / sc["filename"]
            quantized[0].save(
                out_path,
                save_all=True,
                append_images=quantized[1:],
                duration=durations,
                loop=0,
                optimize=True,
            )

    print(f"Generated {len(SCENARIOS)} clean Paredit GIFs in {repo_assets} and {ext_assets}")


if __name__ == "__main__":
    main()
