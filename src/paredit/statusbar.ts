'use strict';
import * as vscode from 'vscode';
import * as statusbar from '../statusbar';
import * as paredit from './extension';

export class StatusBar {
  private _visible: boolean;
  private _keyMap: string;

  private _toggleBarItem: vscode.StatusBarItem;
  private _guideBarItem: vscode.StatusBarItem;

  constructor(keymap: string) {
    this._toggleBarItem = vscode.window.createStatusBarItem(
      'paredit',
      vscode.StatusBarAlignment.Right,
      null
    );
    this._toggleBarItem.text = '(λ)';
    this._toggleBarItem.tooltip = '';
    this._toggleBarItem.command = 'paredit.togglemode';
    this._toggleBarItem.name = 'Calva: Paredit Strict Mode';

    this._guideBarItem = vscode.window.createStatusBarItem(
      'paredit.visualGuide',
      vscode.StatusBarAlignment.Right,
      null
    );
    this._guideBarItem.text = '$(book) Paredit';
    this._guideBarItem.tooltip =
      'Open Calva Paredit Visual Guide & Key-Press Trainer (59 animated GIFs + Sandbox)';
    this._guideBarItem.command = 'calva.paredit.openVisualGuide';
    this._guideBarItem.name = 'Calva: Paredit Visual Guide';

    this._visible = false;
    this.keyMap = keymap;

    paredit.onPareditKeyMapChanged((keymap) => {
      this.keyMap = keymap;
    });
  }

  get keyMap() {
    return this._keyMap;
  }

  set keyMap(keymap: string) {
    this._keyMap = keymap;
    this.updateUIState();
  }

  updateUIState() {
    switch (this.keyMap.trim().toLowerCase()) {
      case 'original':
        this.visible = true;
        this._toggleBarItem.text = '(λ)';
        this._toggleBarItem.tooltip = 'Toggle to Strict Mode';
        this._toggleBarItem.color = undefined;
        break;
      case 'strict':
        this.visible = true;
        this._toggleBarItem.text = '[λ]';
        this._toggleBarItem.tooltip = 'Toggle to Original Mode';
        this._toggleBarItem.color = undefined;
        break;
      default:
        this.visible = true;
        this._toggleBarItem.text = 'λ';
        this._toggleBarItem.tooltip =
          'Calva Paredit Keymap is set to none, Toggle to Strict Mode is Disabled';
        this._toggleBarItem.color = statusbar.color.inactive;
    }
  }

  get visible(): boolean {
    return this._visible;
  }

  set visible(value: boolean) {
    if (value) {
      this._toggleBarItem.show();
      this._guideBarItem.show();
    } else {
      this._toggleBarItem.hide();
      this._guideBarItem.hide();
    }
  }

  dispose() {
    this._toggleBarItem.dispose();
    this._guideBarItem.dispose();
  }
}
