import type { Cell } from "@/shared/grid";

/** 全场可挪用的封控电量（格）。 */
export const POWER_BUDGET = 2;
/** 门从开始关合到完全关闭 / 从开始开启到完全打开所需的回合数（占满两格电量的持续时长）。 */
export const DOOR_TRAVEL_TURNS = 2;

/** 门的稳态 / 动作相位。 */
export type DoorPhase = "open" | "closing" | "closed" | "opening";

export interface DoorSpec {
  readonly id: string;
  readonly label: string;
  readonly corridor: string;
  readonly cell: Cell;
}

/**
 * 两条走廊各一段受控门：
 * - 门甲位于北侧穿越走廊（D8 咽喉），门乙位于南侧穿越走廊（J8 咽喉）。
 * 两门之间是东西两区之间仅有的两条横向连接。
 */
export const doorSpecs: readonly DoorSpec[] = [
  { id: "D1", label: "北门", corridor: "北侧穿越走廊", cell: { x: 7, y: 3 } },
  { id: "D2", label: "南门", corridor: "南侧穿越走廊", cell: { x: 7, y: 9 } }
];

export function doorSpecAt(cell: Cell): DoorSpec | undefined {
  return doorSpecs.find((spec) => spec.cell.x === cell.x && spec.cell.y === cell.y);
}
