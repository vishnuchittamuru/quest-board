// Local Zero-Dependency Web Server & Shared Vault Engine for Quest Board.
// Reads and writes the exact same AES-256-GCM encrypted .quest-vault.enc.json file
// used by quest-board.js (TUI/CLI) via src/crypto.js and src/state.js.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { saveVaultToFile, loadVaultFromFile } from '../crypto.js';
import {
  BIOMES,
  BIOME_LIST,
  getBiome,
  isBiomeUnlocked,
  getTimeOfDayPhase,
  resolvePalette,
  getStreakHeatTier,
} from '../biomes.js';
import {
  RANKS,
  RANK_KEYS,
  CADENCES,
  CADENCE_KEYS,
  RITUAL_PRESETS,
  RELIC_CATALOG,
  createInitialState,
  reconcileDailyState,
  scheduleTavernLeave,
  isOnTavernLeave,
  xpRequiredForLevel,
  getHeroTitle,
  getRelicDisplay,
  computeQuestHp,
  hasRelic,
  awardXpAndGold,
  completeQuest,
  strikeRitual,
  resetRitualProgress,
  toggleRitualStep,
  recordRitualFocusRound,
  computeRitualProgressPct,
  hasRitualResettableProgress,
  cycleQuestRecurrence,
  isRitualDueToday,
  getRitualMastery,
  renderChargeBar,
  getCommissionStatus,
  getDustyRealms,
  generateGuildmasterSpeech,
  getLocalDateKey,
  formatDisplayDate,
} from '../state.js';
import { activeSeason, seasonById, formatSeasonWindow } from '../seasons.js';
import { generateEncounter } from '../monsters.js';
import { paint } from '../color.js';
import { getHelpSections } from '../layouts/chrome.js';
import {
  DAY_PHASES,
  PHASE_IDS,
  ensureDayPlanShape,
  reconcileDayPlan,
  ensureInDayPlanBeforeComplete,
  addDayPlanItem,
  moveDayPlanItem,
  shiftDayPlanItem,
  removeDayPlanItem,
  buildDayVisualizerDerived,
} from './dayPlan.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');

const MAX_BODY_BYTES = 256 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function pushCombatLog(item, line) {
  if (!item) return;
  if (!Array.isArray(item.combatLog)) item.combatLog = [];
  const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  item.combatLog.push(`${stamp}  ${line}`);
  if (item.combatLog.length > 30) item.combatLog = item.combatLog.slice(-30);
}

