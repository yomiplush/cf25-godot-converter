/**
 * Minimal RTF reader for the Formatted Text object.
 *
 * Fusion stores the RTF body as a CString. Godot Labels do not render RTF, so
 * this module extracts the plain text and the first font/size used. It does not
 * implement the full RTF specification: tables, embedded pictures, list
 * numbering, colour runs and per-run character formatting are not represented.
 * The IR conversion reports that approximation.
 */

export interface ParsedRtf {
  readonly text: string;
  readonly fontFace?: string;
  readonly fontSize?: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikeout: boolean;
}

interface RtfState {
  skip: boolean;
  destination: 'text' | 'fonttbl' | 'skip';
  ucSkip: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikeout: boolean;
  fontSize?: number;
  fontIndex?: number;
  capturingFont: boolean;
  fontName: string;
  fontEntryIndex?: number;
}

interface TextStyle {
  readonly fontIndex?: number;
  readonly fontSize?: number;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
  readonly strikeout: boolean;
}

const SKIP_DESTINATIONS = new Set([
  'colortbl',
  'stylesheet',
  'info',
  'pict',
  'object',
  'header',
  'footer',
  'footnote',
  'annotation',
  'listtable',
  'listoverridetable',
  'revtbl',
  'rsidtbl',
  'generator',
  'xmlnstbl',
  'datastore',
  'themedata',
  'colorschememapping',
  'latentstyles',
  'filetbl',
  'fldinst',
  'xe',
  'tc',
  'shppict',
  'nonshppict',
  'bkmkstart',
  'bkmkend',
  'field',
]);

const SPECIAL_CHARS: Readonly<Record<string, string>> = {
  emdash: '—',
  endash: '–',
  lquote: '‘',
  rquote: '’',
  ldblquote: '“',
  rdblquote: '”',
  bullet: '•',
};

let windows1252: TextDecoder | undefined;

function decodeByte(byte: number): string {
  if (byte < 0x80) return String.fromCharCode(byte);
  if (windows1252 === undefined) windows1252 = new TextDecoder('windows-1252', { fatal: false });
  return windows1252.decode(Uint8Array.of(byte));
}

function initialState(): RtfState {
  return {
    skip: false,
    destination: 'text',
    ucSkip: 1,
    bold: false,
    italic: false,
    underline: false,
    strikeout: false,
    capturingFont: false,
    fontName: '',
  };
}

