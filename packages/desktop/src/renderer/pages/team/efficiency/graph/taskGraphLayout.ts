/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import type { ITeamTaskItem } from '@/common/types/team/teamTypes';

export const GRAPH_NODE_WIDTH = 208;
export const GRAPH_NODE_HEIGHT = 66;
export const GRAPH_COLUMN_GAP = 72;
export const GRAPH_ROW_GAP = 14;
export const GRAPH_PADDING = 16;
/** A task with more prerequisites than this gets its finished leaf prerequisites folded into one node. */
export const GRAPH_FOLD_FAN_IN = 6;

const ORDERING_PASSES = 4;

export type GraphTaskNode = {
  kind: 'task';
  id: string;
  task: ITeamTaskItem;
  layer: number;
  x: number;
  y: number;
};

export type GraphFoldNode = {
  kind: 'fold';
  /** `fold:<target task id>` */
  id: string;
  targetId: string;
  taskIds: string[];
  layer: number;
  x: number;
  y: number;
};

export type GraphNode = GraphTaskNode | GraphFoldNode;

export type GraphEdge = {
  id: string;
  from: string;
  to: string;
  /** The prerequisite is not finished, so it still holds the dependent back. */
  open: boolean;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
};

export type TaskGraphLayout = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Finished tasks left out because only open work is shown. */
  hiddenFinished: number;
  width: number;
  height: number;
};

export type TaskGraphOptions = {
  showFinished: boolean;
  /** Number of standalone cards that fit across the viewport. */
  columns?: number;
  /** Fold ids the user expanded. */
  expandedFolds?: ReadonlySet<string>;
};

export const graphColumns = (width: number): number =>
  Math.max(1, Math.floor((width - 2 * GRAPH_PADDING + GRAPH_COLUMN_GAP) / (GRAPH_NODE_WIDTH + GRAPH_COLUMN_GAP)));

export const foldIdFor = (taskId: string): string => `fold:${taskId}`;

const isFinished = (task: ITeamTaskItem): boolean => task.status === 'completed';

const STATUS_ORDER: Record<string, number> = { in_progress: 0, pending: 1, completed: 2 };

const pushTo = (map: Map<string, string[]>, key: string, value: string) => {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
};

/**
 * Lays out the task dependency graph left to right: prerequisites on the left, dependents on
 * the right. Pure and deterministic so it can be unit tested without a DOM.
 *
 * - Open work and its direct prerequisites are shown unless `showFinished` is set.
 * - Tasks without visible links wrap below the dependency paths without affecting their positions.
 * - When a task has more than GRAPH_FOLD_FAN_IN prerequisites, its finished prerequisites that
 *   nothing else depends on are folded into a single node (unless the user expanded that fold).
 * - Layers come from the longest prerequisite chain; sources are pulled next to their
 *   dependents; rows are ordered with a few barycenter sweeps to cut edge crossings.
 * - Edge end points are spread along the node sides so parallel edges do not share a point.
 */
