<script setup lang="ts">
import { computed } from "vue";
import { AlarmCheck, BatteryCharging, DoorClosed, DoorOpen, Hourglass, Lock, TriangleAlert } from "lucide-vue-next";
import { POWER_BUDGET } from "../model/spec";
import { powerDraw, powerUsed, type DoorState } from "../model/doors";
import { statusLabel, type LockdownState } from "../model/engine";
import type { PlanStep } from "../model/planner";

const props = defineProps<{ lockdown: LockdownState }>();

const phaseLabels: Record<DoorState["phase"], string> = {
  open: "全开", closing: "关合中", closed: "已关闭", opening: "开启中"
};

const used = computed(() => powerUsed(props.lockdown.doors));
const plan = computed(() => props.lockdown.plan);
const timeline = computed(() => plan.value?.steps.slice(0, 6) ?? []);
const active = computed(() => props.lockdown.active);

function phaseClass(phase: DoorState["phase"]) {
  return { closing: phase === "closing", closed: phase === "closed", opening: phase === "opening" };
}

function routeText(step: PlanStep) {
  return step.openRoutes.length ? step.openRoutes.join("、") : "全部封死";
}
</script>

<template>
  <section class="status-section lockdown-section" aria-labelledby="lockdown-heading">
    <div class="section-heading">
      <h2 id="lockdown-heading"><Lock :size="15" />封控电量</h2>
      <span class="power-budget" data-power>
        <BatteryCharging :size="15" />{{ used }}/{{ POWER_BUDGET }} 格
      </span>
    </div>

    <div class="power-track" role="progressbar" :aria-label="'已占用封控电量'" :aria-valuenow="used" :aria-valuemax="POWER_BUDGET">
      <span v-for="cellIndex in POWER_BUDGET" :key="cellIndex" class="power-cell" :class="{ live: cellIndex <= used }" />
    </div>

    <ul class="door-list">
      <li v-for="door in lockdown.doors" :key="door.spec.id" class="door-row" :data-phase="door.phase">
        <div class="door-head">
          <component :is="door.phase === 'open' ? DoorOpen : DoorClosed" :size="15" />
          <span class="door-name">{{ door.spec.label }} <small>{{ door.spec.id }} · {{ door.spec.corridor }}</small></span>
        </div>
        <div class="door-meta">
          <span class="door-phase" :class="phaseClass(door.phase)">{{ phaseLabels[door.phase] }}</span>
          <span class="door-draw">占 {{ powerDraw(door.phase) }} 格</span>
        </div>
        <div v-if="door.phase === 'closing' || door.phase === 'opening'" class="door-progress" :data-phase="door.phase">
          <i v-for="tick in 2" :key="tick" :class="{ done: door.progress >= tick }" />
        </div>
        <p v-if="door.blockedBy" class="door-block"><TriangleAlert :size="12" />被 {{ door.blockedBy }} 占位暂停</p>
      </li>
    </ul>

    <div v-if="plan" class="plan-box" :data-status="plan.status">
      <div class="plan-head">
        <AlarmCheck :size="14" />
        <span>优先封 {{ plan.priorityDoorId }}</span>
        <small>{{ statusLabel(plan.status) }}</small>
      </div>
      <p class="plan-reason">{{ plan.priorityReason }}</p>
      <p class="plan-intercept">
        <Hourglass :size="13" />
        <template v-if="plan.interceptTurn !== null">最早第 <b>{{ plan.interceptTurn }}</b> 轮堵截入侵者</template>
        <template v-else>规划窗口内无法彻底切断，仅能迟滞</template>
      </p>

      <div v-if="plan.greedyConflict" class="conflict-box">
        <TriangleAlert :size="14" />
        <div>
          <p>先关最近门（{{ plan.greedyReport?.nearestDoorId }}）会占掉另一门完成关闭所需电量</p>
          <ul>
            <li v-for="(advisory, index) in plan.advisories" :key="index">{{ advisory }}</li>
          </ul>
        </div>
      </div>

      <ol class="timeline">
        <li v-for="step in timeline" :key="step.offset">
          <time>T+{{ step.offset }}</time>
          <div class="timeline-body">
            <span class="timeline-cmd" :class="{ idle: !step.commandText }">
              {{ step.commandText ?? "维持门态" }}
            </span>
            <small>
              电 {{ step.powerUsed }}/{{ POWER_BUDGET }} · 留通：{{ routeText(step) }} ·
              敌距 {{ step.intruderDistance === null ? "∞" : step.intruderDistance }}
            </small>
          </div>
        </li>
      </ol>
    </div>
    <p v-else-if="!active" class="lockdown-idle">无调查触发，封控系统待命，两门全开不占电量</p>
  </section>
</template>
