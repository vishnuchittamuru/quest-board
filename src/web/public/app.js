import { AmbientParticleEngine } from './particles.js';

const appEl = document.getElementById('app');
const modalRoot = document.getElementById('modal-root');
const toastRoot = document.getElementById('toast-root');
const particles = new AmbientParticleEngine(document.getElementById('ambient-canvas'));

const ui = {
  payload: null,
  authError: '',
  authBusy: false,
  viewTab: 'board', // 'board' | 'pouch' | 'rituals' | 'archive'
  realmFilter: 'ALL',
  sortMode: 'rank', // 'rank' | 'hp' | 'newest'
  searchQuery: '',
  selectedQuestId: null,
  selectedRitualId: null,
  selectedPouchTarget: null, // { kind: 'ritual'|'quest', id: string }
  warCol: 0,
  warRow: 0,
  arenaTarget: null, // { kind: 'quest'|'ritual', id: string }
  focus: {
    durationMins: 25,
    remainingSec: 25 * 60,
    running: false,
    round: 1,
    intervalId: null,
  },
  modal: null,
  dragQuestId: null,
  selectedDayTarget: null, // { kind: 'quest'|'ritual', id: string }
  daySideTab: 'add', // 'add' | 'inspector'
  dayPickerSearch: '',
  dayPickerRealm: 'ALL',
  dayDrag: null, // { kind: 'quest'|'ritual', id: string }
};

function getActiveWebLayout() {
  if (ui.payload?.derived?.dayVisualizer?.webLayoutActive) return 'day';
  return ui.payload?.state?.hero?.layout || 'classic';
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, isError = false) {
  if (!toastRoot || !message) return;
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = message;
  toastRoot.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3600);
}

async function apiGet(url) {
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

async function apiPost(url, body = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Quest-Client': '1',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function formatTimer(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const m = String(Math.floor(s / 60)).padStart(2, '0');
  const rem = String(s % 60).padStart(2, '0');
  return `${m}:${rem}`;
}

function playFocusChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [523.25, 659.25, 783.99];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + i * 0.12 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.12 + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.12);
      osc.stop(ctx.currentTime + i * 0.12 + 0.5);
    });
  } catch {
    // Ignore audio errors when autoplay/audio is restricted
  }
}

function applyThemeAndTitle() {
  const p = ui.payload;
  if (!p?.unlocked || !p.derived) {
    document.body.dataset.biome = 'default';
    document.title = 'Quest Board — Unlock Vault';
    particles.configure({ enabled: false, mode: 'none' });
    return;
  }

  const { biome, palette, season } = p.derived;
  const settings = p.state?.hero?.settings || {};
  document.body.dataset.biome = biome.id || 'default';

  const root = document.documentElement.style;
  const map = {
    '--bg': palette.bg,
    '--panel-bg': palette.panelBg,
    '--header-bg': palette.headerBg,
    '--header-fg': palette.headerFg,
    '--border': palette.border,
    '--border-bright': palette.borderBright,
    '--accent': palette.accent,
    '--accent2': palette.accent2,
    '--text': palette.text,
    '--muted': palette.muted,
    '--highlight-bg': palette.highlightBg,
    '--pouch-accent': palette.pouchAccent,
    '--hp-full': palette.hpFull,
    '--hp-mid': palette.hpMid,
    '--hp-low': palette.hpLow,
    '--xp-bar': palette.xpBar,
    '--gold': palette.gold,
    '--ritual': palette.ritual,
  };
  for (const [k, v] of Object.entries(map)) {
    if (v) root.setProperty(k, v);
  }

  if (ui.focus.running) {
    document.title = `(${formatTimer(ui.focus.remainingSec)}) ${biome.vocab.title}`;
  } else {
    document.title = biome.vocab.title;
  }

  const particleMode = season && biome.id !== 'crt' ? season.overlay : biome.ambient;
  particles.configure({
    enabled: !biome.isPlain && settings.animations !== false,
    mode: particleMode,
    accent: palette.accent,
  });
}

function getRealmsList() {
  const state = ui.payload?.state;
  if (!state) return ['ALL'];
  const set = new Set(state.realms || []);
  for (const q of state.quests || []) if (q.realm) set.add(q.realm);
  for (const r of state.rituals || []) if (r.realm) set.add(r.realm);
  return ['ALL', ...Array.from(set)];
}

function getFilteredQuests() {
  const p = ui.payload;
  if (!p?.unlocked) return [];
  const { state, derived } = p;
  let list = (state.quests || []).filter((q) => {
    if (ui.viewTab === 'archive') return q.status === 'done';
    if (ui.viewTab === 'pouch') return q.status === 'open' && q.inPouch;
    return q.status === 'open';
  });

  if (ui.realmFilter !== 'ALL') {
    list = list.filter((q) => q.realm === ui.realmFilter);
  }

  if (ui.searchQuery.trim()) {
    const qLower = ui.searchQuery.trim().toLowerCase();
    list = list.filter(
      (q) =>
        q.title.toLowerCase().includes(qLower) ||
        (q.realm || '').toLowerCase().includes(qLower) ||
        (q.notes || []).some((n) => n.toLowerCase().includes(qLower))
    );
  }

  list.sort((a, b) => {
    if (ui.sortMode === 'rank') {
      if (a.inPouch !== b.inPouch && ui.viewTab === 'board') {
        return a.inPouch ? -1 : 1;
      }
      const rA = derived.ranks[a.rank]?.order ?? 2;
      const rB = derived.ranks[b.rank]?.order ?? 2;
      if (rA !== rB) return rA - rB;
      return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    }
    if (ui.sortMode === 'hp') {
      const hpA = derived.questMeta[a.id]?.hp?.pct ?? 100;
      const hpB = derived.questMeta[b.id]?.hp?.pct ?? 100;
      return hpA - hpB;
    }
    return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
  });

  return list;
}

function getFilteredRituals() {
  const p = ui.payload;
  if (!p?.unlocked) return [];
  const { state, derived } = p;
  let list = [...(state.rituals || [])];
  if (ui.realmFilter !== 'ALL') {
    list = list.filter((r) => r.realm === ui.realmFilter);
  }
  if (ui.searchQuery.trim()) {
    const qLower = ui.searchQuery.trim().toLowerCase();
    list = list.filter(
      (r) =>
        r.title.toLowerCase().includes(qLower) ||
        (r.realm || '').toLowerCase().includes(qLower)
    );
  }
  list.sort((a, b) => {
    const aDue = derived.ritualMeta[a.id]?.dueToday ? 0 : 1;
    const bDue = derived.ritualMeta[b.id]?.dueToday ? 0 : 1;
    if (aDue !== bDue) return aDue - bDue;
    if (a.completedToday !== b.completedToday) return a.completedToday ? 1 : -1;
    return (b.streak || 0) - (a.streak || 0);
  });
  return list;
}

function buildWarTableColumns() {
  const p = ui.payload;
  if (!p?.unlocked) return [];
  const { state, derived } = p;
  const v = derived.biome.vocab;
  const cols = [
    {
      id: '__rituals__',
      title: v.rituals.toUpperCase(),
      isRituals: true,
      items: [...(state.rituals || [])].sort((a, b) => {
        if (a.completedToday !== b.completedToday) return a.completedToday ? 1 : -1;
        return (b.streak || 0) - (a.streak || 0);
      }),
    },
  ];

  const realms = new Set(state.realms || []);
  for (const q of state.quests || []) if (q.realm) realms.add(q.realm);

  for (const r of realms) {
    const open = (state.quests || [])
      .filter((q) => q.status === 'open' && (q.realm || 'Main Campaign') === r)
      .sort((a, b) => {
        if (a.inPouch !== b.inPouch) return a.inPouch ? -1 : 1;
        return (derived.ranks[a.rank]?.order ?? 2) - (derived.ranks[b.rank]?.order ?? 2);
      });
    const doneCount = (state.quests || []).filter(
      (q) => q.status === 'done' && (q.realm || 'Main Campaign') === r
    ).length;
    cols.push({
      id: r,
      title: r,
      isRituals: false,
      items: open,
      doneCount,
      totalCount: open.length + doneCount,
    });
  }
  return cols;
}

function isCadenceDueTodayClient(cadence) {
  const dow = new Date().getDay();
  if (cadence === 'weekdays') return dow >= 1 && dow <= 5;
  if (cadence === 'weekends') return dow === 0 || dow === 6;
  return true;
}

function getPouchItems() {
  const p = ui.payload;
  if (!p?.unlocked) return { activeRituals: [], activeQuests: [], completedPouchRituals: [] };
  const { state, derived } = p;
  const qLower = ui.searchQuery.trim().toLowerCase();

  let activeRituals = (state.rituals || []).filter((r) => Boolean(r.inPouch) && !r.completedToday);
  let completedPouchRituals = (state.rituals || []).filter((r) => Boolean(r.inPouch) && Boolean(r.completedToday));
  let activeQuests = (state.quests || []).filter((q) => q.status === 'open' && Boolean(q.inPouch));

  if (ui.realmFilter !== 'ALL') {
    activeRituals = activeRituals.filter((r) => r.realm === ui.realmFilter);
    completedPouchRituals = completedPouchRituals.filter((r) => r.realm === ui.realmFilter);
    activeQuests = activeQuests.filter((q) => q.realm === ui.realmFilter);
  }

  if (qLower) {
    const matches = (item) =>
      item.title.toLowerCase().includes(qLower) ||
      (item.realm || '').toLowerCase().includes(qLower) ||
      (item.notes || []).some((n) => n.toLowerCase().includes(qLower));
    activeRituals = activeRituals.filter(matches);
    completedPouchRituals = completedPouchRituals.filter(matches);
    activeQuests = activeQuests.filter(matches);
  }

  activeRituals.sort((a, b) => {
    const aDue = derived.ritualMeta[a.id]?.dueToday ? 0 : 1;
    const bDue = derived.ritualMeta[b.id]?.dueToday ? 0 : 1;
    if (aDue !== bDue) return aDue - bDue;
    return (b.streak || 0) - (a.streak || 0);
  });

  activeQuests.sort((a, b) => {
    if (ui.sortMode === 'rank') {
      const rA = derived.ranks[a.rank]?.order ?? 2;
      const rB = derived.ranks[b.rank]?.order ?? 2;
      if (rA !== rB) return rA - rB;
      return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
    }
    if (ui.sortMode === 'hp') {
      const hpA = derived.questMeta[a.id]?.hp?.pct ?? 100;
      const hpB = derived.questMeta[b.id]?.hp?.pct ?? 100;
      return hpA - hpB;
    }
    return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
  });

  return { activeRituals, activeQuests, completedPouchRituals };
}

function getSelectedPouchItem(pouchItems = getPouchItems()) {
  const flat = [
    ...pouchItems.activeRituals.map((item) => ({ kind: 'ritual', item })),
    ...pouchItems.activeQuests.map((item) => ({ kind: 'quest', item })),
    ...pouchItems.completedPouchRituals.map((item) => ({ kind: 'ritual', item })),
  ];
  if (flat.length === 0) {
    ui.selectedPouchTarget = null;
    return null;
  }
  if (ui.selectedPouchTarget) {
    const found = flat.find(
      (entry) => entry.kind === ui.selectedPouchTarget.kind && entry.item.id === ui.selectedPouchTarget.id
    );
    if (found) return found;
  }
  ui.selectedPouchTarget = { kind: flat[0].kind, id: flat[0].item.id };
  return flat[0];
}

function getSelectedQuest(list = getFilteredQuests()) {
  if (list.length === 0) {
    ui.selectedQuestId = null;
    return null;
  }
  const found = list.find((q) => q.id === ui.selectedQuestId);
  if (found) return found;
  ui.selectedQuestId = list[0].id;
  return list[0];
}

function getSelectedRitual(list = getFilteredRituals()) {
  if (list.length === 0) {
    ui.selectedRitualId = null;
    return null;
  }
  const found = list.find((r) => r.id === ui.selectedRitualId);
  if (found) return found;
  ui.selectedRitualId = list[0].id;
  return list[0];
}

function getArenaTarget() {
  const state = ui.payload?.state;
  if (!state) return null;
  if (ui.arenaTarget) {
    if (ui.arenaTarget.kind === 'ritual') {
      const r = (state.rituals || []).find((x) => x.id === ui.arenaTarget.id);
      if (r) return { kind: 'ritual', item: r };
    } else {
      const q = (state.quests || []).find((x) => x.id === ui.arenaTarget.id);
      if (q) return { kind: 'quest', item: q };
    }
  }
  const firstOpen =
    (state.quests || []).find((q) => q.status === 'open' && q.inPouch) ||
    (state.quests || []).find((q) => q.status === 'open');
  if (firstOpen) {
    ui.arenaTarget = { kind: 'quest', id: firstOpen.id };
    return { kind: 'quest', item: firstOpen };
  }
  const firstRit = (state.rituals || [])[0];
  if (firstRit) {
    ui.arenaTarget = { kind: 'ritual', id: firstRit.id };
    return { kind: 'ritual', item: firstRit };
  }
  return null;
}

function getDayTimelineEntries(includeHidden = true) {
  const state = ui.payload?.state;
  const dayViz = ui.payload?.derived?.dayVisualizer;
  if (!state || !dayViz) return [];
  const questsById = new Map((state.quests || []).map((q) => [q.id, q]));
  const ritualsById = new Map((state.rituals || []).map((r) => [r.id, r]));
  const out = [];
  for (const phase of dayViz.phases || []) {
    for (const entry of phase.items || []) {
      if (!includeHidden && dayViz.hideCompleted && entry.completed) continue;
      const item = entry.kind === 'ritual' ? ritualsById.get(entry.id) : questsById.get(entry.id);
      if (!item) continue;
      out.push({ ...entry, item });
    }
  }
  return out;
}

function getSelectedDayItem() {
  const entries = getDayTimelineEntries(true);
  if (entries.length === 0) {
    ui.selectedDayTarget = null;
    return null;
  }
  if (ui.selectedDayTarget) {
    const match = entries.find(
      (e) => e.kind === ui.selectedDayTarget.kind && e.id === ui.selectedDayTarget.id
    );
    if (match) return { kind: match.kind, item: match.item, entry: match };
  }
  const preferred = entries.find((e) => e.isUpNext) || entries.find((e) => !e.completed) || entries[0];
  ui.selectedDayTarget = { kind: preferred.kind, id: preferred.id };
  return { kind: preferred.kind, item: preferred.item, entry: preferred };
}

function getFocusedItem() {
  const layout = getActiveWebLayout();
  if (layout === 'day') {
    const selected = getSelectedDayItem();
    return selected ? { kind: selected.kind, item: selected.item } : null;
  }
  if (layout === 'wartable') {
    const cols = buildWarTableColumns();
    const col = cols[Math.max(0, Math.min(ui.warCol, cols.length - 1))];
    if (!col || col.items.length === 0) return null;
    const item = col.items[Math.max(0, Math.min(ui.warRow, col.items.length - 1))];
    return item ? { kind: col.isRituals ? 'ritual' : 'quest', item } : null;
  }
  if (layout === 'arena') {
    return getArenaTarget();
  }
  if (ui.viewTab === 'rituals') {
    const r = getSelectedRitual();
    return r ? { kind: 'ritual', item: r } : null;
  }
  if (ui.viewTab === 'pouch') {
    return getSelectedPouchItem();
  }
  const q = getSelectedQuest();
  return q ? { kind: 'quest', item: q } : null;
}

function getBarColor(pctProgress, hpPct, derived) {
  const { biome, palette } = derived;
  if (biome.progressMode === 'bloom') return palette.ritual;
  if (biome.progressMode === 'progress') return pctProgress >= 100 ? '#4ade80' : palette.xpBar;
  if (hpPct > 60) return palette.hpFull;
  if (hpPct > 25) return palette.hpMid;
  return palette.hpLow;
}

async function runAction(actionBody, toastMsg = null) {
  try {
    const data = await apiPost('/api/action', actionBody);
    ui.payload = data;
    if (toastMsg) showToast(toastMsg);
    else if (data.event?.kind === 'quest_complete') {
      const ev = data.event;
      let msg = `+${ev.finalXp} XP, +${ev.finalGold}${data.derived.biome.vocab.currencyShort}`;
      if (ev.leveledUp) msg += ` · LEVEL UP Lv.${ev.newLevel}!`;
      if (ev.droppedRelicDisplay) msg += ` · ${ev.droppedRelicDisplay.name}!`;
      showToast(msg);
    } else if (data.event?.kind === 'ritual_strike' && data.event.completed) {
      showToast(`Habit completed! +${data.event.finalXp} XP (${data.event.chestOpened ? 'Bonus Chest Opened!' : 'Streak +1'})`);
    } else if (data.event?.kind === 'ritual_reset') {
      ui.focus.running = false;
      ui.focus.round = 1;
      ui.focus.remainingSec = ui.focus.durationMins * 60;
      const ev = data.event;
      if (ev.revokedXp > 0 || ev.revokedGold > 0) {
        showToast(`Reset progress (-${ev.revokedXp} XP, -${ev.revokedGold}${data.derived.biome.vocab.currencyShort} rolled back)`);
      } else {
        showToast("Reset today's progress.");
      }
    } else if (data.event?.kind === 'focus_finish_round') {
      showToast(`Focus round complete! +${data.event.finalXp} XP, +${data.event.finalGold}${data.derived.biome.vocab.currencyShort}`);
    }
    render();
    return data;
  } catch (err) {
    showToast(err.message, true);
    return null;
  }
}

async function syncState(silent = true) {
  try {
    const data = await apiGet('/api/state');
    ui.payload = data;
    if (!silent && data.unlocked) showToast('Synced with shared vault.');
    render();
  } catch (err) {
    if (!silent) showToast(err.message, true);
  }
}

// ============================================================================
// POMODORO TIMER
// ============================================================================