export function buildTaskGraph(tasks: readonly ITeamTaskItem[], options: TaskGraphOptions): TaskGraphLayout {
  const live = tasks.filter((task) => task.status !== 'deleted');
  const open = live.filter((task) => !isFinished(task));
  const required = new Set(open.flatMap((task) => task.blocked_by));
  const shown = options.showFinished ? live : live.filter((task) => !isFinished(task) || required.has(task.id));
  const hiddenFinished = live.length - shown.length;
  const byId = new Map(shown.map((task) => [task.id, task]));

  const prerequisites = new Map<string, string[]>();
  const dependents = new Map<string, string[]>();
  for (const task of shown) {
    const ids = [...new Set(task.blocked_by)].filter((id) => id !== task.id && byId.has(id));
    prerequisites.set(task.id, ids);
    for (const id of ids) pushTo(dependents, id, task.id);
  }

  const isolatedIds = new Set(
    shown.filter((task) => prerequisites.get(task.id)!.length === 0 && !dependents.has(task.id)).map((task) => task.id)
  );
  const isolated = shown
    .filter((task) => isolatedIds.has(task.id))
    .toSorted(
      (a, b) =>
        (STATUS_ORDER[a.status] ?? 3) - (STATUS_ORDER[b.status] ?? 3) ||
        b.updated_at - a.updated_at ||
        a.id.localeCompare(b.id)
    );
  const connected = shown.filter((task) => !isolatedIds.has(task.id));

  // Fold finished leaf prerequisites of high fan-in tasks.
  const folds: Array<{ id: string; targetId: string; taskIds: string[] }> = [];
  const folded = new Set<string>();
  for (const task of connected) {
    const ids = prerequisites.get(task.id)!;
    if (ids.length <= GRAPH_FOLD_FAN_IN) continue;
    const id = foldIdFor(task.id);
    if (options.expandedFolds?.has(id)) continue;
    const leaves = ids.filter(
      (prerequisiteId) =>
        isFinished(byId.get(prerequisiteId)!) &&
        prerequisites.get(prerequisiteId)!.length === 0 &&
        dependents.get(prerequisiteId)?.length === 1 &&
        !folded.has(prerequisiteId)
    );
    if (leaves.length < 2) continue;
    for (const leaf of leaves) folded.add(leaf);
    folds.push({ id, targetId: task.id, taskIds: leaves });
  }

  // Vertices and their incoming links.
  const vertexTasks = connected.filter((task) => !folded.has(task.id));
  const incoming = new Map<string, string[]>();
  for (const task of vertexTasks) {
    incoming.set(
      task.id,
      prerequisites.get(task.id)!.filter((id) => !folded.has(id))
    );
  }
  for (const fold of folds) {
    incoming.set(fold.id, []);
    incoming.get(fold.targetId)!.push(fold.id);
  }
  const outgoing = new Map<string, string[]>();
  for (const [to, froms] of incoming) for (const from of froms) pushTo(outgoing, from, to);

  // Stable base order: creation time, then id. Fold nodes sit with their target.
  const createdAt = (id: string): number => {
    const task = byId.get(id);
    if (task) return task.created_at;
    const fold = folds.find((item) => item.id === id);
    return fold ? (byId.get(fold.targetId)?.created_at ?? 0) : 0;
  };
  const vertexIds = [...vertexTasks.map((task) => task.id), ...folds.map((fold) => fold.id)].toSorted(
    (a, b) => createdAt(a) - createdAt(b) || a.localeCompare(b)
  );

  // Longest-path layering with a cycle guard.
  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  const layerOf = (id: string): number => {
    const known = layer.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const froms = incoming.get(id) ?? [];
    const value = froms.length > 0 ? 1 + Math.max(...froms.map(layerOf)) : 0;
    visiting.delete(id);
    layer.set(id, value);
    return value;
  };
  for (const id of vertexIds) layerOf(id);
  // Pull sources next to their nearest dependent so leaf prerequisites do not trail long edges.
  for (const id of vertexIds) {
    if ((incoming.get(id) ?? []).length > 0) continue;
    const tos = outgoing.get(id) ?? [];
    if (tos.length === 0) continue;
    layer.set(id, Math.max(0, Math.min(...tos.map((to) => layer.get(to)!)) - 1));
  }

  const layerCount = vertexIds.length > 0 ? Math.max(...vertexIds.map((id) => layer.get(id)!)) + 1 : 0;
  const layers: string[][] = Array.from({ length: layerCount }, (): string[] => []);
  for (const id of vertexIds) layers[layer.get(id)!].push(id);

  // Barycenter ordering on centered row positions so layers of different sizes compare fairly.
  const position = new Map<string, number>();
  const refresh = (ids: string[]) => ids.forEach((id, index) => position.set(id, index - (ids.length - 1) / 2));
  layers.forEach(refresh);
  const reorder = (ids: string[], neighbours: (id: string) => string[]) => {
    const keyed = ids.map((id, index) => {
      const links = neighbours(id);
      const key =
        links.length > 0
          ? links.reduce((sum, link) => sum + (position.get(link) ?? 0), 0) / links.length
          : (position.get(id) ?? index);
      return { id, key, index };
    });
    keyed.sort((a, b) => a.key - b.key || a.index - b.index);
    keyed.forEach((item, index) => {
      ids[index] = item.id;
    });
    refresh(ids);
  };
  for (let pass = 0; pass < ORDERING_PASSES; pass++) {
    for (let index = 1; index < layers.length; index++) reorder(layers[index], (id) => incoming.get(id) ?? []);
    for (let index = layers.length - 2; index >= 0; index--) reorder(layers[index], (id) => outgoing.get(id) ?? []);
  }

  // Coordinates.
  const maxRows = Math.max(0, ...layers.map((ids) => ids.length));
  const rowHeight = GRAPH_NODE_HEIGHT + GRAPH_ROW_GAP;
  const columnWidth = GRAPH_NODE_WIDTH + GRAPH_COLUMN_GAP;
  const point = new Map<string, { x: number; y: number }>();
  layers.forEach((ids, layerIndex) => {
    const offset = ((maxRows - ids.length) / 2) * rowHeight;
    ids.forEach((id, row) => {
      point.set(id, { x: GRAPH_PADDING + layerIndex * columnWidth, y: GRAPH_PADDING + offset + row * rowHeight });
    });
  });

  const nodes: GraphNode[] = vertexIds.map((id) => {
    const { x, y } = point.get(id)!;
    const task = byId.get(id);
    if (task) return { kind: 'task', id, task, layer: layer.get(id)!, x, y };
    const fold = folds.find((item) => item.id === id)!;
    return { kind: 'fold', id, targetId: fold.targetId, taskIds: fold.taskIds, layer: layer.get(id)!, x, y };
  });

  // Keep standalone cards out of the layering pass so the arrows stay in place.
  const columns = Math.max(1, options.columns ?? 1);
  isolated.forEach((task, index) => {
    const column = index % columns;
    nodes.push({
      kind: 'task',
      id: task.id,
      task,
      layer: column,
      x: GRAPH_PADDING + column * columnWidth,
      y: GRAPH_PADDING + (maxRows + Math.floor(index / columns)) * rowHeight,
    });
  });
  const totalColumns = Math.max(layerCount, Math.min(columns, isolated.length));
  const totalRows = maxRows + Math.ceil(isolated.length / columns);

  // Spread ports: outgoing along the right side ordered by target row, incoming along the left.
  const portY = (id: string, links: string[], link: string) => {
    const sorted = links.toSorted((a, b) => point.get(a)!.y - point.get(b)!.y || a.localeCompare(b));
    return point.get(id)!.y + (GRAPH_NODE_HEIGHT * (sorted.indexOf(link) + 1)) / (sorted.length + 1);
  };
  const edges: GraphEdge[] = [];
  for (const to of vertexIds) {
    for (const from of incoming.get(to) ?? []) {
      const source = byId.get(from);
      edges.push({
        id: `${from}->${to}`,
        from,
        to,
        open: source ? !isFinished(source) : false,
        x1: point.get(from)!.x + GRAPH_NODE_WIDTH,
        y1: portY(from, outgoing.get(from) ?? [], to),
        x2: point.get(to)!.x,
        y2: portY(to, incoming.get(to) ?? [], from),
      });
    }
  }

  return {
    nodes,
    edges,
    hiddenFinished,
    width: totalColumns > 0 ? GRAPH_PADDING * 2 + totalColumns * columnWidth - GRAPH_COLUMN_GAP : 0,
    height: totalRows > 0 ? GRAPH_PADDING * 2 + totalRows * rowHeight - GRAPH_ROW_GAP : 0,
  };
}

/** Counts how many pairs of edges between the same two layers cross. Used to check the ordering. */
export function countCrossings(layout: Pick<TaskGraphLayout, 'edges'>): number {
  let crossings = 0;
  const { edges } = layout;
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const a = edges[i];
      const b = edges[j];
      if (a.x1 !== b.x1 || a.x2 !== b.x2) continue;
      if ((a.y1 - b.y1) * (a.y2 - b.y2) < 0) crossings++;
    }
  }
  return crossings;
}
