/**
 * Compiles the supported event subset into the JSON read by the bundled
 * GDScript runtime. Only executable lines are emitted; unsupported lines stay
 * visible in report/events.json and report/issues.json.
 *
 * The MFA event tree is reconstructed from the editor nesting level stored in
 * every CEvent. A group is a node with children; any other event that has
 * following deeper lines is a parent event and gates its children.
 */

import type {
  DefinitionIR,
  ProjectIR,
} from '../ir/types.ts';
import type {
  BehaviourEventAnalysis,
  EventAnalysis,
  EventLineAnalysis,
  FrameEventAnalysis,
  RuntimeAction,
  RuntimeCondition,
} from './semantics.ts';
import type { RuntimeExpression } from './expressions.ts';
import { qualifierTargetKey } from './targets.ts';
import { planActiveAnimations } from '../godot/animations.ts';

export interface EventRuntimeNode {
  readonly kind: 'event' | 'group';
  readonly id?: string;
  readonly groupId?: number;
  readonly initialActive?: boolean;
  /** Original MFA event flags (ONCE/NOTALWAYS/REPEAT/...). */
  readonly flags?: number;
  readonly conditions?: readonly RuntimeCondition[];
  readonly actions?: readonly RuntimeAction[];
  readonly children?: readonly EventRuntimeNode[];
  /** Trigger keys ("loop:<lowercase name>") present in this subtree. */
  readonly triggers?: readonly string[];
}

/** An object-scoped behavior program, run for each alive owner instance. */
export interface EventRuntimeBehaviour {
  readonly id: string;
  readonly ownerDefinitionId: string;
  readonly name: string;
  readonly program: readonly EventRuntimeNode[];
}

export interface EventRuntimeFrame {
  readonly frameId: string;
  readonly frameIndex: number;
  readonly frameName: string;
  readonly width: number;
  readonly height: number;
  /** Frame background RGB, exposed by Window Control's background-colour getter. */
  readonly backgroundColor?: readonly [number, number, number];
  readonly program: readonly EventRuntimeNode[];
  readonly definitions: readonly Record<string, unknown>[];
  readonly behaviours?: readonly EventRuntimeBehaviour[];
  readonly instances: readonly {
    readonly id: string;
    readonly definitionId: string;
    readonly node: string;
    readonly layerIndex?: number;
  }[];
  /** Resolved qualifier targets: runtime key -> member definition ids. */
  readonly targetGroups?: readonly {
    readonly key: string;
    readonly name: string;
    readonly itemType: number;
    readonly definitions: readonly string[];
  }[];
  /** Frame-relative paths of the generated layer nodes (for created objects). */
  readonly layerPaths: readonly string[];
  readonly stats: FrameEventAnalysis['stats'];
}

export interface EventRuntimeData {
  readonly schemaVersion: 1;
  /** Application title shown by WindowTitle (Window Control expression 9). */
  readonly title?: string;
  readonly frames: readonly EventRuntimeFrame[];
  /** Frame number (IR 1-based index) -> generated scene path, for GOLEVEL. */
  readonly frameScenes: readonly { readonly index: number; readonly path: string }[];
  readonly globals: {
    readonly values: readonly number[];
    readonly strings: readonly string[];
  };
  /** Application player control bindings (keyboard keys by Fusion bit). */
  readonly playerControls?: readonly {
    readonly controlType: number;
    readonly keys: readonly number[];
  }[];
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
  return {
    kind: 'event',
    id: line.event.id,
    flags: line.event.flags,
    conditions,
    actions,
  };
}

interface LineTree {
  readonly line: EventLineAnalysis;
  readonly children: LineTree[];
}

function buildLineTree(lines: readonly EventLineAnalysis[]): LineTree[] {
  const root: LineTree[] = [];
  const stack: { level: number; children: LineTree[] }[] = [{ level: -1, children: root }];
  for (const line of lines) {
    if (line.endGroup === true) continue;
    const level = line.event.level ?? 0;
    while (stack.length > 1 && (stack[stack.length - 1]?.level ?? -1) >= level) stack.pop();
    const parent = stack[stack.length - 1] ?? { level: -1, children: root };
    const node: LineTree = { line, children: [] };
    parent.children.push(node);
    stack.push({ level, children: node.children });
  }
  return root;
}