function ensureTimerInterval() {
  if (ui.focus.intervalId) return;
  ui.focus.intervalId = setInterval(async () => {
    if (!ui.focus.running) {
      clearInterval(ui.focus.intervalId);
      ui.focus.intervalId = null;
      return;
    }
    ui.focus.remainingSec = Math.max(0, ui.focus.remainingSec - 1);
    applyThemeAndTitle();
    const timerNode = document.getElementById('arena-timer-readout');
    const barNode = document.getElementById('arena-timer-bar');
    if (timerNode) timerNode.textContent = formatTimer(ui.focus.remainingSec);
    if (barNode) {
      const total = ui.focus.durationMins * 60;
      const pct = Math.round(((total - ui.focus.remainingSec) / total) * 100);
      barNode.style.width = `${pct}%`;
    }
    if (ui.focus.remainingSec === 0) {
      ui.focus.running = false;
      clearInterval(ui.focus.intervalId);
      ui.focus.intervalId = null;
      playFocusChime();
      const target = getArenaTarget();
      const finishedRound =
        target?.kind === 'ritual'
          ? (ui.payload?.derived?.ritualMeta?.[target.item.id]?.focusRoundsToday || 0) + 1
          : ui.focus.round;
      ui.focus.round += 1;
      ui.focus.remainingSec = ui.focus.durationMins * 60;
      await runAction({
        type: 'focus_finish_round',
        targetKind: target?.kind || null,
        targetId: target?.item?.id || null,
        round: finishedRound,
        autoComplete: true,
      });
    }
  }, 1000);
}

function toggleFocusTimer() {
  ui.focus.running = !ui.focus.running;
  if (ui.focus.running) ensureTimerInterval();
  render();
}

function setFocusMinutes(mins) {
  ui.focus.durationMins = mins;
  ui.focus.running = false;
  ui.focus.remainingSec = mins * 60;
  render();
}

async function finishFocusRoundNow() {
  const target = getArenaTarget();
  const round =
    target?.kind === 'ritual'
      ? (ui.payload?.derived?.ritualMeta?.[target.item.id]?.focusRoundsToday || 0) + 1
      : ui.focus.round;
  ui.focus.running = false;
  ui.focus.round += 1;
  ui.focus.remainingSec = ui.focus.durationMins * 60;
  await runAction({
    type: 'focus_finish_round',
    targetKind: target?.kind || null,
    targetId: target?.item?.id || null,
    round,
    autoComplete: false,
  });
}

// ============================================================================
// RENDERING: AUTH SCREEN
// ============================================================================

function renderAuth() {
  const p = ui.payload;
  const isNew = !p?.vaultExists;
  appEl.innerHTML = `
    <div class="auth-wrap">
      <div class="auth-card">
        <div class="auth-header">
          <h1>${isNew ? '✦ CREATE ENCRYPTED QUEST VAULT' : '⚔ QUEST BOARD — UNLOCK SHARED VAULT'}</h1>
          <p>${isNew ? 'AES-256-GCM + scrypt Encryption · Compatible with Terminal TUI' : 'Enter your passphrase to unlock your terminal & web vault'}</p>
        </div>
        <div class="vault-chip">
          Shared Vault File: <strong>${escapeHtml(p?.vaultPath || '.quest-vault.enc.json')}</strong>
        </div>
        ${ui.authError ? `<div class="form-error">${escapeHtml(ui.authError)}</div>` : ''}
        <form id="auth-form">
          ${
            isNew
              ? `
            <div class="form-group">
              <label for="auth-hero">Adventurer / Profile Name</label>
              <input id="auth-hero" name="heroName" class="input" type="text" value="Wayfarer" autocomplete="name" required />
            </div>
            <div class="form-group">
              <label for="auth-pass">Set Vault Passphrase</label>
              <input id="auth-pass" name="password" class="input" type="password" autocomplete="new-password" required autofocus />
            </div>
            <div class="form-group">
              <label for="auth-pass2">Confirm Passphrase</label>
              <input id="auth-pass2" name="confirmPassword" class="input" type="password" autocomplete="new-password" required />
            </div>
            <button class="btn btn-primary" style="width:100%;justify-content:center" type="submit" ${ui.authBusy ? 'disabled' : ''}>
              ${ui.authBusy ? 'Encrypting Vault...' : 'Create & Open Quest Board'}
            </button>
          `
              : `
            <div class="form-group">
              <label for="auth-pass">Vault Passphrase</label>
              <input id="auth-pass" name="password" class="input" type="password" autocomplete="current-password" required autofocus />
            </div>
            <button class="btn btn-primary" style="width:100%;justify-content:center" type="submit" ${ui.authBusy ? 'disabled' : ''}>
              ${ui.authBusy ? 'Decrypting...' : 'Unlock Quest Board'}
            </button>
          `
          }
        </form>
      </div>
    </div>
  `;

  const form = document.getElementById('auth-form');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pass = document.getElementById('auth-pass')?.value || '';
    const heroName = document.getElementById('auth-hero')?.value || 'Wayfarer';
    const pass2 = document.getElementById('auth-pass2')?.value || '';

    ui.authError = '';
    ui.authBusy = true;
    render();

    try {
      if (isNew) {
        if (pass !== pass2) {
          throw new Error('Passphrases do not match.');
        }
        ui.payload = await apiPost('/api/vault/init', { heroName, password: pass });
      } else {
        ui.payload = await apiPost('/api/vault/unlock', { password: pass });
      }
      ui.authBusy = false;
      ui.authError = '';
      render();
    } catch (err) {
      ui.authBusy = false;
      ui.authError = err.message;
      render();
      document.getElementById('auth-pass')?.focus();
    }
  });
}

// ============================================================================
// RENDERING: TOP CHROME
// ============================================================================

function renderTopChrome() {
  const { state, speech, derived, vaultFile } = ui.payload;
  const hero = state.hero;
  const biome = derived.biome;
  const v = biome.vocab;
  const layout = getActiveWebLayout();
  const xpPct = Math.min(100, Math.round((hero.xp / Math.max(1, derived.xpReq)) * 100));

  const openCount = (state.quests || []).filter((q) => q.status === 'open').length;
  const pouchQuestsCount = (state.quests || []).filter((q) => q.status === 'open' && q.inPouch).length;
  const pouchRitualsActive = (state.rituals || []).filter((r) => r.inPouch && !r.completedToday).length;
  const pouchCount = pouchQuestsCount + pouchRitualsActive;
  const comm = derived.commission;

  const heatClass =
    hero.streak >= 14
      ? 'heat-flame'
      : hero.streak >= 7
      ? 'heat-gold'
      : hero.streak >= 3
      ? 'heat-bronze'
      : '';

  const moodFace = biome.npcMoods?.[speech?.mood || 'idle'] || biome.npcMoods?.idle || '[INFO]';
  const metaTail = biome.isPlain
    ? `${derived.dateFull} · Standard View`
    : `${derived.dateFull}${derived.tod ? ` · ${derived.tod.name}` : ''}${derived.season ? ` · ✧ ${derived.season.name} (${derived.season.bonusText})` : ''}`;

  return `
    <header class="top-chrome">
      <div class="header-bar">
        <div class="hero-strip">
          <span class="brand-pill">${biome.isPlain ? '◆' : '⚔'} ${escapeHtml(v.title)}</span>
          <span class="hero-name">${escapeHtml(hero.name)}</span>
          <span class="hero-lvl">Lv.${hero.level} ${escapeHtml(derived.heroTitle)}</span>
          <div class="xp-group" title="Experience Points">
            <span class="muted">XP</span>
            <div class="bar-track" style="width:74px">
              <div class="bar-fill" style="width:${xpPct}%;background:var(--xp-bar)"></div>
            </div>
            <span>${hero.xp}/${derived.xpReq}</span>
          </div>
          <span class="stat-pill gold">${hero.gold}${escapeHtml(v.currencyShort)}</span>
          ${
            derived.onLeave
              ? `<span class="stat-pill leave">${biome.isPlain ? 'BREAK' : 'LEAVE'} → ${escapeHtml(hero.leaveUntil)}</span>`
              : `<span class="stat-pill streak">♦ ${hero.streak}d</span>`
          }
        </div>

        <div class="chrome-controls">
          <div class="layout-switcher" role="tablist" aria-label="Board Layout">
            <button class="layout-btn ${layout === 'classic' ? 'active' : ''}" data-action="set-layout" data-layout="classic">[F1] Board</button>
            <button class="layout-btn ${layout === 'wartable' ? 'active' : ''}" data-action="set-layout" data-layout="wartable">[F2] ${biome.isPlain ? 'Kanban' : 'War Table'}</button>
            <button class="layout-btn ${layout === 'arena' ? 'active' : ''}" data-action="set-layout" data-layout="arena">[F3] ${biome.isPlain ? 'Focus' : 'Arena'}</button>
            <button class="layout-btn ${layout === 'day' ? 'active' : ''}" data-action="set-layout" data-layout="day">[F4] Day</button>
          </div>
          <button class="btn btn-primary btn-sm" data-action="open-create">+ New</button>
          <button class="btn btn-sm" data-action="roll-fate" title="Shortcut: d">${escapeHtml(v.fate)}</button>
          <button class="btn btn-sm" data-action="open-modal" data-modal="ritual_presets" title="Shortcut: P">Presets</button>
          <button class="btn btn-sm" data-action="open-modal" data-modal="biomes" title="Shortcut: t">${biome.isPlain ? 'Themes' : 'Biomes'}</button>
          <button class="btn btn-sm" data-action="open-modal" data-modal="relics" title="Shortcut: i">${biome.isPlain ? 'Badges' : 'Relics'}</button>
          <button class="btn btn-sm" data-action="open-modal" data-modal="leave" title="Shortcut: v">${biome.isPlain ? 'Break' : 'Leave'}</button>
          <button class="btn btn-sm" data-action="open-modal" data-modal="passphrase" title="Shortcut: K">Key</button>
          <button class="btn btn-sm" data-action="open-modal" data-modal="help" title="Shortcut: ?">?</button>
          <button class="btn btn-sm" data-action="sync-now" title="Reload from shared vault file">↻ Sync</button>
          <button class="btn btn-sm" data-action="lock-vault" title="Lock vault">🔒</button>
        </div>
      </div>

      <div class="banner-box ${heatClass}">
        <div class="banner-meta-row">
          <span class="banner-date">◷ ${escapeHtml(metaTail)}</span>
          <span>Shared Vault: <span class="mono">${escapeHtml(vaultFile)}</span> · ${escapeHtml(derived.streakHeat.label)}</span>
        </div>
        <div class="banner-speech-row">
          <div class="npc-speech">
            <button class="npc-face" data-action="refresh-speech" title="Click or press [g] to refresh tip" style="cursor:pointer">${escapeHtml(moodFace.trim())}</button>
            <span class="npc-line">${escapeHtml(speech?.line || '')}</span>
          </div>
          <div class="banner-meters">
            <span class="meter-pill ${comm.claimed ? 'done' : 'rituals'}">
              ${
                comm.claimed
                  ? biome.isPlain
                    ? '✔ Daily Bonus Claimed'
                    : '✔ Chest OPEN'
                  : `⟳ ${escapeHtml(v.rituals)}: ${comm.completedCount}/${comm.target}`
              }
            </span>
            <span class="meter-pill ${hero.pouchClearedToday ? 'done' : 'pouch'}">
              ${
                hero.pouchClearedToday
                  ? biome.isPlain
                    ? "★ Today's List Cleared!"
                    : '★ FULL CLEAR!'
                  : `★ ${escapeHtml(v.pouch)}: ${pouchCount}`
              }
            </span>
          </div>
        </div>
      </div>
    </header>
  `;
}

// ============================================================================
// RENDERING: CLASSIC BOARD
// ============================================================================

function renderClassicBoard() {
  const { state, derived } = ui.payload;
  const biome = derived.biome;
  const v = biome.vocab;
  const realms = getRealmsList();
  const isBloom = biome.progressMode === 'bloom';
  const isStandard = biome.progressMode === 'progress';

  const openCount = (state.quests || []).filter((q) => q.status === 'open').length;
  const pouchQuestsCount = (state.quests || []).filter((q) => q.status === 'open' && q.inPouch).length;
  const pouchRitualsActive = (state.rituals || []).filter((r) => r.inPouch && !r.completedToday).length;
  const pouchCount = pouchQuestsCount + pouchRitualsActive;
  const doneCount = (state.quests || []).filter((q) => q.status === 'done').length;
  const dueRituals = (state.rituals || []).filter((r) => derived.ritualMeta[r.id]?.dueToday || r.completedToday);
  const doneRituals = dueRituals.filter((r) => r.completedToday).length;

  const isRitualTab = ui.viewTab === 'rituals';
  const isPouchTab = ui.viewTab === 'pouch';
  const pouchItems = isPouchTab ? getPouchItems() : null;
  const selectedPouch = isPouchTab ? getSelectedPouchItem(pouchItems) : null;
  const questList = isRitualTab || isPouchTab ? [] : getFilteredQuests();
  const ritualList = isRitualTab ? getFilteredRituals() : [];
  const selectedQuest = isRitualTab || isPouchTab ? null : getSelectedQuest(questList);
  const selectedRitual = isRitualTab ? getSelectedRitual(ritualList) : null;

  const realmChips = realms
    .map(
      (r) => `
      <button class="chip ${ui.realmFilter === r ? 'active' : ''}" data-action="set-realm-filter" data-realm="${escapeHtml(r)}">
        ${ui.realmFilter === r ? '◆ ' : ''}${escapeHtml(r)}
      </button>`
    )
    .join('');

  const pulseChips = dueRituals
    .slice(0, 5)
    .map(
      (r) => `
      <button class="pulse-chip ${r.completedToday ? 'done' : ''}" data-action="ritual-strike" data-id="${escapeHtml(r.id)}" title="Click to log +1">
        ${r.completedToday ? '✔' : `${r.progressCount || 0}/${r.targetCount || 1}`} ${escapeHtml(r.title)}
      </button>`
    )
    .join('');

  const listHtml = isRitualTab
    ? renderClassicRitualList(ritualList, selectedRitual, derived)
    : isPouchTab
    ? renderClassicPouchList(pouchItems, selectedPouch, derived, isBloom, isStandard)
    : renderClassicQuestList(questList, selectedQuest, derived, isBloom, isStandard);

  const inspectingRitual = isRitualTab || (isPouchTab && selectedPouch?.kind === 'ritual');
  const inspectorHtml = isRitualTab
    ? renderRitualInspector(selectedRitual, derived)
    : isPouchTab
    ? selectedPouch?.kind === 'ritual'
      ? renderRitualInspector(selectedPouch.item, derived)
      : renderQuestInspector(selectedPouch?.item || null, derived)
    : renderQuestInspector(selectedQuest, derived);

  return `
    <section class="toolbar-card">
      <div class="toolbar-top">
        <div class="tabs-row">
          <button class="tab-btn ${ui.viewTab === 'board' ? 'active' : ''}" data-action="set-tab" data-tab="board">[b] Board (${openCount})</button>
          <button class="tab-btn ${ui.viewTab === 'pouch' ? 'active' : ''}" data-action="set-tab" data-tab="pouch">[p] ${escapeHtml(v.pouch)} (${pouchCount})</button>
          <button class="tab-btn ${ui.viewTab === 'rituals' ? 'active' : ''}" data-action="set-tab" data-tab="rituals">[y] ${escapeHtml(v.rituals)} (${doneRituals}/${dueRituals.length})</button>
          <button class="tab-btn ${ui.viewTab === 'archive' ? 'active' : ''}" data-action="set-tab" data-tab="archive">[a] ${escapeHtml(v.archive)} (${doneCount})</button>
        </div>
        <div class="filter-controls">
          <input id="search-box" class="input search-input" type="search" placeholder="Filter by title or note..." value="${escapeHtml(ui.searchQuery)}" />
          ${
            !isRitualTab
              ? `
            <select id="sort-select" class="input" style="width:auto;padding:5px 8px;font-size:0.84rem">
              <option value="rank" ${ui.sortMode === 'rank' ? 'selected' : ''}>Sort: Priority</option>
              <option value="hp" ${ui.sortMode === 'hp' ? 'selected' : ''}>Sort: Progress/HP</option>
              <option value="newest" ${ui.sortMode === 'newest' ? 'selected' : ''}>Sort: Newest</option>
            </select>`
              : ''
          }
        </div>
      </div>
      <div class="realm-chips">
        <span class="muted" style="font-size:0.8rem">${escapeHtml(v.realm)}:</span>
        ${realmChips}
        <button class="chip" data-action="open-modal" data-modal="realm_create">+ ${escapeHtml(v.realm)}</button>
      </div>
    </section>

    <div class="classic-grid">
      <div class="pane">
        <div class="pane-head">
          <span class="pane-title">
            ${
              ui.viewTab === 'rituals'
                ? `⟳ ${escapeHtml(v.rituals.toUpperCase())}`
                : ui.viewTab === 'pouch'
                ? `★ ${escapeHtml(v.pouch.toUpperCase())}`
                : ui.viewTab === 'archive'
                ? `✦ ${escapeHtml(v.archive.toUpperCase())}`
                : `§ ${escapeHtml(v.quests.toUpperCase())} BOARD`
            }
          </span>
          <button class="btn btn-xs btn-primary" data-action="open-create" data-kind="${isRitualTab ? 'ritual' : 'quest'}">+ Add ${escapeHtml(isRitualTab ? v.ritual : v.quest)}</button>
        </div>
        ${
          !isRitualTab && ui.viewTab !== 'archive' && dueRituals.length > 0
            ? `
          <div class="pulse-bar">
            <span style="color:var(--ritual);font-weight:700">⟳ ${escapeHtml(v.rituals)}:</span>
            ${pulseChips}
            <button class="btn btn-xs" data-action="set-tab" data-tab="rituals">All</button>
          </div>`
            : ''
        }
        <div class="item-list">
          ${listHtml}
        </div>
      </div>

      <div class="pane inspector-pane">
        <div class="pane-head">
          <span class="pane-title">${inspectingRitual ? `⟳ ${escapeHtml(v.ritual.toUpperCase())} INSPECTOR` : `✦ ${escapeHtml(v.quest.toUpperCase())} INSPECTOR`}</span>
        </div>
        <div class="inspector-body">
          ${inspectorHtml}
        </div>
      </div>
    </div>
  `;
}

