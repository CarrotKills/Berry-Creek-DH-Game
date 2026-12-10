(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.BerryCreekRoundState = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MAX_PLAYERS = 30;
  const MAX_GROUP_SIZE = 5;
  const MAX_AUDIT_ENTRIES = 1000;
  const MAX_UNDO_ENTRIES = 100;
  const MAX_HOLE_COMMENTS = 300;
  const GROUPS = ["A", "B", "C", "D", "E", "F"];
  const KP_HOLES = [2, 8, 12, 17];
  const SANDY_DISABLED_HOLES = new Set([4, 12]);
  const HOLE_PARS = [4, 3, 5, 4, 4, 4, 5, 3, 4, 4, 5, 3, 5, 4, 4, 4, 3, 4];
  const TEE_KEY_ALIASES = Object.freeze({ creekWomen: "creekMen", creekBerryCombo: "creekMen", berryMen: "creekMen", berryWomen: "creekMen" });
  const TEE_KEYS = new Set(["championship", "member", "memberCreekCombo", "creekMen"]);
  const ADMIN_ACTIONS = new Set(["SET_META", "SET_ALLOWANCE", "SET_PHOTO_EMAIL", "ADD_PLAYER", "REMOVE_PLAYER", "UPDATE_PLAYER", "START_FROM_SAVED", "RESET_SCORES", "CLEAR_ROUND", "SET_LOCKED", "CLEAR_AUDIT"]);
  const SCORING_ACTIONS = new Set(["SET_SCORE", "SET_SANDY", "SET_KP", "UNDO_LAST"]);
  const ACCESS_ACTIONS = new Set(["SET_SCOREKEEPER"]);
  const COMMENT_ACTIONS = new Set(["ADD_HOLE_COMMENT", "DELETE_HOLE_COMMENT"]);
  const ROUND_DATE_FORMAT = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" });

  function clubDate(now = new Date()) {
    const parts = Object.fromEntries(ROUND_DATE_FORMAT.formatToParts(now).map(({ type, value }) => [type, value]));
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function scoreEntryLimit(holeIndex) {
    const par = Number.isInteger(holeIndex) ? HOLE_PARS[holeIndex] : undefined;
    return par ? 2 * par + 1 : 0;
  }

  function isValidScoreEntry(score, holeIndex) {
    const max = scoreEntryLimit(holeIndex);
    if (!max) return false;
    if (score === "") return true;
    if (typeof score !== "number" && !(typeof score === "string" && /^\d+$/.test(score))) return false;
    const strokes = Number(score);
    return Number.isInteger(strokes) && strokes >= 1 && strokes <= max;
  }

  function acceptsRoundSnapshot(current, incoming) {
    return !current || Number(incoming.revision) >= Number(current.revision);
  }

  function projectPendingScores(round, drafts, owner) {
    if (!owner || !drafts.length) return round;
    const changes = new Map();
    for (const draft of drafts) {
      if (draft.owner !== owner || draft.roundId !== round.roundId || (draft.epoch || "") !== round.scoreEpoch || draft.error || !isValidScoreEntry(draft.score, draft.holeIndex)) continue;
      if (!changes.has(draft.playerId)) changes.set(draft.playerId, new Map());
      changes.get(draft.playerId).set(draft.holeIndex, draft.score === "" ? "" : Number(draft.score));
    }
    if (!changes.size) return round;
    return { ...round, players: round.players.map((player) => {
      const holes = changes.get(player.id);
      if (!holes) return player;
      const scores = [...player.scores];
      const sandies = [...player.sandies];
      for (const [index, score] of holes) {
        scores[index] = score;
        if (score === "" || score > HOLE_PARS[index]) sandies[index] = false;
      }
      return { ...player, scores, sandies };
    }) };
  }

  function newRoundId() {
    return globalThis.crypto?.randomUUID?.() || `round-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function defaultState() {
    return {
      version: 8,
      revision: 0,
      roundId: newRoundId(),
      scoreEpoch: "",
      roundName: "Berry Creek Round",
      date: clubDate(),
      settings: { par: 72, allowance: 100, photoEmail: "", kpWinners: {}, kpClaims: {}, scorekeepers: {}, locked: false },
      players: [],
      holeComments: [],
      auditLog: [],
      groupActivity: {},
      undoStack: []
    };
  }

  function normalizePlayer(player) {
    const requestedTee = String(player.teeKey || "championship");
    const normalizedTee = TEE_KEY_ALIASES[requestedTee] || requestedTee;
    return {
      id: String(player.id || ""),
      directoryId: player.directoryId ? String(player.directoryId) : "",
      name: String(player.name || "").slice(0, 40),
      ghin: Number(player.ghin) || 0,
      isGuest: Boolean(player.isGuest),
      inGame: player.inGame !== false,
      teeKey: TEE_KEYS.has(normalizedTee) ? normalizedTee : "championship",
      group: GROUPS.includes(player.group) ? player.group : "A",
      scores: Array.from({ length: 18 }, (_, i) => player.scores?.[i] ?? ""),
      skins: Array.from({ length: 18 }, (_, i) => Boolean(player.skins?.[i])),
      sandies: Array.from({ length: 18 }, (_, i) => {
        const gross = Number(player.scores?.[i]);
        return !SANDY_DISABLED_HOLES.has(i + 1) && Boolean(player.sandies?.[i]) && gross >= 1 && gross <= HOLE_PARS[i];
      })
    };
  }

  function activePlayerConflict(players, candidate, ignoredPlayerId = "") {
    const candidateId = String(candidate?.id || "");
    const directoryId = String(candidate?.directoryId || "");
    return (Array.isArray(players) ? players : []).find((player) => {
      if (player.id === ignoredPlayerId) return false;
      return (candidateId && player.id === candidateId) || (directoryId && player.directoryId === directoryId);
    }) || null;
  }

  function normalizeAuditEntry(entry) {
    return {
      id: String(entry?.id || ""),
      at: String(entry?.at || ""),
      actor: String(entry?.actor || "Scorekeeper").slice(0, 40),
      type: String(entry?.type || "UPDATE").slice(0, 30),
      detail: String(entry?.detail || "Round updated").slice(0, 180)
    };
  }

  function normalizeHoleComment(comment) {
    const id = String(comment?.id || "").slice(0, 80);
    const hole = Number(comment?.hole);
    const text = String(comment?.text || "").trim().slice(0, 500);
    if (!id || !Number.isInteger(hole) || hole < 1 || hole > 18 || !text) return null;
    return {
      id,
      hole,
      text,
      authorAccountId: String(comment?.authorAccountId || "").slice(0, 80),
      authorRole: comment?.authorRole === "admin" ? "admin" : "player",
      authorName: String(comment?.authorName || "Player").trim().slice(0, 40) || "Player",
      authorGroup: GROUPS.includes(comment?.authorGroup) ? comment.authorGroup : "",
      createdAt: String(comment?.createdAt || "")
    };
  }

  function normalizeUndoEntry(entry) {
    return {
      id: String(entry?.id || ""),
      at: String(entry?.at || ""),
      group: GROUPS.includes(entry?.group) ? entry.group : "A",
      kind: ["score", "sandy", "kp"].includes(entry?.kind) ? entry.kind : "score",
      playerId: String(entry?.playerId || ""),
      holeIndex: Number.isInteger(Number(entry?.holeIndex)) ? Number(entry.holeIndex) : -1,
      hole: Number.isInteger(Number(entry?.hole)) ? Number(entry.hole) : 0,
      beforeValue: entry?.beforeValue ?? "",
      beforeSandy: Boolean(entry?.beforeSandy),
      beforeClaims: Array.isArray(entry?.beforeClaims) ? [...new Set(entry.beforeClaims.map(String).filter(Boolean))] : [],
      afterValue: entry?.afterValue ?? "",
      detail: String(entry?.detail || "scoring change").slice(0, 140)
    };
  }

  function normalizeGroupActivity(value) {
    if (!value || typeof value !== "object") return {};
    return Object.fromEntries(GROUPS.flatMap((group) => {
      const entry = value[group];
      return entry?.at ? [[group, { at: String(entry.at), action: String(entry.action || "UPDATE").slice(0, 30) }]] : [];
    }));
  }

  function normalizePhotoEmail(value) {
    const email = String(value || "").trim().toLowerCase().slice(0, 254);
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
  }

  function normalizeKpClaims(value, winners, players) {
    const activePlayers = new Map(players.filter((player) => player.inGame).map((player) => [player.id, player]));
    const claims = {};
    KP_HOLES.forEach((hole) => {
      const key = String(hole);
      const recorded = Array.isArray(value?.[key]) ? value[key] : [];
      const current = winners[key] ? [winners[key]] : [];
      const candidates = [...new Set([...recorded, ...current].map(String).filter((playerId) => activePlayers.has(playerId)))];
      const latestClaimByGroup = new Map();
      candidates.forEach((playerId) => latestClaimByGroup.set(activePlayers.get(playerId).group, playerId));
      const valid = candidates.filter((playerId) => latestClaimByGroup.get(activePlayers.get(playerId).group) === playerId);
      if (valid.length) claims[key] = valid;
    });
    return claims;
  }

  function kpWinnerByGroup(claims, players) {
    const activePlayers = new Map(players.filter((player) => player.inGame).map((player) => [player.id, player]));
    return (Array.isArray(claims) ? claims : []).reduce((winnerId, playerId) => {
      const player = activePlayers.get(playerId);
      if (!player) return winnerId;
      const winner = activePlayers.get(winnerId);
      return !winner || GROUPS.indexOf(player.group) >= GROUPS.indexOf(winner.group) ? playerId : winnerId;
    }, "");
  }

  function syncKpWinner(state, key) {
    const winnerId = kpWinnerByGroup(state.settings.kpClaims[key], state.players);
    if (winnerId) state.settings.kpWinners[key] = winnerId;
    else delete state.settings.kpWinners[key];
  }

  function refreshKpState(state) {
    state.settings.kpClaims = normalizeKpClaims(state.settings.kpClaims, state.settings.kpWinners, state.players);
    state.settings.kpWinners = {};
    KP_HOLES.forEach((hole) => syncKpWinner(state, String(hole)));
  }

  function normalizeState(value) {
    const base = defaultState();
    if (!value || !Array.isArray(value.players)) return base;
    const players = [];
    value.players.slice(0, MAX_PLAYERS).map(normalizePlayer).forEach((player) => {
      if (!activePlayerConflict(players, player)) players.push(player);
    });
    const validPlayerIds = new Set(players.filter((player) => player.inGame).map((player) => player.id));
    const recordedKpWinners = Object.fromEntries(Object.entries(value.settings?.kpWinners || {}).filter(([hole, playerId]) => KP_HOLES.includes(Number(hole)) && validPlayerIds.has(String(playerId))).map(([hole, playerId]) => [String(hole), String(playerId)]));
    const kpClaims = normalizeKpClaims(value.settings?.kpClaims, recordedKpWinners, players);
    const kpWinners = Object.fromEntries(KP_HOLES.flatMap((hole) => {
      const winnerId = kpWinnerByGroup(kpClaims[String(hole)], players);
      return winnerId ? [[String(hole), winnerId]] : [];
    }));
    const scorekeepers = Object.fromEntries(GROUPS.flatMap((group) => {
      const playerId = String(value.settings?.scorekeepers?.[group] || "");
      return players.some((player) => player.id === playerId && player.group === group) ? [[group, playerId]] : [];
    }));
    return {
      ...base,
      ...value,
      version: 8,
      roundId: String(value.roundId || base.roundId),
      scoreEpoch: String(value.scoreEpoch || ""),
      settings: {
        ...base.settings,
        ...(value.settings || {}),
        kpWinners,
        kpClaims,
        scorekeepers,
        photoEmail: normalizePhotoEmail(value.settings?.photoEmail),
        locked: Boolean(value.settings?.locked)
      },
      players,
      holeComments: Array.isArray(value.holeComments) ? value.holeComments.map(normalizeHoleComment).filter(Boolean).slice(-MAX_HOLE_COMMENTS) : [],
      auditLog: Array.isArray(value.auditLog) ? value.auditLog.slice(-MAX_AUDIT_ENTRIES).map(normalizeAuditEntry) : [],
      groupActivity: normalizeGroupActivity(value.groupActivity),
      undoStack: Array.isArray(value.undoStack) ? value.undoStack.slice(-MAX_UNDO_ENTRIES).map(normalizeUndoEntry) : []
    };
  }

  function playerName(state, playerId) {
    const player = state.players.find((item) => item.id === playerId);
    return player?.name?.trim() || "Player";
  }

  function formatHandicapIndex(value) {
    const index = Number(value) || 0;
    return index < 0 ? `+${Math.abs(index).toFixed(1)}` : index.toFixed(1);
  }

  function actionDescription(before, after, action) {
    const p = action?.payload || {};
    switch (action?.type) {
      case "SET_META": return "Updated round details";
      case "SET_ALLOWANCE": return `Set handicap allowance to ${after.settings.allowance}%`;
      case "SET_PHOTO_EMAIL": return p.email ? "Updated the photo email address" : "Cleared the photo email address";
      case "ADD_PLAYER": return `Added ${p.player?.name?.trim() || "a player"} to Group ${p.player?.group || "A"}`;
      case "REMOVE_PLAYER": return `Removed ${playerName(before, p.playerId)}`;
      case "UPDATE_PLAYER": {
        const previousPlayer = before.players.find((item) => item.id === p.playerId);
        const updatedPlayer = after.players.find((item) => item.id === p.playerId);
        if (previousPlayer && updatedPlayer && Number(previousPlayer.ghin) !== Number(updatedPlayer.ghin)) {
          return `Changed ${playerName(after, p.playerId)}'s handicap from ${formatHandicapIndex(previousPlayer.ghin)} to ${formatHandicapIndex(updatedPlayer.ghin)}`;
        }
        return `Updated ${playerName(after, p.playerId)}`;
      }
      case "SET_SCORE": {
        const oldScore = before.players.find((item) => item.id === p.playerId)?.scores?.[Number(p.holeIndex)] || "blank";
        const newScore = after.players.find((item) => item.id === p.playerId)?.scores?.[Number(p.holeIndex)] || "blank";
        return `${playerName(after, p.playerId)} · Hole ${Number(p.holeIndex) + 1}: ${oldScore} → ${newScore}`;
      }
      case "SET_SANDY": return `${playerName(after, p.playerId)} · Hole ${Number(p.holeIndex) + 1}: sand save ${p.value ? "marked" : "removed"}`;
      case "SET_KP": return `Hole ${p.hole} KP: ${p.playerId ? playerName(after, p.playerId) : "cleared"}`;
      case "SET_SCOREKEEPER": return p.playerId ? `Set ${playerName(after, p.playerId)} as Group ${p.group} scorekeeper` : `Cleared Group ${p.group} scorekeeper`;
      case "ADD_HOLE_COMMENT": return `Commented on Hole ${Number(p.comment?.hole) || Number(p.hole)}`;
      case "DELETE_HOLE_COMMENT": return `Removed a Hole ${Number(p.hole) || ""} comment`.trim();
      case "UNDO_LAST": return `Undid ${p.detail || "the last scoring change"}`;
      case "RESET_SCORES": return "Reset all scores and tics";
      case "CLEAR_ROUND": return "Started a new event";
      case "SET_LOCKED": return p.locked ? "Locked the round" : "Unlocked the round";
      case "START_FROM_SAVED": return "Started a new round from a saved roster";
      case "CLEAR_AUDIT": return "Cleared change history";
      default: return "Round updated";
    }
  }

  function addAudit(state, before, action) {
    if (action?.meta?.skipAudit) return;
    const at = String(action?.meta?.at || new Date().toISOString());
    state.auditLog.push(normalizeAuditEntry({
      id: `${at}-${state.revision}`,
      at,
      actor: action?.meta?.actor || "Scorekeeper",
      type: action?.type,
      detail: actionDescription(before, state, action)
    }));
    state.auditLog = state.auditLog.slice(-MAX_AUDIT_ENTRIES);
  }

  function isAdminAction(type) { return ADMIN_ACTIONS.has(type); }
  function isScoringAction(type) { return SCORING_ACTIONS.has(type); }
  function isCommentAction(type) { return COMMENT_ACTIONS.has(type); }

  function actionGroup(before, after, action) {
    const p = action?.payload || {};
    if (action?.type === "UNDO_LAST" && GROUPS.includes(p.group)) return p.group;
    if (action?.type === "SET_SCORE" || action?.type === "SET_SANDY") {
      return after.players.find((player) => player.id === p.playerId)?.group || before.players.find((player) => player.id === p.playerId)?.group || "";
    }
    if (action?.type === "SET_KP") {
      const holderId = p.playerId || before.settings.kpWinners[String(p.hole)];
      return after.players.find((player) => player.id === holderId)?.group || before.players.find((player) => player.id === holderId)?.group || "";
    }
    return "";
  }

  function addUndoEntry(state, before, action, group) {
    const p = action.payload || {};
    const at = String(action?.meta?.at || new Date().toISOString());
    let entry;
    if (action.type === "SET_SCORE") {
      const previous = before.players.find((player) => player.id === p.playerId);
      entry = {
        id: `${at}-${state.revision}-score`, at, group, kind: "score", playerId: p.playerId,
        holeIndex: Number(p.holeIndex), beforeValue: previous?.scores?.[Number(p.holeIndex)] ?? "",
        beforeSandy: Boolean(previous?.sandies?.[Number(p.holeIndex)]), afterValue: p.score,
        detail: `${playerName(state, p.playerId)}'s Hole ${Number(p.holeIndex) + 1} score`
      };
    } else if (action.type === "SET_SANDY") {
      const previous = before.players.find((player) => player.id === p.playerId);
      entry = {
        id: `${at}-${state.revision}-sandy`, at, group, kind: "sandy", playerId: p.playerId,
        holeIndex: Number(p.holeIndex), beforeValue: Boolean(previous?.sandies?.[Number(p.holeIndex)]),
        afterValue: Boolean(p.value), detail: `${playerName(state, p.playerId)}'s Hole ${Number(p.holeIndex) + 1} sand save`
      };
    } else if (action.type === "SET_KP") {
      state.undoStack = state.undoStack.filter((item) => !(item.kind === "kp" && item.hole === Number(p.hole)));
      entry = {
        id: `${at}-${state.revision}-kp`, at, group, kind: "kp", hole: Number(p.hole),
        beforeValue: before.settings.kpWinners[String(p.hole)] || "", afterValue: p.playerId || "",
        beforeClaims: [...(before.settings.kpClaims[String(p.hole)] || [])],
        detail: `Hole ${Number(p.hole)} KP change`
      };
    }
    if (entry) state.undoStack.push(normalizeUndoEntry(entry));
    state.undoStack = state.undoStack.slice(-MAX_UNDO_ENTRIES);
  }

  function undoLastScoringChange(state, p) {
    const group = GROUPS.includes(p.group) ? p.group : "";
    let targetIndex = -1;
    for (let index = state.undoStack.length - 1; index >= 0; index -= 1) {
      if (state.undoStack[index].group === group) { targetIndex = index; break; }
    }
    if (targetIndex < 0) return false;
    const entry = state.undoStack[targetIndex];
    if (entry.kind === "score") {
      const player = state.players.find((item) => item.id === entry.playerId && item.group === group);
      if (!player || entry.holeIndex < 0 || entry.holeIndex > 17) return false;
      player.scores[entry.holeIndex] = entry.beforeValue;
      player.sandies[entry.holeIndex] = !SANDY_DISABLED_HOLES.has(entry.holeIndex + 1) && entry.beforeSandy;
    } else if (entry.kind === "sandy") {
      const player = state.players.find((item) => item.id === entry.playerId && item.group === group);
      if (!player || entry.holeIndex < 0 || entry.holeIndex > 17) return false;
      player.sandies[entry.holeIndex] = !SANDY_DISABLED_HOLES.has(entry.holeIndex + 1) && Boolean(entry.beforeValue);
    } else if (entry.kind === "kp") {
      const key = String(entry.hole);
      const validClaims = entry.beforeClaims.filter((playerId) => state.players.some((player) => player.id === playerId && player.inGame));
      if (validClaims.length) state.settings.kpClaims[key] = validClaims;
      else delete state.settings.kpClaims[key];
      syncKpWinner(state, key);
    }
    state.undoStack.splice(targetIndex, 1);
    p.detail = entry.detail;
    return true;
  }

  function applyAction(inputState, action) {
    const before = normalizeState(inputState);
    let state = normalizeState(inputState);
    const p = action?.payload || {};
    let changed = true;
    switch (action?.type) {
      case "SET_META":
        if (typeof p.roundName === "string") state.roundName = p.roundName.slice(0, 60);
        if (typeof p.date === "string") state.date = p.date;
        break;
      case "SET_ALLOWANCE":
        state.settings.allowance = Math.max(0, Math.min(100, Number(p.allowance) || 0));
        break;
      case "SET_PHOTO_EMAIL": {
        const requestedEmail = String(p.email || "").trim().toLowerCase();
        const photoEmail = normalizePhotoEmail(requestedEmail);
        if (requestedEmail && !photoEmail) { changed = false; break; }
        if (photoEmail === state.settings.photoEmail) { changed = false; break; }
        state.settings.photoEmail = photoEmail;
        break;
      }
      case "SET_LOCKED":
        state.settings.locked = Boolean(p.locked);
        break;
      case "ADD_PLAYER": {
        if (state.players.length >= MAX_PLAYERS || !p.player?.id) { changed = false; break; }
        const incoming = normalizePlayer(p.player);
        if (activePlayerConflict(state.players, incoming)) { changed = false; break; }
        const groupCount = state.players.filter((player) => player.group === incoming.group).length;
        if (groupCount < MAX_GROUP_SIZE) state.players.push(incoming);
        else changed = false;
        break;
      }
      case "REMOVE_PLAYER":
        if (!state.players.some((player) => player.id === p.playerId)) { changed = false; break; }
        state.players = state.players.filter((player) => player.id !== p.playerId);
        Object.keys(state.settings.scorekeepers).forEach((group) => { if (state.settings.scorekeepers[group] === p.playerId) delete state.settings.scorekeepers[group]; });
        Object.keys(state.settings.kpWinners).forEach((hole) => {
          if (state.settings.kpWinners[hole] === p.playerId) delete state.settings.kpWinners[hole];
        });
        Object.keys(state.settings.kpClaims).forEach((hole) => {
          state.settings.kpClaims[hole] = state.settings.kpClaims[hole].filter((playerId) => playerId !== p.playerId);
          if (!state.settings.kpClaims[hole].length) delete state.settings.kpClaims[hole];
        });
        refreshKpState(state);
        state.undoStack = state.undoStack.filter((entry) => entry.playerId !== p.playerId && entry.beforeValue !== p.playerId && entry.afterValue !== p.playerId && !entry.beforeClaims.includes(p.playerId));
        break;
      case "UPDATE_PLAYER": {
        const player = state.players.find((item) => item.id === p.playerId);
        if (!player) { changed = false; break; }
        if (typeof p.directoryId === "string") {
          const requestedDirectoryId = String(p.directoryId);
          if (requestedDirectoryId && activePlayerConflict(state.players, { ...player, directoryId: requestedDirectoryId }, player.id)) { changed = false; break; }
        }
        const previousGroup = player.group;
        if (typeof p.name === "string") player.name = p.name.slice(0, 40);
        if (typeof p.directoryId === "string") player.directoryId = String(p.directoryId);
        if (Number.isFinite(Number(p.ghin))) player.ghin = Math.max(-10, Math.min(54, Number(p.ghin)));
        if (typeof p.inGame === "boolean") player.inGame = p.inGame;
        if (typeof p.teeKey === "string") player.teeKey = p.teeKey;
        if (GROUPS.includes(p.group)) {
          const groupCount = state.players.filter((item) => item.group === p.group && item.id !== p.playerId).length;
          if (groupCount < MAX_GROUP_SIZE) player.group = p.group;
        }
        if (player.group !== previousGroup) {
          Object.keys(state.settings.scorekeepers).forEach((group) => { if (state.settings.scorekeepers[group] === player.id) delete state.settings.scorekeepers[group]; });
        }
        if (player.group !== previousGroup) state.undoStack = state.undoStack.filter((entry) => entry.playerId !== p.playerId && entry.beforeValue !== p.playerId && entry.afterValue !== p.playerId && !entry.beforeClaims.includes(p.playerId));
        if (!player.inGame) {
          Object.keys(state.settings.kpWinners).forEach((hole) => {
            if (state.settings.kpWinners[hole] === player.id) delete state.settings.kpWinners[hole];
          });
          Object.keys(state.settings.kpClaims).forEach((hole) => {
            state.settings.kpClaims[hole] = state.settings.kpClaims[hole].filter((playerId) => playerId !== player.id);
            if (!state.settings.kpClaims[hole].length) delete state.settings.kpClaims[hole];
          });
          state.undoStack = state.undoStack.filter((entry) => entry.playerId !== player.id && entry.beforeValue !== player.id && entry.afterValue !== player.id && !entry.beforeClaims.includes(player.id));
        }
        refreshKpState(state);
        if (JSON.stringify(state) === JSON.stringify(before)) changed = false;
        break;
      }
      case "SET_SCORE": {
        const player = state.players.find((item) => item.id === p.playerId);
        const holeIndex = Number(p.holeIndex);
        if (!player || !isValidScoreEntry(p.score, holeIndex)) { changed = false; break; }
        const previousScore = player.scores[holeIndex];
        const previousSandy = player.sandies[holeIndex];
        player.scores[holeIndex] = p.score === "" ? "" : Number(p.score);
        if (player.scores[holeIndex] === "" || Number(player.scores[holeIndex]) > HOLE_PARS[holeIndex]) player.sandies[holeIndex] = false;
        if (player.scores[holeIndex] === previousScore && player.sandies[holeIndex] === previousSandy) changed = false;
        break;
      }
      case "SET_SANDY": {
        const player = state.players.find((item) => item.id === p.playerId);
        const holeIndex = Number(p.holeIndex);
        const gross = Number(player?.scores[holeIndex]);
        if (!player || holeIndex < 0 || holeIndex > 17 || SANDY_DISABLED_HOLES.has(holeIndex + 1)) { changed = false; break; }
        if (Boolean(p.value) && HOLE_PARS[holeIndex] === 3 && (state.settings.kpClaims[String(holeIndex + 1)] || []).includes(player.id)) { changed = false; break; }
        const previous = player.sandies[holeIndex];
        player.sandies[holeIndex] = Boolean(p.value) && gross >= 1 && gross <= HOLE_PARS[holeIndex];
        if (player.sandies[holeIndex] === previous) changed = false;
        break;
      }
      case "SET_KP": {
        if (!KP_HOLES.includes(Number(p.hole))) { changed = false; break; }
        const key = String(p.hole);
        const previous = state.settings.kpWinners[key] || "";
        const previousClaims = [...(state.settings.kpClaims[key] || [])];
        const nextPlayerId = p.playerId && state.players.some((player) => player.id === p.playerId && player.inGame) ? String(p.playerId) : "";
        const nextPlayer = state.players.find((player) => player.id === nextPlayerId);
        const selecting = nextPlayerId && p.value !== false;
        if (selecting && nextPlayer?.sandies[Number(p.hole) - 1]) { changed = false; break; }
        if (selecting) {
          const correctedClaims = previousClaims.filter((playerId) => {
            const claimant = state.players.find((player) => player.id === playerId);
            return claimant && claimant.group !== nextPlayer.group;
          });
          state.settings.kpClaims[key] = [...correctedClaims, nextPlayerId];
          syncKpWinner(state, key);
        } else if (nextPlayerId && p.value === false) {
          const remainingClaims = previousClaims.filter((playerId) => playerId !== nextPlayerId);
          if (remainingClaims.length) {
            state.settings.kpClaims[key] = remainingClaims;
            syncKpWinner(state, key);
          } else {
            delete state.settings.kpClaims[key];
            delete state.settings.kpWinners[key];
          }
        } else {
          delete state.settings.kpWinners[key];
          delete state.settings.kpClaims[key];
        }
        const claimsChanged = JSON.stringify(state.settings.kpClaims[key] || []) !== JSON.stringify(previousClaims);
        if ((state.settings.kpWinners[key] || "") === previous && !claimsChanged) changed = false;
        break;
      }
      case "SET_SCOREKEEPER": {
        const group = GROUPS.includes(p.group) ? p.group : "";
        const playerId = String(p.playerId || "");
        const previous = group ? String(state.settings.scorekeepers[group] || "") : "";
        if (!group || (playerId && !state.players.some((player) => player.id === playerId && player.group === group))) { changed = false; break; }
        if (playerId) state.settings.scorekeepers[group] = playerId;
        else delete state.settings.scorekeepers[group];
        if (previous === playerId) changed = false;
        break;
      }
      case "ADD_HOLE_COMMENT": {
        const comment = normalizeHoleComment(p.comment);
        if (!comment?.id || state.holeComments.some((item) => item.id === comment.id)) { changed = false; break; }
        state.holeComments.push(comment);
        state.holeComments = state.holeComments.slice(-MAX_HOLE_COMMENTS);
        break;
      }
      case "DELETE_HOLE_COMMENT": {
        const commentId = String(p.commentId || "");
        const previousLength = state.holeComments.length;
        state.holeComments = state.holeComments.filter((comment) => comment.id !== commentId);
        if (state.holeComments.length === previousLength) changed = false;
        break;
      }
      case "UNDO_LAST":
        changed = undoLastScoringChange(state, p);
        break;
      case "START_FROM_SAVED": {
        const photoEmail = state.settings.photoEmail;
        state = normalizeState(p.state);
        state.players.forEach((player) => {
          player.scores = Array(18).fill("");
          player.skins = Array(18).fill(false);
          player.sandies = Array(18).fill(false);
        });
        state.settings.locked = false;
        state.settings.kpWinners = {};
        state.settings.kpClaims = {};
        state.settings.scorekeepers = {};
        state.settings.photoEmail = photoEmail;
        state.holeComments = [];
        state.groupActivity = {};
        state.undoStack = [];
        break;
      }
      case "RESET_SCORES":
        state.players.forEach((player) => {
          player.scores = Array(18).fill("");
          player.skins = Array(18).fill(false);
          player.sandies = Array(18).fill(false);
        });
        state.settings.kpWinners = {};
        state.settings.kpClaims = {};
        state.settings.locked = false;
        state.holeComments = [];
        state.groupActivity = {};
        state.undoStack = [];
        break;
      case "CLEAR_ROUND": {
        const photoEmail = state.settings.photoEmail;
        state = defaultState();
        state.settings.photoEmail = photoEmail;
        break;
      }
      case "CLEAR_AUDIT":
        state.auditLog = [];
        break;
      default:
        changed = false;
    }
    if (!changed) return state;
    state.revision = Number(inputState?.revision || 0) + 1;
    const group = actionGroup(before, state, action);
    if (group && action.type !== "UNDO_LAST") addUndoEntry(state, before, action, group);
    if (group) state.groupActivity[group] = { at: String(action?.meta?.at || new Date().toISOString()), action: action.type };
    addAudit(state, before, action);
    return state;
  }

  return {
    MAX_PLAYERS,
    MAX_GROUP_SIZE,
    MAX_AUDIT_ENTRIES,
    MAX_UNDO_ENTRIES,
    MAX_HOLE_COMMENTS,
    GROUPS,
    KP_HOLES,
    HOLE_PARS,
    scoreEntryLimit,
    isValidScoreEntry,
    acceptsRoundSnapshot,
    projectPendingScores,
    ADMIN_ACTIONS,
    SCORING_ACTIONS,
    ACCESS_ACTIONS,
    COMMENT_ACTIONS,
    defaultState,
    normalizePlayer,
    activePlayerConflict,
    normalizeState,
    formatHandicapIndex,
    isAdminAction,
    isScoringAction,
    isCommentAction,
    applyAction
  };
});
