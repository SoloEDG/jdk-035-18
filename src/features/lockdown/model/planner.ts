import { cellKey, sameCell, type Cell } from "@/shared/grid";
import type { Level } from "@/shared/world";
import { POWER_BUDGET, doorSpecs, type DoorSpec } from "./spec";
import {
  commandFeasible,
  doorAt,
  powerDraw,
  powerFree,
  type DoorCommand,
  type DoorState
} from "./doors";
import { analyzeRoute, bfsDistance, doorDistanceToIntruder } from "./routing";

const HORIZON = 10;

export type PlanStatus = "blocking" | "delay" | "stalled";

export interface PlanStep {
  /** 相对当前回合的偏移，1 表示下一回合。 */
  readonly offset: number;
  readonly command: DoorCommand | null;
  readonly commandText: string | null;
  readonly phases: Readonly<Record<string, DoorState["phase"]>>;
  readonly powerUsed: number;
  readonly powerFree: number;
  /** 该轮结算后仍留下通路的走廊（门未关闭）。 */
  readonly openRoutes: readonly string[];
  /** 该轮入侵者到目标的最短步数，不可达为 null。 */
  readonly intruderDistance: number | null;
  readonly note: string | null;
}

export interface GreedyReport {
  readonly nearestDoorId: string;
  readonly stalls: boolean;
  readonly stallReason: string;
}

export interface LockdownPlan {
  readonly turn: number;
  readonly triggerGuardIds: readonly string[];
  readonly priorityDoorId: string;
  readonly priorityReason: string;
  readonly status: PlanStatus;
  /** 最早完成堵截（入侵者当前最短路线被切断）的绝对回合；无法堵截为 null。 */
  readonly interceptTurn: number | null;
  readonly steps: readonly PlanStep[];
  readonly greedyConflict: boolean;
  readonly greedyReport: GreedyReport | null;
  readonly advisories: readonly string[];
}

interface SimState {
  doors: DoorState[];
  intruder: Cell;
  commands: (DoorCommand | null)[];
}

function stateKey(doors: readonly DoorState[], intruder: Cell): string {
  return `${cellKey(intruder)}|${doors.map((door) => `${door.spec.id}:${door.phase}:${door.progress}`).join("|")}`;
}

function tickDoors(doors: readonly DoorState[], command: DoorCommand | null): DoorState[] {
  let next = doors.map((door) => ({ ...door }));
  if (command && commandFeasible(next, command)) {
    next = next.map((door) => door.spec.id === command.doorId
      ? { ...door, phase: command.type === "beginClose" ? "closing" as const : "opening" as const, progress: 0, blockedBy: null }
      : door);
  }
  return next.map((door) => {
    if (door.phase !== "closing" && door.phase !== "opening") return door;
    const progress = door.progress + 1;
    if (progress < 2) return { ...door, progress };
    return { ...door, phase: door.phase === "closing" ? ("closed" as const) : ("open" as const), progress: 0 };
  });
}

function advanceIntruder(level: Level, intruder: Cell, target: Cell, doors: readonly DoorState[]): Cell {
  const blocked = new Set(doors.filter((door) => door.phase === "closed").map((door) => cellKey(door.spec.cell)));
  if (bfsDistance(level, intruder, target, blocked) === null) return intruder;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const next = { x: intruder.x + dx, y: intruder.y + dy };
    if (blocked.has(cellKey(next))) continue;
    const remaining = bfsDistance(level, next, target, blocked);
    if (remaining !== null) return next;
  }
  return intruder;
}

interface SimResult {
  commands: (DoorCommand | null)[];
  doors: DoorState[];
  interceptOffset: number | null;
  blocked: boolean;
  openCommandCount: number;
}

