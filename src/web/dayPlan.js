import { getLocalDateKey } from '../state.js';

export const DAY_PHASES = [
  { id: 'morning', label: 'Morning', icon: '☀', hint: 'Start of day & fresh focus' },
  { id: 'afternoon', label: 'Afternoon', icon: '◐', hint: 'Midday momentum & deep work' },
  { id: 'evening', label: 'Evening', icon: '☾', hint: 'Wind-down & daily wrap-up' },
];

export const PHASE_IDS = DAY_PHASES.map((phase) => phase.id);

function normalizeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const kind = entry.kind === 'quest' || entry.kind === 'ritual' ? entry.kind : null;
  const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : null;
  if (!kind || !id) return null;
  return { kind, id };
}

function wasCompletedOnDateKey(item, dateKey) {
  if (!item) return false;
  if (item.completedDate === dateKey || item.lastDoneDate === dateKey || item.lastCompletedDate === dateKey) {
    return true;
  }
  if (!item.completedAt) return false;
  const parsed = new Date(item.completedAt);
  if (Number.isNaN(parsed.getTime())) return false;
  return getLocalDateKey(parsed) === dateKey;
}

function isRitualCompletedToday(ritual, todayKey) {
  if (!ritual) return false;
  return Boolean(ritual.completedToday || ritual.lastCompletedDate === todayKey || ritual.lastDoneDate === todayKey);
}

