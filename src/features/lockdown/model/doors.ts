import { sameCell, type Cell } from "@/shared/grid";
import { DOOR_TRAVEL_TURNS, POWER_BUDGET, doorSpecs, type DoorPhase, type DoorSpec } from "./spec";

/**
 * 单扇门的运行态。
 * - open / closed 为稳态；closing / opening 为跨门动作相位。
 * - progress：动作相位中已推进的回合数，达到 DOOR_TRAVEL_TURNS 即落到稳态。
 * - blockedBy：动作被跨门角色占用而暂停时，记录占位角色，便于面板说明。
 */
export interface DoorState {
  readonly spec: DoorSpec;
  readonly phase: DoorPhase;
  readonly progress: number;
  readonly blockedBy: string | null;
}

/** 面板 / 规划器可下达的门序指令。 */
export type DoorCommand =
  | { type: "beginClose"; doorId: string }
  | { type: "beginOpen"; doorId: string };

export function createDoors(): DoorState[] {
  return doorSpecs.map((spec) => ({ spec, phase: "open" as const, progress: 0, blockedBy: null }));
}

/**
 * 门在当前相位下占用的电量（格）：
 * - 完全关闭（closed）：闭门占一格；
 * - 关合中（closing）：从开始关合到完成须占满两格；
 * - 开启中（opening）：仍按闭门的一格计费，直到实际打开才释放；
 * - 完全打开（open）：不占电量。
 */
export function powerDraw(phase: DoorPhase): number {
  switch (phase) {
    case "open":
      return 0;
    case "closed":
    case "opening":
      return 1;
    case "closing":
      return 2;
  }
}

export function powerUsed(doors: readonly DoorState[]): number {
  return doors.reduce((sum, door) => sum + powerDraw(door.phase), 0);
}

export function powerFree(doors: readonly DoorState[]): number {
  return POWER_BUDGET - powerUsed(doors);
}

export function doorAt(doors: readonly DoorState[], doorId: string): DoorState {
  const door = doors.find((candidate) => candidate.spec.id === doorId);
  if (!door) throw new Error(`Unknown door: ${doorId}`);
  return door;
}

/** 仅稳态门可接受新指令；已经进入跨门步骤的门需要先走完（或被暂停时维持）。 */
export function commandFeasible(doors: readonly DoorState[], command: DoorCommand): boolean {
  const door = doorAt(doors, command.doorId);
  if (command.type === "beginClose") {
    if (door.phase !== "open") return false;
    return powerFree(doors) >= powerDraw("closing");
  }
  return door.phase === "closed" && powerFree(doors) >= powerDraw("opening");
}

function applyCommand(doors: DoorState[], command: DoorCommand): DoorState[] {
  const door = doorAt(doors, command.doorId);
  if (command.type === "beginClose") {
    return doors.map((candidate) => candidate.spec.id === command.doorId
      ? { ...candidate, phase: "closing" as const, progress: 0, blockedBy: null }
      : candidate);
  }
  return doors.map((candidate) => candidate.spec.id === command.doorId
    ? { ...candidate, phase: "opening" as const, progress: 0, blockedBy: null }
    : candidate);
}

/** 门格上正有角色（玩家 / 守卫）占位。 */
function occupiedCell(spec: DoorSpec, occupants: readonly { id: string; cell: Cell }[]): string | null {
  const occupant = occupants.find((entry) => sameCell(entry.cell, spec.cell));
  return occupant?.id ?? null;
}

/**
 * 推进一个回合的门系统。
 * 1. 先尝试下达本回合指令（不可行则丢弃，规划器下轮按真实门态重排）；
 * 2. 已进入跨门步骤的门先结算：动作相位中的门若被角色占用则暂停（跨门角色需要先走完），
 *    否则推进进度，走满 DOOR_TRAVEL_TURNS 落到稳态并释放/切换电量。
 */
export function stepDoors(
  doors: readonly DoorState[],
  command: DoorCommand | null,
  occupants: readonly { id: string; cell: Cell }[]
): { doors: DoorState[]; accepted: DoorCommand | null; rejected: DoorCommand | null } {
  let next = [...doors];
  let accepted: DoorCommand | null = null;
  let rejected: DoorCommand | null = null;
  if (command) {
    if (commandFeasible(next, command)) {
      next = applyCommand(next, command);
      accepted = command;
    } else {
      rejected = command;
    }
  }
  next = next.map((door) => {
    if (door.phase !== "closing" && door.phase !== "opening") return { ...door, blockedBy: null };
    const blocker = occupiedCell(door.spec, occupants);
    if (blocker) return { ...door, blockedBy: blocker };
    const progress = door.progress + 1;
    if (progress < DOOR_TRAVEL_TURNS) return { ...door, progress, blockedBy: null };
    const phase: DoorPhase = door.phase === "closing" ? "closed" : "open";
    return { ...door, phase, progress: 0, blockedBy: null };
  });
  return { doors: next, accepted, rejected };
}

/** 关闭完成的门格不可通行；其余相位（含关合中）仍可通行，跨门角色可先走完。 */
export function blockedDoorKeys(doors: readonly DoorState[]): Set<string> {
  return new Set(doors.filter((door) => door.phase === "closed").map((door) => `${door.spec.cell.x},${door.spec.cell.y}`));
}

export function isDoorCell(cell: Cell): boolean {
  return doorSpecs.some((spec) => sameCell(spec.cell, cell));
}