/** 深度受限的指令序列枚举：状态空间很小（两门各 4 相位 × 进度），记忆化后穷举到 horizon。 */
function simulateCandidates(
  level: Level,
  initial: readonly DoorState[],
  intruderStart: Cell,
  target: Cell
): SimResult[] {
  const results: SimResult[] = [];
  const seen = new Set<string>();

  function dive(state: SimState, depth: number, interceptOffset: number | null, openCommands: number) {
    if (depth >= HORIZON) {
      results.push({
        commands: state.commands,
        doors: state.doors,
        interceptOffset,
        blocked: analyzeRoute(level, state.intruder, target, state.doors).distance === null,
        openCommandCount: openCommands
      });
      return;
    }
    // 同一深度、同一门态、同一入侵者位置的分支共享后续最优解；interceptOffset 已在门态中隐含（关闭即堵）。
    const key = `${depth}:${stateKey(state.doors, state.intruder)}:${interceptOffset ?? "x"}`;
    if (seen.has(key)) return;
    seen.add(key);

    const options: (DoorCommand | null)[] = [null];
    for (const door of state.doors) {
      if (door.phase === "open") options.push({ type: "beginClose", doorId: door.spec.id });
      if (door.phase === "closed") options.push({ type: "beginOpen", doorId: door.spec.id });
    }

    for (const command of options) {
      if (command && !commandFeasible(state.doors, command)) continue;
      const doors = tickDoors(state.doors, command);
      const before = analyzeRoute(level, state.intruder, target, state.doors).distance;
      const intruder = advanceIntruder(level, state.intruder, target, doors);
      const after = analyzeRoute(level, intruder, target, doors).distance;
      // 堵截判定：本回合有门刚完成关闭，且入侵者（移动后）的最短路线被切（距离增大或不可达）。
      let nextIntercept = interceptOffset;
      if (nextIntercept === null) {
        const justClosed = doors.some((door, index) => door.phase === "closed" && state.doors[index].phase === "closing");
        if (justClosed && (after === null || (before !== null && after > before))) nextIntercept = depth + 1;
      }
      dive(
        { doors, intruder, commands: [...state.commands, command] },
        depth + 1,
        nextIntercept,
        openCommands + (command?.type === "beginOpen" ? 1 : 0)
      );
    }
  }

  dive({ doors: initial.map((door) => ({ ...door })), intruder: intruderStart, commands: [] }, 0, null, 0);
  return results;
}

function describeCommand(command: DoorCommand | null): string | null {
  if (!command) return null;
  const spec = doorSpecs.find((candidate) => candidate.id === command.doorId)!;
  return command.type === "beginClose" ? `关合${spec.label}（${spec.id}）` : `释放${spec.label}（${spec.id}）`;
}

function buildSteps(
  level: Level,
  initial: readonly DoorState[],
  intruderStart: Cell,
  target: Cell,
  commands: readonly (DoorCommand | null)[],
  turn: number
): { steps: PlanStep[]; interceptTurn: number | null; blocked: boolean } {
  const steps: PlanStep[] = [];
  let doors = initial.map((door) => ({ ...door }));
  let intruder = intruderStart;
  let interceptTurn: number | null = null;

  commands.forEach((command, index) => {
    const beforePhases = doors.map((door) => door.phase);
    const beforeDistance = analyzeRoute(level, intruder, target, doors).distance;
    doors = tickDoors(doors, command);
    const closedDoorIndex = doors.findIndex((door, doorIndex) =>
      door.phase === "closed" && beforePhases[doorIndex] === "closing");
    const justClosed = closedDoorIndex >= 0;
    intruder = advanceIntruder(level, intruder, target, doors);
    const route = analyzeRoute(level, intruder, target, doors);
    if (interceptTurn === null && justClosed && (route.distance === null || (beforeDistance !== null && route.distance > beforeDistance))) {
      interceptTurn = turn + index + 1;
    }
    const note = justClosed ? `${doors[closedDoorIndex].spec.label}完成关闭，入侵者路线被切断或被迫绕行` : null;
    steps.push({
      offset: index + 1,
      command,
      commandText: describeCommand(command),
      phases: Object.fromEntries(doors.map((door) => [door.spec.id, door.phase])),
      powerUsed: doors.reduce((sum, door) => sum + powerDraw(door.phase), 0),
      powerFree: POWER_BUDGET - doors.reduce((sum, door) => sum + powerDraw(door.phase), 0),
      openRoutes: doorSpecs.filter((spec) => doorAt(doors, spec.id).phase !== "closed").map((spec) => spec.corridor),
      intruderDistance: route.distance,
      note
    });
  });
  return { steps, interceptTurn, blocked: analyzeRoute(level, intruder, target, doors).distance === null };
}

