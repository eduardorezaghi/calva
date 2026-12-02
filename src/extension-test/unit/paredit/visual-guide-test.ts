import { expect } from 'expect';
import * as fs from 'fs';
import * as path from 'path';
import {
  detectDefaultOsProfile,
  filterGuideEntries,
  formatKeyChordForOs,
  PAREDIT_CATEGORIES,
  PAREDIT_GUIDE_ENTRIES,
  parseSandboxSnippet,
  parseUserKeybindingsJson,
} from '../../../paredit/visual-guide-model';

describe('Paredit Visual Guide & Key-Press Trainer Model', () => {
  it('has valid categories and non-empty guide entries with existing GIF assets', () => {
    expect(PAREDIT_CATEGORIES.length).toBeGreaterThanOrEqual(7);
    expect(PAREDIT_GUIDE_ENTRIES.length).toBeGreaterThanOrEqual(40);

    const assetsDir = path.resolve(__dirname, '../../../../assets/paredit');
    const seenGifs = new Set<string>();
    for (const entry of PAREDIT_GUIDE_ENTRIES) {
      expect(entry.id).toBeTruthy();
      expect(entry.command).toBeTruthy();
      expect(entry.steps.length).toBeGreaterThanOrEqual(2);
      const gifPath = path.join(assetsDir, entry.gif);
      expect(fs.existsSync(gifPath)).toBe(true);
      expect(seenGifs.has(entry.gif)).toBe(false);
      seenGifs.add(entry.gif);
    }
  });

  it('detects default OS profile from Node platform', () => {
    expect(detectDefaultOsProfile('darwin')).toBe('mac');
    expect(detectDefaultOsProfile('win32')).toBe('win');
    expect(detectDefaultOsProfile('linux')).toBe('linux');
  });

  it('formats key chords into OS-appropriate keycap glyphs', () => {
    const macSeq = formatKeyChordForOs('ctrl+alt+right', 'mac');
    expect(macSeq.chords).toHaveLength(1);
    expect(macSeq.chords[0].map((t) => t.glyph)).toEqual(['⌃', '⌥', '→']);

    const winSeq = formatKeyChordForOs('ctrl+alt+right', 'win');
    expect(winSeq.chords[0].map((t) => t.glyph)).toEqual(['Ctrl', 'Alt', '→']);

    const multiChord = formatKeyChordForOs('ctrl+alt+p ctrl+alt+r', 'mac');
    expect(multiChord.chords).toHaveLength(2);
    expect(multiChord.chords[0].map((t) => t.glyph)).toEqual(['⌃', '⌥', 'P']);
    expect(multiChord.chords[1].map((t) => t.glyph)).toEqual(['⌃', '⌥', 'R']);

    const emacsSeq = formatKeyChordForOs('C-M-f', 'emacs');
    expect(emacsSeq.chords[0].map((t) => t.glyph)).toEqual(['Ctrl', 'Meta/Alt', 'f']);
  });

  it('parses JSONC keybindings.json with comments and extracts custom Paredit bindings', () => {
    const sampleJsonc = `
      // User custom keybindings
      [
        /* Multi-line comment */
        {
          "key": "shift+alt+k",
          "command": "paredit.slurpSexpForward",
          "when": "editorTextFocus"
        },
        {
          "key": "alt+up",
          "command": "paredit.sexpRangeExpansion",
        },
        {
          "key": "ctrl+enter",
          "command": "-paredit.slurpSexpForward"
        }
      ]
    `;
    const parsed = parseUserKeybindingsJson(sampleJsonc);
    expect(parsed['paredit.slurpSexpForward']).toEqual(['shift+alt+k']);
    expect(parsed['paredit.sexpRangeExpansion']).toEqual(['alt+up']);
  });

  it('filters entries by category, essential badge, search query, and custom user bindings', () => {
    const essentials = filterGuideEntries(PAREDIT_GUIDE_ENTRIES, { category: 'essential' });
    expect(essentials.length).toBeGreaterThanOrEqual(8);
    expect(essentials.every((e) => Boolean(e.essential))).toBe(true);

    const slurpBarf = filterGuideEntries(PAREDIT_GUIDE_ENTRIES, { category: 'slurp-barf' });
    expect(slurpBarf.some((e) => e.id === 'slurp-forward')).toBe(true);

    const byCustomKey = filterGuideEntries(PAREDIT_GUIDE_ENTRIES, {
      query: 'shift+alt+k',
      userBindings: { 'paredit.slurpSexpForward': ['shift+alt+k'] },
    });
    expect(byCustomKey.map((e) => e.id)).toContain('slurp-forward');
  });

  it('parses sandbox snippets with | cursor or «...» selection markers', () => {
    const cursorParsed = parseSandboxSnippet('(foo (bar |baz) quux)');
    expect(cursorParsed.text).toBe('(foo (bar baz) quux)');
    expect(cursorParsed.anchorOffset).toBe(10);
    expect(cursorParsed.activeOffset).toBe(10);

    const selParsed = parseSandboxSnippet('(defn greet [x] «(str "Hi " x)»)');
    expect(selParsed.text).toBe('(defn greet [x] (str "Hi " x))');
    expect(selParsed.anchorOffset).toBe(16);
    expect(selParsed.activeOffset).toBe(29);
  });
});