function hasEventLevels(lines: readonly EventLineAnalysis[]): boolean {
  return lines.some((line) => line.event.level !== undefined);
}

function compileTree(nodes: readonly LineTree[]): EventRuntimeNode[] {
  const result: EventRuntimeNode[] = [];
  for (const node of nodes) {
    const line = node.line;
    if (line.group !== undefined) {
      const children = compileTree(node.children);
      if (children.length === 0) continue;
      result.push({
        kind: 'group',
        groupId: line.group.id,
        initialActive: (line.group.flags & 1) === 0,
        ...(line.event.flags === 0 ? {} : { flags: line.event.flags }),
        children,
      });
      continue;
    }
    // An event line with no actions can still gate its children. A REMARK
    // parent is a comment and never runs; unsupported parents block the
    // subtree because their condition cannot be evaluated.
    const isRemark = line.event.conditions.some(
      (condition) => condition.objectType === -1 && condition.id === -9,
    );
    const canGateChildren =
      line.kind === 'comment' &&
      !isRemark &&
      line.conditions.every((condition) => condition.supported) &&
      node.children.length > 0;
    if (line.kind !== 'executable' && !canGateChildren) continue;
    const children = compileTree(node.children);
    const compiled = compileEventNode(line);
    const triggers = new Set<string>();
    for (const condition of compiled.conditions ?? []) {
      if (condition.kind === 'onLoop' && condition.loopName !== undefined) {
        triggers.add(`loop:${condition.loopName.toLowerCase()}`);
      }
      if (condition.kind === 'onSafety' && condition.target !== undefined) {
        triggers.add(`safety:${condition.target}`);
      }
      if (
        condition.kind === 'menuSelected' &&
        condition.menuId !== undefined &&
        !condition.negate
      ) {
        triggers.add(`menu:${condition.menuId}`);
      }
      if (
        (condition.kind === 'qExact' || condition.kind === 'qFalse' || condition.kind === 'qEqual') &&
        condition.target !== undefined
      ) {
        triggers.add(`${condition.kind.toLowerCase()}:${condition.target}`);
      }
      if (condition.kind === 'quitApplication') {
        triggers.add('quit');
      }
    }
    for (const child of children) {
      for (const trigger of child.triggers ?? []) triggers.add(trigger);
    }
    result.push({
      ...compiled,
      ...(children.length === 0 ? {} : { children }),
      ...(triggers.size === 0 ? {} : { triggers: [...triggers].sort() }),
    });
  }
  return result;
}

function compileProgramLegacy(lines: readonly EventLineAnalysis[]): EventRuntimeNode[] {
  const root: EventRuntimeNode[] = [];
  const stack: EventRuntimeNode[][] = [root];
  for (const line of lines) {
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
    const node = compileEventNode(line);
    if ((node.actions?.length ?? 0) === 0) continue;
    current.push(node);
  }
  return root;
}

function compileProgram(lines: readonly EventLineAnalysis[]): EventRuntimeNode[] {
  if (!hasEventLevels(lines)) return compileProgramLegacy(lines);
  return compileTree(buildLineTree(lines));
}

/**
 * Frame and global event programs number their groups independently. The
 * runtime keeps one active-state table per scene, so global group ids get a
 * distinct namespace; group actions in the same program use the same offset.
 */
const GLOBAL_GROUP_ID_OFFSET = 0x40000000;

function namespaceGroups(
  nodes: readonly EventRuntimeNode[],
  offset: number,
): EventRuntimeNode[] {
  return nodes.map((node) => {
    const actions = node.actions?.map((action) =>
      action.kind === 'groupActivate' || action.kind === 'groupDeactivate'
        ? { ...action, groupId: (action.groupId ?? 0) + offset }
        : action,
    );
    const children =
      node.children === undefined ? undefined : namespaceGroups(node.children, offset);
    return {
      ...node,
      ...(node.kind === 'group' ? { groupId: (node.groupId ?? 0) + offset } : {}),
      ...(actions === undefined ? {} : { actions }),
      ...(children === undefined ? {} : { children }),
    };
  });
}

function namespaceGlobalGroups(nodes: readonly EventRuntimeNode[]): EventRuntimeNode[] {
  return namespaceGroups(nodes, GLOBAL_GROUP_ID_OFFSET);
}

