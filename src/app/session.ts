import { sameCell } from "@/shared/grid";
import type { Command, GuardPerception, RunEvent, Stance } from "@/shared/world";
import { archive } from "@/features/map";
import { createActor, resolveCommand, stances, type Actor } from "@/features/player";
import { advanceGuards, createGuards, respondToClues, type Guard } from "@/features/patrol";
import { measure } from "@/features/alert";
import { describeTurn, initialEvent, markObjective, type Objective } from "@/features/mission";
import { blockedDoorKeys } from "@/features/lockdown/model/doors";
import { createLockdown, updateLockdown, type LockdownState } from "@/features/lockdown/model/engine";

export interface Session {
  readonly turn: number;
  readonly actor: Actor;
  readonly guards: readonly Guard[];
  readonly readings: readonly GuardPerception[];
  readonly objective: Objective;
  readonly lockdown: LockdownState;
  readonly log: readonly RunEvent[];
}

export function startSession(): Session {
  return {
    turn: 0,
    actor: createActor(archive.start),
    guards: createGuards(archive),
    readings: [],
    objective: { phase: "retrieve", securedAt: null },
    lockdown: createLockdown(),
    log: [initialEvent]
  };
}

export function applyCommand(session: Session, command: Command): Session {
  if (session.objective.phase === "escaped" || session.objective.phase === "caught") return session;
  // 上一轮结束时已关闭的门，在本回合玩家 / 守卫移动前即不可通行。
  const blocked = blockedDoorKeys(session.lockdown.doors);
  const movement = resolveCommand(archive, session.actor, command, session.guards.map((guard) => guard.cell), blocked);
  if (!movement) return session;

  const turn = session.turn + 1;
  const contactBefore = session.guards.some((guard) => sameCell(guard.cell, movement.actor.cell));
  const moved = contactBefore ? session.guards : advanceGuards(archive, session.guards, blocked);
  const sensors = moved.map((guard) => ({ id: guard.route.id, cell: guard.cell, facing: guard.facing }));
  const trace = movement.crossed.length ? movement.crossed : [movement.actor.cell];
  const readings = measure(archive, sensors, trace, movement.footsteps, session.readings, stances[movement.actor.stance].sightGain);
  const guards = respondToClues(moved, readings);
  const caught = contactBefore || moved.some((guard) => sameCell(guard.cell, movement.actor.cell))
    || readings.some((reading) => reading.points >= 100);
  const objective = markObjective(archive, session.objective, trace, caught, turn);

  // 移动落定后再结算门：跨门角色（玩家 / 守卫）本回合已走完，占位只暂停尚未完成的关合。
  const target = objective.phase === "retrieve" ? archive.objective : archive.exit;
  const lockdownUpdate = updateLockdown(session.lockdown, {
    level: archive,
    turn,
    readings,
    guardModes: guards.map((guard) => ({ id: guard.route.id, mode: guard.mode })),
    intruder: movement.actor.cell,
    target,
    guardCells: guards.map((guard) => ({ id: guard.route.id, cell: guard.cell })),
    playerCell: movement.actor.cell
  });

  const identified = guards.filter((guard, index) => guard.mode === "investigate" && moved[index].mode !== guard.mode)
    .map((guard) => guard.route.id);
  const turnEvents = describeTurn({ turn, before: session.objective, after: objective, observations: readings, identified });
  const log = [...session.log, ...turnEvents, ...lockdownUpdate.events].slice(-30);
  return { turn, actor: movement.actor, guards, readings, objective, lockdown: lockdownUpdate.lockdown, log };
}

export type { Stance };