/** 贪心对照：先关离入侵者最近的门，再尝试另一扇（复现"占掉完成关闭所需电量"的死锁）。 */
function greedySchedule(
  level: Level,
  doors: readonly DoorState[],
  intruder: Cell,
  target: Cell
): { commands: (DoorCommand | null)[]; nearestDoorId: string; stalls: boolean; stallReason: string } {
  const ordered = [...doorSpecs].sort((a, b) =>
    doorDistanceToIntruder(a.id, intruder) - doorDistanceToIntruder(b.id, intruder));
  const nearest = ordered[0];
  const far = ordered[1];
  const work = doors.map((door) => ({ ...door }));
  const commands: (DoorCommand | null)[] = [];
  let stalls = false;
  let stallReason = "";

  for (let t = 0; t < HORIZON; t++) {
    let command: DoorCommand | null = null;
    const nearDoor = doorAt(work, nearest.id);
    const farDoor = doorAt(work, far.id);

    if (nearDoor.phase === "open") {
      // 先关眼前最近的门
      const desired: DoorCommand = { type: "beginClose", doorId: nearest.id };
      if (commandFeasible(work, desired)) command = desired;
    } else if (farDoor.phase === "open") {
      // 近门已进入关合（占两格）或已闭门（占一格）：每轮评估另一扇能否启动关合
      const desired: DoorCommand = { type: "beginClose", doorId: far.id };
      if (commandFeasible(work, desired)) {
        command = desired;
      } else {
        // 电量不足以启动远门关合，贪心序又不含释放 → 死锁
        stalls = true;
        stallReason = `${nearest.label}${nearDoor.phase === "closing" ? "关合占用两格" : "闭门占用一格"}，剩余 ${powerFree(work)} 格不足以启动${far.label}关合（需 ${powerDraw("closing")} 格），先关近门会锁死电量，需先释放再封控`;
      }
    }
    commands.push(command);
    const stepped = tickDoors(work, command);
    stepped.forEach((door, index) => { work[index] = door; });
  }
  return { commands, nearestDoorId: nearest.id, stalls, stallReason };
}

export interface PlanningContext {
  readonly level: Level;
  readonly turn: number;
  readonly doors: readonly DoorState[];
  readonly intruder: Cell;
  readonly target: Cell;
  readonly investigatingGuardIds: readonly string[];
  readonly occupants: readonly { id: string; cell: Cell }[];
}

