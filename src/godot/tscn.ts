/**
 * Serializer for Godot 4 text scenes (`format=3`).
 *
 * The format is written by hand rather than through a Godot export step so the
 * browser can produce it, and so the output is stable: properties are emitted in
 * a fixed order, resource ids are derived from paths, and nothing time- or
 * machine-dependent is included (design section 6).
 */

import { DiagnosticError } from '../core/diagnostics.ts';
import { limitValue } from '../core/limits.ts';

export type PropValue =
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'stringName'; readonly value: string }
  | { readonly kind: 'number'; readonly value: number }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'vector2'; readonly x: number; readonly y: number }
  | { readonly kind: 'color'; readonly r: number; readonly g: number; readonly b: number; readonly a: number }
  | { readonly kind: 'nodePath'; readonly value: string }
  | { readonly kind: 'extResource'; readonly id: string }
  | { readonly kind: 'subResource'; readonly id: string }
  | { readonly kind: 'raw'; readonly value: string };

export const str = (value: string): PropValue => ({ kind: 'string', value });
export const stringName = (value: string): PropValue => ({ kind: 'stringName', value });
export const num = (value: number): PropValue => ({ kind: 'number', value });
export const bool = (value: boolean): PropValue => ({ kind: 'bool', value });
export const vec2 = (x: number, y: number): PropValue => ({ kind: 'vector2', x, y });
export const color = (r: number, g: number, b: number, a = 1): PropValue => ({
  kind: 'color',
  r,
  g,
  b,
  a,
});
export const nodePath = (value: string): PropValue => ({ kind: 'nodePath', value });
export const extResource = (id: string): PropValue => ({ kind: 'extResource', id });
export const subResource = (id: string): PropValue => ({ kind: 'subResource', id });
/** Pre-serialized Godot value for nested resource properties (SpriteFrames). */
export const raw = (value: string): PropValue => ({ kind: 'raw', value });

export interface ExtResource {
  readonly type: string;
  readonly path: string;
  readonly id: string;
}

export interface SceneNode {
  readonly name: string;
  /** Omitted for an instanced node, which takes its type from the scene. */
  readonly type?: string;
  /** Omitted only for the scene root. */
  readonly parent?: string;
  readonly instance?: string;
  /** Position among siblings, required for child-property overrides. */
  readonly index?: number;
  readonly props?: readonly (readonly [string, PropValue])[];
}

export interface SubResource {
  readonly type: string;
  readonly id: string;
  readonly props?: readonly (readonly [string, PropValue])[];
}

export interface SceneSpec {
  readonly extResources: readonly ExtResource[];
  readonly subResources?: readonly SubResource[];
  readonly nodes: readonly SceneNode[];
}

const SCENE_FORMAT = 3;

export function quote(value: string): string {
  let out = '';
  for (const char of value) {
    switch (char) {
      case '\\':
        out += '\\\\';
        break;
      case '"':
        out += '\\"';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\r':
        out += '\\r';
        break;
      case '\t':
        out += '\\t';
        break;
      default:
        out += char;
    }
  }
  return `"${out}"`;
}

/**
 * Godot accepts `Vector2(120, 64)` and `Vector2(120.5, 64)`, but not exponent
 * notation for small fractions, so those are expanded to fixed decimals.
 */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    throw new DiagnosticError('E_IR_INVALID', { path: 'value', expected: 'finite number' });
  }
  if (Number.isInteger(value)) return String(value);
  const fixed = value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return fixed === '-0' ? '0' : fixed;
}