function renderClassicQuestRow(q, selected, derived, isBloom, isStandard, selectAction = 'select-quest') {
  const v = derived.biome.vocab;
  const meta = derived.questMeta[q.id];
  const hp = meta.hp;
  const pct = isBloom || isStandard ? meta.pctProgress : hp.pct;
  const rankMeta = derived.ranks[q.rank] || derived.ranks.C;
  const barColor = getBarColor(meta.pctProgress, hp.pct, derived);
  const stepLabel = hp.totalCount > 0 ? `${hp.doneCount}/${hp.totalCount} steps` : `${pct}%`;

  return `
    <div class="item-row ${selected ? 'selected' : ''} ${q.status === 'done' ? 'done' : ''}" data-action="${selectAction}" data-kind="quest" data-id="${escapeHtml(q.id)}">
      <div class="item-row-top">
        <div class="item-row-left">
          <span class="rank-badge" style="background:${rankMeta.hex}">${escapeHtml(q.rank)}</span>
          <span style="color:${q.inPouch ? 'var(--gold)' : 'var(--muted)'}">${q.inPouch ? '★' : '·'}</span>
          <span class="item-title">${escapeHtml(q.title)}</span>
          ${q.recurrence ? `<span class="tag ritual">⟳ ${escapeHtml(derived.cadences[q.recurrence]?.short || q.recurrence)}</span>` : ''}
          ${q.bountyMultiplier > 1 ? `<span class="tag fate">♦ ${q.bountyMultiplier}x</span>` : ''}
        </div>
        <div class="item-row-actions">
          ${
            q.status === 'open'
              ? `
            <button class="btn btn-xs ${q.inPouch ? 'btn-gold' : ''}" data-action="quest-toggle-pouch" data-id="${escapeHtml(q.id)}" title="Toggle in ${escapeHtml(v.pouch)}">${q.inPouch ? '★' : '☆'}</button>
            <button class="btn btn-xs btn-success" data-action="quest-complete" data-id="${escapeHtml(q.id)}" title="${escapeHtml(v.slay)}">✔</button>
            <button class="btn btn-xs" data-action="enter-arena" data-kind="quest" data-id="${escapeHtml(q.id)}" title="Open Focus/Arena">⚔</button>`
              : `<button class="btn btn-xs" data-action="quest-reopen" data-id="${escapeHtml(q.id)}">Reopen</button>`
          }
        </div>
      </div>
      <div class="item-row-sub">
        <span>‹${escapeHtml(q.realm || 'General')}›</span>
        <span style="display:inline-flex;align-items:center;gap:6px">
          <span>${isBloom ? 'Grow' : isStandard ? 'Done' : 'HP'}:</span>
          <span class="bar-track" style="width:66px"><span class="bar-fill" style="display:block;width:${pct}%;background:${barColor}"></span></span>
          <span>${escapeHtml(stepLabel)}</span>
        </span>
      </div>
    </div>
  `;
}

function renderClassicRitualRow(r, selected, derived, selectAction = 'select-ritual') {
  const v = derived.biome.vocab;
  const meta = derived.ritualMeta[r.id];
  const cad = derived.cadences[r.cadence]?.short || 'DAILY';
  const stepInfo = meta.stepsTotal > 0 ? `<span class="tag">${meta.stepsDone}/${meta.stepsTotal} steps</span>` : '';
  return `
    <div class="item-row ${selected ? 'selected' : ''}" data-action="${selectAction}" data-kind="ritual" data-id="${escapeHtml(r.id)}">
      <div class="item-row-top">
        <div class="item-row-left">
          <span style="color:${r.completedToday ? '#80ed99' : meta.dueToday ? 'var(--ritual)' : 'var(--muted)'};font-weight:700">
            ${r.completedToday ? '✔' : meta.dueToday ? '⟳' : '·'}
          </span>
          <span style="color:${r.inPouch ? 'var(--gold)' : 'var(--muted)'}">${r.inPouch ? '★' : '·'}</span>
          <span class="item-title" style="${r.completedToday ? 'color:var(--muted)' : ''}">${escapeHtml(r.title)}</span>
          <span class="tag ritual">${escapeHtml(cad)}</span>
          <span class="tag" style="color:${meta.mastery.hex}">${escapeHtml(meta.mastery.badge)} ${r.streak || 0}d</span>
        </div>
        <div class="item-row-actions">
          <button class="btn btn-xs ${r.inPouch ? 'btn-gold' : ''}" data-action="ritual-toggle-pouch" data-id="${escapeHtml(r.id)}" title="${r.inPouch ? `Remove from ${escapeHtml(v.pouch)}` : `Add to ${escapeHtml(v.pouch)}`}">${r.inPouch ? '★' : '☆'}</button>
          ${
            !r.completedToday
              ? `<button class="btn btn-xs btn-success" data-action="ritual-strike" data-id="${escapeHtml(r.id)}">+1</button>`
              : ''
          }
          ${
            meta.canReset
              ? `<button class="btn btn-xs" data-action="ritual-reset" data-id="${escapeHtml(r.id)}" title="Reset progress & roll back XP">↺</button>`
              : ''
          }
          <button class="btn btn-xs" data-action="enter-arena" data-kind="ritual" data-id="${escapeHtml(r.id)}">⚔</button>
        </div>
      </div>
      <div class="item-row-sub">
        <span class="mono" style="color:${r.completedToday ? '#80ed99' : 'var(--ritual)'}">${escapeHtml(meta.chargeBar)}</span>
        ${stepInfo}
        <span>‹${escapeHtml(r.realm || 'Homestead')}›</span>
      </div>
    </div>
  `;
}

function renderClassicQuestList(list, selectedQuest, derived, isBloom, isStandard) {
  const v = derived.biome.vocab;
  if (list.length === 0) {
    return `
      <div class="empty-state">
        <p>No ${escapeHtml(v.quests.toLowerCase())} in this view.</p>
        <button class="btn btn-primary btn-sm" data-action="open-create" data-kind="quest">+ Create ${escapeHtml(v.quest)}</button>
      </div>
    `;
  }
  return list
    .map((q) => renderClassicQuestRow(q, selectedQuest?.id === q.id, derived, isBloom, isStandard, 'select-quest'))
    .join('');
}

function renderClassicPouchList(pouchItems, selectedPouch, derived, isBloom, isStandard) {
  const v = derived.biome.vocab;
  const { activeRituals, activeQuests, completedPouchRituals } = pouchItems;
  if (activeRituals.length === 0 && activeQuests.length === 0 && completedPouchRituals.length === 0) {
    return `
      <div class="empty-state">
        <p>No items in ${escapeHtml(v.pouch)} yet.</p>
        <p class="muted" style="font-size:0.84rem">Due daily habits are added automatically each day, or click ☆ on any task or habit to add it.</p>
        <button class="btn btn-primary btn-sm" data-action="open-create" data-kind="quest">+ Create ${escapeHtml(v.quest)}</button>
      </div>
    `;
  }

  let html = '';
  if (activeRituals.length > 0) {
    html += `<div class="list-section-divider">⟳ ${escapeHtml(v.rituals.toUpperCase())} (${activeRituals.length})</div>`;
    html += activeRituals
      .map((r) =>
        renderClassicRitualRow(
          r,
          selectedPouch?.kind === 'ritual' && selectedPouch?.item?.id === r.id,
          derived,
          'select-pouch-item'
        )
      )
      .join('');
  }
  if (activeQuests.length > 0) {
    if (activeRituals.length > 0) {
      html += `<div class="list-section-divider">★ ${escapeHtml(v.quests.toUpperCase())} (${activeQuests.length})</div>`;
    }
    html += activeQuests
      .map((q) =>
        renderClassicQuestRow(
          q,
          selectedPouch?.kind === 'quest' && selectedPouch?.item?.id === q.id,
          derived,
          isBloom,
          isStandard,
          'select-pouch-item'
        )
      )
      .join('');
  }
  if (completedPouchRituals.length > 0) {
    html += `<div class="list-section-divider">✔ COMPLETED TODAY (${completedPouchRituals.length})</div>`;
    html += completedPouchRituals
      .map((r) =>
        renderClassicRitualRow(
          r,
          selectedPouch?.kind === 'ritual' && selectedPouch?.item?.id === r.id,
          derived,
          'select-pouch-item'
        )
      )
      .join('');
  }
  return html;
}

function renderClassicRitualList(list, selectedRitual, derived) {
  const v = derived.biome.vocab;
  if (list.length === 0) {
    return `
      <div class="empty-state">
        <p>No ${escapeHtml(v.rituals.toLowerCase())} configured yet.</p>
        <button class="btn btn-primary btn-sm" data-action="open-modal" data-modal="ritual_presets">Browse Presets</button>
        <button class="btn btn-sm" data-action="open-create" data-kind="ritual">+ New Habit</button>
      </div>
    `;
  }
  return list
    .map((r) => renderClassicRitualRow(r, selectedRitual?.id === r.id, derived, 'select-ritual'))
    .join('');
}

function renderStepRowsHtml(kind, item, toggleAction, disabled = false) {
  const steps = item.steps || [];
  if (steps.length === 0) {
    return `<div class="muted" style="font-size:0.84rem">${
      kind === 'ritual'
        ? 'No one-time sub-tasks yet. Add one below (won’t repeat tomorrow).'
        : 'No steps yet. Add a checklist step below.'
    }</div>`;
  }
  return steps
    .map(
      (st, idx) => `
      <div class="step-row">
        <button class="step-item ${st.done ? 'done' : ''}" data-action="${toggleAction}" data-id="${escapeHtml(item.id)}" data-step="${idx}" ${disabled ? 'disabled' : ''}>
          <span class="step-idx">${st.done ? '[✔]' : `[${idx + 1}]`}</span>
          <span class="step-text">${escapeHtml(st.text)}</span>
        </button>
        ${
          disabled
            ? ''
            : `<button class="btn btn-xs" data-action="delete-step" data-kind="${kind}" data-id="${escapeHtml(item.id)}" data-step="${idx}" title="Remove step">✕</button>`
        }
      </div>`
    )
    .join('');
}

function renderQuestInspector(q, derived) {
  const biome = derived.biome;
  const v = biome.vocab;
  if (!q) {
    return `<div class="empty-state">Select a ${escapeHtml(v.quest.toLowerCase())} or click <strong>+ New</strong> to create one.</div>`;
  }

  const meta = derived.questMeta[q.id];
  const hp = meta.hp;
  const rankMeta = derived.ranks[q.rank] || derived.ranks.C;
  const mult = q.bountyMultiplier || 1;
  const xpReward = Math.round(rankMeta.xp * mult);
  const goldReward = Math.round(rankMeta.gold * mult);
  const isBloom = biome.progressMode === 'bloom';
  const isStandard = biome.progressMode === 'progress';
  const pct = isBloom || isStandard ? meta.pctProgress : hp.pct;
  const barColor = getBarColor(meta.pctProgress, hp.pct, derived);
  const progLabel = isBloom ? 'Growth' : isStandard ? 'Progress' : 'Boss HP';
  const progReadout = isBloom
    ? `${pct}%`
    : isStandard
    ? `${pct}%${hp.totalCount > 0 ? ` (${hp.doneCount}/${hp.totalCount} steps)` : ''}`
    : `${hp.current}/${hp.max} (${hp.pct}%)`;

  const stepsHtml = renderStepRowsHtml('quest', q, 'quest-step-toggle', q.status === 'done');

  const notesHtml =
    (q.notes || []).length === 0
      ? `<div class="muted" style="font-size:0.84rem">No notes yet.</div>`
      : `<ul class="notes-list">${q.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`;

  return `
    <div class="inspector-meta">
      <button class="rank-badge" style="background:${rankMeta.hex};border:none;cursor:pointer" data-action="quest-cycle-rank" data-id="${escapeHtml(q.id)}" title="Click or press [r] to cycle priority">${escapeHtml(q.rank)}</button>
      ${
        q.status === 'done'
          ? `<span class="tag" style="color:#80ed99;border-color:#80ed99">COMPLETED</span>`
          : q.inPouch
          ? `<span class="tag pouch">★ IN ${escapeHtml(v.pouch.toUpperCase())}</span>`
          : `<span class="tag">ON BOARD</span>`
      }
      <span class="tag">${escapeHtml(v.realm)}: ${escapeHtml(q.realm || 'General')}</span>
      <button class="tag" style="cursor:pointer;color:var(--ritual)" data-action="quest-cycle-recurrence" data-id="${escapeHtml(q.id)}" title="Click or press [R] to cycle repeat schedule">
        ⟳ ${escapeHtml(q.recurrence ? derived.cadences[q.recurrence]?.label || q.recurrence : 'One-time')}
      </button>
    </div>

    <h3 class="inspector-title">${escapeHtml(q.title)}</h3>

    <div class="inspector-meta">
      <span class="muted">${biome.isPlain ? 'Reward:' : 'Bounty:'}</span>
      <strong style="color:var(--xp-bar)">+${xpReward} XP</strong>
      <strong style="color:var(--gold)">+${goldReward}${escapeHtml(v.currencyShort)}</strong>
      ${mult > 1 ? `<span class="tag fate">♦ ${escapeHtml(q.bountyLabel || `${mult}x`)}</span>` : ''}
    </div>

    <div class="progress-block">
      <div class="progress-head">
        <span class="muted">${progLabel}</span>
        <strong>${escapeHtml(progReadout)}</strong>
      </div>
      <div class="bar-track" style="height:10px">
        <div class="bar-fill" style="width:${pct}%;background:${barColor}"></div>
      </div>
    </div>

    <div class="inspector-actions">
      ${
        q.status === 'open'
          ? `
        <button class="btn btn-sm ${q.inPouch ? 'btn-gold' : ''}" data-action="quest-toggle-pouch" data-id="${escapeHtml(q.id)}">${q.inPouch ? `★ In ${escapeHtml(v.pouch)}` : `☆ Pick for ${escapeHtml(v.pouch)}`}</button>
        <button class="btn btn-sm btn-success" data-action="quest-complete" data-id="${escapeHtml(q.id)}">✔ ${escapeHtml(v.slay)}</button>
        <button class="btn btn-sm" data-action="enter-arena" data-kind="quest" data-id="${escapeHtml(q.id)}">⚔ ${biome.isPlain ? 'Focus Mode' : 'Battle Arena'}</button>
        `
          : `<button class="btn btn-sm btn-success" data-action="quest-reopen" data-id="${escapeHtml(q.id)}">↺ Reopen</button>`
      }
      <button class="btn btn-sm" data-action="open-edit" data-kind="quest" data-id="${escapeHtml(q.id)}">✎ Edit</button>
      <button class="btn btn-sm btn-danger" data-action="confirm-delete" data-kind="quest" data-id="${escapeHtml(q.id)}" data-title="${escapeHtml(q.title)}">✕ Delete</button>
    </div>

    <div>
      <div class="section-label">${biome.isPlain ? 'Checklist Steps' : 'Sub-Steps (Attack Moves)'}</div>
      <div class="steps-list">${stepsHtml}</div>
      ${
        q.status === 'open'
          ? `
        <form class="inline-add-form" data-form="add-step" data-id="${escapeHtml(q.id)}">
          <input class="input" name="stepText" type="text" placeholder="Add a sub-step..." />
          <button class="btn btn-sm" type="submit">+ Step</button>
        </form>`
          : ''
      }
    </div>

    <div>
      <div class="section-label">${biome.isPlain ? 'Notes' : 'Field Notes'}</div>
      ${notesHtml}
      <form class="inline-add-form" data-form="add-note" data-kind="quest" data-id="${escapeHtml(q.id)}">
        <input class="input" name="noteText" type="text" placeholder="Add a note..." />
        <button class="btn btn-sm" type="submit">+ Note</button>
      </form>
    </div>
  `;
}

