import { cellKey, sameCell, type Cell } from "@/shared/grid";
import type { Level } from "@/shared/world";
import { isWalkable } from "@/features/map/lib/layout";
import { doorSpecs } from "./spec";
import type { DoorState } from "./doors";

export interface RouteInfo {
  /** 当前门态下，入侵者到目标的最短步数；不可达为 null。 */
  readonly distance: number | null;
  /** 最短路径上经过的受控门 id（按经过顺序）。 */
  readonly doorsOnPath: readonly string[];
}

function passable(level: Level, cell: Cell, blocked: Set<string>): boolean {
  return isWalkable(level, cell) && !blocked.has(cellKey(cell));
}

/** BFS 最短距离（四邻接，关闭门视为不可通行）。 */
export function bfsDistance(level: Level, from: Cell, to: Cell, blocked: Set<string>): number | null {
  if (blocked.has(cellKey(from)) || !passable(level, to, blocked)) return null;
  const seen = new Map<string, number>([[cellKey(from), 0]]);
  const queue: Cell[] = [from];
  while (queue.length) {
    const current = queue.shift()!;
    const distance = seen.get(cellKey(current))!;
    if (sameCell(current, to)) return distance;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const next = { x: current.x + dx, y: current.y + dy };
      const key = cellKey(next);
      if (seen.has(key) || !passable(level, next, blocked)) continue;
      seen.set(key, distance + 1);
      queue.push(next);
    }
  }
  return null;
}

function blockedKeys(doors: readonly DoorState[]): Set<string> {
  return new Set(doors.filter((door) => door.phase === "closed").map((door) => `${door.spec.cell.x},${door.spec.cell.y}`));
}

/** 计算给定门态下入侵者到目标的路线信息。 */
export function analyzeRoute(level: Level, intruder: Cell, target: Cell, doors: readonly DoorState[]): RouteInfo {
  const blocked = blockedKeys(doors);
  const distance = bfsDistance(level, intruder, target, blocked);
  const doorsOnPath: string[] = [];
  if (distance !== null) {
    // 逐门判断：该门是否落在某条最短路径上（关闭它会让最短距离增大或不可达）。
    for (const spec of doorSpecs) {
      const withDoorClosed = new Set(blocked);
      withDoorClosed.add(cellKey(spec.cell));
      const rerouted = bfsDistance(level, intruder, target, withDoorClosed);
      if (rerouted === null || rerouted > distance) doorsOnPath.push(spec.id);
    }
  }
  return { distance, doorsOnPath };
}

/** 某扇门距离入侵者当前格的曼哈顿步数（用于同优先级时就近封控）。 */
export function doorDistanceToIntruder(doorId: string, intruder: Cell): number {
  const spec = doorSpecs.find((candidate) => candidate.id === doorId)!;
  return Math.abs(spec.cell.x - intruder.x) + Math.abs(spec.cell.y - intruder.y);
}