export function formatValue(value: PropValue): string {
  switch (value.kind) {
    case 'string':
      return quote(value.value);
    case 'stringName':
      return `&${quote(value.value)}`;
    case 'number':
      return formatNumber(value.value);
    case 'bool':
      return value.value ? 'true' : 'false';
    case 'vector2':
      return `Vector2(${formatNumber(value.x)}, ${formatNumber(value.y)})`;
    case 'color':
      return `Color(${formatNumber(value.r)}, ${formatNumber(value.g)}, ${formatNumber(value.b)}, ${formatNumber(value.a)})`;
    case 'nodePath':
      return `NodePath(${quote(value.value)})`;
    case 'extResource':
      return `ExtResource(${quote(value.id)})`;
    case 'subResource':
      return `SubResource(${quote(value.id)})`;
    case 'raw':
      return value.value;
  }
}

/** Stable resource id: same path always yields the same id in the same file. */
export function resourceId(type: string, path: string, used: Set<string>): string {
  let hash = 0x811c9dc5;
  for (const char of `${type}:${path}`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const base = `1_${hash.toString(36).padStart(6, '0').slice(0, 6)}`;
  let id = base;
  let attempt = 0;
  while (used.has(id)) {
    attempt += 1;
    id = `${base}${attempt}`;
  }
  used.add(id);
  return id;
}

export function serializeScene(spec: SceneSpec): string {
  const lines: string[] = [];
  const subResources = spec.subResources ?? [];
  const loadSteps = spec.extResources.length + subResources.length + 1;
  lines.push(`[gd_scene load_steps=${loadSteps} format=${SCENE_FORMAT}]`);
  lines.push('');

  for (const resource of spec.extResources) {
    lines.push(
      `[ext_resource type=${quote(resource.type)} path=${quote(resource.path)} id=${quote(resource.id)}]`,
    );
  }
  if (spec.extResources.length > 0) lines.push('');
  for (const resource of subResources) {
    lines.push(`[sub_resource type=${quote(resource.type)} id=${quote(resource.id)}]`);
    for (const [key, value] of resource.props ?? []) {
      lines.push(`${key} = ${formatValue(value)}`);
    }
    lines.push('');
  }

  for (const [index, node] of spec.nodes.entries()) {
    const parts = [`name=${quote(node.name)}`];
    if (node.type !== undefined) parts.push(`type=${quote(node.type)}`);
    if (node.parent !== undefined) parts.push(`parent=${quote(node.parent)}`);
    if (node.instance !== undefined) parts.push(`instance=ExtResource(${quote(node.instance)})`);
    if (node.index !== undefined) parts.push(`index="${node.index}"`);
    lines.push(`[node ${parts.join(' ')}]`);
    for (const [key, value] of node.props ?? []) {
      lines.push(`${key} = ${formatValue(value)}`);
    }
    if (index < spec.nodes.length - 1) lines.push('');
  }

  const text = `${lines.join('\n')}\n`;
  if (text.length > limitValue('maxOutputBytes')) {
    throw new DiagnosticError('E_LIMIT_EXCEEDED', { limit: 'maxOutputBytes', value: text.length });
  }
  return text;
}

export function serializeProjectSettings(settings: ProjectSettings): string {
  const lines = [
    '; Generated by cf25-godot-converter. Edit the source MFA and convert again.',
    '; Manual additions belong in game/custom/ so regeneration keeps them.',
    '',
    'config_version=5',
    '',
    '[application]',
    '',
    `config/name=${quote(settings.name)}`,
    `run/main_scene=${quote(settings.mainScene)}`,
    'config/features=PackedStringArray("4.5", "GL Compatibility")',
    '',
    '[display]',
    '',
    `window/size/viewport_width=${settings.viewportWidth}`,
    `window/size/viewport_height=${settings.viewportHeight}`,
    'window/stretch/mode="canvas_items"',
    'window/stretch/aspect="keep"',
    '',
    '[rendering]',
    '',
    'renderer/rendering_method="gl_compatibility"',
    'renderer/rendering_method.mobile="gl_compatibility"',
    `environment/defaults/default_clear_color=Color(${settings.clearColor.join(', ')})`,
    '',
  ];
  return lines.join('\n');
}

export interface ProjectSettings {
  readonly name: string;
  readonly mainScene: string;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly clearColor: readonly [number, number, number, number];
}