export function ensureDayPlanShape(state, now = new Date()) {
  const todayKey = getLocalDateKey(now);
  if (!state.dayPlan || typeof state.dayPlan !== 'object' || Array.isArray(state.dayPlan)) {
    state.dayPlan = {
      dateKey: todayKey,
      webLayoutActive: false,
      hideCompleted: false,
      phases: { morning: [], afternoon: [], evening: [] },
    };
  }

  const plan = state.dayPlan;
  if (typeof plan.dateKey !== 'string' || !plan.dateKey.trim()) {
    plan.dateKey = todayKey;
  }
  plan.webLayoutActive = Boolean(plan.webLayoutActive);
  plan.hideCompleted = Boolean(plan.hideCompleted);

  if (!plan.phases || typeof plan.phases !== 'object' || Array.isArray(plan.phases)) {
    plan.phases = { morning: [], afternoon: [], evening: [] };
  }

  const seen = new Set();
  for (const phaseId of PHASE_IDS) {
    const raw = Array.isArray(plan.phases[phaseId]) ? plan.phases[phaseId] : [];
    const cleaned = [];
    for (const rawEntry of raw) {
      const entry = normalizeEntry(rawEntry);
      if (!entry) continue;
      const key = `${entry.kind}:${entry.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      cleaned.push(entry);
    }
    plan.phases[phaseId] = cleaned;
  }

  return plan;
}

export function reconcileDayPlan(state, now = new Date()) {
  const plan = ensureDayPlanShape(state, now);
  const todayKey = getLocalDateKey(now);
  const isNewDay = plan.dateKey !== todayKey;

  const questsById = new Map((state.quests || []).map((q) => [q.id, q]));
  const ritualsById = new Map((state.rituals || []).map((r) => [r.id, r]));
  const seen = new Set();

  for (const phaseId of PHASE_IDS) {
    const kept = [];
    for (const entry of plan.phases[phaseId]) {
      const key = `${entry.kind}:${entry.id}`;
      if (seen.has(key)) continue;

      if (entry.kind === 'quest') {
        const quest = questsById.get(entry.id);
        if (!quest) continue;
        const isActiveInPouch = quest.status === 'open' && Boolean(quest.inPouch);
        const completedToday = !isNewDay && quest.status === 'done' && wasCompletedOnDateKey(quest, todayKey);
        if (!isActiveInPouch && !completedToday) continue;
        seen.add(key);
        kept.push({ kind: 'quest', id: quest.id });
      } else if (entry.kind === 'ritual') {
        const ritual = ritualsById.get(entry.id);
        if (!ritual) continue;
        const isInPouch = Boolean(ritual.inPouch);
        const completedToday = !isNewDay && isRitualCompletedToday(ritual, todayKey);
        if (!isInPouch && !completedToday) continue;
        seen.add(key);
        kept.push({ kind: 'ritual', id: ritual.id });
      }
    }
    plan.phases[phaseId] = kept;
  }

  for (const ritual of state.rituals || []) {
    if (!ritual?.inPouch) continue;
    const key = `ritual:${ritual.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    plan.phases.morning.push({ kind: 'ritual', id: ritual.id });
  }

  for (const quest of state.quests || []) {
    if (quest?.status !== 'open' || !quest?.inPouch) continue;
    const key = `quest:${quest.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    plan.phases.morning.push({ kind: 'quest', id: quest.id });
  }

  plan.dateKey = todayKey;
  return plan;
}

export function ensureInDayPlanBeforeComplete(state, kind, id, now = new Date()) {
  const plan = reconcileDayPlan(state, now);
  for (const phaseId of PHASE_IDS) {
    if (plan.phases[phaseId].some((entry) => entry.kind === kind && entry.id === id)) {
      return plan;
    }
  }
  if (kind === 'quest') {
    const quest = (state.quests || []).find((q) => q.id === id);
    if (quest?.inPouch) {
      plan.phases.morning.push({ kind: 'quest', id });
    }
  } else if (kind === 'ritual') {
    const ritual = (state.rituals || []).find((r) => r.id === id);
    if (ritual?.inPouch) {
      plan.phases.morning.push({ kind: 'ritual', id });
    }
  }
  return plan;
}

function findEntryLocation(plan, kind, id) {
  for (let phaseIdx = 0; phaseIdx < PHASE_IDS.length; phaseIdx += 1) {
    const phaseId = PHASE_IDS[phaseIdx];
    const items = plan.phases[phaseId];
    const index = items.findIndex((entry) => entry.kind === kind && entry.id === id);
    if (index >= 0) {
      return { phaseIdx, phaseId, index, items };
    }
  }
  return null;
}

export function addDayPlanItem(state, { kind, id, phase = 'morning', index = null }, now = new Date()) {
  if (kind !== 'quest' && kind !== 'ritual') {
    return { ok: false, error: 'Unsupported item kind for day timeline.' };
  }
  const targetPhase = PHASE_IDS.includes(phase) ? phase : 'morning';

  let targetItem = null;
  if (kind === 'quest') {
    targetItem = (state.quests || []).find((q) => q.id === id);
    if (!targetItem) return { ok: false, error: 'Quest not found.' };
    if (targetItem.status !== 'open') {
      return { ok: false, error: 'Only active quests can be added to Today.' };
    }
  } else {
    targetItem = (state.rituals || []).find((r) => r.id === id);
    if (!targetItem) return { ok: false, error: 'Daily ritual not found.' };
  }

  const plan = reconcileDayPlan(state, now);
  const existing = findEntryLocation(plan, kind, id);
  if (existing) {
    existing.items.splice(existing.index, 1);
  }

  targetItem.inPouch = true;
  const dest = plan.phases[targetPhase];
  const insertAt = index !== null && index !== undefined && Number.isFinite(Number(index))
    ? Math.max(0, Math.min(dest.length, Math.trunc(Number(index))))
    : dest.length;
  dest.splice(insertAt, 0, { kind, id });

  return { ok: true, phase: targetPhase, index: insertAt, item: targetItem };
}

export function moveDayPlanItem(state, { kind, id, toPhase, toIndex = null }, now = new Date()) {
  const targetPhase = PHASE_IDS.includes(toPhase) ? toPhase : null;
  if (!targetPhase) {
    return { ok: false, error: 'Invalid target day phase.' };
  }

  const plan = reconcileDayPlan(state, now);
  const loc = findEntryLocation(plan, kind, id);
  if (!loc) {
    return { ok: false, error: 'Task is not currently placed in Today’s timeline.' };
  }

  const [entry] = loc.items.splice(loc.index, 1);
  const dest = plan.phases[targetPhase];

  let insertAt;
  if (toIndex === null || toIndex === undefined || !Number.isFinite(Number(toIndex))) {
    insertAt = dest.length;
  } else {
    insertAt = Math.trunc(Number(toIndex));
    if (loc.phaseId === targetPhase && loc.index < insertAt) {
      insertAt -= 1;
    }
    insertAt = Math.max(0, Math.min(dest.length, insertAt));
  }

  dest.splice(insertAt, 0, entry);
  return {
    ok: true,
    fromPhase: loc.phaseId,
    toPhase: targetPhase,
    index: insertAt,
  };
}

export function shiftDayPlanItem(state, { kind, id, delta }, now = new Date()) {
  const step = Number(delta) < 0 ? -1 : 1;
  const plan = reconcileDayPlan(state, now);
  const loc = findEntryLocation(plan, kind, id);
  if (!loc) {
    return { ok: false, error: 'Task is not currently placed in Today’s timeline.' };
  }

  const { phaseIdx, items, index } = loc;
  if (step < 0) {
    if (index > 0) {
      const [entry] = items.splice(index, 1);
      items.splice(index - 1, 0, entry);
      return { ok: true, moved: true, phase: PHASE_IDS[phaseIdx], index: index - 1 };
    }
    if (phaseIdx > 0) {
      const [entry] = items.splice(index, 1);
      const prevPhase = PHASE_IDS[phaseIdx - 1];
      plan.phases[prevPhase].push(entry);
      return { ok: true, moved: true, phase: prevPhase, index: plan.phases[prevPhase].length - 1 };
    }
    return { ok: true, moved: false, phase: PHASE_IDS[phaseIdx], index };
  }

  if (index < items.length - 1) {
    const [entry] = items.splice(index, 1);
    items.splice(index + 1, 0, entry);
    return { ok: true, moved: true, phase: PHASE_IDS[phaseIdx], index: index + 1 };
  }
  if (phaseIdx < PHASE_IDS.length - 1) {
    const [entry] = items.splice(index, 1);
    const nextPhase = PHASE_IDS[phaseIdx + 1];
    plan.phases[nextPhase].unshift(entry);
    return { ok: true, moved: true, phase: nextPhase, index: 0 };
  }
  return { ok: true, moved: false, phase: PHASE_IDS[phaseIdx], index };
}

export function removeDayPlanItem(state, { kind, id }, now = new Date()) {
  const plan = reconcileDayPlan(state, now);
  const loc = findEntryLocation(plan, kind, id);
  if (loc) {
    loc.items.splice(loc.index, 1);
  }
  if (kind === 'quest') {
    const quest = (state.quests || []).find((q) => q.id === id);
    if (quest) quest.inPouch = false;
  } else if (kind === 'ritual') {
    const ritual = (state.rituals || []).find((r) => r.id === id);
    if (ritual) ritual.inPouch = false;
  }
  return { ok: true };
}

export function buildDayVisualizerDerived(state, now = new Date()) {
  const plan = reconcileDayPlan(state, now);
  const todayKey = plan.dateKey;
  const questsById = new Map((state.quests || []).map((q) => [q.id, q]));
  const ritualsById = new Map((state.rituals || []).map((r) => [r.id, r]));

  const onTimeline = new Set();
  const phases = [];
  let seq = 0;
  let totalCount = 0;
  let completedCount = 0;
  let upNext = null;

  for (const phaseMeta of DAY_PHASES) {
    const rawEntries = plan.phases[phaseMeta.id] || [];
    const items = [];
    let phaseOpen = 0;
    let phaseDone = 0;

    for (let phaseIndex = 0; phaseIndex < rawEntries.length; phaseIndex += 1) {
      const entry = rawEntries[phaseIndex];
      const source = entry.kind === 'quest' ? questsById.get(entry.id) : ritualsById.get(entry.id);
      if (!source) continue;

      onTimeline.add(`${entry.kind}:${entry.id}`);
      const completed = entry.kind === 'quest'
        ? source.status === 'done'
        : isRitualCompletedToday(source, todayKey);

      seq += 1;
      totalCount += 1;
      if (completed) {
        completedCount += 1;
        phaseDone += 1;
      } else {
        phaseOpen += 1;
      }

      const isUpNext = !completed && !upNext;
      if (isUpNext) {
        upNext = {
          kind: entry.kind,
          id: entry.id,
          phase: phaseMeta.id,
          phaseLabel: phaseMeta.label,
          title: source.title,
          seq,
        };
      }

      items.push({
        kind: entry.kind,
        id: entry.id,
        phase: phaseMeta.id,
        phaseIndex,
        seq,
        completed,
        isUpNext,
      });
    }

    phases.push({
      id: phaseMeta.id,
      label: phaseMeta.label,
      icon: phaseMeta.icon,
      hint: phaseMeta.hint,
      totalCount: items.length,
      openCount: phaseOpen,
      doneCount: phaseDone,
      items,
    });
  }

  const availableQuestIds = (state.quests || [])
    .filter((q) => q.status === 'open' && !onTimeline.has(`quest:${q.id}`))
    .map((q) => q.id);

  const availableRitualIds = (state.rituals || [])
    .filter((r) => !onTimeline.has(`ritual:${r.id}`))
    .map((r) => r.id);

  const openCount = totalCount - completedCount;
  const completionPct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return {
    dateKey: todayKey,
    webLayoutActive: Boolean(plan.webLayoutActive),
    hideCompleted: Boolean(plan.hideCompleted),
    phases,
    totalCount,
    openCount,
    completedCount,
    completionPct,
    upNext,
    availableQuestIds,
    availableRitualIds,
    availableCount: availableQuestIds.length + availableRitualIds.length,
  };
}
