/**
 * Compiles the supported event subset into the JSON read by the bundled
 * GDScript runtime. Only executable lines are emitted; unsupported lines stay
 * visible in report/events.json and report/issues.json.
 */

import type {
  DefinitionIR,
  ProjectIR,
} from '../ir/types.ts';
import type {
  EventAnalysis,
  EventLineAnalysis,
  FrameEventAnalysis,
  RuntimeAction,
  RuntimeCondition,
} from './semantics.ts';
import { planActiveAnimations } from '../godot/animations.ts';

export interface EventRuntimeNode {
  readonly kind: 'event' | 'group';
  readonly id?: string;
  readonly groupId?: number;
  readonly initialActive?: boolean;
  readonly conditions?: readonly RuntimeCondition[];
  readonly actions?: readonly RuntimeAction[];
  readonly children?: readonly EventRuntimeNode[];
}

export interface EventRuntimeFrame {
  readonly frameId: string;
  readonly frameIndex: number;
  readonly frameName: string;
  readonly program: readonly EventRuntimeNode[];
  readonly definitions: readonly Record<string, unknown>[];
  readonly instances: readonly { readonly id: string; readonly definitionId: string; readonly node: string }[];
  readonly stats: FrameEventAnalysis['stats'];
}

export interface EventRuntimeData {
  readonly schemaVersion: 1;
  readonly frames: readonly EventRuntimeFrame[];
}

export interface RuntimeLayout {
  readonly frameId: string;
  readonly instanceNodePaths: ReadonlyMap<string, string>;
}

function compileEventNode(line: EventLineAnalysis): EventRuntimeNode {
  const conditions: RuntimeCondition[] = [];
  for (const condition of line.conditions) {
    if (condition.compiled !== undefined) conditions.push(condition.compiled as RuntimeCondition);
  }
  const actions: RuntimeAction[] = [];
  for (const action of line.actions) {
    if (action.compiled !== undefined) actions.push(action.compiled as RuntimeAction);
  }
  return { kind: 'event', id: line.event.id, conditions, actions };
}

function compileProgram(frame: FrameEventAnalysis): EventRuntimeNode[] {
  const root: EventRuntimeNode[] = [];
  const stack: EventRuntimeNode[][] = [root];
  for (const line of frame.lines) {
    const current = stack[stack.length - 1] ?? root;
    if (line.group !== undefined) {
      const children: EventRuntimeNode[] = [];
      const group: EventRuntimeNode = {
        kind: 'group',
        groupId: line.group.id,
        initialActive: (line.group.flags & 1) === 0,
        children,
      };
      current.push(group);
      stack.push(children);
      continue;
    }
    if (line.endGroup === true) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    if (line.kind !== 'executable') continue;
    // SKIP is a no-op; a line consisting solely of SKIP is classified as a
    // comment and never reaches this branch.
    const node = compileEventNode(line);
    if ((node.actions?.length ?? 0) === 0) continue;
    current.push(node);
  }
  return root;
}

function runtimeDefinition(definition: DefinitionIR, frameRate: number): Record<string, unknown> {
  if (definition.kind === 'active') {
    const plans = planActiveAnimations(definition, frameRate);
    const initial = plans[0];
    const initialFrame = initial === undefined ? definition.frameIndex : 0;
    const animations = (definition.animations ?? []).map((animation, animationIndex) => ({
      name: animation.name,
      directions: plans
        .filter((plan) => plan.animationIndex === animationIndex)
        .map((plan) => ({ direction: plan.direction, animation: plan.name })),
    }));
    return {
      id: definition.id,
      kind: definition.kind,
      name: definition.name,
      ...(definition.alterableValues === undefined
        ? {}
        : { initialAlterableValues: definition.alterableValues }),
      ...(definition.animations === undefined
        ? {}
        : {
            animations,
            initialAnimation: initial?.animationIndex ?? 0,
            // Fusion objects start at direction 0; the first drawable
            // direction is only the visual fallback used when direction 0 has
            // no frames. Event actions such as "set direction" compare against
            // this movement direction, not the approximated display slot.
            initialDirection: 0,
            initialFrame,
          }),
    };
  }
  if (definition.kind === 'text') {
    return {
      id: definition.id,
      kind: definition.kind,
      name: definition.name,
      text: definition.text,
      ...(definition.sourceType === undefined ? {} : { sourceType: definition.sourceType }),
      ...(definition.initialValue === undefined ? {} : { initialValue: definition.initialValue }),
    };
  }
  return { id: definition.id, kind: definition.kind, name: definition.name, sourceType: definition.sourceType };
}

function targetIds(program: readonly EventRuntimeNode[], into: Set<string>): void {
  for (const node of program) {
    for (const condition of node.conditions ?? []) {
      if (condition.target !== undefined) into.add(condition.target);
    }
    for (const action of node.actions ?? []) {
      if (action.target !== undefined) into.add(action.target);
    }
    if (node.children !== undefined) targetIds(node.children, into);
  }
}

export function buildEventRuntimeData(
  ir: ProjectIR,
  analysis: EventAnalysis,
  layouts: readonly RuntimeLayout[],
): EventRuntimeData {
  const layoutByFrame = new Map(layouts.map((layout) => [layout.frameId, layout]));
  const definitionById = new Map(ir.definitions.map((definition) => [definition.id, definition]));
  const frames: EventRuntimeFrame[] = [];

  for (const frame of ir.frames) {
    const frameAnalysis = analysis.frames.find((entry) => entry.frameId === frame.id);
    if (frameAnalysis === undefined || frameAnalysis.stats.executableLines === 0) continue;
    const layout = layoutByFrame.get(frame.id);
    if (layout === undefined) continue;
    const program = compileProgram(frameAnalysis);
    const definitionIds = new Set<string>();
    const instances: { id: string; definitionId: string; node: string }[] = [];
    for (const instance of ir.instances) {
      if (instance.frameId !== frame.id) continue;
      definitionIds.add(instance.definitionId);
      const node = layout.instanceNodePaths.get(instance.id);
      if (node === undefined) continue;
      instances.push({ id: instance.id, definitionId: instance.definitionId, node });
    }
    targetIds(program, definitionIds);
    const definitions: Record<string, unknown>[] = [];
    for (const definitionId of [...definitionIds].sort()) {
      const definition = definitionById.get(definitionId);
      if (definition === undefined) continue;
      definitions.push(runtimeDefinition(definition, ir.frameRate));
    }
    frames.push({
      frameId: frame.id,
      frameIndex: frame.index,
      frameName: frame.name,
      program,
      definitions,
      instances,
      stats: frameAnalysis.stats,
    });
  }

  return { schemaVersion: 1, frames };
}