/** Behavior group ids live in a separate range so they cannot share state. */
const BEHAVIOUR_GROUP_ID_BASE = 0x20000000;
const BEHAVIOUR_GROUP_ID_STEP = 0x00010000;

function runtimeDefinition(
  definition: DefinitionIR,
  frameRate: number,
  ir: ProjectIR,
  scenePath: string,
): Record<string, unknown> {
  if (definition.kind === 'active') {
    const plans = planActiveAnimations(definition, frameRate);
    const initial = plans[0];
    const initialFrame = initial === undefined ? definition.frameIndex : 0;
    const asset = ir.assets.find(
      (candidate) => candidate.kind === 'image' && candidate.id === definition.assetId,
    );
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
      scenePath,
      ...(asset?.kind === 'image' ? { width: asset.width, height: asset.height } : {}),
      origin: definition.origin,
      actionPoint: definition.actionPoint,
      ...(definition.alterableValues === undefined
        ? {}
        : { initialAlterableValues: definition.alterableValues }),
      ...(definition.alterableStrings === undefined
        ? {}
        : { initialAlterableStrings: definition.alterableStrings }),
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
      ...(definition.obstacle === undefined ? {} : { obstacle: definition.obstacle }),
      ...(definition.collision === undefined ? {} : { collision: definition.collision }),
      ...(definition.extensionName === undefined
        ? {}
        : { extensionName: definition.extensionName }),
      ...(definition.extensionFile === undefined
        ? {}
        : { extensionFile: definition.extensionFile }),
    };
  }
  if (definition.kind === 'text') {
    return {
      id: definition.id,
      kind: definition.kind,
      name: definition.name,
      scenePath,
      text: definition.text,
      width: definition.boxSize.width,
      height: definition.boxSize.height,
      ...(definition.sourceType === undefined ? {} : { sourceType: definition.sourceType }),
      ...(definition.player === undefined ? {} : { player: definition.player }),
      ...(definition.alterableValues === undefined
        ? {}
        : { initialAlterableValues: definition.alterableValues }),
      ...(definition.alterableStrings === undefined
        ? {}
        : { initialAlterableStrings: definition.alterableStrings }),
      ...(definition.initialValue === undefined ? {} : { initialValue: definition.initialValue }),
      ...(definition.counterMinimum === undefined || definition.counterMaximum === undefined
        ? {}
        : { counterMinimum: definition.counterMinimum, counterMaximum: definition.counterMaximum }),
      ...(definition.answers === undefined
        ? {}
        : {
            answers: definition.answers.map((answer) => ({
              text: answer.text,
              ...(answer.flags === undefined ? {} : { flags: answer.flags }),
              ...(answer.correct === undefined ? {} : { correct: answer.correct }),
            })),
          }),
    };
  }
  return {
    id: definition.id,
    kind: definition.kind,
    name: definition.name,
    scenePath,
    sourceType: definition.sourceType,
    ...(definition.alterableValues === undefined
      ? {}
      : { initialAlterableValues: definition.alterableValues }),
    ...(definition.alterableStrings === undefined
      ? {}
      : { initialAlterableStrings: definition.alterableStrings }),
    ...(definition.obstacle === undefined ? {} : { obstacle: definition.obstacle }),
    ...(definition.collision === undefined ? {} : { collision: definition.collision }),
    ...(definition.extensionName === undefined
      ? {}
      : { extensionName: definition.extensionName }),
    ...(definition.extensionFile === undefined
      ? {}
      : { extensionFile: definition.extensionFile }),
  };
}

function expressionTargets(expression: RuntimeExpression | undefined, into: Set<string>): void {
  if (expression === undefined) return;
  for (const instruction of expression.program) {
    if (typeof instruction === 'number' || !('op' in instruction)) continue;
    if (instruction.op === 'object') into.add(instruction.target);
  }
}