function normalizeStepsInput(stepsInput) {
  if (Array.isArray(stepsInput)) {
    return stepsInput
      .map((s) => {
        if (typeof s === 'string') {
          const text = s.trim();
          return text ? { text, done: false } : null;
        }
        if (s && typeof s === 'object') {
          const text = String(s.text ?? '').trim();
          return text ? { text, done: Boolean(s.done) } : null;
        }
        return null;
      })
      .filter(Boolean);
  }
  if (typeof stepsInput === 'string') {
    return stepsInput
      .split(/\r?\n|,/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((text) => ({ text, done: false }));
  }
  return [];
}

function normalizeNotesInput(notesInput) {
  if (!Array.isArray(notesInput)) return [];
  return notesInput.map((n) => String(n ?? '').trim()).filter(Boolean);
}

function mergeEditedSteps(existingSteps, incomingSteps) {
  const prevPool = Array.isArray(existingSteps) ? [...existingSteps] : [];
  const normalized = normalizeStepsInput(incomingSteps);
  return normalized.map((step) => {
    const matchIdx = prevPool.findIndex((p) => p.text === step.text);
    if (matchIdx >= 0) {
      const [prev] = prevPool.splice(matchIdx, 1);
      if (step.done && prev.done) {
        return {
          text: step.text,
          done: true,
          ...(prev.awardedXp !== undefined ? { awardedXp: prev.awardedXp } : {}),
          ...(prev.awardedGold !== undefined ? { awardedGold: prev.awardedGold } : {}),
          ...(prev.wasCrit !== undefined ? { wasCrit: prev.wasCrit } : {}),
        };
      }
    }
    return step;
  });
}

export class VaultSession {
  constructor(vaultPath, opts = {}) {
    this.vaultPath = path.resolve(vaultPath);
    this.startupOpts = opts;
    this.startupFlagsApplied = false;
    this.state = null;
    this.password = null;
    this.lastMtimeMs = 0;
    this.speech = null;
    this._lockChain = Promise.resolve();
  }

  withLock(fn) {
    const next = this._lockChain.then(() => fn());
    this._lockChain = next.catch(() => {});
    return next;
  }

  vaultExists() {
    return fs.existsSync(this.vaultPath);
  }

  _readMtimeMs() {
    try {
      return fs.statSync(this.vaultPath).mtimeMs;
    } catch {
      return 0;
    }
  }

  _applyStartupFlagsIfNeeded() {
    if (this.startupFlagsApplied || !this.state) return false;
    this.startupFlagsApplied = true;
    let changed = false;

    if (this.startupOpts.noAnim && this.state.hero.settings?.animations !== false) {
      this.state.hero.settings.animations = false;
      changed = true;
    }
    if (this.startupOpts.noLighting && this.state.hero.settings?.lighting !== false) {
      this.state.hero.settings.lighting = false;
      changed = true;
    }
    if (
      this.startupOpts.layout &&
      ['classic', 'wartable', 'arena'].includes(this.startupOpts.layout) &&
      this.state.hero.layout !== this.startupOpts.layout
    ) {
      this.state.hero.layout = this.startupOpts.layout;
      changed = true;
    }
    if (this.startupOpts.biome) {
      const norm = ['plain', 'standard', 'none'].includes(this.startupOpts.biome)
        ? 'default'
        : this.startupOpts.biome;
      if (BIOMES[norm] && this.state.hero.activeBiome !== norm) {
        this.state.hero.activeBiome = norm;
        changed = true;
      }
    }
    return changed;
  }

  save() {
    if (!this.state || !this.password) {
      throw new HttpError(401, 'Vault is locked.');
    }
    saveVaultToFile(this.vaultPath, this.state, this.password);
    this.lastMtimeMs = this._readMtimeMs();
  }

  initVault(heroName, password) {
    if (this.vaultExists()) {
      throw new HttpError(409, 'Vault already exists. Unlock it with your passphrase.');
    }
    const cleanPass = String(password ?? '');
    if (!cleanPass) {
      throw new HttpError(400, 'Passphrase cannot be empty.');
    }
    const cleanName = String(heroName ?? '').trim() || 'Wayfarer';
    this.state = createInitialState(cleanName);
    this.password = cleanPass;
    reconcileDayPlan(this.state);
    this._applyStartupFlagsIfNeeded();
    this.save();
    this.speech = generateGuildmasterSpeech(this.state);
    return this.buildClientPayload();
  }

  unlock(password) {
    if (!this.vaultExists()) {
      throw new HttpError(404, 'No vault file found yet. Initialize a new vault first.');
    }
    const cleanPass = String(password ?? '');
    if (!cleanPass) {
      throw new HttpError(400, 'Passphrase cannot be empty.');
    }
    let loaded;
    try {
      loaded = loadVaultFromFile(this.vaultPath, cleanPass);
    } catch {
      throw new HttpError(401, 'Incorrect passphrase or corrupted vault.');
    }
    this.state = loaded;
    this.password = cleanPass;
    reconcileDailyState(this.state);
    reconcileDayPlan(this.state);
    this._applyStartupFlagsIfNeeded();
    this.save();
    this.speech = generateGuildmasterSpeech(this.state);
    return this.buildClientPayload();
  }

  lock() {
    this.state = null;
    this.password = null;
    this.lastMtimeMs = 0;
    this.speech = null;
    return this.buildClientPayload();
  }

  changePassphrase(currentPassword, newPassword) {
    if (!this.state || !this.password) {
      throw new HttpError(401, 'Vault is locked.');
    }
    if (String(currentPassword ?? '') !== this.password) {
      throw new HttpError(401, 'Current passphrase is incorrect.');
    }
    const nextPass = String(newPassword ?? '');
    if (!nextPass) {
      throw new HttpError(400, 'New passphrase cannot be empty.');
    }
    this.password = nextPass;
    this.save();
    const biome = getBiome(this.state);
    this.speech = {
      mood: 'hype',
      line: biome.isPlain
        ? 'Vault passphrase updated!'
        : '"Arcane Vault Seal re-forged with your new passphrase!"',
    };
    return this.buildClientPayload();
  }

  syncIfNeeded() {
    if (!this.state || !this.password) return false;

    if (!this.vaultExists()) {
      this.lock();
      return false;
    }

    const diskMtime = this._readMtimeMs();
    if (diskMtime && diskMtime !== this.lastMtimeMs) {
      try {
        const reloaded = loadVaultFromFile(this.vaultPath, this.password);
        reconcileDailyState(reloaded);
        reconcileDayPlan(reloaded);
        this.state = reloaded;
        this.lastMtimeMs = diskMtime;
        this.speech = generateGuildmasterSpeech(this.state);
      } catch {
        // E.g. passphrase changed externally in TUI — lock cleanly so user re-authenticates.
        this.lock();
        return false;
      }
    }

    const todayKey = getLocalDateKey();
    if (this.state.hero?.dailyLogDate !== todayKey) {
      reconcileDailyState(this.state);
      reconcileDayPlan(this.state);
      this.save();
      this.speech = {
        mood: 'hype',
        line: '☀ A new day dawns! Daily Rituals and recurring quests have refreshed for today.',
      };
    }
    return true;
  }

  buildClientPayload() {
    const exists = this.vaultExists();
    if (!this.state || !this.password) {
      return {
        ok: true,
        vaultExists: exists,
        unlocked: false,
        vaultFile: path.basename(this.vaultPath),
        vaultPath: this.vaultPath,
      };
    }

    const now = new Date();
    const biome = getBiome(this.state);
    const palette = resolvePalette(this.state, now, 0);
    const season = activeSeason(now);
    const tod = biome.isPlain ? null : getTimeOfDayPhase(now);
    const hero = this.state.hero;

    const biomesCatalog = BIOME_LIST.map((b) => ({
      ...b,
      unlocked: isBiomeUnlocked(hero, b),
      active: hero.activeBiome === b.id,
    }));

    const relicsCatalog = RELIC_CATALOG.map((r) => {
      const sObj = r.seasonId ? seasonById(r.seasonId) : null;
      return {
        ...r,
        owned: hasRelic(hero, r.id),
        display: getRelicDisplay(r, biome.isPlain),
        seasonName: sObj ? sObj.name : null,
        seasonWindow: sObj ? formatSeasonWindow(sObj) : null,
      };
    });

    const questMeta = {};
    for (const q of this.state.quests || []) {
      const hp = computeQuestHp(q);
      const pctProgress = 100 - hp.pct;
      questMeta[q.id] = {
        hp,
        pctProgress,
        encounter: generateEncounter(q, biome, pctProgress),
      };
    }

    const ritualMeta = {};
    for (const r of this.state.rituals || []) {
      const pctProgress = computeRitualProgressPct(r);
      const steps = Array.isArray(r.steps) ? r.steps : [];
      ritualMeta[r.id] = {
        dueToday: isRitualDueToday(r, now),
        mastery: getRitualMastery(r.streak),
        chargeBar: renderChargeBar(r.progressCount, r.targetCount, 10),
        pctProgress,
        encounter: generateEncounter(r, biome, pctProgress),
        canReset: hasRitualResettableProgress(r),
        focusRoundsToday: r.todayLedger?.focusRounds || 0,
        todayXp: r.todayLedger?.xp || 0,
        todayGold: r.todayLedger?.gold || 0,
        stepsDone: steps.filter((s) => s.done).length,
        stepsTotal: steps.length,
      };
    }

    return {
      ok: true,
      vaultExists: exists,
      unlocked: true,
      vaultFile: path.basename(this.vaultPath),
      vaultPath: this.vaultPath,
      lastModified: this.lastMtimeMs,
      state: this.state,
      speech: this.speech || generateGuildmasterSpeech(this.state, now),
      derived: {
        todayKey: getLocalDateKey(now),
        dateFull: formatDisplayDate(now, false),
        dateShort: formatDisplayDate(now, true),
        biome,
        palette,
        tod,
        season,
        heroTitle: getHeroTitle(hero.level, biome.isPlain),
        xpReq: xpRequiredForLevel(hero.level),
        onLeave: isOnTavernLeave(hero),
        streakHeat: getStreakHeatTier(hero.streak),
        commission: getCommissionStatus(this.state, now),
        dustyRealms: Array.from(getDustyRealms(this.state, 7, now)),
        biomesCatalog,
        relicsCatalog,
        ranks: RANKS,
        rankKeys: RANK_KEYS,
        cadences: CADENCES,
        cadenceKeys: CADENCE_KEYS,
        ritualPresets: RITUAL_PRESETS,
        helpSections: getHelpSections(biome),
        questMeta,
        ritualMeta,
        dayVisualizer: buildDayVisualizerDerived(this.state, now),
      },
    };
  }

  _findQuest(id) {
    const q = (this.state.quests || []).find((x) => x.id === id);
    if (!q) throw new HttpError(404, 'Quest not found.');
    return q;
  }

  _findRitual(id) {
    const r = (this.state.rituals || []).find((x) => x.id === id);
    if (!r) throw new HttpError(404, 'Ritual not found.');
    return r;
  }

  _ensureRealm(realmName) {
    const clean = String(realmName ?? '').trim();
    if (!clean) return null;
    if (!Array.isArray(this.state.realms)) this.state.realms = [];
    if (!this.state.realms.includes(clean)) {
      this.state.realms.push(clean);
    }
    return clean;
  }

  _strikeQuestStep(q, stepIndex) {
    const idx = Number(stepIndex);
    if (!Array.isArray(q.steps) || idx < 0 || idx >= q.steps.length) {
      throw new HttpError(400, 'Invalid sub-step index.');
    }
    if (q.status === 'done') {
      throw new HttpError(400, 'Cannot modify sub-steps on a completed quest.');
    }

    const biome = getBiome(this.state);
    const step = q.steps[idx];
    step.done = !step.done;

    if (step.done) {
      const isCrit = Math.random() < 0.35;
      const chipXp = (isCrit ? 15 : 8) + (hasRelic(this.state.hero, 'featherquill_blade') ? 5 : 0);
      if (isCrit) this.state.hero.critsLanded = (this.state.hero.critsLanded || 0) + 1;
      const reward = awardXpAndGold(this.state, chipXp, isCrit ? 4 : 2);
      const hp = computeQuestHp(q);
      const msg = biome.isPlain
        ? `✔ Completed step '${step.text}' (+${chipXp} XP) — ${100 - hp.pct}% done.`
        : isCrit
        ? `★ CRITICAL STRIKE! '${step.text}' (+${chipXp} XP) -> ${hp.pct}% HP left!`
        : `► Direct Hit! '${step.text}' (+${chipXp} XP) -> ${hp.pct}% HP left.`;
      pushCombatLog(q, `${biome.isPlain ? 'DONE' : isCrit ? 'CRIT!' : 'HIT'} ${step.text} (+${chipXp} XP)`);
      this.speech = { mood: 'crit', line: msg };
      return {
        kind: 'quest_step_toggle',
        questId: q.id,
        stepIndex: idx,
        done: true,
        isCrit,
        ...reward,
        hp,
      };
    }

    this.speech = {
      mood: 'idle',
      line: biome.isPlain ? `Re-opened step '${step.text}'.` : `"Re-opened sub-step '${step.text}'."`,
    };
    return {
      kind: 'quest_step_toggle',
      questId: q.id,
      stepIndex: idx,
      done: false,
      isCrit: false,
      hp: computeQuestHp(q),
    };
  }

  performAction(body) {
    if (!this.syncIfNeeded()) {
      throw new HttpError(401, 'Vault is locked.');
    }
    if (!body || typeof body !== 'object' || typeof body.type !== 'string') {
      throw new HttpError(400, 'Missing action type.');
    }

    const state = this.state;
    const biome = getBiome(state);
    const v = biome.vocab;
    let event = { kind: body.type };
    let shouldSave = true;

    switch (body.type) {
      case 'set_layout': {
        const layout = String(body.layout || '');
        if (!['classic', 'wartable', 'arena', 'day'].includes(layout)) {
          throw new HttpError(400, 'Invalid layout.');
        }
        const plan = ensureDayPlanShape(state);
        if (layout === 'day') {
          reconcileDayPlan(state);
          plan.webLayoutActive = true;
          this.speech = {
            mood: 'idle',
            line: biome.isPlain
              ? 'Opened Day Visualizer — order Morning, Afternoon & Evening.'
              : '☀ Opened Day Visualizer! Arrange your Morning, Afternoon & Evening.',
          };
        } else {
          state.hero.layout = layout;
          plan.webLayoutActive = false;
        }
        event.layout = layout;
        break;
      }

      case 'refresh_speech': {
        this.speech = generateGuildmasterSpeech(state);
        shouldSave = false;
        break;
      }

      case 'quest_create': {
        const title = String(body.title ?? '').trim();
        if (!title) throw new HttpError(400, 'Title is required.');
        const rawRank = String(body.rank ?? 'B').toUpperCase();
        const rank = RANK_KEYS.includes(rawRank) ? rawRank : 'B';
        const realm = this._ensureRealm(body.realm) || 'Main Campaign';
        const steps = normalizeStepsInput(body.steps);
        const recurrence = CADENCE_KEYS.includes(body.recurrence) ? body.recurrence : null;
        const note = String(body.note ?? '').trim();
        const inPouch = body.inPouch !== undefined ? Boolean(body.inPouch) : true;

        const quest = {
          id: 'q-' + crypto.randomBytes(4).toString('hex'),
          title,
          rank,
          realm,
          inPouch,
          status: 'open',
          recurrence,
          bountyMultiplier: 1,
          bountyLabel: null,
          createdAt: new Date().toISOString(),
          notes: note ? [note] : [],
          steps,
          combatLog: [],
        };
        state.quests.unshift(quest);
        if (PHASE_IDS.includes(body.dayPhase)) {
          addDayPlanItem(state, { kind: 'quest', id: quest.id, phase: body.dayPhase });
        }
        this.speech = { mood: 'hype', line: `"Posted [${rank}-Rank] '${title}' to ${realm}!"` };
        event = { kind: 'quest_create', questId: quest.id, title: quest.title };
        break;
      }

      case 'quest_update': {
        const q = this._findQuest(body.id);
        if (body.title !== undefined) {
          const title = String(body.title).trim();
          if (!title) throw new HttpError(400, 'Title cannot be empty.');
          q.title = title;
        }
        if (body.rank !== undefined) {
          const r = String(body.rank).toUpperCase();
          if (RANK_KEYS.includes(r)) q.rank = r;
        }
        if (body.realm !== undefined) {
          const realm = this._ensureRealm(body.realm);
          if (realm) q.realm = realm;
        }
        if (body.recurrence !== undefined) {
          q.recurrence = CADENCE_KEYS.includes(body.recurrence) ? body.recurrence : null;
        }
        if (body.inPouch !== undefined) {
          q.inPouch = Boolean(body.inPouch);
        }
        if (body.steps !== undefined) {
          q.steps = mergeEditedSteps(q.steps, body.steps);
        }
        if (body.notes !== undefined) {
          q.notes = normalizeNotesInput(body.notes);
        }
        this.speech = { mood: 'idle', line: `"Updated details for '${q.title}'!"` };
        event = { kind: 'quest_update', questId: q.id };
        break;
      }

      case 'quest_delete': {
        const q = this._findQuest(body.id);
        state.quests = state.quests.filter((x) => x.id !== q.id);
        this.speech = { mood: 'idle', line: `"Removed '${q.title}' from the board."` };
        event = { kind: 'quest_delete', questId: q.id };
        break;
      }

      case 'quest_toggle_pouch': {
        const q = this._findQuest(body.id);
        if (q.status === 'open') {
          q.inPouch = !q.inPouch;
          this.speech = {
            mood: q.inPouch ? 'hype' : 'idle',
            line: q.inPouch
              ? `★ Added '${q.title}' to Today's ${v.pouch}!`
              : `Returned '${q.title}' to the board.`,
          };
          event = { kind: 'quest_toggle_pouch', questId: q.id, inPouch: q.inPouch };
        } else {
          shouldSave = false;
        }
        break;
      }

      case 'quest_step_toggle': {
        const q = this._findQuest(body.id);
        event = this._strikeQuestStep(q, body.stepIndex);
        break;
      }

      case 'quest_step_add': {
        const q = this._findQuest(body.id);
        if (q.status === 'done') throw new HttpError(400, 'Cannot add steps to a completed quest.');
        const text = String(body.text ?? '').trim();
        if (!text) throw new HttpError(400, 'Step text is required.');
        if (!Array.isArray(q.steps)) q.steps = [];
        q.steps.push({ text, done: false });
        this.speech = {
          mood: 'idle',
          line: biome.isPlain ? `Added step '${text}'.` : `"Added objective '${text}'!"`,
        };
        event = { kind: 'quest_step_add', questId: q.id, text };
        break;
      }

      case 'quest_direct_strike': {
        const q = this._findQuest(body.id);
        if (q.status === 'done') {
          shouldSave = false;
          event = { kind: 'quest_direct_strike', alreadyDone: true };
          break;
        }
        const nextIdx = (q.steps || []).findIndex((s) => !s.done);
        if (nextIdx >= 0) {
          event = this._strikeQuestStep(q, nextIdx);
          break;
        }
        const rankHp = { S: 500, A: 350, B: 200, C: 120, D: 60 }[q.rank] || 150;
        const chunk = Math.ceil(rankHp * 0.25);
        q.directDamage = Math.min(rankHp, (q.directDamage || 0) + chunk);
        const isCrit = Math.random() < 0.35;
        if (isCrit) state.hero.critsLanded = (state.hero.critsLanded || 0) + 1;
        const xp = isCrit ? 14 : 8;
        const reward = awardXpAndGold(state, xp, 2);
        const hp = computeQuestHp(q);
        pushCombatLog(
          q,
          biome.isPlain ? `PROGRESS +25% (+${xp} XP)` : `${isCrit ? 'CRIT' : 'STRIKE'} -${chunk} HP (+${xp} XP)`
        );
        this.speech = {
          mood: 'crit',
          line: biome.isPlain
            ? hp.pct <= 0
              ? '✔ Task reached 100% progress! Click Complete to finish.'
              : `► Logged +25% progress (+${xp} XP) — ${100 - hp.pct}% done.`
            : hp.pct <= 0
            ? '★ BOSS STAGGERED AT 0% HP! Click Final Blow to complete!'
            : `⚔ ${isCrit ? 'CRIT!' : 'Strike!'} Dealt ${chunk} dmg (+${xp} XP) -> ${hp.pct}% HP left!`,
        };
        event = {
          kind: 'quest_direct_strike',
          questId: q.id,
          isCrit,
          damage: chunk,
          hp,
          ...reward,
        };
        break;
      }

      case 'quest_complete': {
        const q = this._findQuest(body.id);
        if (q.status === 'done') {
          shouldSave = false;
          event = { kind: 'quest_complete', alreadyDone: true };
          break;
        }
        ensureInDayPlanBeforeComplete(state, 'quest', q.id);
        const res = completeQuest(state, q);
        let msg = biome.isPlain
          ? `✔ Completed '${q.title}' -> +${res.finalXp} XP, +${res.finalGold}${v.currencyShort}!`
          : `★ SLAIN! '${q.title}' -> +${res.finalXp} XP, +${res.finalGold}${v.currencyShort}!`;
        if (res.leveledUp) msg += ` ★ LEVEL UP Lv.${res.newLevel}!`;
        if (res.fullClearTriggered) msg += biome.isPlain ? " ★ TODAY'S LIST CLEARED!" : ' ★ FULL-CLEAR COMBO!';
        let dropDisplay = null;
        if (res.droppedRelic) {
          dropDisplay = getRelicDisplay(res.droppedRelic, biome.isPlain);
          msg += ` ✦ ${biome.isPlain ? 'BADGE' : 'RELIC'}: [${dropDisplay.name}]!`;
        }
        pushCombatLog(q, `${biome.isPlain ? 'COMPLETED' : 'SLAIN'} (+${res.finalXp} XP, +${res.finalGold}${v.currencyShort})`);
        this.speech = { mood: 'hype', line: msg };
        event = {
          kind: 'quest_complete',
          questId: q.id,
          ...res,
          droppedRelicDisplay: dropDisplay,
        };
        break;
      }

      case 'quest_reopen': {
        const q = this._findQuest(body.id);
        if (q.status !== 'done') {
          shouldSave = false;
          break;
        }
        q.status = 'open';
        q.directDamage = 0;
        q.completedAt = null;
        if (Array.isArray(q.steps)) q.steps.forEach((s) => (s.done = false));
        this.speech = { mood: 'idle', line: `"Re-opened '${q.title}' on the board!"` };
        event = { kind: 'quest_reopen', questId: q.id };
        break;
      }

      case 'quest_cycle_rank': {
        const item =
          (state.quests || []).find((x) => x.id === body.id) ||
          (state.rituals || []).find((x) => x.id === body.id);
        if (!item) throw new HttpError(404, 'Item not found.');
        if (body.rank && RANK_KEYS.includes(String(body.rank).toUpperCase())) {
          item.rank = String(body.rank).toUpperCase();
        } else {
          const idx = RANK_KEYS.indexOf(item.rank || 'B');
          item.rank = RANK_KEYS[(idx + 1) % RANK_KEYS.length];
        }
        this.speech = { mood: 'idle', line: `"Priority rank set to [${item.rank}-Rank]."` };
        event = { kind: 'quest_cycle_rank', id: item.id, rank: item.rank };
        break;
      }

      case 'quest_cycle_recurrence': {
        const q = this._findQuest(body.id);
        let next;
        if (body.recurrence === null || CADENCE_KEYS.includes(body.recurrence)) {
          q.recurrence = body.recurrence;
          next = q.recurrence;
        } else {
          next = cycleQuestRecurrence(q);
        }
        this.speech = {
          mood: 'idle',
          line: next
            ? `"Quest set to repeat: ${CADENCES[next]?.label || next}!"`
            : '"Quest set to one-time (repeat cleared)."',
        };
        event = { kind: 'quest_cycle_recurrence', questId: q.id, recurrence: next };
        break;
      }

      case 'quest_move_realm': {
        const q = this._findQuest(body.id);
        const realm = this._ensureRealm(body.realm);
        if (!realm) throw new HttpError(400, 'Target realm is required.');
        q.realm = realm;
        this.speech = { mood: 'idle', line: `"Moved '${q.title}' to ${q.realm}!"` };
        event = { kind: 'quest_move_realm', questId: q.id, realm: q.realm };
        break;
      }

      case 'ritual_create': {
        const title = String(body.title ?? '').trim();
        if (!title) throw new HttpError(400, 'Title is required.');
        const targetCount = Math.max(1, Math.min(30, parseInt(body.targetCount, 10) || 1));
        const cadence = CADENCE_KEYS.includes(body.cadence) ? body.cadence : 'daily';
        const rawRank = String(body.rank ?? 'C').toUpperCase();
        const rank = RANK_KEYS.includes(rawRank) ? rawRank : 'C';
        const realm = this._ensureRealm(body.realm) || 'Homestead';
        const note = String(body.note ?? '').trim();
        const steps = normalizeStepsInput(body.steps);
        const inPouch =
          body.inPouch !== undefined ? Boolean(body.inPouch) : isRitualDueToday({ cadence }, new Date());

        const ritual = {
          id: 'rit-' + crypto.randomBytes(4).toString('hex'),
          title,
          cadence,
          targetCount,
          progressCount: 0,
          completedToday: false,
          lastCompletedDate: null,
          inPouch,
          rank,
          realm,
          streak: 0,
          bestStreak: 0,
          totalCompletions: 0,
          createdAt: new Date().toISOString(),
          steps,
          notes: note ? [note] : [],
          combatLog: [],
          todayLedger: null,
        };
        state.rituals.unshift(ritual);
        if (PHASE_IDS.includes(body.dayPhase)) {
          addDayPlanItem(state, { kind: 'ritual', id: ritual.id, phase: body.dayPhase });
        }
        this.speech = {
          mood: 'hype',
          line: `Added repeating ${v.ritual}: '${title}' (${CADENCES[cadence].label}, ${targetCount}x).`,
        };
        event = { kind: 'ritual_create', ritualId: ritual.id, title: ritual.title };
        break;
      }

      case 'ritual_preset_add': {
        const idx = Number(body.presetIndex);
        if (!Number.isInteger(idx) || idx < 0 || idx >= RITUAL_PRESETS.length) {
          throw new HttpError(400, 'Invalid preset index.');
        }
        const p = RITUAL_PRESETS[idx];
        const exists = (state.rituals || []).some(
          (r) => r.title.toLowerCase() === p.title.toLowerCase()
        );
        if (exists) {
          this.speech = { mood: 'idle', line: `'${p.title}' is already on your ${v.rituals} list.` };
          shouldSave = false;
          event = { kind: 'ritual_preset_add', added: false, title: p.title };
          break;
        }
        if (p.realm) this._ensureRealm(p.realm);
        const ritual = {
          id: 'rit-' + crypto.randomBytes(4).toString('hex'),
          title: p.title,
          cadence: p.cadence,
          targetCount: p.targetCount,
          progressCount: 0,
          completedToday: false,
          lastCompletedDate: null,
          inPouch: isRitualDueToday({ cadence: p.cadence }, new Date()),
          rank: p.rank,
          realm: p.realm,
          streak: 0,
          bestStreak: 0,
          totalCompletions: 0,
          createdAt: new Date().toISOString(),
          steps: [],
          notes: p.note ? [p.note] : [],
          combatLog: [],
          todayLedger: null,
        };
        state.rituals.unshift(ritual);
        this.speech = { mood: 'hype', line: `Added ${v.ritual} '${p.title}'!` };
        event = { kind: 'ritual_preset_add', added: true, ritualId: ritual.id, title: p.title };
        break;
      }

      case 'ritual_update': {
        const r = this._findRitual(body.id);
        if (body.title !== undefined) {
          const title = String(body.title).trim();
          if (!title) throw new HttpError(400, 'Title cannot be empty.');
          r.title = title;
        }
        if (body.rank !== undefined) {
          const rk = String(body.rank).toUpperCase();
          if (RANK_KEYS.includes(rk)) r.rank = rk;
        }
        if (body.realm !== undefined) {
          const realm = this._ensureRealm(body.realm);
          if (realm) r.realm = realm;
        }
        if (body.targetCount !== undefined) {
          r.targetCount = Math.max(1, Math.min(30, parseInt(body.targetCount, 10) || 1));
        }
        if (body.cadence !== undefined && CADENCE_KEYS.includes(body.cadence)) {
          r.cadence = body.cadence;
        }
        if (body.inPouch !== undefined) {
          r.inPouch = Boolean(body.inPouch);
        }
        if (body.steps !== undefined) {
          r.steps = mergeEditedSteps(r.steps, body.steps);
        }
        if (body.notes !== undefined) {
          r.notes = normalizeNotesInput(body.notes);
        }
        this.speech = { mood: 'idle', line: `"Updated details for '${r.title}'!"` };
        event = { kind: 'ritual_update', ritualId: r.id };
        break;
      }

      case 'ritual_toggle_pouch': {
        const r = this._findRitual(body.id);
        r.inPouch = !r.inPouch;
        this.speech = {
          mood: r.inPouch ? 'hype' : 'idle',
          line: r.inPouch
            ? `★ Added '${r.title}' to Today's ${v.pouch}!`
            : `Removed '${r.title}' from Today's ${v.pouch}.`,
        };
        event = { kind: 'ritual_toggle_pouch', ritualId: r.id, inPouch: r.inPouch };
        break;
      }

      case 'ritual_step_add': {
        const r = this._findRitual(body.id);
        const text = String(body.text ?? '').trim();
        if (!text) throw new HttpError(400, 'Step text is required.');
        if (!Array.isArray(r.steps)) r.steps = [];
        r.steps.push({ text, done: false });
        this.speech = {
          mood: 'idle',
          line: biome.isPlain ? `Added one-time sub-task '${text}'.` : `"Added sub-task '${text}' to '${r.title}'!"`,
        };
        event = { kind: 'ritual_step_add', ritualId: r.id, text };
        break;
      }

      case 'ritual_step_toggle': {
        const r = this._findRitual(body.id);
        const res = toggleRitualStep(state, r, body.stepIndex);
        if (!res) throw new HttpError(400, 'Invalid sub-task index.');
        if (res.done) {
          pushCombatLog(
            r,
            `${biome.isPlain ? 'SUB-TASK DONE' : res.isCrit ? 'CRIT!' : 'HIT'} ${res.step.text} (+${res.finalXp} XP)`
          );
          this.speech = {
            mood: 'crit',
            line: biome.isPlain
              ? `✔ Completed sub-task '${res.step.text}' (+${res.finalXp} XP).`
              : `${res.isCrit ? '★ CRITICAL! ' : '► '}'${res.step.text}' (+${res.finalXp} XP)!`,
          };
        } else {
          if (res.revokedXp > 0) {
            pushCombatLog(r, `SUB-TASK UNCHECKED ${res.step.text} (-${res.revokedXp} XP)`);
          }
          this.speech = {
            mood: 'idle',
            line: `Re-opened sub-task '${res.step.text}'${res.revokedXp ? ` (-${res.revokedXp} XP)` : ''}.`,
          };
        }
        event = { kind: 'ritual_step_toggle', ritualId: r.id, stepIndex: Number(body.stepIndex), ...res };
        break;
      }

      case 'item_step_delete': {
        const item = body.kind === 'ritual' ? this._findRitual(body.id) : this._findQuest(body.id);
        const idx = Number(body.stepIndex);
        if (!Array.isArray(item.steps) || !Number.isInteger(idx) || idx < 0 || idx >= item.steps.length) {
          throw new HttpError(400, 'Invalid sub-step index.');
        }
        const [removed] = item.steps.splice(idx, 1);
        this.speech = { mood: 'idle', line: `Removed step '${removed.text}'.` };
        event = { kind: 'item_step_delete', id: item.id, stepIndex: idx };
        break;
      }

      case 'ritual_delete': {
        const r = this._findRitual(body.id);
        state.rituals = (state.rituals || []).filter((x) => x.id !== r.id);
        this.speech = { mood: 'idle', line: `"Removed repeating ritual '${r.title}'."` };
        event = { kind: 'ritual_delete', ritualId: r.id };
        break;
      }

      case 'ritual_strike': {
        const r = this._findRitual(body.id);
        ensureInDayPlanBeforeComplete(state, 'ritual', r.id);
        const res = strikeRitual(state, r);
        if (!res) {
          shouldSave = false;
          break;
        }
        if (res.alreadyDone) {
          shouldSave = false;
          this.speech = { mood: 'idle', line: `'${r.title}' is already completed today! Reset to undo.` };
          event = { kind: 'ritual_strike', ritualId: r.id, ...res };
          break;
        }
        if (!res.completed) {
          pushCombatLog(
            r,
            `${biome.isPlain ? 'Progress' : 'Charge'} ${res.progressCount}/${res.targetCount} (+${res.finalXp} XP)`
          );
          this.speech = {
            mood: 'crit',
            line: biome.isPlain
              ? `⟳ '${r.title}' progress: ${renderChargeBar(res.progressCount, res.targetCount)} (+${res.finalXp} XP)`
              : `⟳ '${r.title}' charged: ${renderChargeBar(res.progressCount, res.targetCount)} (+${res.finalXp} XP)`,
          };
        } else {
          pushCombatLog(r, `COMPLETED! ${biome.isPlain ? 'Streak' : 'Chain'} ${r.streak}d (+${res.finalXp} XP)`);
          let msg = biome.isPlain
            ? `✔ ${v.ritual} done! '${r.title}' (${r.streak}d streak) +${res.finalXp} XP, +${res.finalGold}${v.currencyShort}`
            : `✔ DAILY RITUAL DONE! '${r.title}' (${r.streak}d Chain!) +${res.finalXp} XP, +${res.finalGold}${v.currencyShort}`;
          if (res.chestOpened) {
            msg += biome.isPlain
              ? ` ★ DAILY HABIT BONUS (+60 XP, +30${v.currencyShort})!`
              : ` ★ COMMISSION CHEST OPENED (+60 XP, +30${v.currencyShort})!`;
          }
          if (res.fullClearTriggered) {
            msg += biome.isPlain ? " ★ TODAY'S LIST CLEARED!" : ' ★ FULL-CLEAR COMBO!';
          }
          if (res.chestDrop) {
            const drop = getRelicDisplay(res.chestDrop, biome.isPlain);
            msg += ` ✦ ${biome.isPlain ? 'BADGE' : 'RELIC'}: [${drop.name}]!`;
          }
          this.speech = { mood: 'hype', line: msg };
        }
        event = {
          kind: 'ritual_strike',
          ritualId: r.id,
          ...res,
          chestDropDisplay: res.chestDrop ? getRelicDisplay(res.chestDrop, biome.isPlain) : null,
        };
        break;
      }

      case 'ritual_complete': {
        const r = this._findRitual(body.id);
        if (r.completedToday) {
          shouldSave = false;
          event = { kind: 'ritual_complete', ritualId: r.id, alreadyDone: true };
          break;
        }
        ensureInDayPlanBeforeComplete(state, 'ritual', r.id);
        r.progressCount = Math.max(0, (r.targetCount || 1) - 1);
        const res = strikeRitual(state, r);
        if (res && !res.alreadyDone) {
          pushCombatLog(r, `COMPLETED! ${biome.isPlain ? 'Streak' : 'Chain'} ${r.streak}d (+${res.finalXp} XP)`);
          let msg = biome.isPlain
            ? `✔ '${r.title}' completed! (${r.streak}d streak) +${res.finalXp} XP, +${res.finalGold}${v.currencyShort}`
            : `✔ '${r.title}' completed! (${r.streak}d Chain) +${res.finalXp} XP, +${res.finalGold}${v.currencyShort}`;
          if (res.chestOpened) msg += biome.isPlain ? ' ★ DAILY HABIT BONUS!' : ' ★ DAILY COMMISSION CHEST OPENED!';
          if (res.fullClearTriggered) msg += biome.isPlain ? " ★ TODAY'S LIST CLEARED!" : ' ★ FULL-CLEAR COMBO!';
          if (res.chestDrop) {
            const drop = getRelicDisplay(res.chestDrop, biome.isPlain);
            msg += ` ✦ ${biome.isPlain ? 'BADGE' : 'RELIC'}: [${drop.name}]!`;
          }
          this.speech = { mood: 'hype', line: msg };
          event = {
            kind: 'ritual_complete',
            ritualId: r.id,
            ...res,
            chestDropDisplay: res.chestDrop ? getRelicDisplay(res.chestDrop, biome.isPlain) : null,
          };
        } else {
          shouldSave = false;
        }
        break;
      }

      case 'ritual_reset': {
        const r = this._findRitual(body.id);
        const resetInfo = resetRitualProgress(r, state);
        if (resetInfo.revokedXp > 0 || resetInfo.revokedGold > 0 || resetInfo.focusRounds > 0) {
          pushCombatLog(
            r,
            `RESET PROGRESS (-${resetInfo.revokedXp} XP, -${resetInfo.revokedGold}${v.currencyShort})`
          );
        }
        this.speech = {
          mood: 'idle',
          line:
            resetInfo.revokedXp > 0
              ? `↺ Reset progress for '${r.title}' (-${resetInfo.revokedXp} XP, -${resetInfo.revokedGold}${v.currencyShort}).`
              : `"Reset today's progress for '${r.title}'."`,
        };
        event = { kind: 'ritual_reset', ritualId: r.id, ...resetInfo };
        break;
      }

      case 'item_add_note': {
        const text = String(body.text ?? '').trim();
        if (!text) throw new HttpError(400, 'Note text is required.');
        const item = body.kind === 'ritual' ? this._findRitual(body.id) : this._findQuest(body.id);
        if (!Array.isArray(item.notes)) item.notes = [];
        const stamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        item.notes.push(`[${stamp}] ${text}`);
        this.speech = {
          mood: 'idle',
          line: biome.isPlain ? `Note added to '${item.title}'.` : `"Field note inscribed onto '${item.title}'."`,
        };
        event = { kind: 'item_add_note', id: item.id, note: `[${stamp}] ${text}` };
        break;
      }

      case 'roll_fate': {
        const candidates = (state.quests || []).filter((q) => q.status === 'open');
        if (candidates.length === 0) {
          shouldSave = false;
          this.speech = {
            mood: 'tease',
            line: biome.isPlain
              ? 'No open tasks to pick from! Create one first.'
              : '"No open contracts to roll for! Create one first."',
          };
          event = { kind: 'fate', empty: true };
          break;
        }
        const unpicked = candidates.filter((q) => !q.inPouch);
        const pool = unpicked.length > 0 ? unpicked : candidates;
        const roll = Math.floor(Math.random() * 20) + 1;
        const chosen = pool[Math.floor(Math.random() * pool.length)];
        const isNat20 = roll === 20;
        chosen.inPouch = true;
        chosen.bountyMultiplier = isNat20 ? 2.0 : 1.5;
        if (biome.isPlain) {
          chosen.bountyLabel = isNat20 ? '2.0x BONUS PICK (+Badge!)' : '1.5x BONUS PICK';
        } else {
          chosen.bountyLabel = isNat20
            ? 'NAT 20 MYTHIC BOUNTY (2.0x + Relic!)'
            : `d20=${roll} FATE BOUNTY (1.5x)`;
        }
        state.hero.fateRolls = (state.hero.fateRolls || 0) + 1;
        this.speech = {
          mood: 'fate',
          line: biome.isPlain
            ? isNat20
              ? `★ 2.0x BONUS PICK! '${chosen.title}' added to Today's List with a guaranteed Badge!`
              : `► Random Pick: '${chosen.title}' added to Today's List (1.5x reward bonus)!`
            : isNat20
            ? `★ NATURAL 20!! '${chosen.title}' gets a 2.0x MYTHIC BOUNTY & guaranteed Relic!`
            : `♦ Rolled d20=[${roll}]! '${chosen.title}' added with a 1.5x Bounty!`,
        };
        event = { kind: 'fate', roll, isNat20, questId: chosen.id, questTitle: chosen.title };
        break;
      }

      case 'focus_finish_round': {
        const round = Math.max(1, parseInt(body.round, 10) || 1);
        const autoComplete = Boolean(body.autoComplete);
        const season = activeSeason();
        const bonus = (season?.focusBonus || 0) + (hasRelic(state.hero, 'firefly_jar') ? 10 : 0);
        const reward = awardXpAndGold(state, 25 + bonus, 8);
        let target = null;
        if (body.targetId) {
          target =
            body.targetKind === 'ritual'
              ? (state.rituals || []).find((r) => r.id === body.targetId)
              : (state.quests || []).find((q) => q.id === body.targetId);
        }
        if (target) {
          if (body.targetKind === 'ritual') {
            recordRitualFocusRound(state, target, reward);
          }
          pushCombatLog(target, `Focus Round ${round} complete (+${reward.finalXp} XP)`);
        }
        this.speech = {
          mood: 'hype',
          line: `${autoComplete ? '⏳ FOCUS ROUND COMPLETE!' : '★ FOCUS BURST LOGGED!'} +${reward.finalXp} XP, +${reward.finalGold}${v.currencyShort}!`,
        };
        event = { kind: 'focus_finish_round', round, autoComplete, ...reward };
        break;
      }

      case 'biome_select': {
        const rawId = String(body.biomeId || 'default');
        const normId = ['plain', 'standard', 'none'].includes(rawId) ? 'default' : rawId;
        const picked = BIOMES[normId];
        if (!picked) throw new HttpError(400, 'Unknown biome.');
        const hero = state.hero;
        if (!Array.isArray(hero.unlockedBiomes)) hero.unlockedBiomes = ['default', 'tavern', 'crt'];
        if (isBiomeUnlocked(hero, picked)) {
          hero.activeBiome = picked.id;
          this.speech = {
            mood: picked.isPlain ? 'idle' : 'hype',
            line: picked.isPlain
              ? 'Switched to Default (Standard) view — clean text & no theme.'
              : `"Switched Biome to ${picked.name}!"`,
          };
        } else if (hero.gold >= picked.cost) {
          hero.gold -= picked.cost;
          hero.unlockedBiomes.push(picked.id);
          hero.activeBiome = picked.id;
          this.speech = {
            mood: 'hype',
            line: `"Unlocked & equipped '${picked.name}' for ${picked.cost}${v.currencyShort}!"`,
          };
        } else {
          throw new HttpError(
            400,
            `Need ${picked.cost}${v.currencyShort} or deed (${picked.deedDesc}) for ${picked.name}.`
          );
        }
        event = { kind: 'biome_select', biomeId: picked.id };
        break;
      }

      case 'settings_toggle': {
        if (!state.hero.settings) state.hero.settings = { animations: true, lighting: true };
        if (body.animations !== undefined) {
          state.hero.settings.animations = Boolean(body.animations);
        }
        if (body.lighting !== undefined) {
          state.hero.settings.lighting = Boolean(body.lighting);
        }
        event = { kind: 'settings_toggle', settings: { ...state.hero.settings } };
        break;
      }

      case 'leave_schedule': {
        const days = Math.max(0, Math.min(90, parseInt(body.days, 10) || 0));
        const reason = String(body.reason ?? 'Planned Expedition / Rest').trim() || 'Planned Expedition / Rest';
        const until = scheduleTavernLeave(state, days, reason);
        this.speech = {
          mood: days === 0 ? 'hype' : 'leave',
          line:
            days === 0
              ? biome.isPlain
                ? 'Welcome back! Break mode ended.'
                : '"Welcome back from Tavern Leave! Ready for action!"'
              : biome.isPlain
              ? `✦ Break scheduled! Streak & habit chains protected until ${until}.`
              : `✦ Leave signed! Streak & ritual chains protected until ${until}.`,
        };
        event = { kind: 'leave_schedule', days, until };
        break;
      }

      case 'realm_create': {
        const name = String(body.name ?? '').trim();
        if (!name || name.toUpperCase() === 'ALL') {
          throw new HttpError(400, 'Invalid category / realm name.');
        }
        this._ensureRealm(name);
        this.speech = { mood: 'idle', line: `Added ${v.realm}: '${name}'.` };
        event = { kind: 'realm_create', name };
        break;
      }

      case 'day_add_item': {
        const res = addDayPlanItem(state, {
          kind: body.kind,
          id: body.id,
          phase: body.phase || 'morning',
          index: body.index,
        });
        if (!res.ok) throw new HttpError(400, res.error);
        const phaseMeta = DAY_PHASES.find((p) => p.id === res.phase);
        this.speech = {
          mood: 'hype',
          line: `★ Added '${res.item.title}' to ${phaseMeta ? phaseMeta.label : res.phase}.`,
        };
        event = {
          kind: 'day_add_item',
          itemKind: body.kind,
          id: body.id,
          phase: res.phase,
          index: res.index,
        };
        break;
      }

      case 'day_move_item': {
        const res = moveDayPlanItem(state, {
          kind: body.kind,
          id: body.id,
          toPhase: body.toPhase,
          toIndex: body.toIndex,
        });
        if (!res.ok) throw new HttpError(400, res.error);
        const phaseMeta = DAY_PHASES.find((p) => p.id === res.toPhase);
        this.speech = {
          mood: 'idle',
          line: `Scheduled in ${phaseMeta ? `${phaseMeta.icon} ${phaseMeta.label}` : res.toPhase}.`,
        };
        event = { kind: 'day_move_item', itemKind: body.kind, id: body.id, ...res };
        break;
      }

      case 'day_shift_item': {
        const res = shiftDayPlanItem(state, {
          kind: body.kind,
          id: body.id,
          delta: body.delta,
        });
        if (!res.ok) throw new HttpError(400, res.error);
        shouldSave = Boolean(res.moved);
        event = { kind: 'day_shift_item', itemKind: body.kind, id: body.id, ...res };
        break;
      }

      case 'day_remove_item': {
        removeDayPlanItem(state, { kind: body.kind, id: body.id });
        this.speech = {
          mood: 'idle',
          line: `Removed from Today's timeline & ${v.pouch}.`,
        };
        event = { kind: 'day_remove_item', itemKind: body.kind, id: body.id };
        break;
      }

      case 'day_toggle_hide_completed': {
        const plan = reconcileDayPlan(state);
        plan.hideCompleted = body.hideCompleted !== undefined
          ? Boolean(body.hideCompleted)
          : !plan.hideCompleted;
        event = { kind: 'day_toggle_hide_completed', hideCompleted: plan.hideCompleted };
        break;
      }

      default:
        throw new HttpError(400, `Unknown action type: ${body.type}`);
    }

    if (shouldSave) {
      reconcileDayPlan(state);
      this.save();
    }
    return {
      ...this.buildClientPayload(),
      event,
    };
  }
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'Request body too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON body.'));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function isOriginAllowed(req, host, port) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const allowed = new Set([
    `http://127.0.0.1:${port}`,
    `http://localhost:${port}`,
    `http://${host}:${port}`,
  ]);
  return allowed.has(origin);
}