export function parseRtf(source: string): ParsedRtf {
  const fontTable = new Map<number, string>();
  const text: string[] = [];
  const stack: RtfState[] = [initialState()];
  let defaultFontIndex: number | undefined;
  let firstStyle: TextStyle | undefined;
  let skipFallback = 0;
  let index = 0;

  const current = (): RtfState => stack[stack.length - 1] ?? initialState();
  const emit = (value: string): void => {
    const state = current();
    if (state.destination !== 'text' || state.skip) return;
    if (skipFallback > 0) {
      skipFallback -= Math.min(skipFallback, value.length);
      return;
    }
    if (firstStyle === undefined && value.trim().length > 0) {
      firstStyle = {
        fontIndex: state.fontIndex,
        fontSize: state.fontSize,
        bold: state.bold,
        italic: state.italic,
        underline: state.underline,
        strikeout: state.strikeout,
      };
    }
    text.push(value);
  };
  const emitChar = (value: string): void => {
    if (value.length > 1) {
      for (const character of value) emit(character);
      return;
    }
    emit(value);
  };

  while (index < source.length) {
    const character = source[index] ?? '';
    index += 1;
    if (character === '{') {
      stack.push({ ...current() });
      continue;
    }
    if (character === '}') {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (character === '\\') {
      const next = source[index] ?? '';
      if (next === '') break;
      if (next === "'") {
        const hex = source.slice(index + 1, index + 3);
        index += 3;
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) emitChar(decodeByte(code));
        continue;
      }
      if (next === '\\' || next === '{' || next === '}') {
        emitChar(next);
        index += 1;
        continue;
      }
      if (next === '~') {
        emitChar('\u00a0');
        index += 1;
        continue;
      }
      if (next === '-' || next === '_') {
        emitChar('-');
        index += 1;
        continue;
      }
      if (next === '*' ) {
        current().skip = true;
        index += 1;
        continue;
      }
      if (next === '\n' || next === '\r') {
        index += 1;
        continue;
      }
      const start = index;
      index += 1;
      while (index < source.length && /[A-Za-z]/.test(source[index] ?? '')) index += 1;
      const word = source.slice(start, index);
      let rawParameter = '';
      while (index < source.length && /[0-9-]/.test(source[index] ?? '')) {
        rawParameter += source[index] ?? '';
        index += 1;
      }
      if (source[index] === ' ') index += 1;
      const parameter = rawParameter.length === 0 ? undefined : Number.parseInt(rawParameter, 10);
      const state = current();
      if (word === 'bin') {
        index += Math.max(0, parameter ?? 0);
        continue;
      }
      if (state.destination === 'fonttbl') {
        if (word === 'f' && parameter !== undefined) {
          state.capturingFont = true;
          state.fontEntryIndex = parameter;
          state.fontName = '';
        }
        continue;
      }
      if (state.skip) continue;
      if (word === 'fonttbl') {
        state.destination = 'fonttbl';
        state.capturingFont = false;
        continue;
      }
      if (SKIP_DESTINATIONS.has(word)) {
        state.destination = 'skip';
        continue;
      }
      if (word === 'deff' && parameter !== undefined) {
        defaultFontIndex = parameter;
        continue;
      }
      if (word === 'f' && parameter !== undefined) {
        state.fontIndex = parameter;
        continue;
      }
      if (word === 'fs' && parameter !== undefined) {
        state.fontSize = parameter;
        continue;
      }
      if (word === 'b') {
        state.bold = parameter !== 0;
        continue;
      }
      if (word === 'i') {
        state.italic = parameter !== 0;
        continue;
      }
      if (word === 'ul') {
        state.underline = parameter !== 0;
        continue;
      }
      if (word === 'strike') {
        state.strikeout = parameter !== 0;
        continue;
      }
      if (word === 'plain') {
        state.bold = false;
        state.italic = false;
        state.underline = false;
        state.strikeout = false;
        state.fontIndex = undefined;
        state.fontSize = undefined;
        continue;
      }
      if (word === 'uc' && parameter !== undefined) {
        state.ucSkip = parameter;
        continue;
      }
      if (word === 'u' && parameter !== undefined) {
        const code = parameter < 0 ? parameter + 65536 : parameter;
        emitChar(String.fromCharCode(code & 0xffff));
        skipFallback = state.ucSkip;
        continue;
      }
      if (word === 'par' || word === 'line') {
        emit('\n');
        continue;
      }
      if (word === 'tab') {
        emit('\t');
        continue;
      }
      const special = SPECIAL_CHARS[word];
      if (special !== undefined) {
        emitChar(special);
        continue;
      }
      continue;
    }
    if (character === ';' && current().destination === 'fonttbl') {
      const state = current();
      if (state.capturingFont && state.fontEntryIndex !== undefined) {
        const name = state.fontName.trim();
        if (name.length > 0 && !fontTable.has(state.fontEntryIndex)) {
          fontTable.set(state.fontEntryIndex, name);
        }
      }
      state.capturingFont = false;
      state.fontName = '';
      continue;
    }
    if (character === '\r' || character === '\n') continue;
    const state = current();
    if (state.destination === 'fonttbl') {
      if (state.capturingFont) state.fontName += character;
      continue;
    }
    if (skipFallback > 0) {
      skipFallback -= 1;
      continue;
    }
    emit(character);
  }

  const chosenIndex = defaultFontIndex ?? firstStyle?.fontIndex ?? fontTable.keys().next().value;
  const fontFace =
    chosenIndex === undefined
      ? undefined
      : fontTable.get(chosenIndex) ?? fontTable.get(firstStyle?.fontIndex ?? -1);
  const fontSize = firstStyle?.fontSize;
  return {
    text: text.join(''),
    ...(fontFace === undefined || fontFace.length === 0 ? {} : { fontFace }),
    ...(fontSize === undefined ? {} : { fontSize: Math.max(1, Math.round(fontSize / 2)) }),
    bold: firstStyle?.bold ?? false,
    italic: firstStyle?.italic ?? false,
    underline: firstStyle?.underline ?? false,
    strikeout: firstStyle?.strikeout ?? false,
  };
}