function targetIds(program: readonly EventRuntimeNode[], into: Set<string>): void {
  for (const node of program) {
    for (const condition of node.conditions ?? []) {
      if (condition.target !== undefined) into.add(condition.target);
      if (condition.target2 !== undefined) into.add(condition.target2);
      expressionTargets(condition.expression, into);
      expressionTargets(condition.indexExpression, into);
      expressionTargets(condition.delayExpression, into);
      expressionTargets(condition.animationExpression, into);
    }
    for (const action of node.actions ?? []) {
      if (action.target !== undefined) into.add(action.target);
      if (action.target2 !== undefined) into.add(action.target2);
      if (action.createTarget !== undefined) into.add(action.createTarget);
      if (action.position?.parentDefinitionId !== undefined) {
        into.add(action.position.parentDefinitionId);
      }
      if (action.createPosition?.parentDefinitionId !== undefined) {
        into.add(action.createPosition.parentDefinitionId);
      }
      expressionTargets(action.expression, into);
      expressionTargets(action.indexExpression, into);
      expressionTargets(action.directionExpression, into);
      expressionTargets(action.animationExpression, into);
      expressionTargets(action.frameExpression, into);
      expressionTargets(action.countExpression, into);
      expressionTargets(action.loopNameExpression, into);
    }
    if (node.children !== undefined) targetIds(node.children, into);
  }
}

function frameScenePath(index: number): string {
  return `res://frames/f_${String(index).padStart(4, '0')}.tscn`;
}