function renderRitualInspector(r, derived) {
  const biome = derived.biome;
  const v = biome.vocab;
  if (!r) {
    return `<div class="empty-state">Select a ${escapeHtml(v.ritual.toLowerCase())} or open Presets to add one.</div>`;
  }
  const meta = derived.ritualMeta[r.id];
  const rankMeta = derived.ranks[r.rank] || derived.ranks.C;
  const cad = derived.cadences[r.cadence] || derived.cadences.daily;
  const xp = Math.round(rankMeta.xp * 0.75 * meta.mastery.mult);
  const gold = Math.round(rankMeta.gold * 0.75 * meta.mastery.mult);

  const notesHtml =
    (r.notes || []).length === 0
      ? `<div class="muted" style="font-size:0.84rem">No notes yet.</div>`
      : `<ul class="notes-list">${r.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`;

  const stepsHtml = renderStepRowsHtml('ritual', r, 'ritual-step-toggle', false);

  return `
    <div class="inspector-meta">
      <button class="rank-badge" style="background:${rankMeta.hex};border:none;cursor:pointer" data-action="quest-cycle-rank" data-id="${escapeHtml(r.id)}">${escapeHtml(r.rank)}</button>
      ${
        r.completedToday
          ? `<span class="tag" style="color:#80ed99;border-color:#80ed99">✔ COMPLETED TODAY</span>`
          : meta.dueToday
          ? `<span class="tag ritual">⟳ DUE TODAY</span>`
          : `<span class="tag">REST DAY</span>`
      }
      ${r.inPouch ? `<span class="tag pouch">★ IN ${escapeHtml(v.pouch.toUpperCase())}</span>` : ''}
      <span class="tag">${escapeHtml(v.realm)}: ${escapeHtml(r.realm || 'Homestead')}</span>
    </div>

    <h3 class="inspector-title">${escapeHtml(r.title)}</h3>

    <div class="inspector-meta">
      <span class="tag">Cadence: ${escapeHtml(cad.label)}</span>
      <span class="tag" style="color:${meta.mastery.hex}">${escapeHtml(meta.mastery.badge)} ${escapeHtml(meta.mastery.label)} (${meta.mastery.mult}x)</span>
      <span class="muted">Streak: <strong>${r.streak || 0}d</strong> · Total: <strong>${r.totalCompletions || 0}</strong></span>
    </div>

    <div class="progress-block">
      <div class="progress-head">
        <span class="muted">${biome.isPlain ? 'Daily Progress' : 'Charges'}</span>
        <strong>${r.progressCount || 0}/${r.targetCount || 1} (${meta.pctProgress}%)</strong>
      </div>
      <div class="bar-track" style="height:10px">
        <div class="bar-fill" style="width:${meta.pctProgress}%;background:${r.completedToday ? '#80ed99' : 'var(--ritual)'}"></div>
      </div>
    </div>

    <div class="inspector-meta">
      <span class="muted">Completion Reward:</span>
      <strong style="color:var(--xp-bar)">+${xp} XP</strong>
      <strong style="color:var(--gold)">+${gold}${escapeHtml(v.currencyShort)}</strong>
      ${(r.targetCount || 1) > 1 ? `<span class="muted">(+6 XP per charge)</span>` : ''}
      ${meta.todayXp > 0 ? `<span class="tag">Earned today: +${meta.todayXp} XP</span>` : ''}
    </div>

    <div class="inspector-actions">
      <button class="btn btn-sm ${r.inPouch ? 'btn-gold' : ''}" data-action="ritual-toggle-pouch" data-id="${escapeHtml(r.id)}">${r.inPouch ? `★ In ${escapeHtml(v.pouch)}` : `☆ Add to ${escapeHtml(v.pouch)}`}</button>
      ${
        !r.completedToday
          ? `
        <button class="btn btn-sm btn-primary" data-action="ritual-strike" data-id="${escapeHtml(r.id)}">+1 ${biome.isPlain ? 'Count' : 'Charge'}</button>
        <button class="btn btn-sm btn-success" data-action="ritual-complete" data-id="${escapeHtml(r.id)}">✔ Complete Today</button>`
          : ''
      }
      ${
        meta.canReset
          ? `<button class="btn btn-sm" data-action="ritual-reset" data-id="${escapeHtml(r.id)}">↺ Reset Progress${meta.todayXp > 0 ? ` (-${meta.todayXp} XP)` : ''}</button>`
          : ''
      }
      <button class="btn btn-sm" data-action="enter-arena" data-kind="ritual" data-id="${escapeHtml(r.id)}">⚔ ${biome.isPlain ? 'Focus Mode' : 'Battle Arena'}</button>
      <button class="btn btn-sm" data-action="open-edit" data-kind="ritual" data-id="${escapeHtml(r.id)}">✎ Edit</button>
      <button class="btn btn-sm btn-danger" data-action="confirm-delete" data-kind="ritual" data-id="${escapeHtml(r.id)}" data-title="${escapeHtml(r.title)}">✕ Delete</button>
    </div>

    <div>
      <div class="section-label">Sub-Tasks <span class="muted" style="font-weight:400;text-transform:none">(one-time — won't repeat)</span></div>
      <div class="steps-list">${stepsHtml}</div>
      <form class="inline-add-form" data-form="add-ritual-step" data-id="${escapeHtml(r.id)}">
        <input class="input" name="stepText" type="text" placeholder="Add a one-time sub-task..." />
        <button class="btn btn-sm" type="submit">+ Step</button>
      </form>
    </div>

    <div>
      <div class="section-label">${biome.isPlain ? 'Habit Notes' : 'Ritual Notes'}</div>
      ${notesHtml}
      <form class="inline-add-form" data-form="add-note" data-kind="ritual" data-id="${escapeHtml(r.id)}">
        <input class="input" name="noteText" type="text" placeholder="Add a note..." />
        <button class="btn btn-sm" type="submit">+ Note</button>
      </form>
    </div>
  `;
}

// ============================================================================
// RENDERING: WAR TABLE (KANBAN)
// ============================================================================

function renderWarTable() {
  const { derived } = ui.payload;
  const biome = derived.biome;
  const v = biome.vocab;
  const cols = buildWarTableColumns();
  ui.warCol = Math.max(0, Math.min(ui.warCol, Math.max(0, cols.length - 1)));
  const activeCol = cols[ui.warCol];
  if (activeCol) {
    ui.warRow = Math.max(0, Math.min(ui.warRow, Math.max(0, activeCol.items.length - 1)));
  }

  const realmCols = cols.filter((c) => !c.isRituals);
  const dustySet = new Set(derived.dustyRealms || []);
  const isBloom = biome.progressMode === 'bloom';
  const isStandard = biome.progressMode === 'progress';

  const colsHtml = cols
    .map((col, colIdx) => {
      const isActiveCol = colIdx === ui.warCol;
      const isDusty = !col.isRituals && dustySet.has(col.id);

      let subBarHtml = '';
      if (col.isRituals) {
        const comm = derived.commission;
        const pct = comm.target > 0 ? Math.round((comm.completedCount / comm.target) * 100) : 0;
        subBarHtml = `
          <div style="display:flex;align-items:center;gap:8px;font-size:0.78rem">
            <span class="muted">${biome.isPlain ? 'Goal' : 'Chest'}:</span>
            <div class="bar-track" style="flex:1"><div class="bar-fill" style="width:${pct}%;background:${comm.claimed ? '#80ed99' : 'var(--ritual)'}"></div></div>
            <span>${comm.claimed ? 'OPEN' : `${comm.completedCount}/${comm.target}`}</span>
          </div>`;
      } else {
        const pct = col.totalCount > 0 ? Math.round((col.doneCount / col.totalCount) * 100) : 100;
        subBarHtml = `
          <div style="display:flex;align-items:center;gap:8px;font-size:0.78rem">
            <span class="muted">Clear:</span>
            <div class="bar-track" style="flex:1"><div class="bar-fill" style="width:${pct}%;background:var(--xp-bar)"></div></div>
            <span>${pct}%</span>
          </div>`;
      }

      const cardsHtml =
        col.items.length === 0
          ? `<div class="empty-state" style="padding:18px 8px;font-size:0.82rem">(Empty)</div>`
          : col.items
              .map((item, rowIdx) => {
                const isSel = isActiveCol && rowIdx === ui.warRow;
                if (col.isRituals) {
                  const meta = derived.ritualMeta[item.id];
                  const cad = derived.cadences[item.cadence]?.short || 'DAILY';
                  return `
                    <div class="kanban-card ${isSel ? 'selected' : ''}" data-action="select-war-card" data-col="${colIdx}" data-row="${rowIdx}">
                      <div class="kanban-card-top">
                        <span class="kanban-card-title">
                          <span style="color:${item.completedToday ? '#80ed99' : 'var(--ritual)'}">${item.completedToday ? '✔' : meta.dueToday ? '⟳' : '·'}</span>
                          ${item.inPouch ? '<span style="color:var(--gold)">★</span> ' : ''}
                          ${escapeHtml(item.title)}
                        </span>
                        <span class="tag">${escapeHtml(cad)}</span>
                      </div>
                      <div class="mono" style="font-size:0.76rem;color:${item.completedToday ? '#80ed99' : 'var(--muted)'}">
                        ${escapeHtml(meta.chargeBar)}${meta.stepsTotal > 0 ? ` · ${meta.stepsDone}/${meta.stepsTotal} steps` : ''} · ♦${item.streak || 0}d
                      </div>
                      <div class="kanban-card-actions">
                        <button class="btn btn-xs ${item.inPouch ? 'btn-gold' : ''}" data-action="ritual-toggle-pouch" data-id="${escapeHtml(item.id)}" title="${item.inPouch ? `Remove from ${escapeHtml(v.pouch)}` : `Add to ${escapeHtml(v.pouch)}`}">${item.inPouch ? '★' : '☆'}</button>
                        ${
                          !item.completedToday
                            ? `<button class="btn btn-xs btn-success" data-action="ritual-strike" data-id="${escapeHtml(item.id)}">+1</button>`
                            : ''
                        }
                        ${
                          meta.canReset
                            ? `<button class="btn btn-xs" data-action="ritual-reset" data-id="${escapeHtml(item.id)}" title="Reset progress & roll back XP">↺</button>`
                            : ''
                        }
                        <button class="btn btn-xs" data-action="enter-arena" data-kind="ritual" data-id="${escapeHtml(item.id)}">⚔</button>
                        <button class="btn btn-xs" data-action="open-edit" data-kind="ritual" data-id="${escapeHtml(item.id)}">✎</button>
                      </div>
                    </div>`;
                }

                const meta = derived.questMeta[item.id];
                const hp = meta.hp;
                const pct = isBloom || isStandard ? meta.pctProgress : hp.pct;
                const rankMeta = derived.ranks[item.rank] || derived.ranks.C;
                const barColor = getBarColor(meta.pctProgress, hp.pct, derived);
                const rIdx = realmCols.findIndex((c) => c.id === col.id);
                const prevRealm = rIdx > 0 ? realmCols[rIdx - 1].id : null;
                const nextRealm = rIdx < realmCols.length - 1 ? realmCols[rIdx + 1].id : null;

                return `
                  <div class="kanban-card ${isSel ? 'selected' : ''}" draggable="true" data-drag-quest="${escapeHtml(item.id)}" data-action="select-war-card" data-col="${colIdx}" data-row="${rowIdx}">
                    <div class="kanban-card-top">
                      <span class="kanban-card-title">
                        <span class="rank-badge" style="background:${rankMeta.hex};margin-right:4px">${escapeHtml(item.rank)}</span>
                        ${item.inPouch ? '<span style="color:var(--gold)">★</span> ' : ''}
                        ${escapeHtml(item.title)}
                      </span>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;font-size:0.76rem">
                      <span class="muted">${isBloom ? 'Gr:' : isStandard ? 'Pr:' : 'HP:'}</span>
                      <div class="bar-track" style="flex:1"><div class="bar-fill" style="width:${pct}%;background:${barColor}"></div></div>
                      <span class="muted">${pct}%</span>
                    </div>
                    <div class="kanban-card-actions">
                      ${prevRealm ? `<button class="btn btn-xs" data-action="quest-move-realm" data-id="${escapeHtml(item.id)}" data-realm="${escapeHtml(prevRealm)}" title="Move left">◀</button>` : ''}
                      ${nextRealm ? `<button class="btn btn-xs" data-action="quest-move-realm" data-id="${escapeHtml(item.id)}" data-realm="${escapeHtml(nextRealm)}" title="Move right">▶</button>` : ''}
                      <button class="btn btn-xs ${item.inPouch ? 'btn-gold' : ''}" data-action="quest-toggle-pouch" data-id="${escapeHtml(item.id)}" title="Pick for Today">${item.inPouch ? '★' : '☆'}</button>
                      <button class="btn btn-xs btn-success" data-action="quest-complete" data-id="${escapeHtml(item.id)}" title="${escapeHtml(v.slay)}">✔</button>
                      <button class="btn btn-xs" data-action="enter-arena" data-kind="quest" data-id="${escapeHtml(item.id)}" title="Focus">⚔</button>
                      <button class="btn btn-xs" data-action="open-edit" data-kind="quest" data-id="${escapeHtml(item.id)}" title="Edit">✎</button>
                    </div>
                  </div>`;
              })
              .join('');

      return `
        <div class="kanban-col ${isActiveCol ? 'active-col' : ''} ${isDusty ? 'dusty-col' : ''}" data-drop-realm="${col.isRituals ? '' : escapeHtml(col.id)}">
          <div class="kanban-col-head">
            <div class="kanban-col-title-row">
              <span class="kanban-col-title" style="color:${col.isRituals ? 'var(--ritual)' : isActiveCol ? 'var(--border-bright)' : 'var(--accent)'}">
                ${col.isRituals ? '⟳ ' : ''}${escapeHtml(col.title)} (${col.items.length})
              </span>
              <div style="display:flex;gap:4px;align-items:center">
                ${isDusty ? `<span class="tag dusty">${biome.isPlain ? 'STALE' : 'DUSTY'}</span>` : ''}
                <button class="btn btn-xs" data-action="open-create" data-kind="${col.isRituals ? 'ritual' : 'quest'}" data-realm="${col.isRituals ? '' : escapeHtml(col.id)}">+</button>
              </div>
            </div>
            ${subBarHtml}
          </div>
          <div class="kanban-cards">
            ${cardsHtml}
          </div>
        </div>
      `;
    })
    .join('');

  const focused = getFocusedItem();
  const detailPanel = focused
    ? `
      <div class="pane" style="margin-top:12px">
        <div class="pane-head">
          <span class="pane-title">Selected Card Details</span>
        </div>
        <div class="inspector-body">
          ${focused.kind === 'ritual' ? renderRitualInspector(focused.item, derived) : renderQuestInspector(focused.item, derived)}
        </div>
      </div>`
    : '';

  return `
    <div class="wartable-header">
      <div>
        <strong>${biome.isPlain ? '▦ KANBAN BOARD' : '⚔ WAR TABLE'}</strong>
        <span class="muted" style="font-size:0.84rem;margin-left:8px">Drag cards between ${escapeHtml(v.realm)} columns, or use ◀ / ▶ and keyboard arrows.</span>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-sm" data-action="open-modal" data-modal="realm_create">+ ${escapeHtml(v.realm)}</button>
        <button class="btn btn-sm" data-action="open-modal" data-modal="legends">${escapeHtml(v.archive)}</button>
      </div>
    </div>
    <div class="kanban-board">
      ${colsHtml}
    </div>
    ${detailPanel}
  `;
}

// ============================================================================
// RENDERING: BATTLE ARENA (FOCUS MODE)
// ============================================================================