export function planLockdown(context: PlanningContext): LockdownPlan {
  const { level, turn, doors, intruder, target, investigatingGuardIds } = context;
  const currentRoute = analyzeRoute(level, intruder, target, doors);

  // 优先封控：入侵者当前最短路线上的门；两扇都在时就近选择，都不在时取距离更近者。
  let prioritySpec: DoorSpec;
  let priorityReason: string;
  if (currentRoute.doorsOnPath.length) {
    prioritySpec = doorSpecs
      .filter((spec) => currentRoute.doorsOnPath.includes(spec.id))
      .sort((a, b) => doorDistanceToIntruder(a.id, intruder) - doorDistanceToIntruder(b.id, intruder))[0];
    priorityReason = `入侵者最短路线经过${prioritySpec.corridor}，优先封控${prioritySpec.label}`;
  } else {
    prioritySpec = [...doorSpecs].sort((a, b) =>
      doorDistanceToIntruder(a.id, intruder) - doorDistanceToIntruder(b.id, intruder))[0];
    priorityReason = "当前最短路线不经过受控门，按就近原则预置封控";
  }

  const candidates = simulateCandidates(level, doors.map((door) => ({ ...door })), intruder, target);
  const ranked = candidates.map((candidate) => {
    const built = buildSteps(level, doors, intruder, target, candidate.commands, turn);
    // 优先门最早进入关闭稳态的回合（用于在同等堵截速度下贴合封控优先级）。
    const priorityClosedAt = built.steps.findIndex((step) => step.phases[prioritySpec.id] === "closed");
    return { ...candidate, ...built, priorityClosedAt };
  }).sort((a, b) => {
    const ai = a.interceptOffset ?? Number.MAX_SAFE_INTEGER;
    const bi = b.interceptOffset ?? Number.MAX_SAFE_INTEGER;
    if (ai !== bi) return ai - bi;
    if (a.priorityClosedAt !== b.priorityClosedAt) return a.priorityClosedAt - b.priorityClosedAt;
    if (a.openCommandCount !== b.openCommandCount) return a.openCommandCount - b.openCommandCount;
    return a.commands.filter(Boolean).length - b.commands.filter(Boolean).length;
  });

  const best = ranked[0];
  const status: PlanStatus = best.blocked ? "blocking"
    : best.interceptTurn !== null ? "delay" : "stalled";

  const greedy = greedySchedule(level, doors, intruder, target);
  const greedyBuilt = buildSteps(level, doors, intruder, target, greedy.commands, turn);
  const greedyIntercept = greedyBuilt.interceptTurn;
  const greedyConflict = greedy.stalls
    || (best.interceptTurn !== null && (greedyIntercept === null || greedyIntercept > best.interceptTurn));

  const advisories: string[] = [];
  if (greedyConflict) {
    const firstRelease = best.steps.find((step) => step.command?.type === "beginOpen");
    if (firstRelease) {
      const releaseSpec = doorSpecs.find((spec) => spec.id === firstRelease.command?.doorId)!;
      advisories.push(`先释放${releaseSpec.label}腾出电量，再启动${prioritySpec.label}关合；第 ${firstRelease.offset} 轮起${releaseSpec.corridor}重新留下通路`);
    } else if (greedy.stalls) {
      advisories.push(greedy.stallReason);
    }
    const openTurns = best.steps.filter((step) => step.openRoutes.length).map((step) => step.offset);
    if (openTurns.length) advisories.push(`以下相对轮次仍有走廊留通：${openTurns.join("、")}`);
  }
  for (const occupant of context.occupants) {
    const standing = doorSpecs.find((spec) => sameCell(spec.cell, occupant.cell));
    if (standing) advisories.push(`${standing.label}门格被 ${occupant.id} 占用，跨门步骤走完前关合将自动暂停`);
  }
  if (status === "delay") advisories.push("封控只能迫使入侵者绕行，地图存在备用通路，需守卫同步收缩");
  if (status === "stalled") advisories.push("当前电量与门态下无法在规划窗口内切断路线");

  return {
    turn,
    triggerGuardIds: [...investigatingGuardIds],
    priorityDoorId: prioritySpec.id,
    priorityReason,
    status,
    interceptTurn: best.interceptTurn,
    steps: best.steps,
    greedyConflict,
    greedyReport: greedyConflict
      ? { nearestDoorId: greedy.nearestDoorId, stalls: greedy.stalls, stallReason: greedy.stallReason }
      : null,
    advisories
  };
}

export function nextPlannedCommand(plan: LockdownPlan | null): DoorCommand | null {
  if (!plan) return null;
  return plan.steps[0]?.command ?? null;
}
