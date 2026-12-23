/**
 * Decodes the parsed Fusion menu bar into the data the generated menu runtime
 * uses to build PopupMenu items. The IR keeps the raw CMenuItem records; this
 * module is the single place that decides labels, separators, initial
 * enabled/checked state and accelerator keys.
 *
 * Fusion CAccel.fVirt follows WinAPI ACCEL: 0x01 means the key field is a
 * virtual-key code, 0x04 Shift, 0x08 Ctrl and 0x10 Alt. Bit 0x80 is not
 * documented and is ignored. The menu item flags are documented at
 * mfa.ilikefemboys.com: 0x01 disabled, 0x08 checked, 0x10 parent, 0x80 footer.
 */

import type { MenuAcceleratorIR, MenuBarIR, MenuItemIR } from '../ir/types.ts';

export interface RuntimeMenuAccelerator {
  /** Godot Key:KEY_* value, without modifier mask bits. */
  readonly key: number;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export interface RuntimeMenuItem {
  readonly label?: string;
  readonly id?: number;
  readonly separator?: boolean;
  readonly disabled?: boolean;
  readonly checked?: boolean;
  /** Shortcut text Fusion stores after a tab in the item name, for reports. */
  readonly shortcut?: string;
  readonly accelerator?: RuntimeMenuAccelerator;
  /** Uppercase Fusion mnemonic letter (the character after `&`). */
  readonly mnemonic?: string;
  /** Godot resource path of an icon matched through CMenuImage id. */
  readonly icon?: string;
  readonly children?: readonly RuntimeMenuItem[];
}

export interface RuntimeMenuData {
  readonly schemaVersion: 1;
  readonly visible: true;
  readonly items: readonly RuntimeMenuItem[];
}

const GODOT_KEY_BY_FUSION_VK: Readonly<Record<number, number>> = {
  8: 4194308, // Backspace
  9: 4194306, // Tab
  13: 4194309, // Enter
  16: 4194325, // Shift
  17: 4194326, // Ctrl
  18: 4194328, // Alt
  19: 4194313, // Pause
  20: 4194329, // Caps Lock
  27: 4194305, // Escape
  32: 32, // Space
  33: 4194323, // Page Up
  34: 4194324, // Page Down
  35: 4194318, // End
  36: 4194317, // Home
  37: 4194319, // Left
  38: 4194320, // Up
  39: 4194321, // Right
  40: 4194322, // Down
  44: 4194314, // Print Screen
  45: 4194311, // Insert
  46: 4194312, // Delete
  186: 59,
  187: 61,
  188: 44,
  189: 45,
  190: 46,
  191: 47,
  192: 96,
  219: 91,
  220: 92,
  221: 93,
  222: 39,
  144: 4194330, // Num Lock
  145: 4194331, // Scroll Lock
};

function fusionKeyToGodot(virtualKey: number): number | undefined {
  if (virtualKey >= 48 && virtualKey <= 57) return virtualKey;
  if (virtualKey >= 65 && virtualKey <= 90) return virtualKey;
  if (virtualKey >= 112 && virtualKey <= 123) return 4194332 + (virtualKey - 112);
  return GODOT_KEY_BY_FUSION_VK[virtualKey];
}

export function decodeMenuAccelerator(
  accelerator: MenuAcceleratorIR,
): RuntimeMenuAccelerator | undefined {
  const key = fusionKeyToGodot(accelerator.key);
  if (key === undefined) return undefined;
  return {
    key,
    // 0x01 only says the key is a virtual-key code; it is not a modifier.
    ctrl: (accelerator.shift & 0x08) !== 0,
    alt: (accelerator.shift & 0x10) !== 0,
    shift: (accelerator.shift & 0x04) !== 0,
  };
}

/**
 * Removes Fusion mnemonics and splits the tab-separated shortcut label. Fusion
 * writes `(&F)` after localized titles and `&F` in plain titles; the character
 * immediately after the ampersand is the Alt mnemonic in both forms.
 */
function decodeLabel(name: string): { label: string; shortcut?: string; mnemonic?: string } {
  const tab = name.indexOf('\t');
  const title = tab >= 0 ? name.slice(0, tab) : name;
  const shortcut = tab >= 0 ? name.slice(tab + 1) : undefined;
  const mnemonicMatch = /&([^&])/.exec(title);
  const mnemonic =
    mnemonicMatch === null ? undefined : mnemonicMatch[1]?.toUpperCase();
  const label = title.replace(/&/g, '');
  return {
    label,
    ...(shortcut === undefined || shortcut.length === 0 ? {} : { shortcut }),
    ...(mnemonic === undefined ? {} : { mnemonic }),
  };
}

function acceleratorMap(menu: MenuBarIR): ReadonlyMap<number, RuntimeMenuAccelerator> {
  const map = new Map<number, RuntimeMenuAccelerator>();
  for (const accelerator of menu.accelerators) {
    const decoded = decodeMenuAccelerator(accelerator);
    if (decoded === undefined || map.has(accelerator.command)) continue;
    map.set(accelerator.command, decoded);
  }
  return map;
}

function convertItem(
  item: MenuItemIR,
  accelerators: ReadonlyMap<number, RuntimeMenuAccelerator>,
  icons: ReadonlyMap<number, string>,
): RuntimeMenuItem {
  const { label, shortcut, mnemonic } = decodeLabel(item.name);
  if (label.trim().length === 0) return { separator: true };
  const disabled = (item.flags & 0x0001) !== 0;
  const checked = (item.flags & 0x0008) !== 0;
  const icon = item.id === undefined ? undefined : icons.get(item.id);
  if (item.children !== undefined && item.children.length > 0) {
    return {
      label,
      ...(disabled ? { disabled: true } : {}),
      ...(mnemonic === undefined ? {} : { mnemonic }),
      ...(icon === undefined ? {} : { icon }),
      children: item.children.map((child) => convertItem(child, accelerators, icons)),
    };
  }
  const accelerator =
    item.id === undefined ? undefined : accelerators.get(item.id);
  return {
    label,
    ...(item.id === undefined ? {} : { id: item.id }),
    ...(disabled ? { disabled: true } : {}),
    ...(checked ? { checked: true } : {}),
    ...(shortcut === undefined ? {} : { shortcut }),
    ...(mnemonic === undefined ? {} : { mnemonic }),
    ...(icon === undefined ? {} : { icon }),
    ...(accelerator === undefined ? {} : { accelerator }),
  };
}

export function buildRuntimeMenuData(
  menu: MenuBarIR,
  icons: ReadonlyMap<number, string> = new Map(),
): RuntimeMenuData {
  const accelerators = acceleratorMap(menu);
  const items: RuntimeMenuItem[] = [];
  for (const item of menu.items) {
    const converted = convertItem(item, accelerators, icons);
    // MenuBar has no separator between top-level menus; Fusion's top-level
    // separators have no meaning to emit.
    if (converted.separator === true) continue;
    items.push(converted);
  }
  return { schemaVersion: 1, visible: true, items };
}