function serveStatic(reqPath, res) {
  const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
  if (!rel || rel.includes('..')) {
    sendJson(res, 403, { ok: false, error: 'Forbidden' });
    return;
  }
  const full = path.resolve(PUBLIC_DIR, rel);
  if (full !== PUBLIC_DIR && !full.startsWith(PUBLIC_DIR + path.sep)) {
    sendJson(res, 403, { ok: false, error: 'Forbidden' });
    return;
  }
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const ext = path.extname(full).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(full).pipe(res);
}

export function createWebApp(opts = {}) {
  const vaultPath = path.resolve(opts.vault || path.join(__dirname, '..', '..', '.quest-vault.enc.json'));
  const host = opts.host || '127.0.0.1';
  const explicitPort = opts.port !== undefined && opts.port !== null;
  const initialPort = explicitPort ? Number(opts.port) : Number(process.env.QUEST_PORT) || 3777;
  const session = new VaultSession(vaultPath, opts);

  if (opts.pass) {
    if (session.vaultExists()) {
      session.unlock(opts.pass);
    } else {
      session.initVault('Adventurer', opts.pass);
    }
  }

  let boundPort = initialPort;

  const server = http.createServer(async (req, res) => {
    try {
      const parsedUrl = new URL(req.url || '/', `http://${host}:${boundPort}`);
      const pathname = parsedUrl.pathname;

      if (!pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { ok: false, error: 'Method not allowed' });
          return;
        }
        serveStatic(pathname, res);
        return;
      }

      if (!isOriginAllowed(req, host, boundPort)) {
        sendJson(res, 403, { ok: false, error: 'Cross-origin API access denied.' });
        return;
      }

      if (req.method === 'POST' && req.headers['x-quest-client'] !== '1') {
        sendJson(res, 403, { ok: false, error: 'Missing required client header.' });
        return;
      }

      const result = await session.withLock(async () => {
        if (req.method === 'GET' && pathname === '/api/state') {
          session.syncIfNeeded();
          return session.buildClientPayload();
        }
        if (req.method === 'POST' && pathname === '/api/vault/init') {
          const body = await readJsonBody(req);
          return session.initVault(body.heroName, body.password);
        }
        if (req.method === 'POST' && pathname === '/api/vault/unlock') {
          const body = await readJsonBody(req);
          return session.unlock(body.password);
        }
        if (req.method === 'POST' && pathname === '/api/vault/lock') {
          return session.lock();
        }
        if (req.method === 'POST' && pathname === '/api/vault/passphrase') {
          const body = await readJsonBody(req);
          return session.changePassphrase(body.currentPassword, body.newPassword);
        }
        if (req.method === 'POST' && pathname === '/api/action') {
          const body = await readJsonBody(req);
          return session.performAction(body);
        }
        throw new HttpError(404, 'API endpoint not found.');
      });

      sendJson(res, 200, result);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      sendJson(res, status, { ok: false, error: err?.message || 'Internal server error' });
    }
  });

  async function start() {
    const maxTries = explicitPort ? 1 : 9; // 3777..3785 fallback when port isn't forced
    for (let offset = 0; offset < maxTries; offset++) {
      const candidatePort = initialPort === 0 ? 0 : initialPort + offset;
      try {
        await new Promise((resolve, reject) => {
          const onErr = (err) => {
            server.off('listening', onListen);
            reject(err);
          };
          const onListen = () => {
            server.off('error', onErr);
            resolve();
          };
          server.once('error', onErr);
          server.once('listening', onListen);
          server.listen(candidatePort, host);
        });
        const addr = server.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : candidatePort;
        return {
          host,
          port: boundPort,
          url: `http://${host}:${boundPort}`,
          vaultPath,
        };
      } catch (err) {
        if (err?.code === 'EADDRINUSE' && offset < maxTries - 1) {
          continue;
        }
        throw err;
      }
    }
    throw new Error('Could not bind web server port.');
  }

  async function stop() {
    if (!server.listening) return;
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { server, session, start, stop };
}

