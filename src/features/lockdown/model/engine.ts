import type { Cell } from "@/shared/grid";
import type { GuardPerception, Level, RunEvent } from "@/shared/world";
import { createDoors, stepDoors, type DoorCommand, type DoorState } from "./doors";
import { planLockdown, type LockdownPlan } from "./planner";
import { doorSpecs } from "./spec";

/** 调查被视为新触发的最低暴露读数（与守卫转入调查的感知强度对齐）。 */
const TRIGGER_THRESHOLD = 1;

export interface LockdownState {
  readonly doors: readonly DoorState[];
  /** 最近一次规划（每次有新调查都会重算，其余回合也按真实门态滚动重排）。 */
  readonly plan: LockdownPlan | null;
  /** 上一回合处于调查态的守卫，用于识别"新的调查"。 */
  readonly investigatingGuardIds: readonly string[];
  /** 上一回合被执行的指令，供面板回放。 */
  readonly lastCommand: DoorCommand | null;
  readonly lastRejected: DoorCommand | null;
  /** 仍处警戒时保持 true；全部冷却后转入释放流程。 */
  readonly active: boolean;
}

export function createLockdown(): LockdownState {
  return { doors: createDoors(), plan: null, investigatingGuardIds: [], lastCommand: null, lastRejected: null, active: false };
}

interface LockdownUpdate {
  readonly lockdown: LockdownState;
  readonly events: RunEvent[];
}

interface UpdateContext {
  readonly level: Level;
  readonly turn: number;
  readonly readings: readonly GuardPerception[];
  readonly guardModes: readonly { id: string; mode: string }[];
  readonly intruder: Cell;
  readonly target: Cell;
  readonly guardCells: readonly { id: string; cell: Cell }[];
  readonly playerCell: Cell;
}

function investigatingIds(readings: readonly GuardPerception[], guardModes: readonly { id: string; mode: string }[]): string[] {
  const alerted = new Set(readings.filter((reading) => reading.points >= TRIGGER_THRESHOLD || reading.sawPlayer || reading.heard > 0)
    .map((reading) => reading.id));
  return guardModes.filter((guard) => guard.mode === "investigate" || guard.mode === "search" || alerted.has(guard.id))
    .map((guard) => guard.id);
}

function doorEvent(turn: number, text: string): RunEvent {
  return { turn, tone: "alert", text };
}

/**
 * 每回合封控结算：
 * 1. 依据最新读数 / 守卫占位识别新调查，重算（或滚动重排）门序；
 * 2. 取规划首条指令在当前真实门态上执行，不可行则丢弃并等下一轮重排；
 * 3. 警戒全部解除且仍有闭门时，安排释放，把电量还给场地。
 */
export function updateLockdown(previous: LockdownState, context: UpdateContext): LockdownUpdate {
  const { level, turn, readings, guardModes, intruder, target, guardCells, playerCell } = context;
  const current = investigatingIds(readings, guardModes);
  const fresh = current.filter((id) => !previous.investigatingGuardIds.includes(id));
  const occupants = [
    ...guardCells.map((guard) => ({ id: `守卫${guard.id}`, cell: guard.cell })),
    { id: "玩家", cell: playerCell }
  ];

  let doors = previous.doors;
  let plan = previous.plan;
  const events: RunEvent[] = [];
  let lastCommand: DoorCommand | null = null;
  let lastRejected: DoorCommand | null = null;
  let active = previous.active;

  const hasEngagement = current.length > 0;
  if (hasEngagement) {
    active = true;
    if (fresh.length) {
      events.push(doorEvent(turn, `新调查：守卫 ${fresh.join("、")} 触发封控规划，重排门序`));
    }
    const planned = planLockdown({
      level, turn, doors, intruder, target, investigatingGuardIds: current, occupants
    });
    plan = planned;
    if (fresh.length) {
      const priority = doorSpecs.find((spec) => spec.id === planned.priorityDoorId);
      events.push(doorEvent(turn, `优先封控${priority?.corridor ?? planned.priorityDoorId}：${planned.priorityReason}`));
      if (planned.interceptTurn !== null) {
        events.push(doorEvent(turn, `最早可在第 ${planned.interceptTurn} 轮堵住入侵者（状态：${statusLabel(planned.status)}）`));
      }
    }
    const command = planned.steps[0]?.command ?? null;
    const stepped = stepDoors(doors, command, occupants);
    doors = stepped.doors;
    lastCommand = stepped.accepted;
    lastRejected = stepped.rejected;
    if (stepped.accepted) events.push(doorEvent(turn, describeExecuted(stepped.accepted)));
    if (stepped.rejected) events.push(doorEvent(turn, `门序暂不可行（电量或相位不足），下轮按真实门态重排`));
  } else if (active) {
    // 警戒解除：规划器不再压新指令，逐步释放仍关闭 / 动作中的门。
    const closedDoor = doors.find((door) => door.phase === "closed");
    const command: DoorCommand | null = closedDoor ? { type: "beginOpen", doorId: closedDoor.spec.id } : null;
    const stepped = stepDoors(doors, command, occupants);
    doors = stepped.doors;
    lastCommand = stepped.accepted;
    lastRejected = stepped.rejected;
    if (stepped.accepted) events.push(doorEvent(turn, `警戒解除，${describeExecuted(stepped.accepted)}`));
    if (doors.every((door) => door.phase === "open")) {
      active = false;
      plan = null;
    }
  }

  for (const door of doors) {
    if (door.blockedBy) {
      events.push(doorEvent(turn, `${door.spec.label}关合被 ${door.blockedBy} 占位暂停，等待跨门步骤走完`));
    }
  }

  return {
    lockdown: { doors, plan, investigatingGuardIds: current, lastCommand, lastRejected, active },
    events
  };
}

function describeExecuted(command: DoorCommand): string {
  const spec = doorSpecs.find((candidate) => candidate.id === command.doorId);
  return command.type === "beginClose"
    ? `启动${spec?.label ?? command.doorId}关合（占用两格电量，持续两个回合）`
    : `释放${spec?.label ?? command.doorId}（开启期间仍占一格，实际打开后归还）`;
}

export function statusLabel(status: LockdownPlan["status"]): string {
  return status === "blocking" ? "可切断" : status === "delay" ? "仅能迟滞" : "窗口内无法封控";
}