export function buildEventRuntimeData(
  ir: ProjectIR,
  analysis: EventAnalysis,
  layouts: readonly RuntimeLayout[],
): EventRuntimeData {
  const layoutByFrame = new Map(layouts.map((layout) => [layout.frameId, layout]));
  const definitionById = new Map(ir.definitions.map((definition, index) => [definition.id, { definition, index }]));
  const frames: EventRuntimeFrame[] = [];

  // Global events are one program executed by every frame that does not set
  // the frame flag 0x0400 ("Exclude global events"). Their targets are
  // project-wide groups, so they can be compiled once and appended after the
  // frame's own program. The MFA documentation does not state an execution
  // order; the existing after-frame order is kept.
  const globalProgram =
    analysis.global !== undefined && analysis.global.stats.executableLines > 0
      ? namespaceGlobalGroups(compileProgram(analysis.global.lines))
      : [];
  // Target groups are only needed when the global program actually runs. A
  // project whose global events are all unsupported should not carry its
  // global object table into every frame's runtime data.
  const globalTargetGroups =
    globalProgram.length === 0
      ? []
      : (ir.globalEvents?.eventQualifiers ?? []).map((qualifier) => ({
          key: qualifierTargetKey(qualifier.id),
          name: qualifier.name,
          itemType: qualifier.itemType,
          definitions: qualifier.definitionIds,
        }));

  const behaviourById = new Map((ir.behaviours ?? []).map((behaviour) => [behaviour.id, behaviour]));
  const behaviourAnalysesByFrame = new Map<string, BehaviourEventAnalysis[]>();
  for (const behaviourAnalysis of analysis.behaviours ?? []) {
    if (behaviourAnalysis.stats.executableLines === 0) continue;
    let frameId = behaviourAnalysis.frameId;
    if (frameId === undefined) {
      const behaviour = behaviourById.get(behaviourAnalysis.behaviourId);
      const prefix = behaviour?.ownerDefinitionId.split('/')[0];
      if (prefix !== undefined && ir.frames.some((frame) => frame.id === prefix)) frameId = prefix;
    }
    if (frameId === undefined) continue;
    const list = behaviourAnalysesByFrame.get(frameId) ?? [];
    list.push(behaviourAnalysis);
    behaviourAnalysesByFrame.set(frameId, list);
  }

  for (const frame of ir.frames) {
    const frameAnalysis = analysis.frames.find((entry) => entry.frameId === frame.id);
    if (frameAnalysis === undefined) continue;
    const layout = layoutByFrame.get(frame.id);
    if (layout === undefined) continue;
    const frameProgram =
      frameAnalysis.stats.executableLines > 0 ? compileProgram(frameAnalysis.lines) : [];
    const frameGlobalProgram = frame.excludesGlobalEvents === true ? [] : globalProgram;
    const behaviourPrograms: EventRuntimeBehaviour[] = [];
    const behaviourTargetGroups: {
      key: string;
      name: string;
      itemType: number;
      definitions: readonly string[];
    }[] = [];
    for (const [behaviourPosition, behaviourAnalysis] of (
      behaviourAnalysesByFrame.get(frame.id) ?? []
    ).entries()) {
      const behaviour = behaviourById.get(behaviourAnalysis.behaviourId);
      if (behaviour === undefined) continue;
      const behaviourProgram = namespaceGroups(
        compileProgram(behaviourAnalysis.lines),
        BEHAVIOUR_GROUP_ID_BASE + behaviourPosition * BEHAVIOUR_GROUP_ID_STEP,
      );
      if (behaviourProgram.length === 0) continue;
      behaviourPrograms.push({
        id: behaviour.id,
        ownerDefinitionId: behaviour.ownerDefinitionId,
        name: behaviour.name,
        program: behaviourProgram,
      });
      for (const qualifier of behaviour.eventQualifiers ?? []) {
        behaviourTargetGroups.push({
          key: qualifierTargetKey(qualifier.id),
          name: qualifier.name,
          itemType: qualifier.itemType,
          definitions: qualifier.definitionIds,
        });
      }
    }
    if (
      frameProgram.length === 0 &&
      frameGlobalProgram.length === 0 &&
      behaviourPrograms.length === 0
    ) {
      continue;
    }
    const program = [...frameProgram, ...frameGlobalProgram];
    const definitionIds = new Set<string>();
    const layerIndexById = new Map(frame.layers.map((layer, index) => [layer.id, index]));
    const instances: {
      id: string;
      definitionId: string;
      node: string;
      layerIndex: number;
    }[] = [];
    for (const instance of ir.instances) {
      if (instance.frameId !== frame.id) continue;
      definitionIds.add(instance.definitionId);
      const node = layout.instanceNodePaths.get(instance.id);
      if (node === undefined) continue;
      instances.push({
        id: instance.id,
        definitionId: instance.definitionId,
        node,
        layerIndex: layerIndexById.get(instance.layerId) ?? 0,
      });
    }
    const targetGroups = [
      ...(frame.eventQualifiers ?? []).map((qualifier) => ({
        key: qualifierTargetKey(qualifier.id),
        name: qualifier.name,
        itemType: qualifier.itemType,
        definitions: qualifier.definitionIds,
      })),
      ...(frameGlobalProgram.length === 0 ? [] : globalTargetGroups),
      ...behaviourTargetGroups,
    ];
    for (const group of targetGroups) {
      for (const definitionId of group.definitions) definitionIds.add(definitionId);
    }
    targetIds(program, definitionIds);
    for (const behaviour of behaviourPrograms) {
      definitionIds.add(behaviour.ownerDefinitionId);
      targetIds(behaviour.program, definitionIds);
    }
    const definitions: Record<string, unknown>[] = [];
    for (const definitionId of [...definitionIds].sort()) {
      const entry = definitionById.get(definitionId);
      if (entry === undefined) continue;
      definitions.push(
        runtimeDefinition(
          entry.definition,
          ir.frameRate,
          ir,
          `res://objects/o_${String(entry.index + 1).padStart(4, '0')}.tscn`,
        ),
      );
    }
    frames.push({
      frameId: frame.id,
      frameIndex: frame.index,
      frameName: frame.name,
      width: frame.size?.width ?? ir.frameSize.width,
      height: frame.size?.height ?? ir.frameSize.height,
      ...(frame.background === undefined ? {} : { backgroundColor: frame.background }),
      program,
      definitions,
      ...(behaviourPrograms.length === 0 ? {} : { behaviours: behaviourPrograms }),
      instances,
      ...(targetGroups.length === 0 ? {} : { targetGroups }),
      layerPaths: frame.layers.map((_, index) => `Layer_${String(index + 1).padStart(4, '0')}`),
      stats: frameAnalysis.stats,
    });
  }

  return {
    schemaVersion: 1,
    title: ir.title,
    frames,
    frameScenes: ir.frames.map((frame) => ({
      index: frame.index,
      path: frameScenePath(frame.index),
    })),
    globals: {
      values: (ir.globals?.values ?? []).map((value) =>
        typeof value.value === 'number' ? value.value : 0,
      ),
      strings: (ir.globals?.strings ?? []).map((value) =>
        typeof value.value === 'string' ? value.value : String(value.value),
      ),
    },
    ...(ir.playerControls === undefined
      ? {}
      : {
          playerControls: ir.playerControls.map((control) => ({
            controlType: control.controlType,
            keys: control.keys.slice(0, 8),
          })),
        }),
  };
}