function openBrowserUrl(url) {
  try {
    if (process.platform === 'win32') {
      const child = execFile('cmd', ['/c', 'start', '', url], { windowsHide: true });
      child.on('error', () => {});
    } else if (process.platform === 'darwin') {
      const child = execFile('open', [url]);
      child.on('error', () => {});
    } else {
      const child = execFile('xdg-open', [url]);
      child.on('error', () => {});
    }
  } catch {
    // Browser auto-open is best-effort only.
  }
}

export async function startWebServer(opts = {}) {
  const app = createWebApp(opts);
  const info = await app.start();

  console.log('');
  console.log(paint('╔══════════════════════════════════════════════════════════════════════════╗', { fg: '#ffd166', bold: true }));
  console.log(paint('║         🌐  AETHORIA GUILDHALL — LOCAL WEB VERSION RUNNING  🌐           ║', { fg: '#ffd166', bold: true }));
  console.log(paint('╚══════════════════════════════════════════════════════════════════════════╝', { fg: '#ffd166', bold: true }));
  console.log(`  Web URL    : ${paint(info.url, { fg: '#4cc9f0', bold: true })}`);
  console.log(`  Shared Vault: ${info.vaultPath}`);
  console.log(
    `  Status     : ${
      app.session.state
        ? paint('Unlocked via CLI passphrase (ready in browser)', { fg: '#80ed99' })
        : paint('Sealed (unlock or create vault in the browser)', { fg: '#ffd166' })
    }`
  );
  console.log(paint('  Note       : Avoid running the interactive TUI and Web edits simultaneously.', { fg: '#94a3b8' }));
  console.log(paint('  Press Ctrl+C to stop the web server.\n', { fg: '#94a3b8' }));

  if (!opts.noOpen) {
    openBrowserUrl(info.url);
  }

  await new Promise((resolve) => {
    const shutdown = async () => {
      console.log(paint('\n  Closing Quest Board web server...', { fg: '#94a3b8' }));
      await app.stop();
      resolve();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
}
