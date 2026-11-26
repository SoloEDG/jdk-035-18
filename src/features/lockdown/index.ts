export { POWER_BUDGET, DOOR_TRAVEL_TURNS, doorSpecs, type DoorPhase } from "./model/spec";
export {
  createDoors,
  stepDoors,
  blockedDoorKeys,
  powerDraw,
  powerUsed,
  powerFree,
  commandFeasible,
  type DoorState,
  type DoorCommand
} from "./model/doors";
export { planLockdown, type LockdownPlan, type PlanStep } from "./model/planner";
export { analyzeRoute, bfsDistance } from "./model/routing";
export { createLockdown, updateLockdown, statusLabel, type LockdownState } from "./model/engine";
export { default as LockdownPanel } from "./ui/LockdownPanel.vue";