function renderArena() {
  const { state, derived } = ui.payload;
  const biome = derived.biome;
  const v = biome.vocab;
  const isBloom = biome.progressMode === 'bloom';
  const isStandard = biome.progressMode === 'progress';

  const openQuests = (state.quests || []).filter((q) => q.status === 'open');
  const rituals = state.rituals || [];
  const target = getArenaTarget();

  const targetOptions = [
    ...openQuests.map((q) => `<option value="quest:${escapeHtml(q.id)}" ${target?.kind === 'quest' && target?.item?.id === q.id ? 'selected' : ''}>[${escapeHtml(q.rank)}] ${escapeHtml(q.title)}</option>`),
    ...rituals.map((r) => `<option value="ritual:${escapeHtml(r.id)}" ${target?.kind === 'ritual' && target?.item?.id === r.id ? 'selected' : ''}>⟳ ${escapeHtml(r.title)}</option>`),
  ].join('');

  if (!target) {
    return `
      <div class="pane">
        <div class="pane-head">
          <span class="pane-title">${isStandard ? '◷ FOCUS MODE' : '⚔ BATTLE ARENA'}</span>
          <button class="btn btn-sm" data-action="set-layout" data-layout="classic">← Back to Board</button>
        </div>
        <div class="empty-state">
          <p>No open ${escapeHtml(v.quests.toLowerCase())} or ${escapeHtml(v.rituals.toLowerCase())} available.</p>
          <button class="btn btn-primary" data-action="open-create">+ Create ${escapeHtml(v.quest)}</button>
        </div>
      </div>
    `;
  }

  const isRitual = target.kind === 'ritual';
  const item = target.item;
  const meta = isRitual ? derived.ritualMeta[item.id] : derived.questMeta[item.id];
  const encounter = meta.encounter;
  const pctProgress = meta.pctProgress;
  const pctRemaining = isRitual ? 100 - pctProgress : meta.hp.pct;
  const barPct = isBloom || isStandard ? pctProgress : pctRemaining;
  const artColor = getBarColor(pctProgress, pctRemaining, derived);

  const focusTotal = ui.focus.durationMins * 60;
  const focusPct = Math.round(((focusTotal - ui.focus.remainingSec) / focusTotal) * 100);

  const taunt =
    pctProgress >= 100
      ? encounter.defeatLine
      : pctProgress > 0
      ? encounter.staggerLine
      : encounter.taunt;

  const displayRound = isRitual ? (meta.focusRoundsToday || 0) + 1 : ui.focus.round;
  const actionsArea = isRitual
    ? `
      <div class="progress-block">
        <div class="progress-head">
          <span style="color:var(--ritual);font-weight:700">${isStandard ? '⟳ DAILY PROGRESS' : '⟳ REPEATING CHARGES'}</span>
          <span style="color:${meta.mastery.hex}">${escapeHtml(meta.mastery.badge)} ${item.streak || 0}d chain</span>
        </div>
        <div class="mono" style="margin-bottom:10px">${escapeHtml(meta.chargeBar)}${meta.todayXp > 0 ? ` · +${meta.todayXp} XP today` : ''}</div>
        <div class="inspector-actions">
          <button class="btn btn-sm ${item.inPouch ? 'btn-gold' : ''}" data-action="ritual-toggle-pouch" data-id="${escapeHtml(item.id)}">${item.inPouch ? `★ In ${escapeHtml(v.pouch)}` : `☆ Add to ${escapeHtml(v.pouch)}`}</button>
          ${
            !item.completedToday
              ? `
            <button class="btn btn-sm btn-primary" data-action="ritual-strike" data-id="${escapeHtml(item.id)}">[Space] +1 ${isStandard ? 'Count' : 'Charge'}</button>
            <button class="btn btn-sm btn-success" data-action="ritual-complete" data-id="${escapeHtml(item.id)}">[c] Complete Today</button>`
              : ''
          }
          ${
            meta.canReset
              ? `<button class="btn btn-sm" data-action="ritual-reset" data-id="${escapeHtml(item.id)}">[u] Reset Progress${meta.todayXp > 0 ? ` (-${meta.todayXp} XP)` : ''}</button>`
              : ''
          }
          <button class="btn btn-sm" data-action="open-edit" data-kind="ritual" data-id="${escapeHtml(item.id)}">✎ Edit</button>
        </div>
      </div>
      <div>
        <div class="section-label">Sub-Tasks <span class="muted" style="font-weight:400;text-transform:none">(one-time — won't repeat)</span></div>
        <div class="steps-list">
          ${renderStepRowsHtml('ritual', item, 'ritual-step-toggle', false)}
        </div>
        <form class="inline-add-form" data-form="add-ritual-step" data-id="${escapeHtml(item.id)}">
          <input class="input" name="stepText" type="text" placeholder="Add a one-time sub-task..." />
          <button class="btn btn-sm" type="submit">+ Step</button>
        </form>
      </div>`
    : `
      <div>
        <div class="section-label">${isBloom ? '✿ Tending Actions' : isStandard ? '► Checklist Steps' : '⚔ Attack Moves'}</div>
        <div class="steps-list">
          ${renderStepRowsHtml('quest', item, 'quest-step-toggle', item.status === 'done')}
        </div>
        ${
          item.status === 'open'
            ? `
          <form class="inline-add-form" data-form="add-step" data-id="${escapeHtml(item.id)}">
            <input class="input" name="stepText" type="text" placeholder="Add a sub-step..." />
            <button class="btn btn-sm" type="submit">+ Step</button>
          </form>
          <div class="inspector-actions" style="margin-top:10px">
            <button class="btn btn-sm btn-primary" data-action="quest-direct-strike" data-id="${escapeHtml(item.id)}">[Space] ${isStandard ? 'Next Step / +25%' : 'Direct Strike'}</button>
            <button class="btn btn-sm btn-success" data-action="quest-complete" data-id="${escapeHtml(item.id)}">[c] ${isStandard ? 'Complete Task' : 'Final Blow'}</button>
            <button class="btn btn-sm" data-action="open-edit" data-kind="quest" data-id="${escapeHtml(item.id)}">✎ Edit</button>
          </div>`
            : `<div style="margin-top:10px"><button class="btn btn-sm btn-success" data-action="quest-reopen" data-id="${escapeHtml(item.id)}">↺ Reopen</button></div>`
        }
      </div>`;

  const logEntries = (item.combatLog || []).slice(-12);

  return `
    <div class="arena-toolbar">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <span style="font-weight:700;color:var(--border-bright)">${isBloom ? '✿ SANCTUARY GARDEN' : isStandard ? '◷ FOCUS MODE' : '⚔ BATTLE ARENA'}</span>
        <select id="arena-target-select" class="input" style="width:auto;max-width:380px;padding:5px 8px">
          ${targetOptions}
        </select>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn btn-sm" data-action="open-modal" data-modal="legends">${escapeHtml(v.archive)}</button>
        <button class="btn btn-sm" data-action="set-layout" data-layout="classic">[Esc] Back to Board</button>
      </div>
    </div>

    <div class="arena-grid">
      <div class="pane">
        <div class="pane-head">
          <span class="pane-title">${escapeHtml(item.title)}</span>
          <span class="tag">${escapeHtml(item.realm || 'General')}</span>
        </div>
        <div class="inspector-body">
          <div class="encounter-hero">
            <pre class="encounter-art" style="color:${artColor}">${escapeHtml((encounter.art || []).join('\n'))}</pre>
            <div class="encounter-info">
              <h3 class="encounter-name">${escapeHtml(encounter.name)}</h3>
              <div class="muted" style="font-size:0.84rem">${escapeHtml(encounter.subtitle)}</div>
              <div class="progress-head" style="margin-bottom:2px">
                <span class="muted">${isBloom ? 'Bloom' : isStandard ? 'Done' : 'HP'}</span>
                <strong>${barPct}%</strong>
              </div>
              <div class="bar-track" style="height:10px">
                <div class="bar-fill" style="width:${barPct}%;background:${artColor}"></div>
              </div>
            </div>
          </div>

          <div class="pomodoro-box">
            <div class="pomodoro-top">
              <div>
                <div class="section-label" style="margin-bottom:2px">Round ${displayRound} · Pomodoro Focus</div>
                <div id="arena-timer-readout" class="timer-readout" style="color:${ui.focus.running ? '#80ed99' : 'var(--accent)'}">${formatTimer(ui.focus.remainingSec)}</div>
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                ${[15, 25, 45]
                  .map(
                    (m) => `<button class="btn btn-xs ${ui.focus.durationMins === m ? 'btn-primary' : ''}" data-action="focus-duration" data-mins="${m}">${m}m</button>`
                  )
                  .join('')}
              </div>
            </div>
            <div class="bar-track" style="height:8px">
              <div id="arena-timer-bar" class="bar-fill" style="width:${focusPct}%;background:var(--xp-bar)"></div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-sm btn-primary" data-action="focus-toggle">[f] ${ui.focus.running ? 'Pause' : 'Start Focus'}</button>
              <button class="btn btn-sm" data-action="focus-duration" data-mins="${ui.focus.durationMins}">Reset Timer</button>
              <button class="btn btn-sm btn-success" data-action="focus-finish">[F] Finish Round (+25 XP)</button>
            </div>
          </div>

          ${actionsArea}
        </div>
      </div>

      <div class="pane">
        <div class="pane-head">
          <span class="pane-title">${isBloom ? '§ Tending Log & Notes' : isStandard ? '§ Session Log & Notes' : '§ Combat Log & Field Notes'}</span>
        </div>
        <div class="inspector-body">
          <div style="color:var(--accent2);font-weight:600;font-size:0.92rem">${escapeHtml(taunt)}</div>

          <div>
            <div class="section-label">${isBloom ? '✿ Recent Tending Log' : isStandard ? '◷ Session & Progress Log' : '⚔ Combat & Focus Log'}</div>
            <div class="combat-log-list">
              ${
                logEntries.length === 0
                  ? `<div class="muted">Complete a step or focus round to record activity.</div>`
                  : logEntries.map((line) => `<div>${escapeHtml(line)}</div>`).join('')
              }
            </div>
          </div>

          <div>
            <div class="section-label">${isStandard ? '§ Notes' : '§ Field Notes'}</div>
            ${
              (item.notes || []).length === 0
                ? `<div class="muted" style="font-size:0.84rem">No notes added yet.</div>`
                : `<ul class="notes-list">${item.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`
            }
            <form class="inline-add-form" data-form="add-note" data-kind="${escapeHtml(target.kind)}" data-id="${escapeHtml(item.id)}">
              <input class="input" name="noteText" type="text" placeholder="Add a note..." />
              <button class="btn btn-sm" type="submit">+ Note</button>
            </form>
          </div>
        </div>
      </div>
    </div>
  `;
}

// ============================================================================
// RENDERING: [F4] DAY VISUALIZER (WEB-ONLY)
// ============================================================================

function renderDayTimelineCard(entry, item, derived, dayViz, selected) {
  const isRitual = entry.kind === 'ritual';
  const v = derived.biome.vocab;
  const isSelected = selected && selected.kind === entry.kind && selected.item.id === item.id;
  const rankMeta = derived.ranks[item.rank] || derived.ranks.C;
  const mult = item.bountyMultiplier || 1;
  const xpPreview = isRitual
    ? Math.round(rankMeta.xp * 0.75 * (derived.ritualMeta[item.id]?.mastery?.mult || 1))
    : Math.round(rankMeta.xp * mult);

  const steps = Array.isArray(item.steps) ? item.steps : [];
  const stepsDone = steps.filter((s) => s.done).length;

  let subProgressHtml = '';
  if (isRitual) {
    const rMeta = derived.ritualMeta[item.id] || {};
    const showBar = (item.targetCount || 1) > 1 || steps.length > 0;
    if (showBar) {
      const pct = rMeta.pctProgress ?? (entry.completed ? 100 : 0);
      const label = steps.length > 0
        ? `${stepsDone}/${steps.length} sub-tasks`
        : `${item.progressCount || 0}/${item.targetCount || 1} charges`;
      subProgressHtml = `
        <div class="timeline-sub-progress">
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:var(--ritual)"></div></div>
          <span class="mono">${escapeHtml(label)}</span>
        </div>
      `;
    }
  } else {
    const qMeta = derived.questMeta[item.id] || {};
    const pct = qMeta.pctProgress ?? (entry.completed ? 100 : 0);
    if (steps.length > 0 || pct > 0) {
      const label = steps.length > 0 ? `${stepsDone}/${steps.length} steps` : `${pct}%`;
      subProgressHtml = `
        <div class="timeline-sub-progress">
          <div class="bar-track"><div class="bar-fill" style="width:${pct}%;background:${entry.completed ? 'var(--success)' : 'var(--xp-bar)'}"></div></div>
          <span class="mono">${escapeHtml(label)}</span>
        </div>
      `;
    }
  }

  const rMeta = isRitual ? derived.ritualMeta[item.id] : null;
  const cadShort = isRitual ? derived.cadences[item.cadence]?.short || 'DAILY' : null;
  const isFirst = entry.seq <= 1;
  const isLast = entry.seq >= dayViz.totalCount;

  const actionBtns = [];
  actionBtns.push(
    `<button class="btn btn-xs" data-action="day-shift" data-delta="-1" data-kind="${entry.kind}" data-id="${escapeHtml(item.id)}" title="Move earlier ([ or Shift+Up)" ${isFirst ? 'disabled' : ''}>▲</button>`
  );
  actionBtns.push(
    `<button class="btn btn-xs" data-action="day-shift" data-delta="1" data-kind="${entry.kind}" data-id="${escapeHtml(item.id)}" title="Move later (] or Shift+Down)" ${isLast ? 'disabled' : ''}>▼</button>`
  );
  if (isRitual) {
    if (!entry.completed) {
      actionBtns.push(
        `<button class="btn btn-xs btn-success" data-action="ritual-strike" data-id="${escapeHtml(item.id)}" title="Log progress">+1</button>`,
        `<button class="btn btn-xs" data-action="enter-arena" data-kind="ritual" data-id="${escapeHtml(item.id)}" title="Focus Mode">⚔</button>`
      );
    } else if (rMeta?.canReset) {
      actionBtns.push(
        `<button class="btn btn-xs" data-action="ritual-reset" data-id="${escapeHtml(item.id)}" title="Reset today's progress">↺</button>`
      );
    }
  } else if (item.status === 'done') {
    actionBtns.push(
      `<button class="btn btn-xs" data-action="quest-reopen" data-id="${escapeHtml(item.id)}" title="Reopen">↺</button>`
    );
  } else {
    actionBtns.push(
      `<button class="btn btn-xs btn-success" data-action="quest-complete" data-id="${escapeHtml(item.id)}" title="Complete">✔</button>`,
      `<button class="btn btn-xs" data-action="enter-arena" data-kind="quest" data-id="${escapeHtml(item.id)}" title="Focus Mode">⚔</button>`
    );
  }
  actionBtns.push(
    `<button class="btn btn-xs btn-danger" data-action="day-remove" data-kind="${entry.kind}" data-id="${escapeHtml(item.id)}" title="Remove from Today & ${escapeHtml(v.pouch)}">✕</button>`
  );

  return `
    <div class="timeline-row ${entry.completed ? 'is-done' : ''} ${entry.isUpNext ? 'is-up-next' : ''}">
      <div class="timeline-rail" title="Slot #${entry.seq}">
        <div class="timeline-node">${entry.completed ? '✓' : entry.seq}</div>
      </div>
      <div class="timeline-card ${isSelected ? 'is-selected' : ''}"
           draggable="true"
           data-action="day-select"
           data-kind="${entry.kind}"
           data-id="${escapeHtml(item.id)}"
           data-day-drag-kind="${entry.kind}"
           data-day-drag-id="${escapeHtml(item.id)}"
           data-day-phase="${escapeHtml(entry.phase)}"
           data-day-card-index="${entry.phaseIndex}">
        <div class="timeline-card-top">
          <div class="timeline-card-main">
            <span class="timeline-drag-handle" title="Drag card to reorder or switch phase">⋮⋮</span>
            <div class="timeline-card-title-wrap">
              <div class="timeline-card-title">${escapeHtml(item.title)}</div>
              <div class="timeline-card-meta">
                ${entry.isUpNext ? '<span class="tag up-next">UP NEXT</span>' : ''}
                ${entry.completed ? '<span class="tag done-tag">DONE</span>' : ''}
                ${
                  isRitual
                    ? `<span class="tag">${escapeHtml(v.ritual)} · ${escapeHtml(cadShort)} · ${item.progressCount || 0}/${item.targetCount || 1}</span>`
                    : `<span class="tag">[${escapeHtml(item.rank)}] ${escapeHtml(item.realm || 'General')}</span>`
                }
                ${!isRitual && item.recurrence ? `<span class="tag">⟳ ${escapeHtml(derived.cadences[item.recurrence]?.short || '')}</span>` : ''}
                <span class="tag mono">+${xpPreview} XP</span>
              </div>
            </div>
          </div>
          <div class="timeline-card-actions">${actionBtns.join('')}</div>
        </div>
        ${subProgressHtml}
      </div>
    </div>
  `;
}

function renderDayAddPicker(state, derived, dayViz) {
  const v = derived.biome.vocab;
  const realms = getRealmsList();
  const qIds = new Set(dayViz.availableQuestIds || []);
  const rIds = new Set(dayViz.availableRitualIds || []);
  const qLower = ui.dayPickerSearch.trim().toLowerCase();

  const matchesFilter = (item) => {
    if (ui.dayPickerRealm !== 'ALL' && (item.realm || 'General') !== ui.dayPickerRealm) return false;
    if (qLower) {
      const hay = `${item.title} ${item.realm || ''} ${(item.notes || []).join(' ')}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  };

  const ritualsAvail = (state.rituals || [])
    .filter((r) => rIds.has(r.id) && matchesFilter(r))
    .sort((a, b) => Number(Boolean(derived.ritualMeta[b.id]?.dueToday)) - Number(Boolean(derived.ritualMeta[a.id]?.dueToday)));

  const questsAvail = (state.quests || [])
    .filter((q) => qIds.has(q.id) && matchesFilter(q));

  const pickerEntries = [
    ...ritualsAvail.map((item) => ({ kind: 'ritual', item })),
    ...questsAvail.map((item) => ({ kind: 'quest', item })),
  ];

  return `
    <div class="day-picker-controls">
      <input id="day-picker-search" class="input" type="search" placeholder="Filter unscheduled tasks & ${escapeHtml(v.rituals.toLowerCase())}..." value="${escapeHtml(ui.dayPickerSearch)}" />
      <div style="display:flex;gap:8px;align-items:center">
        <select id="day-picker-realm" class="input">
          ${realms
            .map(
              (r) => `<option value="${escapeHtml(r)}" ${ui.dayPickerRealm === r ? 'selected' : ''}>${r === 'ALL' ? `All ${escapeHtml(v.realms)}` : escapeHtml(r)}</option>`
            )
            .join('')}
        </select>
        <button class="btn btn-sm btn-primary" data-action="open-create" data-kind="quest" data-day-phase="morning">+ New</button>
      </div>
    </div>
    ${
      pickerEntries.length === 0
        ? `<div class="empty-state">${
            dayViz.availableCount === 0
              ? `Everything active is already on today's timeline! Create a new task or focus on <strong>Up Next</strong>.`
              : `No unscheduled items match your current filter.`
          }</div>`
        : `<div class="picker-list">
            ${pickerEntries
              .map(({ kind, item }) => {
                const isRitual = kind === 'ritual';
                const rMeta = isRitual ? derived.ritualMeta[item.id] : null;
                return `
                  <div class="picker-item">
                    <div class="picker-item-head">
                      <div>
                        <div class="picker-item-title">${escapeHtml(item.title)}</div>
                        <div class="timeline-card-meta">
                          ${
                            isRitual
                              ? `<span class="tag">${escapeHtml(v.ritual)} · ${escapeHtml(derived.cadences[item.cadence]?.short || 'DAILY')}</span>${rMeta?.dueToday ? '<span class="tag up-next">DUE TODAY</span>' : ''}`
                              : `<span class="tag">[${escapeHtml(item.rank)}] ${escapeHtml(item.realm || 'General')}</span>`
                          }
                        </div>
                      </div>
                    </div>
                    <div class="picker-phase-btns">
                      <button class="btn btn-xs" data-action="day-add" data-phase="morning" data-kind="${kind}" data-id="${escapeHtml(item.id)}">+ ☀ Morning</button>
                      <button class="btn btn-xs" data-action="day-add" data-phase="afternoon" data-kind="${kind}" data-id="${escapeHtml(item.id)}">+ ◐ Afternoon</button>
                      <button class="btn btn-xs" data-action="day-add" data-phase="evening" data-kind="${kind}" data-id="${escapeHtml(item.id)}">+ ☾ Evening</button>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>`
    }
  `;
}

function renderDayVisualizer() {
  const { state, derived } = ui.payload;
  const v = derived.biome.vocab;
  const dayViz = derived.dayVisualizer || {
    phases: [],
    totalCount: 0,
    openCount: 0,
    completedCount: 0,
    completionPct: 0,
    upNext: null,
    hideCompleted: false,
    availableCount: 0,
  };

  const questsById = new Map((state.quests || []).map((q) => [q.id, q]));
  const ritualsById = new Map((state.rituals || []).map((r) => [r.id, r]));
  const selected = getSelectedDayItem();

  const phasePillsHtml = (dayViz.phases || [])
    .map(
      (p) => `<span class="day-phase-pill">${escapeHtml(p.icon)} ${escapeHtml(p.label)} <strong>${p.openCount}</strong>${p.doneCount ? ` (+${p.doneCount}✓)` : ''}</span>`
    )
    .join('');

  const upNextHtml = dayViz.upNext
    ? `<span class="day-up-next-banner">▶ UP NEXT: ${escapeHtml(dayViz.upNext.title)} (${escapeHtml(dayViz.upNext.phaseLabel)})</span>`
    : dayViz.totalCount > 0
    ? `<span class="tag done-tag">★ All planned tasks done for today!</span>`
    : `<span class="tag">Plan empty — add tasks from the right panel</span>`;

  const phasesHtml = (dayViz.phases || [])
    .map((phase) => {
      const visibleItems = dayViz.hideCompleted
        ? phase.items.filter((e) => !e.completed)
        : phase.items;

      const listBody =
        visibleItems.length === 0
          ? `<div class="timeline-empty">${
              phase.items.length > 0
                ? `All ${escapeHtml(phase.label.toLowerCase())} tasks are completed and hidden. Drop a task here or click Show Done.`
                : `No tasks in ${escapeHtml(phase.label)} yet. Drag a card here or add one.`
            }</div>`
          : visibleItems
              .map((entry) => {
                const item = entry.kind === 'ritual' ? ritualsById.get(entry.id) : questsById.get(entry.id);
                return item ? renderDayTimelineCard(entry, item, derived, dayViz, selected) : '';
              })
              .join('');

      return `
        <section class="timeline-phase" data-day-drop-phase="${escapeHtml(phase.id)}">
          <div class="timeline-phase-head">
            <div class="timeline-phase-title">
              <span class="timeline-phase-icon">${escapeHtml(phase.icon)}</span>
              <span class="timeline-phase-name">${escapeHtml(phase.label)}</span>
              <span class="tag">${phase.openCount} open${phase.doneCount ? ` · ${phase.doneCount} done` : ''}</span>
              <span class="timeline-phase-hint">${escapeHtml(phase.hint)}</span>
            </div>
            <div class="timeline-phase-controls">
              <button class="btn btn-xs" data-action="open-create" data-kind="quest" data-day-phase="${escapeHtml(phase.id)}">+ ${escapeHtml(v.quest)}</button>
              <button class="btn btn-xs" data-action="open-create" data-kind="ritual" data-day-phase="${escapeHtml(phase.id)}">+ ${escapeHtml(v.ritual)}</button>
            </div>
          </div>
          <div class="timeline-list">${listBody}</div>
        </section>
      `;
    })
    .join('');

  let drawerContent = '';
  if (ui.daySideTab === 'inspector') {
    if (!selected) {
      drawerContent = `<div class="empty-state">Select any task on today's timeline to view steps, notes, and actions.</div>`;
    } else if (selected.kind === 'ritual') {
      drawerContent = renderRitualInspector(selected.item, derived);
    } else {
      drawerContent = renderQuestInspector(selected.item, derived);
    }
  } else {
    drawerContent = renderDayAddPicker(state, derived, dayViz);
  }

  return `
    <section class="day-layout">
      <div class="day-overview-card">
        <div class="day-overview-top">
          <div class="day-overview-title">
            <h2>☀ Day Visualizer</h2>
            ${upNextHtml}
          </div>
          <div class="day-overview-actions">
            ${
              dayViz.upNext
                ? `<button class="btn btn-sm btn-primary" data-action="enter-arena" data-kind="${escapeHtml(dayViz.upNext.kind)}" data-id="${escapeHtml(dayViz.upNext.id)}">⚔ Focus Up Next</button>`
                : ''
            }
            <button class="btn btn-sm ${dayViz.hideCompleted ? 'active' : ''}" data-action="day-toggle-hide-completed">
              ${dayViz.hideCompleted ? `Show Done (${dayViz.completedCount})` : `Hide Done (${dayViz.completedCount})`}
            </button>
          </div>
        </div>
        <div class="day-phase-pills">${phasePillsHtml}</div>
        <div class="day-progress-row">
          <div class="bar-track">
            <div class="bar-fill" style="width:${dayViz.completionPct}%;background:${dayViz.completionPct >= 100 && dayViz.totalCount > 0 ? 'var(--success)' : 'var(--xp-bar)'}"></div>
          </div>
          <span class="mono muted" style="font-size:0.82rem">${dayViz.completedCount}/${dayViz.totalCount} done (${dayViz.completionPct}%)</span>
        </div>
      </div>

      <div class="day-grid">
        <div class="day-timeline">${phasesHtml}</div>
        <aside class="pane day-drawer">
          <div class="pane-head">
            <div class="tabs-row" style="margin:0">
              <button class="tab-btn ${ui.daySideTab === 'add' ? 'active' : ''}" data-action="day-side-tab" data-tab="add">+ Add to Day (${dayViz.availableCount})</button>
              <button class="tab-btn ${ui.daySideTab === 'inspector' ? 'active' : ''}" data-action="day-side-tab" data-tab="inspector">Inspector</button>
            </div>
          </div>
          <div class="pane-body">${drawerContent}</div>
        </aside>
      </div>
    </section>
  `;
}

// ============================================================================
// RENDERING: MODALS
// ============================================================================

function renderModal() {
  const m = ui.modal;
  if (!m || !ui.payload?.unlocked) {
    modalRoot.innerHTML = '';
    return;
  }
  const { state, derived } = ui.payload;
  const biome = derived.biome;
  const v = biome.vocab;
  const hero = state.hero;
  const realms = getRealmsList().filter((r) => r !== 'ALL');

  let wide = false;
  let title = '';
  let body = '';
  let foot = `<button class="btn btn-sm" data-action="close-modal">Close</button>`;

  if (m.type === 'create_edit') {
    const isEdit = m.mode === 'edit';
    const isRitual = m.kind === 'ritual';
    const item = m.item || {};
    title = isEdit
      ? `Edit ${isRitual ? v.ritual : v.quest}`
      : `New ${isRitual ? v.ritual : v.quest}`;

    const stepsText = (item.steps || []).map((s) => s.text).join('\n');
    const notesText = (item.notes || []).join('\n');
    const defaultRealm = item.realm || m.defaultRealm || (isRitual ? 'Homestead' : 'Main Campaign');

    body = `
      <form id="modal-item-form">
        ${
          !isEdit
            ? `
          <div class="tabs-row" style="margin-bottom:12px">
            <button type="button" class="tab-btn ${!isRitual ? 'active' : ''}" data-action="switch-create-kind" data-kind="quest">${escapeHtml(v.quest)} (Task)</button>
            <button type="button" class="tab-btn ${isRitual ? 'active' : ''}" data-action="switch-create-kind" data-kind="ritual">Repeating ${escapeHtml(v.ritual)} (Habit)</button>
          </div>`
            : ''
        }
        <div class="form-group">
          <label for="f-title">Title</label>
          <input id="f-title" class="input" name="title" type="text" value="${escapeHtml(item.title || '')}" required autofocus />
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <label for="f-rank">Priority Rank</label>
            <select id="f-rank" class="input" name="rank">
              ${derived.rankKeys
                .map(
                  (rk) => `<option value="${rk}" ${(item.rank || (isRitual ? 'C' : 'B')) === rk ? 'selected' : ''}>${rk} — ${escapeHtml(derived.ranks[rk].title)}</option>`
                )
                .join('')}
            </select>
          </div>
          <div class="form-group">
            <label for="f-realm">${escapeHtml(v.realm)}</label>
            <input id="f-realm" class="input" name="realm" list="realm-datalist" value="${escapeHtml(defaultRealm)}" />
            <datalist id="realm-datalist">
              ${realms.map((r) => `<option value="${escapeHtml(r)}"></option>`).join('')}
            </datalist>
          </div>
        </div>
        ${
          isRitual
            ? `
          <div class="form-row-2">
            <div class="form-group">
              <label for="f-targetCount">Daily Target Count (1–30)</label>
              <input id="f-targetCount" class="input" name="targetCount" type="number" min="1" max="30" value="${item.targetCount || 1}" />
            </div>
            <div class="form-group">
              <label for="f-cadence">Repeat Cadence</label>
              <select id="f-cadence" class="input" name="cadence">
                ${derived.cadenceKeys
                  .map(
                    (ck) => `<option value="${ck}" ${(item.cadence || 'daily') === ck ? 'selected' : ''}>${escapeHtml(derived.cadences[ck].label)}</option>`
                  )
                  .join('')}
              </select>
            </div>
          </div>
          <div class="form-group" style="display:flex;align-items:center">
            <label style="display:flex;align-items:center;gap:8px;margin:0;cursor:pointer;color:var(--text)">
              <input type="checkbox" name="inPouch" ${(isEdit ? Boolean(item.inPouch) : Boolean(m.dayPhase) || isCadenceDueTodayClient(item.cadence || 'daily')) ? 'checked' : ''} />
              Include in ${escapeHtml(v.pouch)} (auto-enabled when due)
            </label>
          </div>`
            : `
          <div class="form-row-2">
            <div class="form-group">
              <label for="f-recurrence">Repeat Schedule</label>
              <select id="f-recurrence" class="input" name="recurrence">
                <option value="" ${!item.recurrence ? 'selected' : ''}>One-time</option>
                ${derived.cadenceKeys
                  .map(
                    (ck) => `<option value="${ck}" ${item.recurrence === ck ? 'selected' : ''}>${escapeHtml(derived.cadences[ck].label)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div class="form-group" style="display:flex;align-items:flex-end;padding-bottom:8px">
              <label style="display:flex;align-items:center;gap:8px;margin:0;cursor:pointer;color:var(--text)">
                <input type="checkbox" name="inPouch" ${(isEdit ? item.inPouch : true) ? 'checked' : ''} />
                Include in ${escapeHtml(v.pouch)}
              </label>
            </div>
          </div>`
        }
        ${!isEdit && m.dayPhase ? `<div class="tag" style="margin-bottom:10px">☀ Will schedule into: <strong>${escapeHtml(m.dayPhase)}</strong></div>` : ''}
        <div class="form-group">
          <label for="f-steps">${isRitual ? "Checklist Sub-Tasks (one per line or comma-separated — one-time, won't repeat)" : 'Checklist Sub-Steps (one per line or comma-separated)'}</label>
          <textarea id="f-steps" class="input" name="steps" placeholder="Step 1&#10;Step 2">${escapeHtml(stepsText)}</textarea>
        </div>
        <div class="form-group">
          <label for="f-notes">${isEdit ? 'Notes (one per line)' : 'Initial Note (optional)'}</label>
          ${
            isEdit
              ? `<textarea id="f-notes" class="input" name="notes">${escapeHtml(notesText)}</textarea>`
              : `<input id="f-notes" class="input" name="note" type="text" placeholder="Optional note or cue..." />`
          }
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn btn-sm" data-action="close-modal">Cancel</button>
          <button type="submit" class="btn btn-sm btn-primary">${isEdit ? 'Save Changes' : `Create ${escapeHtml(isRitual ? v.ritual : v.quest)}`}</button>
        </div>
      </form>
    `;
    foot = '';
  } else if (m.type === 'ritual_presets') {
    title = `⟳ Quick-Add ${v.rituals} Presets`;
    body = `
      <div class="muted" style="font-size:0.86rem">Add a ready-made repeating habit to your board:</div>
      <div class="steps-list">
        ${derived.ritualPresets
          .map((p, idx) => {
            const exists = (state.rituals || []).some((r) => r.title.toLowerCase() === p.title.toLowerCase());
            const cad = derived.cadences[p.cadence]?.short || 'DAILY';
            return `
              <div class="step-item" style="justify-content:space-between;cursor:default">
                <div>
                  <strong>${escapeHtml(p.title)}</strong>
                  <div class="muted" style="font-size:0.78rem">${escapeHtml(cad)} · ${p.targetCount}x · ${escapeHtml(p.realm)} — ${escapeHtml(p.note)}</div>
                </div>
                <button class="btn btn-xs ${exists ? '' : 'btn-primary'}" data-action="ritual-preset-add" data-index="${idx}" ${exists ? 'disabled' : ''}>
                  ${exists ? 'Added' : '+ Add'}
                </button>
              </div>`;
          })
          .join('')}
      </div>
    `;
  } else if (m.type === 'fate_rolling') {
    title = `✦ ${v.fate}`;
    body = `
      <div style="text-align:center;padding:10px 0">
        <div class="fate-die">${m.value ?? 20}</div>
        ${
          m.rolling
            ? `<p class="muted">${biome.isPlain ? 'Selecting a random open task...' : 'The Fates are selecting your next contract...'}</p>`
            : m.result?.empty
            ? `<p class="muted">No open tasks available to select.</p>`
            : `<p><strong>${escapeHtml(m.result?.questTitle || '')}</strong> added to ${escapeHtml(v.pouch)} with a <strong>${m.result?.isNat20 ? '2.0x' : '1.5x'}</strong> bonus!</p>`
        }
      </div>
    `;
  } else if (m.type === 'biomes') {
    wide = true;
    const settings = hero.settings || {};
    title = `✦ View Mode, Biomes & Atmosphere (${hero.gold}${v.currencyShort})`;
    body = `
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;justify-content:space-between">
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm ${settings.animations !== false ? 'btn-primary' : ''}" data-action="toggle-setting" data-key="animations">
            Ambient Animations: ${settings.animations !== false ? 'ON' : 'OFF'}
          </button>
          <button class="btn btn-sm ${settings.lighting !== false ? 'btn-primary' : ''}" data-action="toggle-setting" data-key="lighting">
            Time-of-Day Lighting: ${settings.lighting !== false ? 'ON' : 'OFF'}
          </button>
        </div>
        ${derived.season ? `<span class="tag">✧ Active Event: ${escapeHtml(derived.season.name)} (${escapeHtml(derived.season.bonusText)})</span>` : ''}
      </div>
      <div class="catalog-grid">
        ${derived.biomesCatalog
          .map(
            (b) => `
          <div class="catalog-card ${b.active ? 'active' : ''}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <strong style="color:${b.palette.accent}">${escapeHtml(b.name)}</strong>
              <span class="tag">${b.active ? 'EQUIPPED' : b.unlocked ? 'UNLOCKED' : `${b.cost}${escapeHtml(v.currencyShort)}`}</span>
            </div>
            <div class="muted" style="font-size:0.82rem">${escapeHtml(b.desc)}</div>
            <div class="muted" style="font-size:0.76rem">${escapeHtml(b.deedDesc)}</div>
            <div class="swatch-row">
              <span class="swatch" style="background:${b.palette.bg}"></span>
              <span class="swatch" style="background:${b.palette.headerBg}"></span>
              <span class="swatch" style="background:${b.palette.accent}"></span>
              <span class="swatch" style="background:${b.palette.borderBright}"></span>
            </div>
            <button class="btn btn-xs ${b.active ? '' : 'btn-primary'}" data-action="select-biome" data-biome="${escapeHtml(b.id)}" ${b.active ? 'disabled' : ''}>
              ${b.active ? 'Active' : b.unlocked ? 'Equip' : `Unlock (${b.cost}${escapeHtml(v.currencyShort)})`}
            </button>
          </div>`
          )
          .join('')}
      </div>
    `;
  } else if (m.type === 'relics') {
    wide = true;
    const ownedCount = derived.relicsCatalog.filter((r) => r.owned).length;
    title = biome.isPlain
      ? `★ Achievement Badges (${ownedCount}/${derived.relicsCatalog.length})`
      : `★ Reliquary & Artifact Vault (${ownedCount}/${derived.relicsCatalog.length})`;
    body = `
      <div class="catalog-grid">
        ${derived.relicsCatalog
          .map(
            (r) => `
          <div class="catalog-card ${r.owned ? 'active' : 'locked'}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
              <span class="mono" style="color:var(--gold);font-weight:700">${r.owned ? escapeHtml(r.display.art) : '[???]'}</span>
              <span class="tag">${escapeHtml(r.display.rarity)}</span>
            </div>
            <strong>${r.owned ? escapeHtml(r.display.name) : 'Undiscovered'}</strong>
            <div style="font-size:0.82rem;color:${r.owned ? '#80ed99' : 'var(--muted)'}">
              ${
                r.owned
                  ? escapeHtml(r.display.bonusText)
                  : r.seasonName
                  ? `Drops during ${escapeHtml(r.seasonName)} (${escapeHtml(r.seasonWindow)})`
                  : 'Complete high-rank tasks, Fate picks & habit goals to unlock.'
              }
            </div>
          </div>`
          )
          .join('')}
      </div>
    `;
  } else if (m.type === 'legends') {
    wide = true;
    const doneQuests = (state.quests || [])
      .filter((q) => q.status === 'done')
      .sort((a, b) => new Date(b.completedAt || b.createdAt || 0) - new Date(a.completedAt || a.createdAt || 0));
    title = `✦ ${v.archive} (${doneQuests.length})`;
    body = `
      <div class="inspector-meta">
        <span class="tag">Total Completed: ${hero.totalCompleted || doneQuests.length}</span>
        <span class="tag">Best Streak: ${hero.bestStreak || 1}d</span>
        <span class="tag">Crits: ${hero.critsLanded || 0}</span>
      </div>
      ${
        doneQuests.length === 0
          ? `<div class="empty-state">No completed ${escapeHtml(v.quests.toLowerCase())} yet.</div>`
          : `
        <div class="steps-list">
          ${doneQuests
            .map(
              (q) => `
            <div class="step-item" style="justify-content:space-between;cursor:default">
              <div>
                <strong>[${escapeHtml(q.rank)}] ${escapeHtml(q.title)}</strong>
                <div class="muted" style="font-size:0.78rem">${escapeHtml(q.realm || 'General')} · ${escapeHtml((q.completedAt || '').slice(0, 10))}</div>
              </div>
              <div style="display:flex;gap:6px">
                <button class="btn btn-xs" data-action="quest-reopen" data-id="${escapeHtml(q.id)}">↺ Reopen</button>
                <button class="btn btn-xs btn-danger" data-action="confirm-delete" data-kind="quest" data-id="${escapeHtml(q.id)}" data-title="${escapeHtml(q.title)}">✕</button>
              </div>
            </div>`
            )
            .join('')}
        </div>`
      }
    `;
  } else if (m.type === 'leave') {
    title = biome.isPlain ? '✦ Schedule Break / Vacation Mode' : '✦ Sanctuary Decree — Tavern Leave';
    body = `
      <p style="margin:0">Protect your <strong>${hero.streak}-day streak</strong> and daily habit chains before stepping away.</p>
      <div class="tag">Current Status: ${derived.onLeave ? `Protected until ${escapeHtml(hero.leaveUntil)}` : 'Active Duty'}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-sm" data-action="schedule-leave" data-days="1">1 Day</button>
        <button class="btn btn-sm" data-action="schedule-leave" data-days="3">3 Days</button>
        <button class="btn btn-sm" data-action="schedule-leave" data-days="7">7 Days</button>
        <button class="btn btn-sm" data-action="schedule-leave" data-days="14">14 Days</button>
        ${derived.onLeave ? `<button class="btn btn-sm btn-success" data-action="schedule-leave" data-days="0">Resume Active Duty</button>` : ''}
      </div>
      <form id="modal-leave-form" class="inline-add-form">
        <input class="input" name="days" type="number" min="1" max="90" value="5" style="max-width:110px" />
        <input class="input" name="reason" type="text" placeholder="Optional reason..." />
        <button class="btn btn-sm btn-primary" type="submit">Schedule</button>
      </form>
    `;
  } else if (m.type === 'passphrase') {
    title = biome.isPlain ? '🔑 Change Vault Passphrase' : '🔑 Re-forge Vault Passphrase';
    body = `
      <form id="modal-pass-form">
        <div class="form-group">
          <label for="p-cur">Current Passphrase</label>
          <input id="p-cur" class="input" name="currentPassword" type="password" required autofocus />
        </div>
        <div class="form-group">
          <label for="p-next1">New Passphrase</label>
          <input id="p-next1" class="input" name="newPassword" type="password" required />
        </div>
        <div class="form-group">
          <label for="p-next2">Confirm New Passphrase</label>
          <input id="p-next2" class="input" name="confirmPassword" type="password" required />
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <button type="button" class="btn btn-sm" data-action="close-modal">Cancel</button>
          <button type="submit" class="btn btn-sm btn-primary">Update Passphrase</button>
        </div>
      </form>
    `;
    foot = '';
  } else if (m.type === 'realm_create') {
    title = `Add ${v.realm}`;
    body = `
      <form id="modal-realm-form" class="inline-add-form">
        <input class="input" name="realmName" type="text" placeholder="New category / realm name..." required autofocus />
        <button class="btn btn-sm btn-primary" type="submit">Add</button>
      </form>
    `;
  } else if (m.type === 'confirm_delete') {
    title = 'Confirm Delete';
    body = `
      <p style="margin:0">Remove <strong>${escapeHtml(m.title)}</strong> from your vault?</p>
      <div style="display:flex;justify-content:flex-end;gap:8px">
        <button class="btn btn-sm" data-action="close-modal">Cancel</button>
        <button class="btn btn-sm btn-danger" data-action="execute-delete" data-kind="${escapeHtml(m.kind)}" data-id="${escapeHtml(m.id)}">Delete</button>
      </div>
    `;
    foot = '';
  } else if (m.type === 'help') {
    wide = true;
    const sections = derived.helpSections || [];
    const tabIdx = Math.max(0, Math.min(sections.length - 1, m.tab || 0));
    const sec = sections[tabIdx];
    title = `✦ Field Manual — Keyboard Shortcuts (${biome.name})`;
    body = `
      <div class="tabs-row">
        ${sections
          .map(
            (s, idx) => `<button class="tab-btn ${idx === tabIdx ? 'active' : ''}" data-action="help-tab" data-tab="${idx}">${escapeHtml(s.tabLabel)}</button>`
          )
          .join('')}
      </div>
      <div class="muted" style="font-size:0.84rem">${escapeHtml(sec?.subtitle || '')}</div>
      <table class="help-table">
        <thead>
          <tr><th>Key</th><th>Theme (${escapeHtml(biome.name)})</th><th>Normal Meaning</th></tr>
        </thead>
        <tbody>
          ${(sec?.entries || [])
            .map(
              ([k, th, nm]) => `
            <tr>
              <td class="kbd">${escapeHtml(k)}</td>
              <td>${escapeHtml(th)}</td>
              <td class="muted">${escapeHtml(nm)}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;
  }

  modalRoot.innerHTML = `
    <div class="modal-backdrop" data-action="backdrop-close">
      <div class="modal-card ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h2>${escapeHtml(title)}</h2>
          <button class="btn btn-xs" data-action="close-modal">✕</button>
        </div>
        <div class="modal-body">${body}</div>
        ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
      </div>
    </div>
  `;

  if (m.type === 'create_edit' && m.kind === 'ritual' && m.mode === 'create') {
    const cadenceSel = modalRoot.querySelector('#f-cadence');
    const inPouchBox = modalRoot.querySelector('[name="inPouch"]');
    inPouchBox?.addEventListener('change', () => {
      inPouchBox.dataset.userTouched = '1';
    });
    cadenceSel?.addEventListener('change', () => {
      if (inPouchBox && !inPouchBox.dataset.userTouched) {
        inPouchBox.checked = isCadenceDueTodayClient(cadenceSel.value);
      }
    });
  }
}

// ============================================================================
// MAIN RENDER & EVENT HANDLERS
// ============================================================================

function render() {
  applyThemeAndTitle();
  if (!ui.payload) {
    appEl.innerHTML = '<div class="boot-loader">Loading Quest Board...</div>';
    modalRoot.innerHTML = '';
    return;
  }
  if (!ui.payload.unlocked) {
    renderAuth();
    modalRoot.innerHTML = '';
    return;
  }

  const layout = getActiveWebLayout();
  let bodyHtml = '';
  if (layout === 'day') bodyHtml = renderDayVisualizer();
  else if (layout === 'wartable') bodyHtml = renderWarTable();
  else if (layout === 'arena') bodyHtml = renderArena();
  else bodyHtml = renderClassicBoard();

  appEl.innerHTML = `${renderTopChrome()}<main>${bodyHtml}</main>`;
  renderModal();
}

async function handleRollFate() {
  ui.modal = { type: 'fate_rolling', rolling: true, value: 20 };
  renderModal();
  const spin = setInterval(() => {
    if (ui.modal?.type === 'fate_rolling' && ui.modal.rolling) {
      ui.modal.value = Math.floor(Math.random() * 20) + 1;
      const die = modalRoot.querySelector('.fate-die');
      if (die) die.textContent = String(ui.modal.value);
    }
  }, 65);

  const [data] = await Promise.all([
    runAction({ type: 'roll_fate' }),
    new Promise((r) => setTimeout(r, 480)),
  ]);
  clearInterval(spin);

  if (!data) {
    ui.modal = null;
    renderModal();
    return;
  }
  const ev = data.event || {};
  if (ev.questId) ui.selectedQuestId = ev.questId;
  ui.modal = { type: 'fate_rolling', rolling: false, value: ev.roll || 20, result: ev };
  render();
}

function openCreateModal(kind = 'quest', defaultRealm = null, dayPhase = null) {
  const fallbackRealm = ui.realmFilter !== 'ALL' ? ui.realmFilter : null;
  ui.modal = {
    type: 'create_edit',
    mode: 'create',
    kind,
    defaultRealm: defaultRealm || fallbackRealm,
    dayPhase,
  };
  renderModal();
}

function openEditModal(kind, id) {
  const state = ui.payload?.state;
  if (!state) return;
  const item =
    kind === 'ritual'
      ? (state.rituals || []).find((r) => r.id === id)
      : (state.quests || []).find((q) => q.id === id);
  if (!item) return;
  ui.modal = { type: 'create_edit', mode: 'edit', kind, item };
  renderModal();
}

document.addEventListener('click', async (e) => {
  const target = e.target.closest('[data-action]');
  if (!target) return;
  const action = target.dataset.action;

  // Prevent row selection click when clicking nested row action buttons
  if (
    [
      'quest-toggle-pouch',
      'quest-complete',
      'quest-reopen',
      'enter-arena',
      'ritual-toggle-pouch',
      'ritual-strike',
      'ritual-complete',
      'ritual-reset',
      'quest-move-realm',
      'open-edit',
      'day-shift',
      'day-remove',
    ].includes(action)
  ) {
    e.stopPropagation();
  }

  switch (action) {
    case 'backdrop-close':
      if (e.target === target) {
        ui.modal = null;
        renderModal();
      }
      break;
    case 'close-modal':
      ui.modal = null;
      renderModal();
      break;
    case 'set-layout':
      await runAction({ type: 'set_layout', layout: target.dataset.layout });
      break;
    case 'set-tab':
      ui.viewTab = target.dataset.tab;
      render();
      break;
    case 'set-realm-filter':
      ui.realmFilter = target.dataset.realm || 'ALL';
      render();
      break;
    case 'select-quest':
      ui.selectedQuestId = target.dataset.id;
      render();
      break;
    case 'select-ritual':
      ui.selectedRitualId = target.dataset.id;
      render();
      break;
    case 'select-pouch-item':
      ui.selectedPouchTarget = { kind: target.dataset.kind, id: target.dataset.id };
      render();
      break;
    case 'select-war-card':
      ui.warCol = Number(target.dataset.col) || 0;
      ui.warRow = Number(target.dataset.row) || 0;
      render();
      break;
    case 'day-select':
      ui.selectedDayTarget = { kind: target.dataset.kind, id: target.dataset.id };
      render();
      break;
    case 'day-side-tab':
      ui.daySideTab = target.dataset.tab === 'inspector' ? 'inspector' : 'add';
      render();
      break;
    case 'day-add':
      await runAction({
        type: 'day_add_item',
        kind: target.dataset.kind,
        id: target.dataset.id,
        phase: target.dataset.phase || 'morning',
      });
      ui.selectedDayTarget = { kind: target.dataset.kind, id: target.dataset.id };
      render();
      break;
    case 'day-shift':
      await runAction({
        type: 'day_shift_item',
        kind: target.dataset.kind,
        id: target.dataset.id,
        delta: Number(target.dataset.delta) || 1,
      });
      break;
    case 'day-remove':
      await runAction({
        type: 'day_remove_item',
        kind: target.dataset.kind,
        id: target.dataset.id,
      });
      break;
    case 'day-toggle-hide-completed':
      await runAction({ type: 'day_toggle_hide_completed' });
      break;
    case 'enter-arena': {
      const kind = target.dataset.kind;
      const id = target.dataset.id;
      ui.arenaTarget = { kind, id };
      await runAction({ type: 'set_layout', layout: 'arena' });
      break;
    }
    case 'open-create':
      openCreateModal(
        target.dataset.kind || 'quest',
        target.dataset.realm || null,
        target.dataset.dayPhase || null
      );
      break;
    case 'switch-create-kind':
      if (ui.modal?.type === 'create_edit') {
        ui.modal.kind = target.dataset.kind;
        renderModal();
      }
      break;
    case 'open-edit':
      openEditModal(target.dataset.kind, target.dataset.id);
      break;
    case 'confirm-delete':
      ui.modal = {
        type: 'confirm_delete',
        kind: target.dataset.kind,
        id: target.dataset.id,
        title: target.dataset.title,
      };
      renderModal();
      break;
    case 'execute-delete':
      ui.modal = null;
      await runAction({
        type: target.dataset.kind === 'ritual' ? 'ritual_delete' : 'quest_delete',
        id: target.dataset.id,
      });
      break;
    case 'open-modal': {
      const modalType = target.dataset.modal;
      if (modalType === 'help') {
        const layout = getActiveWebLayout();
        ui.modal = { type: 'help', tab: layout === 'wartable' ? 1 : layout === 'arena' ? 2 : 0 };
      } else {
        ui.modal = { type: modalType };
      }
      renderModal();
      break;
    }
    case 'help-tab':
      if (ui.modal?.type === 'help') {
        ui.modal.tab = Number(target.dataset.tab) || 0;
        renderModal();
      }
      break;
    case 'sync-now':
      await syncState(false);
      break;
    case 'lock-vault':
      try {
        ui.focus.running = false;
        ui.modal = null;
        ui.payload = await apiPost('/api/vault/lock', {});
        render();
      } catch (err) {
        showToast(err.message, true);
      }
      break;
    case 'refresh-speech':
      await runAction({ type: 'refresh_speech' });
      break;
    case 'roll-fate':
      await handleRollFate();
      break;
    case 'quest-toggle-pouch':
      await runAction({ type: 'quest_toggle_pouch', id: target.dataset.id });
      break;
    case 'quest-complete':
      await runAction({ type: 'quest_complete', id: target.dataset.id });
      break;
    case 'quest-reopen':
      await runAction({ type: 'quest_reopen', id: target.dataset.id });
      break;
    case 'quest-step-toggle':
      await runAction({
        type: 'quest_step_toggle',
        id: target.dataset.id,
        stepIndex: Number(target.dataset.step),
      });
      break;
    case 'quest-direct-strike':
      await runAction({ type: 'quest_direct_strike', id: target.dataset.id });
      break;
    case 'quest-cycle-rank':
      await runAction({ type: 'quest_cycle_rank', id: target.dataset.id });
      break;
    case 'quest-cycle-recurrence':
      await runAction({ type: 'quest_cycle_recurrence', id: target.dataset.id });
      break;
    case 'quest-move-realm':
      await runAction({
        type: 'quest_move_realm',
        id: target.dataset.id,
        realm: target.dataset.realm,
      });
      break;
    case 'ritual-toggle-pouch':
      await runAction({ type: 'ritual_toggle_pouch', id: target.dataset.id });
      break;
    case 'ritual-step-toggle':
      await runAction({
        type: 'ritual_step_toggle',
        id: target.dataset.id,
        stepIndex: Number(target.dataset.step),
      });
      break;
    case 'delete-step':
      await runAction({
        type: 'item_step_delete',
        kind: target.dataset.kind,
        id: target.dataset.id,
        stepIndex: Number(target.dataset.step),
      });
      break;
    case 'ritual-strike':
      await runAction({ type: 'ritual_strike', id: target.dataset.id });
      break;
    case 'ritual-complete':
      await runAction({ type: 'ritual_complete', id: target.dataset.id });
      break;
    case 'ritual-reset':
      await runAction({ type: 'ritual_reset', id: target.dataset.id });
      break;
    case 'ritual-preset-add':
      await runAction({ type: 'ritual_preset_add', presetIndex: Number(target.dataset.index) });
      break;
    case 'select-biome':
      await runAction({ type: 'biome_select', biomeId: target.dataset.biome });
      break;
    case 'toggle-setting': {
      const key = target.dataset.key;
      const cur = ui.payload?.state?.hero?.settings?.[key] !== false;
      await runAction({ type: 'settings_toggle', [key]: !cur });
      break;
    }
    case 'schedule-leave':
      ui.modal = null;
      await runAction({ type: 'leave_schedule', days: Number(target.dataset.days) || 0 });
      break;
    case 'focus-toggle':
      toggleFocusTimer();
      break;
    case 'focus-duration':
      setFocusMinutes(Number(target.dataset.mins) || 25);
      break;
    case 'focus-finish':
      await finishFocusRoundNow();
      break;
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id === 'search-box' || e.target.id === 'day-picker-search') {
    const targetId = e.target.id;
    const pos = e.target.selectionStart;
    if (targetId === 'day-picker-search') {
      ui.dayPickerSearch = e.target.value;
    } else {
      ui.searchQuery = e.target.value;
    }
    render();
    const restored = document.getElementById(targetId);
    if (restored) {
      restored.focus();
      if (typeof pos === 'number') restored.setSelectionRange(pos, pos);
    }
  }
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'sort-select') {
    ui.sortMode = e.target.value;
    render();
  } else if (e.target.id === 'day-picker-realm') {
    ui.dayPickerRealm = e.target.value;
    render();
  } else if (e.target.id === 'arena-target-select') {
    const [kind, ...rest] = e.target.value.split(':');
    ui.arenaTarget = { kind, id: rest.join(':') };
    render();
  }
});

document.addEventListener('submit', async (e) => {
  const form = e.target;
  if (form.id === 'auth-form') return; // Handled directly
  e.preventDefault();
  const fd = new FormData(form);

  if (form.dataset.form === 'add-step') {
    const text = String(fd.get('stepText') || '').trim();
    if (!text) return;
    await runAction({ type: 'quest_step_add', id: form.dataset.id, text });
    return;
  }

  if (form.dataset.form === 'add-ritual-step') {
    const text = String(fd.get('stepText') || '').trim();
    if (!text) return;
    await runAction({ type: 'ritual_step_add', id: form.dataset.id, text });
    return;
  }

  if (form.dataset.form === 'add-note') {
    const text = String(fd.get('noteText') || '').trim();
    if (!text) return;
    await runAction({
      type: 'item_add_note',
      kind: form.dataset.kind,
      id: form.dataset.id,
      text,
    });
    return;
  }

  if (form.id === 'modal-item-form' && ui.modal?.type === 'create_edit') {
    const m = ui.modal;
    const isEdit = m.mode === 'edit';
    const isRitual = m.kind === 'ritual';
    const title = String(fd.get('title') || '').trim();
    if (!title) return;

    if (isRitual) {
      const prevSteps = Array.isArray(m.item?.steps) ? [...m.item.steps] : [];
      const stepsValue = isEdit
        ? String(fd.get('steps') || '')
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((text) => {
              const matchIdx = prevSteps.findIndex((p) => p.text === text);
              if (matchIdx >= 0) {
                const [matched] = prevSteps.splice(matchIdx, 1);
                return { text, done: Boolean(matched.done) };
              }
              return { text, done: false };
            })
        : String(fd.get('steps') || '');
      const payload = {
        type: isEdit ? 'ritual_update' : 'ritual_create',
        id: m.item?.id,
        title,
        rank: fd.get('rank'),
        realm: fd.get('realm'),
        targetCount: Number(fd.get('targetCount')) || 1,
        cadence: fd.get('cadence'),
        inPouch: form.querySelector('[name="inPouch"]')?.checked ?? true,
        steps: stepsValue,
      };
      if (isEdit) {
        payload.notes = String(fd.get('notes') || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      } else {
        payload.note = String(fd.get('note') || '').trim();
        if (m.dayPhase) {
          payload.dayPhase = m.dayPhase;
          payload.inPouch = true;
        }
      }
      ui.modal = null;
      const res = await runAction(payload);
      if (res?.event?.ritualId) {
        ui.selectedRitualId = res.event.ritualId;
        if (m.dayPhase) ui.selectedDayTarget = { kind: 'ritual', id: res.event.ritualId };
      }
    } else {
      const prevSteps = Array.isArray(m.item?.steps) ? [...m.item.steps] : [];
      const stepsValue = isEdit
        ? String(fd.get('steps') || '')
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean)
            .map((text) => {
              const matchIdx = prevSteps.findIndex((p) => p.text === text);
              if (matchIdx >= 0) {
                const [matched] = prevSteps.splice(matchIdx, 1);
                return { text, done: Boolean(matched.done) };
              }
              return { text, done: false };
            })
        : String(fd.get('steps') || '');
      const payload = {
        type: isEdit ? 'quest_update' : 'quest_create',
        id: m.item?.id,
        title,
        rank: fd.get('rank'),
        realm: fd.get('realm'),
        recurrence: fd.get('recurrence') || null,
        inPouch: form.querySelector('[name="inPouch"]')?.checked ?? true,
        steps: stepsValue,
      };
      if (isEdit) {
        payload.notes = String(fd.get('notes') || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      } else {
        payload.note = String(fd.get('note') || '').trim();
        if (m.dayPhase) {
          payload.dayPhase = m.dayPhase;
          payload.inPouch = true;
        }
      }
      ui.modal = null;
      const res = await runAction(payload);
      if (res?.event?.questId) {
        ui.selectedQuestId = res.event.questId;
        if (m.dayPhase) ui.selectedDayTarget = { kind: 'quest', id: res.event.questId };
      }
    }
    return;
  }

  if (form.id === 'modal-leave-form') {
    const days = Number(fd.get('days')) || 1;
    const reason = String(fd.get('reason') || '').trim();
    ui.modal = null;
    await runAction({ type: 'leave_schedule', days, reason });
    return;
  }

  if (form.id === 'modal-realm-form') {
    const name = String(fd.get('realmName') || '').trim();
    if (!name) return;
    ui.modal = null;
    await runAction({ type: 'realm_create', name });
    return;
  }

  if (form.id === 'modal-pass-form') {
    const currentPassword = String(fd.get('currentPassword') || '');
    const newPassword = String(fd.get('newPassword') || '');
    const confirmPassword = String(fd.get('confirmPassword') || '');
    if (newPassword !== confirmPassword) {
      showToast('New passphrases did not match.', true);
      return;
    }
    try {
      ui.payload = await apiPost('/api/vault/passphrase', { currentPassword, newPassword });
      ui.modal = null;
      showToast('Vault passphrase updated.');
      render();
    } catch (err) {
      showToast(err.message, true);
    }
  }
});

function clearDayDragVisuals() {
  document.querySelectorAll('.timeline-phase.phase-drag-over').forEach((el) => el.classList.remove('phase-drag-over'));
  document.querySelectorAll('.timeline-card.drop-before, .timeline-card.drop-after, .timeline-card.is-dragging').forEach((el) => {
    el.classList.remove('drop-before', 'drop-after', 'is-dragging');
  });
}

// Drag & Drop for War Table Kanban and [F4] Day Visualizer (strictly isolated)
document.addEventListener('dragstart', (e) => {
  const dayCard = e.target.closest('[data-day-drag-id]');
  if (dayCard) {
    ui.dragQuestId = null;
    ui.dayDrag = {
      kind: dayCard.dataset.dayDragKind,
      id: dayCard.dataset.dayDragId,
    };
    dayCard.classList.add('is-dragging');
    e.dataTransfer?.setData('text/quest-day-item', `${ui.dayDrag.kind}:${ui.dayDrag.id}`);
    return;
  }

  const card = e.target.closest('[data-drag-quest]');
  if (!card) return;
  ui.dayDrag = null;
  ui.dragQuestId = card.dataset.dragQuest;
  e.dataTransfer?.setData('text/plain', ui.dragQuestId);
});

document.addEventListener('dragend', () => {
  ui.dayDrag = null;
  ui.dragQuestId = null;
  clearDayDragVisuals();
  document.querySelectorAll('.drag-over').forEach((el) => el.classList.remove('drag-over'));
});

document.addEventListener('dragover', (e) => {
  if (ui.dayDrag) {
    const phaseEl = e.target.closest('[data-day-drop-phase]');
    clearDayDragVisuals();
    if (!phaseEl) return;
    e.preventDefault();
    phaseEl.classList.add('phase-drag-over');

    const overCard = e.target.closest('[data-day-drag-id]');
    if (overCard && phaseEl.contains(overCard)) {
      const sameItem =
        overCard.dataset.dayDragKind === ui.dayDrag.kind &&
        overCard.dataset.dayDragId === ui.dayDrag.id;
      if (!sameItem) {
        const rect = overCard.getBoundingClientRect();
        const isBefore = e.clientY < rect.top + rect.height / 2;
        overCard.classList.add(isBefore ? 'drop-before' : 'drop-after');
      }
    }
    return;
  }

  const col = e.target.closest('[data-drop-realm]');
  if (!col || !col.dataset.dropRealm || !ui.dragQuestId) return;
  e.preventDefault();
  col.classList.add('drag-over');
});

document.addEventListener('dragleave', (e) => {
  const col = e.target.closest('[data-drop-realm]');
  if (col) col.classList.remove('drag-over');
});

document.addEventListener('drop', async (e) => {
  if (ui.dayDrag) {
    const drag = ui.dayDrag;
    const phaseEl = e.target.closest('[data-day-drop-phase]');
    clearDayDragVisuals();
    ui.dayDrag = null;
    if (!phaseEl) return;
    e.preventDefault();
    const toPhase = phaseEl.dataset.dayDropPhase;
    let toIndex = null;
    const overCard = e.target.closest('[data-day-drag-id]');
    if (overCard && phaseEl.contains(overCard)) {
      const cardIndex = Number(overCard.dataset.dayCardIndex);
      if (Number.isInteger(cardIndex)) {
        const rect = overCard.getBoundingClientRect();
        const isBefore = e.clientY < rect.top + rect.height / 2;
        toIndex = isBefore ? cardIndex : cardIndex + 1;
      }
    }
    ui.selectedDayTarget = { kind: drag.kind, id: drag.id };
    await runAction({
      type: 'day_move_item',
      kind: drag.kind,
      id: drag.id,
      toPhase,
      toIndex,
    });
    return;
  }

  const col = e.target.closest('[data-drop-realm]');
  if (!col) return;
  col.classList.remove('drag-over');
  const realm = col.dataset.dropRealm;
  const questId = ui.dragQuestId || e.dataTransfer?.getData('text/plain');
  ui.dragQuestId = null;
  if (!realm || !questId) return;
  e.preventDefault();
  await runAction({ type: 'quest_move_realm', id: questId, realm });
});

// Keyboard shortcuts matching TUI
document.addEventListener('keydown', async (e) => {
  if (!ui.payload?.unlocked) return;

  if (e.target.closest('input, textarea, select, [contenteditable="true"]')) {
    if (e.key === 'Escape' && ui.modal) {
      ui.modal = null;
      renderModal();
    }
    return;
  }

  if (ui.modal) {
    if (e.key === 'Escape') {
      e.preventDefault();
      ui.modal = null;
      renderModal();
    } else if (e.key === '?' && ui.modal.type === 'help') {
      e.preventDefault();
      ui.modal = null;
      renderModal();
    } else if (ui.modal.type === 'help' && e.key >= '1' && e.key <= '4') {
      e.preventDefault();
      ui.modal.tab = Number(e.key) - 1;
      renderModal();
    }
    return;
  }

  if ((e.key === ' ' || e.key === 'Enter') && e.target.closest('button, a')) {
    return;
  }

  if (e.key === 'F1') {
    e.preventDefault();
    await runAction({ type: 'set_layout', layout: 'classic' });
    return;
  }
  if (e.key === 'F2') {
    e.preventDefault();
    await runAction({ type: 'set_layout', layout: 'wartable' });
    return;
  }
  if (e.key === 'F3') {
    e.preventDefault();
    const focused = getFocusedItem();
    if (focused) ui.arenaTarget = { kind: focused.kind, id: focused.item.id };
    await runAction({ type: 'set_layout', layout: 'arena' });
    return;
  }
  if (e.key === 'F4') {
    e.preventDefault();
    await runAction({ type: 'set_layout', layout: 'day' });
    return;
  }

  const layout = getActiveWebLayout();

  if (layout === 'day') {
    const entries = getDayTimelineEntries(false);
    const cur = getSelectedDayItem();
    if (e.key === '[' || (e.shiftKey && e.key === 'ArrowUp')) {
      e.preventDefault();
      if (cur) {
        await runAction({ type: 'day_shift_item', kind: cur.kind, id: cur.item.id, delta: -1 });
      }
      return;
    }
    if (e.key === ']' || (e.shiftKey && e.key === 'ArrowDown')) {
      e.preventDefault();
      if (cur) {
        await runAction({ type: 'day_shift_item', kind: cur.kind, id: cur.item.id, delta: 1 });
      }
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      if (entries.length > 0) {
        const curIdx = cur ? entries.findIndex((x) => x.kind === cur.kind && x.id === cur.item.id) : 0;
        const next = entries[Math.max(0, curIdx - 1)];
        if (next) ui.selectedDayTarget = { kind: next.kind, id: next.id };
        render();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      if (entries.length > 0) {
        const curIdx = cur ? entries.findIndex((x) => x.kind === cur.kind && x.id === cur.item.id) : -1;
        const next = entries[Math.min(entries.length - 1, curIdx + 1)];
        if (next) ui.selectedDayTarget = { kind: next.kind, id: next.id };
        render();
      }
      return;
    }
  } else if (layout === 'wartable') {
    const cols = buildWarTableColumns();
    const curCol = cols[ui.warCol];
    if (e.key === 'ArrowLeft' || e.key === 'h') {
      e.preventDefault();
      ui.warCol = Math.max(0, ui.warCol - 1);
      ui.warRow = 0;
      render();
      return;
    }
    if (e.key === 'ArrowRight' || e.key === 'l') {
      e.preventDefault();
      ui.warCol = Math.min(cols.length - 1, ui.warCol + 1);
      ui.warRow = 0;
      render();
      return;
    }
    if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      ui.warRow = Math.max(0, ui.warRow - 1);
      render();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      ui.warRow = Math.min(Math.max(0, (curCol?.items.length || 1) - 1), ui.warRow + 1);
      render();
      return;
    }
    if (e.key === '<' || e.key === '>' || e.key === 'H' || e.key === 'L') {
      if (curCol && !curCol.isRituals && curCol.items[ui.warRow]) {
        e.preventDefault();
        const q = curCol.items[ui.warRow];
        const realmCols = cols.slice(1);
        const rIdx = realmCols.findIndex((c) => c.id === curCol.id);
        const dir = e.key === '<' || e.key === 'H' ? -1 : 1;
        const nextIdx = Math.max(0, Math.min(realmCols.length - 1, rIdx + dir));
        if (nextIdx !== rIdx) {
          ui.warCol = nextIdx + 1;
          ui.warRow = 0;
          await runAction({ type: 'quest_move_realm', id: q.id, realm: realmCols[nextIdx].id });
        }
      }
      return;
    }
  } else if (layout === 'classic') {
    if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      if (ui.viewTab === 'rituals') {
        const list = getFilteredRituals();
        const cur = getSelectedRitual(list);
        const idx = Math.max(0, list.findIndex((r) => r.id === cur?.id) - 1);
        if (list[idx]) ui.selectedRitualId = list[idx].id;
      } else if (ui.viewTab === 'pouch') {
        const items = getPouchItems();
        const flat = [
          ...items.activeRituals.map((item) => ({ kind: 'ritual', item })),
          ...items.activeQuests.map((item) => ({ kind: 'quest', item })),
          ...items.completedPouchRituals.map((item) => ({ kind: 'ritual', item })),
        ];
        const cur = getSelectedPouchItem(items);
        const curIdx = flat.findIndex((x) => x.kind === cur?.kind && x.item.id === cur?.item?.id);
        const next = flat[Math.max(0, curIdx - 1)];
        if (next) ui.selectedPouchTarget = { kind: next.kind, id: next.item.id };
      } else {
        const list = getFilteredQuests();
        const cur = getSelectedQuest(list);
        const idx = Math.max(0, list.findIndex((q) => q.id === cur?.id) - 1);
        if (list[idx]) ui.selectedQuestId = list[idx].id;
      }
      render();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      if (ui.viewTab === 'rituals') {
        const list = getFilteredRituals();
        const cur = getSelectedRitual(list);
        const idx = Math.min(list.length - 1, list.findIndex((r) => r.id === cur?.id) + 1);
        if (list[idx]) ui.selectedRitualId = list[idx].id;
      } else if (ui.viewTab === 'pouch') {
        const items = getPouchItems();
        const flat = [
          ...items.activeRituals.map((item) => ({ kind: 'ritual', item })),
          ...items.activeQuests.map((item) => ({ kind: 'quest', item })),
          ...items.completedPouchRituals.map((item) => ({ kind: 'ritual', item })),
        ];
        const cur = getSelectedPouchItem(items);
        const curIdx = flat.findIndex((x) => x.kind === cur?.kind && x.item.id === cur?.item?.id);
        const next = flat[Math.min(flat.length - 1, curIdx + 1)];
        if (next) ui.selectedPouchTarget = { kind: next.kind, id: next.item.id };
      } else {
        const list = getFilteredQuests();
        const cur = getSelectedQuest(list);
        const idx = Math.min(list.length - 1, list.findIndex((q) => q.id === cur?.id) + 1);
        if (list[idx]) ui.selectedQuestId = list[idx].id;
      }
      render();
      return;
    }
  }

  if (layout === 'arena') {
    if (e.key === 'Escape') {
      e.preventDefault();
      await runAction({ type: 'set_layout', layout: 'classic' });
      return;
    }
    if (e.key === 'f') {
      e.preventDefault();
      toggleFocusTimer();
      return;
    }
    if (e.key === '\\') {
      e.preventDefault();
      const minsList = [15, 25, 45];
      setFocusMinutes(minsList[(minsList.indexOf(ui.focus.durationMins) + 1) % minsList.length]);
      return;
    }
    if (e.key === 'F') {
      e.preventDefault();
      await finishFocusRoundNow();
      return;
    }
  }

  if (e.key === 'b' && layout === 'classic') {
    ui.viewTab = 'board';
    render();
  } else if (e.key === 'p' && layout === 'classic') {
    ui.viewTab = 'pouch';
    render();
  } else if (e.key === 'y') {
    if (layout === 'classic') {
      ui.viewTab = 'rituals';
      render();
    } else if (layout === 'wartable') {
      ui.warCol = 0;
      ui.warRow = 0;
      render();
    }
  } else if (e.key === 'a') {
    if (layout === 'classic') {
      ui.viewTab = 'archive';
      render();
    } else {
      ui.modal = { type: 'legends' };
      renderModal();
    }
  } else if (e.key === 'Tab' && layout === 'classic') {
    e.preventDefault();
    const realms = getRealmsList();
    const idx = realms.indexOf(ui.realmFilter);
    const step = e.shiftKey ? -1 : 1;
    ui.realmFilter = realms[(idx + step + realms.length) % realms.length];
    render();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const focused = getFocusedItem();
    if (!focused) return;
    if (layout === 'arena') {
      await runAction({
        type: focused.kind === 'ritual' ? 'ritual_complete' : 'quest_complete',
        id: focused.item.id,
      });
    } else {
      ui.arenaTarget = { kind: focused.kind, id: focused.item.id };
      await runAction({ type: 'set_layout', layout: 'arena' });
    }
  } else if (e.key === ' ') {
    e.preventDefault();
    const focused = getFocusedItem();
    if (!focused) return;
    if (focused.kind === 'ritual') {
      await runAction({ type: 'ritual_strike', id: focused.item.id });
    } else if (layout === 'arena') {
      await runAction({ type: 'quest_direct_strike', id: focused.item.id });
    } else {
      await runAction({ type: 'quest_toggle_pouch', id: focused.item.id });
    }
  } else if (e.key >= '1' && e.key <= '9') {
    const focused = getFocusedItem();
    const idx = Number(e.key) - 1;
    if (focused?.kind === 'quest' && focused.item.status === 'open') {
      if (focused.item.steps?.[idx]) {
        await runAction({ type: 'quest_step_toggle', id: focused.item.id, stepIndex: idx });
      }
    } else if (focused?.kind === 'ritual') {
      if (focused.item.steps?.[idx]) {
        await runAction({ type: 'ritual_step_toggle', id: focused.item.id, stepIndex: idx });
      }
    }
  } else if (e.key === 'T') {
    const focused = getFocusedItem();
    if (focused?.kind === 'ritual') {
      await runAction({ type: 'ritual_toggle_pouch', id: focused.item.id });
    } else if (focused?.kind === 'quest') {
      await runAction({ type: 'quest_toggle_pouch', id: focused.item.id });
    }
  } else if (e.key === 'c') {
    const focused = getFocusedItem();
    if (!focused) return;
    await runAction({
      type: focused.kind === 'ritual' ? 'ritual_complete' : 'quest_complete',
      id: focused.item.id,
    });
  } else if (e.key === 'u') {
    const focused = getFocusedItem();
    if (!focused) return;
    if (focused.kind === 'ritual') {
      await runAction({ type: 'ritual_reset', id: focused.item.id });
    } else if (focused.item.status === 'done') {
      await runAction({ type: 'quest_reopen', id: focused.item.id });
    }
  } else if (e.key === 'd') {
    await handleRollFate();
  } else if (e.key === 'n') {
    const isRit = (layout === 'classic' && ui.viewTab === 'rituals') || (layout === 'wartable' && ui.warCol === 0);
    openCreateModal(isRit ? 'ritual' : 'quest', null, layout === 'day' ? 'morning' : null);
  } else if (e.key === 'P') {
    ui.modal = { type: 'ritual_presets' };
    renderModal();
  } else if (e.key === 'e') {
    const focused = getFocusedItem();
    if (focused) openEditModal(focused.kind, focused.item.id);
  } else if (e.key === 's') {
    document.querySelector('[data-form="add-step"] input, [data-form="add-ritual-step"] input')?.focus();
  } else if (e.key === 'm') {
    document.querySelector('[data-form="add-note"] input')?.focus();
  } else if (e.key === 'r') {
    const focused = getFocusedItem();
    if (focused) await runAction({ type: 'quest_cycle_rank', id: focused.item.id });
  } else if (e.key === 'R') {
    const focused = getFocusedItem();
    if (focused?.kind === 'quest') {
      await runAction({ type: 'quest_cycle_recurrence', id: focused.item.id });
    }
  } else if (e.key === 'o') {
    const modes = ['rank', 'hp', 'newest'];
    ui.sortMode = modes[(modes.indexOf(ui.sortMode) + 1) % modes.length];
    render();
  } else if (e.key === 'x') {
    const focused = getFocusedItem();
    if (focused) {
      ui.modal = { type: 'confirm_delete', kind: focused.kind, id: focused.item.id, title: focused.item.title };
      renderModal();
    }
  } else if (e.key === 't') {
    ui.modal = { type: 'biomes' };
    renderModal();
  } else if (e.key === 'i') {
    ui.modal = { type: 'relics' };
    renderModal();
  } else if (e.key === 'v') {
    ui.modal = { type: 'leave' };
    renderModal();
  } else if (e.key === 'K') {
    ui.modal = { type: 'passphrase' };
    renderModal();
  } else if (e.key === '?') {
    ui.modal = { type: 'help', tab: layout === 'wartable' ? 1 : layout === 'arena' ? 2 : 0 };
    renderModal();
  } else if (e.key === 'g') {
    await runAction({ type: 'refresh_speech' });
  }
});

// Auto-sync with shared vault file when returning to the browser tab
window.addEventListener('focus', () => {
  if (ui.payload?.unlocked && !ui.modal) {
    syncState(true);
  }
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && ui.payload?.unlocked && !ui.modal) {
    syncState(true);
  }
});

// Initial bootstrap
syncState(true);
