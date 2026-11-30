// Scorekeeper App
(function() {
  'use strict';

  // Color palette - matches original Scorekeeper XL order
  const COLORS = [
    '#FF4136', // Red
    '#FF851B', // Orange
    '#FFDC00', // Yellow
    '#2ECC40', // Green
    '#39CCCC', // Cyan
    '#01FF70', // Lime
    '#0074D9', // Blue
    '#B10DC9', // Purple
    '#F012BE', // Pink/Magenta
    '#AAAAAA', // Gray
    '#111111', // Black
    '#FFFFFF', // White
  ];

  // State
  let state = {
    players: [],
    soundEnabled: true,
    sortMode: 'none', // 'none', 'desc', 'asc'
    originalOrder: [], // Array of player IDs in original (unsorted) order
    increment: 1
  };

  // Undo stack
  let undoStack = [];
  const MAX_UNDO = 50;

  // Track running deltas per player (for showing "0 + 10 = 10")
  let playerDeltas = {}; // playerId -> { baseScore, delta, timeout }

  let editingPlayerId = null;
  let longPressTimer = null;
  let longPressInterval = null;
  let wasLongPress = false; // Track if long press happened
  let audioContext = null;

  // Swipe tracking
  let swipeStartX = null;
  let swipeStartY = null;
  let swipeRow = null;
  let swipeStartTime = null;
  let swipeDirection = null; // 'left' for delete, 'right' for edit

  // Drag reorder tracking
  let draggedPlayer = null;
  let dragStartY = null;

  // PWA install prompt
  let deferredInstallPrompt = null;

  // Toast container
  const toastContainer = document.getElementById('toast-container');
  let currentToast = null;
  let toastTimeout = null;

  // DOM Elements
  const playerList = document.getElementById('player-list');
  const editModal = document.getElementById('edit-modal');
  const colorPicker = document.getElementById('color-picker');
  const editNameInput = document.getElementById('edit-name');
  const btnAddPlayer = document.getElementById('btn-add-player');
  const btnUndo = document.getElementById('btn-undo');
  const btnReset = document.getElementById('btn-reset');
  const btnNewGame = document.getElementById('btn-new-game');
  const btnSort = document.getElementById('btn-sort');
  const btnSound = document.getElementById('btn-sound');
  const btnIncrement = document.getElementById('btn-increment');
  const incrementLabel = document.getElementById('increment-label');
  const trashTalkEl = document.getElementById('trash-talk');
  const trashTalkText = document.getElementById('trash-talk-text');
  const btnEndGame = document.getElementById('btn-end-game');
  const btnDeletePlayer = document.getElementById('btn-delete-player');
  const btnConfirmEdit = document.getElementById('btn-confirm-edit');

  // Initialize
  function init() {
    loadState();
    initAudio();
    renderColorPicker();
    render();
    bindEvents();
    updateSoundButton();
    updateUndoButton();
    updateSortButton();
    updateIncrementLabel();
  }

  // Audio - iOS Safari requires AudioContext to be created AND produce output
  // within the same user gesture call stack. We unlock it by playing a silent
  // buffer on first interaction so subsequent playSound() calls work.
  let audioUnlocked = false;

  function ensureAudio() {
    if (!audioContext) {
      // Safari mutes Web Audio when the ring/silent switch is on silent, even with
      // the volume up. 'playback' (Safari 17+) plays anyway: the Sound button is
      // the control. Other browsers have no navigator.audioSession.
      try {
        if (navigator.audioSession) navigator.audioSession.type = 'playback';
      } catch (e) {
        // Not supported
      }
      audioContext = new (window.AudioContext || window.webkitAudioContext)();
    }
    // Any paused state, not just 'suspended': iOS Safari parks the context in
    // 'interrupted' after other audio (the phone's voice reading a name) and
    // only a resume() during a tap brings it back.
    if (audioContext.state !== 'running' && audioContext.state !== 'closed') {
      audioContext.resume().catch(() => {});
    }
    // Play a silent buffer to unlock audio on iOS
    if (!audioUnlocked && audioContext.state === 'running') {
      const silentBuffer = audioContext.createBuffer(1, 1, 22050);
      const source = audioContext.createBufferSource();
      source.buffer = silentBuffer;
      source.connect(audioContext.destination);
      source.start(0);
      audioUnlocked = true;
    }
  }

  // True when sounds can play now. The first tap finds the context suspended;
  // instead of dropping that tap's sound, replay it once resume() finishes.
  function audioReady(retry) {
    ensureAudio();
    if (!audioContext) return false;
    if (audioContext.state === 'running') return true;
    audioContext.resume().then(() => {
      if (audioContext.state === 'running') retry();
    }, () => {});
    return false;
  }

  function initAudio() {
    // Browsers load their voice list lazily; ask early so it's ready by End Game.
    try { if (window.speechSynthesis) window.speechSynthesis.getVoices(); } catch (e) { /* not supported */ }
    // Unlock on every user gesture type
    const unlock = () => {
      ensureAudio();
      // Fetch the announcer ahead of End Game, once there's a game to end.
      if (state.soundEnabled && state.players.length >= 2 && !announcer && !announcerLoading) {
        setTimeout(loadAnnouncer, 2000);
      }
    };

    document.addEventListener('touchstart', unlock, true);
    document.addEventListener('touchend', unlock, true);
    document.addEventListener('mousedown', unlock, true);
    document.addEventListener('click', unlock, true);
  }

  // Storage
  function loadState() {
    try {
      const saved = localStorage.getItem('scorekeeper-state');
      if (saved) {
        const parsed = JSON.parse(saved);
        state = { ...state, ...parsed };
        // Migrate old isSorted boolean to sortMode
        if (parsed.isSorted !== undefined && !parsed.sortMode) {
          state.sortMode = parsed.isSorted ? 'desc' : 'none';
          delete state.isSorted;
        }
        // If no original order saved, initialize from current player order
        if (!state.originalOrder || state.originalOrder.length === 0) {
          state.originalOrder = state.players.map(p => p.id);
        }
      }
    } catch (e) {
      console.warn('Failed to load state:', e);
    }
  }

  function saveState() {
    try {
      localStorage.setItem('scorekeeper-state', JSON.stringify(state));
    } catch (e) {
      console.warn('Failed to save state:', e);
    }
  }

  // Undo
  // An "Undo" toast undoes the step it was shown for. Once another step is
  // recorded or undone, its button would undo the wrong thing, so close it.
  function dismissUndoToast() {
    if (currentToast && currentToast.querySelector('.toast-undo-btn')) {
      hideToast(currentToast);
    }
  }

  function pushUndo() {
    dismissUndoToast();
    undoStack.push({
      players: JSON.stringify(state.players),
      originalOrder: [...state.originalOrder],
      sortMode: state.sortMode
    });
    if (undoStack.length > MAX_UNDO) {
      undoStack.shift();
    }
    updateUndoButton();
  }

  function undo() {
    if (undoStack.length === 0) return;
    dismissUndoToast();
    const snapshot = undoStack.pop();
    state.players = JSON.parse(snapshot.players);
    state.originalOrder = snapshot.originalOrder;
    state.sortMode = snapshot.sortMode || 'none';
    saveState();
    clearAllDeltas();
    render();
    updateUndoButton();
    updateSortButton();
  }

  function updateUndoButton() {
    btnUndo.disabled = undoStack.length === 0;
  }

  // Generate unique ID
  function generateId() {
    return Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
  }

  // Get next available color
  function getNextColor() {
    const usedColors = new Set(state.players.map(p => p.color));
    for (const color of COLORS) {
      if (!usedColors.has(color)) return color;
    }
    return COLORS[state.players.length % COLORS.length];
  }

  // Add player
  function addPlayer() {
    pushUndo();
    const player = {
      id: generateId(),
      name: '',
      score: 0,
      color: getNextColor()
    };
    state.players.push(player);
    state.originalOrder.push(player.id); // Add to original order
    state.sortMode = 'none'; // Adding a player breaks sort
    saveState();
    render();
    updateSortButton();
    openEditModal(player.id, true); // true = new player, focus input

    // Show gesture hints after second player added (first time only)
    if (state.players.length === 2 && !localStorage.getItem('scorekeeper-hints-shown')) {
      setTimeout(showGestureHints, 500);
    }
  }

  // Remove player (instant delete with undo toast)
  function removePlayer(id, skipToast = false) {
    const player = state.players.find(p => p.id === id);
    if (!player) return;

    pushUndo();
    state.players = state.players.filter(p => p.id !== id);
    state.originalOrder = state.originalOrder.filter(pid => pid !== id);
    delete playerDeltas[id];
    saveState();
    closeEditModal();
    render();
    haptic('warning');

    if (!skipToast) {
      showToast(`Deleted ${player.name || 'player'}`, {
        showUndo: true,
        duration: 4000,
        onUndo: () => {
          undo();
          showToast('Restored');
        }
      });
    }
  }

  // Update player
  function updatePlayer(id, updates) {
    const player = state.players.find(p => p.id === id);
    if (player) {
      Object.assign(player, updates);
      saveState();
      render();
    }
  }

  // Change score with running total display
  function changeScore(id, delta, isLongPress = false) {
    const player = state.players.find(p => p.id === id);
    if (!player) return;

    // Apply increment multiplier (delta is +1 or -1, multiply by increment)
    const actualDelta = delta * state.increment;

    // Only push undo at start of a change sequence (not during long press)
    if (!isLongPress && !playerDeltas[id]) {
      pushUndo();
    }

    // Track delta for running total display
    if (!playerDeltas[id]) {
      playerDeltas[id] = {
        baseScore: player.score,
        delta: 0,
        timeout: null
      };
    }

    if (playerDeltas[id].timeout) {
      clearTimeout(playerDeltas[id].timeout);
    }

    playerDeltas[id].delta += actualDelta;
    player.score += actualDelta;
    saveState();

    renderPlayerScore(id, player.score, playerDeltas[id].baseScore, playerDeltas[id].delta);
    playSound();
    haptic('light');
    scheduleTrashTalk();

    playerDeltas[id].timeout = setTimeout(() => {
      clearDelta(id);
    }, 2000);
  }

  function clearDelta(id) {
    if (playerDeltas[id]) {
      clearTimeout(playerDeltas[id].timeout);
      delete playerDeltas[id];
      const player = state.players.find(p => p.id === id);
      if (player) {
        renderPlayerScore(id, player.score, null, null);
      }
    }
  }

  function clearAllDeltas() {
    Object.keys(playerDeltas).forEach(id => {
      if (playerDeltas[id].timeout) {
        clearTimeout(playerDeltas[id].timeout);
      }
    });
    playerDeltas = {};
  }

  // Reset all scores (instant with undo toast)
  function resetScores() {
    if (state.players.length === 0) return;
    if (state.players.every(p => p.score === 0)) return;

    pushUndo();
    state.players.forEach(p => {
      p.score = 0;
    });
    clearAllDeltas();
    saveState();
    render();
    haptic('success');

    showToast('Scores reset to 0', {
      showUndo: true,
      duration: 4000,
      onUndo: () => {
        undo();
        showToast('Scores restored');
      }
    });
  }

  // End-of-game countdown, last place first. Mirrors Reveal in
  // ios/Scorekeep/Logic/GameLogic.swift; change both together.
  const REVEAL_INTRO = 'The results are in!';
  const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh',
    'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth'];

  function ordinal(n) {
    if (n >= 1 && n <= ORDINALS.length) return ORDINALS[n - 1];
    const tens = n % 100;
    const suffix = tens >= 11 && tens <= 13 ? 'th'
      : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th';
    return `${n}${suffix}`;
  }

  function pointsPhrase(score) {
    return Math.abs(score) === 1 ? `${score} point` : `${score} points`;
  }

  function listNames(names) {
    if (names.length < 2) return names[0] || '';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }

  // Announcer clips (docs/voice/announcer.json; ids in scripts/announcer/README.md).
  // A part is { clip: id } or { say: text } for the phone's voice (names).
  const RECORDED_PLACES = 20;

  function numberVoice(n) {
    if (n < 0) return [{ clip: 'minus' }, ...numberVoice(-n)];
    if (n <= 100) return [{ clip: `n${n}` }];
    if (n >= 1000000) return [{ say: String(n) }];
    const parts = [];
    const thousands = Math.floor(n / 1000), rest = n % 1000;
    if (thousands > 0) parts.push(...numberVoice(thousands), { clip: 'thousand' });
    if (Math.floor(rest / 100) > 0) parts.push({ clip: `h${Math.floor(rest / 100)}` });
    if (rest % 100 > 0) parts.push({ clip: `n${rest % 100}` });
    return parts;
  }

  function scoreVoice(score, alternate, each) {
    if (alternate) return [{ clip: 'with-score-of' }, ...numberVoice(score), ...(each ? [{ clip: 'each' }] : [])];
    const single = Math.abs(score) === 1;
    const unit = each
      ? (single ? [{ clip: 'point' }, { clip: 'each' }] : [{ clip: 'points-each' }])
      : [{ clip: single ? 'point' : 'points' }];
    return [{ clip: 'with' }, ...numberVoice(score), ...unit];
  }

  // Speech engines spell out short all-caps words, so "MAYA" is read as "Maya".
  // Initials like "TJ" (under three letters) stay as typed.
  function speakableName(name) {
    return name.split(' ').map(word => {
      const letters = word.replace(/[^\p{L}]/gu, '');
      if (letters.length < 3 || letters !== letters.toUpperCase() || letters === letters.toLowerCase()) return word;
      return word.charAt(0) + word.slice(1).toLowerCase();
    }).join(' ');
  }

  // sorted: best first. Returns [{ kind, ids, place, caption, speech, isLast }].
  function buildRevealSteps(sorted, nameOf) {
    const groups = [];
    sorted.forEach((p, i) => {
      const last = groups[groups.length - 1];
      if (last && last.players[0].score === p.score) last.players.push(p);
      else groups.push({ place: i + 1, players: [p] });
    });

    const steps = [];
    groups.slice(1).reverse().forEach((group, i) => {
      const isLast = i === 0 && groups.length >= 3;
      const placeWord = isLast ? 'last' : ordinal(group.place);
      const tied = group.players.length > 1;
      const s = group.players[0].score;
      const score = (i % 2 === 1 ? `with a score of ${s}` : `with ${pointsPhrase(s)}`) + (tied ? ' each' : '');
      const line = who => tied
        ? `Tied for ${placeWord} place, ${score}, are ${who}.`
        : `In ${placeWord} place, ${score}, is ${who}.`;
      const spokenNames = listNames(group.players.map(p => speakableName(nameOf(p))));
      const opener = isLast
        ? { clip: tied ? 'tied-last' : 'in-last' }
        : group.place <= RECORDED_PLACES
          ? { clip: `${tied ? 'tied' : 'in'}-${group.place}` }
          : { say: tied ? `Tied for ${placeWord} place,` : `In ${placeWord} place,` };
      steps.push({
        kind: 'place',
        ids: group.players.map(p => p.id),
        place: group.place,
        caption: line(listNames(group.players.map(nameOf))),
        speech: line(spokenNames),
        voice: [opener, ...scoreVoice(s, i % 2 === 1, tied), { clip: tied ? 'are' : 'is' }, { say: spokenNames }],
        isLast
      });
    });

    const winners = groups[0].players;
    const ids = winners.map(p => p.id);
    const drumroll = winners.length > 1 ? 'And the winners are…' : 'And the winner is…';
    steps.push({ kind: 'drumroll', ids, place: 1, caption: drumroll, speech: drumroll,
      voice: [{ clip: winners.length > 1 ? 'winners-are' : 'winner-is' }], isLast: false });
    const points = pointsPhrase(winners[0].score);
    const winnerLine = who => winners.length > 1 ? `${who}, tied with ${points}!` : `${who}, with ${points}!`;
    steps.push({
      kind: 'winner',
      ids,
      place: 1,
      caption: winnerLine(listNames(winners.map(nameOf))),
      speech: winnerLine(listNames(winners.map(p => speakableName(nameOf(p))))),
      voice: [
        { say: listNames(winners.map(p => speakableName(nameOf(p)))) },
        { clip: winners.length > 1 ? 'tied-with' : 'with-x' },
        ...numberVoice(winners[0].score),
        { clip: Math.abs(winners[0].score) === 1 ? 'point-x' : 'points-x' }
      ],
      isLast: false
    });
    return steps;
  }

  // The announcer: one recorded file, loaded once, played through Web Audio so it
  // comes out of the same speaker as the sound effects.
  let announcer = null; // { buffer, index } once loaded
  let announcerLoading = null;

  function loadAnnouncer() {
    if (announcer || announcerLoading) return announcerLoading;
    ensureAudio();
    if (!audioContext) return null;
    announcerLoading = Promise.all([
      fetch('voice/announcer.json').then(r => r.json()),
      fetch('voice/announcer.mp3').then(r => r.arrayBuffer())
        // Safari's old decodeAudioData only takes callbacks.
        .then(data => new Promise((resolve, reject) => audioContext.decodeAudioData(data, resolve, reject)))
    ]).then(([index, buffer]) => { announcer = { index, buffer }; }, () => { announcerLoading = null; });
    return announcerLoading;
  }

  // Calls back once the audio context is running, or with false after a short wait.
  function whenAudioRunning(callback) {
    ensureAudio();
    if (!audioContext) { callback(false); return; }
    if (audioContext.state === 'running') { callback(true); return; }
    let answered = false;
    const answer = ok => { if (!answered) { answered = true; callback(ok); } };
    audioContext.resume().then(() => answer(audioContext.state === 'running'), () => answer(false));
    setTimeout(() => answer(audioContext.state === 'running'), 800);
  }

  let activeClip = null;
  function playClip(id, done) {
    const entry = announcer && announcer.index[id];
    if (!entry || !audioContext) { done(); return; }
    let finished = false;
    const finish = () => { if (!finished) { finished = true; done(); } };
    try {
      const source = audioContext.createBufferSource();
      source.buffer = announcer.buffer;
      source.connect(audioContext.destination);
      source.onended = () => { if (activeClip === source) activeClip = null; finish(); };
      activeClip = source;
      source.start(0, entry[0], entry[1] + 0.03);
      // A context that stalls never fires onended; don't let that freeze the countdown.
      setTimeout(finish, (entry[1] + 1) * 1000);
    } catch (e) {
      finish();
    }
  }

  // Plays a line's parts in order: announcer clips, names in the phone's voice.
  // If the announcer file isn't loaded, or audio won't start, the phone reads the whole line.
  function announce(step, opts, done) {
    if (!announcer) { speak(step.speech, opts, done); return; }
    let stopped = false;
    currentAnnouncement = () => { stopped = true; };
    whenAudioRunning(ok => {
      if (stopped) return;
      if (!ok) { speak(step.speech, opts, done); return; }
      let i = 0;
      const next = () => {
        if (stopped) return;
        const part = step.voice[i++];
        if (!part) { done(); return; }
        if (part.clip) playClip(part.clip, next);
        else speak(part.say, opts, next);
      };
      next();
    });
  }
  let currentAnnouncement = null;

  // Voice for names. Only a clearly high-quality voice replaces the browser's
  // default: Apple's Enhanced/Premium voices, Google's voices, Microsoft's
  // Natural/Online ones. Everything else (including iOS's joke voices like
  // Grandpa, Bahh or Zarvox) means the default voice. Mirrors VoicePick in
  // ios/Scorekeep/Logic/GameLogic.swift.
  function chooseVoice(voices, lang) {
    const id = v => `${v.name} ${v.voiceURI}`.toLowerCase();
    const tier = v => {
      if (!v.lang || !/^en/i.test(v.lang)) return 0;
      const s = id(v);
      if (/eloquence|novelty|speech\.synthesis\.voice/.test(s)) return 0;
      if (/premium/.test(s)) return 3;
      if (/enhanced/.test(s)) return 2;
      if (/^google /.test(v.name.toLowerCase()) || /microsoft .*(natural|online)/.test(s)) return 1;
      return 0;
    };
    const wanted = (lang || 'en-US').toLowerCase();
    let best = null;
    let bestScore = 0;
    voices.forEach(v => {
      const t = tier(v);
      if (!t) return;
      const score = t * 10 + (v.lang.toLowerCase().replace('_', '-') === wanted ? 1 : 0);
      if (score > bestScore) { best = v; bestScore = score; }
    });
    return best;
  }

  // Chosen once per countdown (see endGame) so the voice never changes mid-game.
  let countdownVoice = null;
  function pickCountdownVoice() {
    try {
      countdownVoice = window.speechSynthesis
        ? chooseVoice(window.speechSynthesis.getVoices(), navigator.language)
        : null;
    } catch (e) {
      countdownVoice = null;
    }
  }

  // Reads a line aloud. Calls done once, when speech ends or after a timeout:
  // some browsers never fire onend (no voices installed, tab in background).
  let currentUtterance = null;
  function speak(text, { excited = false } = {}, done = () => {}) {
    let called = false;
    const finish = () => { if (!called) { called = true; done(); } };
    const synth = window.speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') { finish(); return; }
    try {
      const u = new SpeechSynthesisUtterance(text);
      if (countdownVoice) { u.voice = countdownVoice; u.lang = countdownVoice.lang; }
      u.rate = excited ? 1.05 : 1.0;
      u.pitch = excited ? 1.15 : 1.0;
      u.onend = finish;
      u.onerror = finish;
      currentUtterance = u; // Safari drops onend if the utterance is garbage collected
      synth.speak(u);
      setTimeout(finish, 2500 + text.split(' ').length * 600);
    } catch (e) {
      finish();
    }
  }

  function stopSpeaking() {
    if (currentAnnouncement) { currentAnnouncement(); currentAnnouncement = null; }
    if (activeClip) { try { activeClip.stop(); } catch (e) { /* already stopped */ } activeClip = null; }
    try { if (window.speechSynthesis) window.speechSynthesis.cancel(); } catch (e) { /* not supported */ }
    currentUtterance = null;
  }

  const prefersReducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // End Game: count down from last place, then the winner with confetti
  function endGame() {
    if (state.players.length < 2) return;

    // Lowest score wins if sorted ascending
    const ascending = state.sortMode === 'asc';
    const sorted = [...state.players].sort((a, b) => ascending ? a.score - b.score : b.score - a.score);
    const winningScore = sorted[0].score;
    const winners = sorted.filter(p => p.score === winningScore);
    const nameOf = p => p.name || `Player ${state.players.findIndex(pl => pl.id === p.id) + 1}`;
    const steps = buildRevealSteps(sorted, nameOf);
    const placeOf = {};
    steps.forEach(step => step.ids.forEach(id => { placeOf[id] = step.place; }));

    const winnerName = winners.map(p => escapeHtml(nameOf(p))).join(' & ');
    const sound = state.soundEnabled;
    // Wake the audio engine inside this tap: iOS only resumes a paused context
    // during a user gesture (the second game used to lose the announcer).
    if (sound) ensureAudio();

    const overlay = document.createElement('div');
    // Big groups get a smaller header so more of the list fits.
    overlay.className = `celebration-overlay revealing${sorted.length > 5 ? ' crowded' : ''}`;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Final results');

    // Rows are the scoreboard's own bars: player color, same sizes.
    const standingsHtml = sorted.map(p => `<div class="celebration-standing-row pending" data-id="${escapeHtml(p.id)}"
        style="--player-bg:${p.color};--player-fg:${getTextColor(p.color)}">
        <span class="standing-rank">${placeOf[p.id]}.</span>
        <span class="standing-name">${escapeHtml(nameOf(p))}</span>
        <span class="standing-hidden" aria-hidden="true">?</span>
        <span class="standing-score">${p.score}</span>
      </div>`).join('');

    overlay.innerHTML = `
      <canvas class="celebration-confetti" id="confetti-canvas"></canvas>
      <div class="celebration-content">
        <div class="reveal-mic" aria-hidden="true">🎤</div>
        <div class="reveal-caption" aria-live="polite">${escapeHtml(REVEAL_INTRO)}</div>
        <div class="celebration-trophy">🏆</div>
        <div class="celebration-winner-name">${winnerName}</div>
        <div class="celebration-label">${winners.length > 1 ? 'Tied!' : 'Wins!'}</div>
        <div class="celebration-score">${winningScore}</div>
        <div class="celebration-standings">${standingsHtml}</div>
      </div>
      <div class="celebration-actions">
        <button class="celebration-btn btn-skip-reveal" aria-label="Skip to the winner">Skip</button>
        <div class="celebration-buttons">
          <button class="celebration-btn btn-undo-end" aria-label="Undo end of game">Undo</button>
          <button class="celebration-btn btn-replay" aria-label="Replay the countdown">Replay</button>
          <button class="celebration-btn btn-rematch" aria-label="Rematch with the same players">Rematch</button>
          <button class="celebration-btn btn-new-game-end" aria-label="New game">New Game</button>
        </div>
      </div>
    `;

    document.getElementById('app').appendChild(overlay);

    const caption = overlay.querySelector('.reveal-caption');
    const mic = overlay.querySelector('.reveal-mic');
    const timers = new Set();
    let cancelled = false;
    let finished = false;

    const wait = (ms, fn) => {
      const t = setTimeout(() => { timers.delete(t); if (!cancelled) fn(); }, ms);
      timers.add(t);
    };
    // Announce a step, taking at least minMs, then continue.
    const say = (step, minMs, next, opts) => {
      const started = Date.now();
      const after = () => wait(Math.max(0, minMs - (Date.now() - started)), next);
      if (sound) announce(step, opts, () => { if (!cancelled) after(); });
      else after();
    };
    const introStep = { speech: REVEAL_INTRO, voice: [{ clip: 'intro' }] };
    const stopCountdown = () => {
      cancelled = true;
      timers.forEach(clearTimeout);
      timers.clear();
      stopSpeaking();
    };
    const setCaption = text => {
      caption.textContent = text;
      caption.classList.remove('pop');
      void caption.offsetWidth; // restart the animation
      caption.classList.add('pop');
    };

    function finish(winnerStep) {
      if (finished) return;
      finished = true;
      overlay.classList.remove('revealing', 'drumrolling');
      overlay.classList.add('finished');
      // Back to the top for the winner.
      try { overlay.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); } catch (e) { overlay.scrollTop = 0; }
      overlay.querySelectorAll('.celebration-standing-row').forEach(row => row.classList.remove('pending'));
      if (!prefersReducedMotion()) startConfetti(document.getElementById('confetti-canvas'));
      playWinnerFanfare();
      haptic('success');
      if (winnerStep && sound) {
        cancelled = false;
        wait(1100, () => announce(winnerStep, { excited: true }, () => {}));
      }
    }

    function runStep(i) {
      const step = steps[i];
      if (!step) return;
      if (step.kind === 'place') {
        step.ids.forEach(id => {
          const row = overlay.querySelector(`.celebration-standing-row[data-id="${CSS.escape(id)}"]`);
          if (row) {
            row.classList.remove('pending');
            row.classList.add('revealed');
            // Long lists: keep the place being announced on screen.
            try { row.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); } catch (e) { /* old browsers */ }
          }
        });
        setCaption(step.caption);
        playRevealSound();
        haptic('medium');
        wait(350, () => say(step, 1600, () => {
          if (step.isLast && sound) {
            playSadTrombone();
            wait(2100, () => wait(500, () => runStep(i + 1)));
          } else {
            wait(500, () => runStep(i + 1));
          }
        }));
      } else if (step.kind === 'drumroll') {
        setCaption(step.caption);
        mic.textContent = '🥁';
        overlay.classList.add('drumrolling');
        say(step, 1000, () => {
          if (sound) playDrumroll();
          wait(sound ? DRUMROLL_MS : 1200, () => runStep(i + 1));
        });
      } else {
        stopCountdown();
        finish(step);
      }
    }

    pickCountdownVoice();
    // Speaking inside the click unlocks speech on iOS Safari for the later lines
    // (names). A silent utterance does it without talking over the announcer.
    stopSpeaking();
    if (sound && window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined') {
      try {
        const unlock = new SpeechSynthesisUtterance(' ');
        unlock.volume = 0;
        window.speechSynthesis.speak(unlock);
      } catch (e) { /* not supported */ }
    }
    const begin = () => { if (!cancelled) say(introStep, 1500, () => runStep(0)); };
    const loading = sound ? loadAnnouncer() : null;
    // Wait briefly for the announcer file if it's still loading; otherwise go on without it.
    if (loading && !announcer) {
      let started = false;
      const go = () => { if (!started) { started = true; begin(); } };
      loading.then(go);
      wait(1500, go);
    } else {
      begin();
    }

    const close = () => { stopCountdown(); overlay.remove(); };

    overlay.querySelector('.btn-skip-reveal').addEventListener('click', () => {
      stopCountdown();
      finish(null);
    });

    overlay.querySelector('.btn-undo-end').addEventListener('click', close);

    // Same standings, countdown from the top. The tap also wakes the audio.
    overlay.querySelector('.btn-replay').addEventListener('click', () => {
      close();
      endGame();
    });

    overlay.querySelector('.btn-rematch').addEventListener('click', () => {
      close();
      pushUndo();
      state.players.forEach(p => { p.score = 0; });
      clearAllDeltas();
      saveState();
      render();
      haptic('success');
    });

    overlay.querySelector('.btn-new-game-end').addEventListener('click', () => {
      close();
      newGame();
    });
  }

  // Confetti animation
  function startConfetti(canvas) {
    const ctx = canvas.getContext('2d');
    canvas.width = canvas.offsetWidth;
    canvas.height = canvas.offsetHeight;

    const pieces = [];
    const colors = ['#FF4136', '#FF851B', '#FFDC00', '#2ECC40', '#0074D9', '#F012BE', '#B10DC9', '#01FF70'];

    // Create confetti pieces
    for (let i = 0; i < 80; i++) {
      pieces.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height * -1, // Start above screen
        w: Math.random() * 8 + 4,
        h: Math.random() * 6 + 3,
        color: colors[Math.floor(Math.random() * colors.length)],
        vy: Math.random() * 3 + 2,
        vx: (Math.random() - 0.5) * 2,
        rotation: Math.random() * 360,
        rotSpeed: (Math.random() - 0.5) * 10,
        opacity: 1
      });
    }

    let frame = 0;
    const maxFrames = 180; // ~3 seconds at 60fps

    function animate() {
      frame++;
      if (frame > maxFrames) return;

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Fade out in last 30 frames
      const fadeStart = maxFrames - 30;

      pieces.forEach(p => {
        p.y += p.vy;
        p.x += p.vx;
        p.rotation += p.rotSpeed;
        p.vy += 0.05; // gravity

        if (frame > fadeStart) {
          p.opacity = Math.max(0, 1 - (frame - fadeStart) / 30);
        }

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation * Math.PI / 180);
        ctx.globalAlpha = p.opacity;
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });

      requestAnimationFrame(animate);
    }

    animate();
  }

  // Celebration fanfare sound
  function playCelebrationSound() {
    if (!state.soundEnabled || !audioReady(playCelebrationSound)) return;

    try {
      const now = audioContext.currentTime;

      // Triumphant fanfare: C5, E5, G5 (hold), then C6 (big finish)
      const notes = [
        { freq: 523, start: 0, dur: 0.15 },
        { freq: 659, start: 0.12, dur: 0.15 },
        { freq: 784, start: 0.24, dur: 0.3 },
        { freq: 1047, start: 0.5, dur: 0.5 },
      ];

      notes.forEach(n => {
        const osc = audioContext.createOscillator();
        const gain = audioContext.createGain();
        osc.connect(gain);
        gain.connect(audioContext.destination);
        osc.frequency.value = n.freq;
        osc.type = 'triangle';
        const t = now + n.start;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(0.2, t + 0.03);
        gain.gain.setValueAtTime(0.2, t + n.dur * 0.6);
        gain.gain.exponentialRampToValueAtTime(0.001, t + n.dur);
        osc.start(t);
        osc.stop(t + n.dur + 0.05);
      });

      // Add a shimmer chord on top
      [1047, 1319, 1568].forEach(freq => {
        const osc = audioContext.createOscillator();
        const gain = audioContext.createGain();
        osc.connect(gain);
        gain.connect(audioContext.destination);
        osc.frequency.value = freq;
        osc.type = 'sine';
        const t = now + 0.5;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(0.08, t + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.8);
        osc.start(t);
        osc.stop(t + 0.85);
      });
    } catch (e) {
      // Sound not supported
    }
  }

  // Quick upward whoop as each place is revealed
  function playRevealSound() {
    if (!state.soundEnabled || !audioReady(playRevealSound)) return;
    try {
      const now = audioContext.currentTime;
      const osc = audioContext.createOscillator();
      const gain = audioContext.createGain();
      osc.connect(gain);
      gain.connect(audioContext.destination);
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(1100, now + 0.16);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.25, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      osc.start(now);
      osc.stop(now + 0.22);

      const ping = audioContext.createOscillator();
      const pingGain = audioContext.createGain();
      ping.connect(pingGain);
      pingGain.connect(audioContext.destination);
      ping.frequency.value = 1320;
      pingGain.gain.setValueAtTime(0.12, now + 0.12);
      pingGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      ping.start(now + 0.12);
      ping.stop(now + 0.28);
    } catch (e) {
      // Sound not supported
    }
  }

  // Sad trombone for last place: G4, F#4, F4, then a long wobbly E4
  function playSadTrombone() {
    if (!state.soundEnabled || !audioReady(playSadTrombone)) return;
    try {
      const now = audioContext.currentTime;
      const filter = audioContext.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1400;
      filter.connect(audioContext.destination);
      [[392, 0, 0.34], [370, 0.36, 0.34], [349, 0.72, 0.34], [330, 1.08, 1.0]].forEach(([freq, start, dur], i) => {
        const osc = audioContext.createOscillator();
        const gain = audioContext.createGain();
        osc.type = 'sawtooth';
        osc.frequency.value = freq;
        osc.connect(gain);
        gain.connect(filter);
        const t = now + start;
        if (i === 3) {
          const lfo = audioContext.createOscillator();
          const depth = audioContext.createGain();
          lfo.frequency.value = 6;
          depth.gain.value = freq * 0.025;
          lfo.connect(depth);
          depth.connect(osc.frequency);
          lfo.start(t);
          lfo.stop(t + dur);
        }
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.12, t + 0.03);
        gain.gain.setValueAtTime(0.12, t + dur - 0.07);
        gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.start(t);
        osc.stop(t + dur + 0.02);
      });
    } catch (e) {
      // Sound not supported
    }
  }

  function noiseBuffer(seconds) {
    const buffer = audioContext.createBuffer(1, Math.floor(audioContext.sampleRate * seconds), audioContext.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  // Snare roll that builds for DRUMROLL_MS before the winner is shown
  const DRUMROLL_MS = 2000;
  function playDrumroll() {
    if (!state.soundEnabled || !audioReady(playDrumroll)) return;
    try {
      const now = audioContext.currentTime;
      const duration = DRUMROLL_MS / 1000;
      const source = audioContext.createBufferSource();
      source.buffer = noiseBuffer(duration);
      const filter = audioContext.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 1800;
      filter.Q.value = 0.7;
      const gain = audioContext.createGain();
      source.connect(filter);
      filter.connect(gain);
      gain.connect(audioContext.destination);
      // 22 strokes a second, each a quick decaying hit, getting louder
      gain.gain.setValueAtTime(0, now);
      for (let t = 0; t < duration; t += 1 / 22) {
        const level = 0.08 + 0.4 * (t / duration) * (t / duration);
        gain.gain.setValueAtTime(level, now + t);
        gain.gain.exponentialRampToValueAtTime(level * 0.08, now + t + 0.04);
      }
      source.start(now);
      source.stop(now + duration);
    } catch (e) {
      // Sound not supported
    }
  }

  // The fanfare over a cymbal crash, for the winner reveal
  function playWinnerFanfare() {
    if (!state.soundEnabled || !audioReady(playWinnerFanfare)) return;
    playCelebrationSound();
    try {
      const now = audioContext.currentTime;
      const source = audioContext.createBufferSource();
      source.buffer = noiseBuffer(1.6);
      const filter = audioContext.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = 5000;
      const gain = audioContext.createGain();
      source.connect(filter);
      filter.connect(gain);
      gain.connect(audioContext.destination);
      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 1.6);
      source.start(now);
    } catch (e) {
      // Sound not supported
    }
  }

  // Game History
  function loadGameHistory() {
    try {
      const saved = localStorage.getItem('scorekeeper-history');
      return saved ? JSON.parse(saved) : [];
    } catch (e) {
      return [];
    }
  }

  function saveGameHistory(history) {
    try {
      localStorage.setItem('scorekeeper-history', JSON.stringify(history));
    } catch (e) {
      console.warn('Failed to save history:', e);
    }
  }

  function saveCurrentGame(name) {
    if (state.players.length === 0) return;

    const game = {
      id: generateId(),
      name: name || formatDefaultGameName(),
      date: Date.now(),
      players: JSON.parse(JSON.stringify(state.players)),
      increment: state.increment
    };

    const history = loadGameHistory();
    history.unshift(game); // newest first
    // Keep max 50 games
    if (history.length > 50) history.pop();
    saveGameHistory(history);
    return game;
  }

  function formatDefaultGameName() {
    const d = new Date();
    const month = d.toLocaleString('default', { month: 'short' });
    const day = d.getDate();
    return `Game ${month} ${day}`;
  }

  function loadGame(gameId) {
    const history = loadGameHistory();
    const game = history.find(g => g.id === gameId);
    if (!game) return;

    pushUndo();
    state.players = JSON.parse(JSON.stringify(game.players));
    state.originalOrder = state.players.map(p => p.id);
    state.sortMode = 'none';
    if (game.increment) state.increment = game.increment;
    clearAllDeltas();
    saveState();
    render();
    updateSortButton();
    updateUndoButton();
    updateIncrementLabel();
    haptic('success');
    showToast(`Loaded "${game.name}"`);
  }

  function deleteGame(gameId) {
    const history = loadGameHistory();
    const game = history.find(g => g.id === gameId);
    const filtered = history.filter(g => g.id !== gameId);
    saveGameHistory(filtered);
    if (game) {
      showToast(`Deleted "${game.name}"`);
    }
  }

  // New Game flow — show save dialog if there are players
  function newGame() {
    if (state.players.length === 0) {
      showPastGames();
      return;
    }
    showNewGameDialog();
  }

  function showNewGameDialog() {
    const overlay = document.createElement('div');
    overlay.className = 'game-dialog-overlay';

    const playerSummary = state.players
      .sort((a, b) => b.score - a.score)
      .map(p => `${p.name || 'Player'} ${p.score}`)
      .join(' · ');

    overlay.innerHTML = `
      <div class="game-dialog">
        <h2>Save this game?</h2>
        <div class="game-dialog-summary">${escapeHtml(playerSummary)}</div>
        <input type="text" class="game-dialog-input" placeholder="Game name (optional)" maxlength="40" autocomplete="off" autocorrect="off" spellcheck="false">
        <div class="game-dialog-buttons">
          <button class="game-dialog-btn save-btn">Save & New Game</button>
          <button class="game-dialog-btn discard-btn">Don't Save</button>
        </div>
        <button class="game-dialog-past-link">View Past Games</button>
      </div>
    `;

    const input = overlay.querySelector('.game-dialog-input');
    const saveBtn = overlay.querySelector('.save-btn');
    const discardBtn = overlay.querySelector('.discard-btn');
    const pastLink = overlay.querySelector('.game-dialog-past-link');

    saveBtn.addEventListener('click', () => {
      const game = saveCurrentGame(input.value.trim());
      overlay.remove();
      clearCurrentGame();
      showToast(`Saved "${game.name}"`);
    });

    discardBtn.addEventListener('click', () => {
      overlay.remove();
      clearCurrentGame();
    });

    pastLink.addEventListener('click', () => {
      overlay.remove();
      showPastGames();
    });

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveBtn.click();
    });

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });

    document.getElementById('app').appendChild(overlay);
    setTimeout(() => input.focus(), 100);
  }

  function clearCurrentGame() {
    pushUndo();
    state.players = [];
    state.originalOrder = [];
    state.sortMode = 'none';
    state.increment = 1;
    clearAllDeltas();
    saveState();
    render();
    updateSortButton();
    updateUndoButton();
    updateIncrementLabel();
    haptic('success');
  }

  // Past Games view
  function showPastGames() {
    const history = loadGameHistory();

    const overlay = document.createElement('div');
    overlay.className = 'game-dialog-overlay';

    if (history.length === 0) {
      overlay.innerHTML = `
        <div class="game-dialog past-games-dialog">
          <div class="past-games-header">
            <h2>Past Games</h2>
            <button class="past-games-close">✕</button>
          </div>
          <div class="past-games-empty">No saved games yet.<br>Games are saved when you start a new one.</div>
        </div>
      `;
    } else {
      overlay.innerHTML = `
        <div class="game-dialog past-games-dialog">
          <div class="past-games-header">
            <h2>Past Games</h2>
            <button class="past-games-close">✕</button>
          </div>
          <div class="past-games-list">
            ${history.map(game => {
              const date = new Date(game.date);
              const dateStr = date.toLocaleDateString('default', { month: 'short', day: 'numeric' });
              const players = game.players
                .sort((a, b) => b.score - a.score)
                .map(p => `<span style="color:${game.players.length <= 6 ? p.color : 'inherit'}">${escapeHtml(p.name || 'Player')} ${p.score}</span>`)
                .join(', ');
              return `
                <div class="past-game-item" data-game-id="${game.id}">
                  <div class="past-game-info">
                    <div class="past-game-name">${escapeHtml(game.name)}</div>
                    <div class="past-game-meta">${dateStr} · ${players}</div>
                  </div>
                  <button class="past-game-menu-btn" data-game-id="${game.id}">···</button>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }

    // Close button
    overlay.querySelector('.past-games-close').addEventListener('click', () => overlay.remove());

    // Click outside to close
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });

    // Handle game item clicks (load) and menu clicks
    overlay.addEventListener('click', (e) => {
      const menuBtn = e.target.closest('.past-game-menu-btn');
      if (menuBtn) {
        e.stopPropagation();
        showGameMenu(menuBtn.dataset.gameId, menuBtn, overlay);
        return;
      }

      const item = e.target.closest('.past-game-item');
      if (item) {
        const gameId = item.dataset.gameId;
        overlay.remove();
        loadGame(gameId);
      }
    });

    document.getElementById('app').appendChild(overlay);
  }

  function showGameMenu(gameId, anchor, parentOverlay) {
    // Remove any existing menu
    const existing = document.querySelector('.past-game-popup-menu');
    if (existing) { existing.remove(); return; }

    const menu = document.createElement('div');
    menu.className = 'past-game-popup-menu';
    menu.innerHTML = `
      <button class="popup-menu-item" data-action="load">Load Game</button>
      <button class="popup-menu-item delete" data-action="delete">Delete</button>
    `;

    menu.addEventListener('click', (e) => {
      const action = e.target.dataset.action;
      if (action === 'load') {
        parentOverlay.remove();
        loadGame(gameId);
      } else if (action === 'delete') {
        deleteGame(gameId);
        parentOverlay.remove();
        showPastGames(); // Re-render
      }
      menu.remove();
    });

    // Position near the anchor
    const rect = anchor.getBoundingClientRect();
    menu.style.position = 'fixed';
    menu.style.top = `${rect.bottom + 4}px`;
    menu.style.right = `${window.innerWidth - rect.right}px`;

    document.getElementById('app').appendChild(menu);

    // Close on outside click
    setTimeout(() => {
      const closeMenu = (e) => {
        if (!menu.contains(e.target)) {
          menu.remove();
          document.removeEventListener('click', closeMenu);
        }
      };
      document.addEventListener('click', closeMenu);
    }, 0);
  }

  // Sort/Unsort players
  function toggleSort() {
    if (state.players.length < 2) return;

    pushUndo();

    if (state.sortMode === 'none') {
      // Sort high to low
      state.players.sort((a, b) => b.score - a.score);
      state.sortMode = 'desc';
    } else if (state.sortMode === 'desc') {
      // Sort low to high
      state.players.sort((a, b) => a.score - b.score);
      state.sortMode = 'asc';
    } else {
      // Unsort - restore original order
      const playerMap = new Map(state.players.map(p => [p.id, p]));
      state.players = state.originalOrder
        .filter(id => playerMap.has(id))
        .map(id => playerMap.get(id));
      state.sortMode = 'none';
    }

    saveState();
    render();
    updateSortButton();

    // Play ta-dah sound and animate after render
    playSortSound();
    animateSort();
    haptic('success');
  }

  // Animate sort with staggered slide-in
  function animateSort() {
    // After render, animate each row
    requestAnimationFrame(() => {
      const rows = playerList.querySelectorAll('.player-row');
      rows.forEach((row, i) => {
        row.style.opacity = '0';
        row.style.transform = 'translateX(-30px)';
        row.style.transition = 'none';

        requestAnimationFrame(() => {
          row.style.transition = `opacity 0.3s ease ${i * 0.05}s, transform 0.3s ease ${i * 0.05}s`;
          row.style.opacity = '1';
          row.style.transform = 'translateX(0)';
        });
      });
    });
  }

  function updateSortButton() {
    const label = btnSort.querySelector('.sort-label');
    if (label) {
      const labels = { none: 'Sort', desc: 'Sort ↑', asc: 'Unsort' };
      label.textContent = labels[state.sortMode];
    }
  }

  // Trash Talk
  let lastTrashTalk = '';
  let trashTalkTimeout = null;

  const TRASH_TALK = {
    // {leader} = 1st place, {last} = last place, {second} = 2nd place, {random} = random player
    leader: [
      "{leader} is absolutely cooking right now",
      "Somebody stop {leader}",
      "{leader} came to play today",
      "Must be nice being {leader}",
      "{leader} woke up and chose violence",
      "OK {leader}, we get it, you're good",
      "{leader} is built different apparently",
      "Everyone else is just playing for second",
      "{leader} has no chill right now",
      "The {leader} show, everyone else is a background character",
      "{leader} making it look easy",
      "Is {leader} even trying or is everyone else just bad",
    ],
    last: [
      "{last} is down bad",
      "Thoughts and prayers for {last}",
      "{last} out here catching strays",
      "It's not too late {last}... actually it might be",
      "{last}'s strategy is bold. Unclear, but bold",
      "We're all rooting for you {last}. Kind of",
      "{last} providing the comic relief",
      "At least {last} is having fun... right?",
      "{last} bringing a participation trophy energy",
      "Somebody check on {last}",
      "{last} is just building character at this point",
      "{last} down there inventing new ways to lose",
    ],
    rivalry: [
      "{leader} vs {second} is getting spicy",
      "{second} breathing down {leader}'s neck",
      "The gap between {leader} and {second} is getting personal",
      "{second} is NOT giving up on {leader}",
      "This {leader} vs {second} beef is real",
    ],
    tied: [
      "{p1} and {p2} are deadlocked. Someone do something",
      "Tie game between {p1} and {p2}. The tension is thick",
      "{p1} and {p2} refuse to let the other win",
      "{p1} = {p2}. Math checks out, drama doesn't",
    ],
    blowout: [
      "This is getting uncomfortable for everyone except {leader}",
      "Maybe we should start a new game... for {last}'s sake",
      "Mercy rule? Anyone?",
      "{leader} is farming points at this point",
      "This stopped being competitive a while ago",
      "There are closer elections than this game",
    ],
    comeback: [
      "{player} is heating up",
      "Wait... {player} is making moves",
      "{player} just shifted the vibe",
      "Don't look now but {player} has entered the chat",
    ],
    allTied: [
      "Everyone's tied. This is either very balanced or very boring",
      "Dead heat across the board. Someone make a move",
      "All tied up. The suspense is killing nobody",
    ],
    early: [
      "It's still early... anything can happen",
      "Game's just getting started. Trash talk loading...",
      "Warming up the roasts, check back soon",
    ],
    zero: [
      "Somebody score already, this is painful",
      "A game of zeros. Truly inspiring stuff",
      "We'll wait...",
    ],
  };

  function getTrashTalk() {
    if (state.players.length < 2) return null;

    const sorted = [...state.players].sort((a, b) => b.score - a.score);
    const leader = sorted[0];
    const second = sorted[1];
    const last = sorted[sorted.length - 1];
    const allScoresZero = sorted.every(p => p.score === 0);
    const allTied = sorted.every(p => p.score === sorted[0].score);
    const maxScore = leader.score;
    const minScore = last.score;
    const gap = maxScore - minScore;
    const leaderSecondGap = leader.score - second.score;

    const name = (p) => p.name || `Player ${state.players.findIndex(pl => pl.id === p.id) + 1}`;

    // All scores zero
    if (allScoresZero) {
      return pick(TRASH_TALK.zero, {});
    }

    // All tied (non-zero)
    if (allTied) {
      return pick(TRASH_TALK.allTied, {});
    }

    // Build weighted pool based on game state
    const pool = [];

    // Early game (all scores under 5)
    if (maxScore > 0 && maxScore <= 5) {
      pool.push(...TRASH_TALK.early.map(t => ({ t, w: 2 })));
    }

    // Leader lines
    pool.push(...TRASH_TALK.leader.map(t => ({ t, w: 3 })));

    // Last place lines
    if (last.id !== leader.id) {
      pool.push(...TRASH_TALK.last.map(t => ({ t, w: 3 })));
    }

    // Rivalry (close between 1st and 2nd)
    if (leaderSecondGap <= 3 && leaderSecondGap >= 0 && maxScore > 0) {
      pool.push(...TRASH_TALK.rivalry.map(t => ({ t, w: 5 })));
    }

    // Tied at top
    if (leader.score === second.score && maxScore > 0) {
      pool.push(...TRASH_TALK.tied.map(t => ({ t, w: 5 })));
    }

    // Blowout (leader ahead by 2x second's score or more, and meaningful scores)
    if (maxScore > 5 && leaderSecondGap > maxScore * 0.5) {
      pool.push(...TRASH_TALK.blowout.map(t => ({ t, w: 4 })));
    }

    if (pool.length === 0) {
      pool.push(...TRASH_TALK.leader.map(t => ({ t, w: 1 })));
    }

    // Weighted random pick
    const totalWeight = pool.reduce((sum, item) => sum + item.w, 0);
    let r = Math.random() * totalWeight;
    let template = pool[0].t;
    for (const item of pool) {
      r -= item.w;
      if (r <= 0) { template = item.t; break; }
    }

    return template
      .replace(/\{leader\}/g, name(leader))
      .replace(/\{second\}/g, name(second))
      .replace(/\{last\}/g, name(last))
      .replace(/\{p1\}/g, name(leader))
      .replace(/\{p2\}/g, name(second))
      .replace(/\{random\}/g, name(sorted[Math.floor(Math.random() * sorted.length)]))
      .replace(/\{player\}/g, name(sorted[Math.floor(Math.random() * sorted.length)]));
  }

  function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function updateTrashTalk() {
    if (state.players.length < 2) {
      trashTalkEl.hidden = true;
      return;
    }

    const line = getTrashTalk();
    if (!line || line === lastTrashTalk) {
      // Try once more to avoid repeats
      const retry = getTrashTalk();
      if (retry && retry !== lastTrashTalk) {
        lastTrashTalk = retry;
      } else if (line) {
        lastTrashTalk = line;
      } else {
        trashTalkEl.hidden = true;
        return;
      }
    } else {
      lastTrashTalk = line;
    }

    trashTalkEl.hidden = false;
    // Re-trigger animation
    trashTalkText.style.animation = 'none';
    void trashTalkText.offsetWidth;
    trashTalkText.style.animation = '';
    trashTalkText.textContent = lastTrashTalk;
  }

  function scheduleTrashTalk() {
    if (trashTalkTimeout) clearTimeout(trashTalkTimeout);
    trashTalkTimeout = setTimeout(updateTrashTalk, 600);
  }

  // Sound
  function playSound() {
    if (!state.soundEnabled || !audioReady(playSound)) return;

    try {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.connect(gain);
      gain.connect(audioContext.destination);
      oscillator.frequency.value = 880;
      oscillator.type = 'sine';
      gain.gain.setValueAtTime(0.3, audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 0.12);
      oscillator.start(audioContext.currentTime);
      oscillator.stop(audioContext.currentTime + 0.12);
    } catch (e) {
      // Sound not supported
    }
  }

  // Ta-dah sound for sort
  function playSortSound() {
    if (!state.soundEnabled || !audioReady(playSortSound)) return;

    try {
      const now = audioContext.currentTime;

      // Rising arpeggio: C5, E5, G5, C6
      const notes = [523, 659, 784, 1047];
      notes.forEach((freq, i) => {
        const osc = audioContext.createOscillator();
        const gain = audioContext.createGain();
        osc.connect(gain);
        gain.connect(audioContext.destination);
        osc.frequency.value = freq;
        osc.type = 'sine';
        const startTime = now + i * 0.08;
        gain.gain.setValueAtTime(0, startTime);
        gain.gain.linearRampToValueAtTime(0.15, startTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.2);
        osc.start(startTime);
        osc.stop(startTime + 0.25);
      });
    } catch (e) {
      // Sound not supported
    }
  }

  function toggleSound() {
    state.soundEnabled = !state.soundEnabled;
    saveState();
    updateSoundButton();
    if (state.soundEnabled) {
      ensureAudio();
      playSound();
    }
  }

  // Haptic feedback
  function haptic(style = 'light') {
    if (!navigator.vibrate) return;
    try {
      switch (style) {
        case 'light':
          navigator.vibrate(10);
          break;
        case 'medium':
          navigator.vibrate(20);
          break;
        case 'heavy':
          navigator.vibrate(30);
          break;
        case 'success':
          navigator.vibrate([10, 50, 20]);
          break;
        case 'warning':
          navigator.vibrate([20, 30, 20, 30, 20]);
          break;
      }
    } catch (e) {
      // Haptics not supported
    }
  }

  function updateSoundButton() {
    btnSound.classList.toggle('sound-off', !state.soundEnabled);
  }

  function updateIncrementLabel() {
    if (incrementLabel) {
      incrementLabel.textContent = `±${state.increment}`;
    }
  }

  // Toast notifications
  function showToast(message, options = {}) {
    const { showUndo = false, duration = 3000, onUndo = null } = options;

    // Clear existing toast
    if (currentToast) {
      currentToast.remove();
      clearTimeout(toastTimeout);
    }

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.innerHTML = `
      <span>${escapeHtml(message)}</span>
      ${showUndo ? '<button class="toast-undo-btn">Undo</button>' : ''}
    `;

    if (showUndo && onUndo) {
      toast.querySelector('.toast-undo-btn').addEventListener('click', () => {
        onUndo();
        hideToast(toast);
      });
    }

    toastContainer.appendChild(toast);
    currentToast = toast;

    toastTimeout = setTimeout(() => hideToast(toast), duration);

    return toast;
  }

  function hideToast(toast) {
    if (!toast || !toast.parentNode) return;
    toast.classList.add('hiding');
    setTimeout(() => {
      if (toast.parentNode) toast.remove();
      if (currentToast === toast) currentToast = null;
    }, 200);
  }

  // Edit modal
  function openEditModal(playerId, isNewPlayer = false) {
    editingPlayerId = playerId;
    const player = state.players.find(p => p.id === playerId);
    if (!player) return;

    // Clear before showing: clearing inside the focus timeout below erased
    // anything typed or pasted in the first 100ms.
    const isUnnamed = isNewPlayer || !player.name;
    editNameInput.value = isUnnamed ? '' : player.name;
    if (isUnnamed) {
      editNameInput.placeholder = `Player ${state.players.findIndex(p => p.id === playerId) + 1}`;
    }
    updateColorPickerSelection(player.color);
    editModal.hidden = false;

    // Focus and show keyboard - use longer delay for Safari iOS
    setTimeout(() => {
      editNameInput.focus();
      // Existing names are selected so typing replaces them
      if (!isUnnamed) {
        editNameInput.select();
      }
    }, 100);
  }

  function closeEditModal() {
    // Auto-save name on close
    if (editingPlayerId) {
      const name = editNameInput.value.trim();
      const playerIndex = state.players.findIndex(p => p.id === editingPlayerId);
      const finalName = name || `Player ${playerIndex + 1}`;
      updatePlayer(editingPlayerId, { name: finalName });
    }
    editModal.hidden = true;
    editingPlayerId = null;
  }

  function confirmEdit() {
    if (!editingPlayerId) return;
    const name = editNameInput.value.trim();
    const playerIndex = state.players.findIndex(p => p.id === editingPlayerId);
    const finalName = name || `Player ${playerIndex + 1}`;
    updatePlayer(editingPlayerId, { name: finalName });
    editModal.hidden = true;
    editingPlayerId = null;
  }

  function selectColor(color) {
    if (!editingPlayerId) return;
    updatePlayer(editingPlayerId, { color });
    updateColorPickerSelection(color);
  }

  function updateColorPickerSelection(selectedColor) {
    colorPicker.querySelectorAll('.color-swatch').forEach(el => {
      el.classList.toggle('selected', el.dataset.color === selectedColor);
    });
  }

  // Render
  function render() {
    if (state.players.length === 0) {
      playerList.innerHTML = `
        <button class="empty-state-btn" id="empty-state-add">
          <svg viewBox="0 0 24 24" fill="currentColor">
            <path d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
          </svg>
          <span>Tap to Add Your First Player</span>
        </button>
      `;
      return;
    }

    playerList.innerHTML = state.players.map(player => {
      const deltaInfo = playerDeltas[player.id];
      const showDelta = deltaInfo && deltaInfo.delta !== 0;
      const deltaText = showDelta
        ? `${deltaInfo.baseScore} ${deltaInfo.delta >= 0 ? '+' : '−'} ${Math.abs(deltaInfo.delta)} =`
        : '';
      const displayName = player.name || `Player ${state.players.findIndex(p => p.id === player.id) + 1}`;

      return `
        <div class="player-row-wrapper" data-id="${player.id}">
          <div class="swipe-edit-bg" data-swipe-edit="${player.id}">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34c-.39-.39-1.02-.39-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>
          </div>
          <div class="player-row" data-id="${player.id}" style="background-color: ${player.color}; color: ${getTextColor(player.color)}">
            <div class="drag-handle" data-drag="${player.id}" aria-label="Drag to reorder">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M11 18c0 1.1-.9 2-2 2s-2-.9-2-2 .9-2 2-2 2 .9 2 2zm-2-8c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm6 4c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>
            </div>
            <span class="player-name">${escapeHtml(displayName)}</span>
            <div class="score-display">
              <span class="score-delta ${showDelta ? 'visible' : ''}" data-delta-id="${player.id}">${deltaText}</span>
              <span class="player-score" data-score-id="${player.id}">${player.score}</span>
            </div>
            <button class="score-btn btn-minus" data-id="${player.id}" data-delta="-1" aria-label="Decrease score">−${state.increment > 1 ? `<span class="increment-label">${state.increment}</span>` : ''}</button>
            <button class="score-btn btn-plus" data-id="${player.id}" data-delta="1" aria-label="Increase score">+${state.increment > 1 ? `<span class="increment-label">${state.increment}</span>` : ''}</button>
          </div>
          <div class="swipe-delete-bg" data-swipe-delete="${player.id}">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
          </div>
        </div>
      `;
    }).join('') + `
      <button class="add-player-btn" id="add-player-below">
        <svg viewBox="0 0 24 24" fill="currentColor">
          <path d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>
        </svg>
        <span>Add Player</span>
      </button>
    `;
    updateTrashTalk();
  }

  function renderPlayerScore(id, score, baseScore, delta) {
    const scoreEl = document.querySelector(`[data-score-id="${id}"]`);
    const deltaEl = document.querySelector(`[data-delta-id="${id}"]`);

    if (scoreEl) {
      scoreEl.textContent = score;
      scoreEl.classList.remove('bump');
      void scoreEl.offsetWidth;
      scoreEl.classList.add('bump');
    }

    if (deltaEl) {
      if (delta !== null && delta !== 0) {
        deltaEl.textContent = `${baseScore} ${delta >= 0 ? '+' : '−'} ${Math.abs(delta)} =`;
        deltaEl.classList.add('visible');
      } else {
        deltaEl.classList.remove('visible');
      }
    }
  }

  function renderColorPicker() {
    colorPicker.innerHTML = COLORS.map(color => `
      <button class="color-swatch" data-color="${color}" style="background-color: ${color}" aria-label="Select color"></button>
    `).join('');
  }

  function getTextColor(bgColor) {
    const hex = bgColor.replace('#', '');
    const r = parseInt(hex.substr(0, 2), 16);
    const g = parseInt(hex.substr(2, 2), 16);
    const b = parseInt(hex.substr(4, 2), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.5 ? '#000000' : '#FFFFFF';
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // Long press handling
  function startLongPress(id, delta) {
    wasLongPress = false;
    let count = 0;
    let delay = 150;

    longPressTimer = setTimeout(() => {
      wasLongPress = true;
      // Push undo at start of long press
      if (!playerDeltas[id]) {
        pushUndo();
      }
      longPressInterval = setInterval(() => {
        changeScore(id, delta, true);
        count++;
        if (count > 10 && delay > 50) {
          clearInterval(longPressInterval);
          delay = 50;
          longPressInterval = setInterval(() => changeScore(id, delta, true), delay);
        }
      }, delay);
    }, 300);
  }

  function stopLongPress() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    if (longPressInterval) {
      clearInterval(longPressInterval);
      longPressInterval = null;
    }
  }

  // Event bindings
  function bindEvents() {
    btnAddPlayer.addEventListener('click', addPlayer);
    btnUndo.addEventListener('click', undo);
    btnEndGame.addEventListener('click', endGame);
    btnReset.addEventListener('click', resetScores);
    btnNewGame.addEventListener('click', newGame);
    btnSort.addEventListener('click', toggleSort);
    btnSound.addEventListener('click', toggleSound);
    btnIncrement.addEventListener('click', showIncrementPicker);

    // Player list - handle clicks (edit via swipe, not tap)
    playerList.addEventListener('click', (e) => {
      // Handle empty state button
      const emptyBtn = e.target.closest('.empty-state-btn');
      if (emptyBtn) {
        addPlayer();
        return;
      }

      // Handle add player button below list
      const addBelowBtn = e.target.closest('.add-player-btn');
      if (addBelowBtn) {
        addPlayer();
        return;
      }

      const scoreBtn = e.target.closest('.score-btn');
      if (scoreBtn) {
        e.stopPropagation();
        return;
      }

      const dragHandle = e.target.closest('.drag-handle');
      if (dragHandle) {
        e.stopPropagation();
        return;
      }
    });

    // Score buttons - handle both mouse and touch
    playerList.addEventListener('mousedown', handleScoreButtonDown);
    playerList.addEventListener('touchstart', handleScoreButtonDown, { passive: false });

    // Swipe to delete
    playerList.addEventListener('touchstart', handleSwipeStart, { passive: true });
    playerList.addEventListener('touchmove', handleSwipeMove, { passive: true });
    playerList.addEventListener('touchend', handleSwipeEnd, { passive: true });

    // Drag to reorder
    playerList.addEventListener('touchstart', handleDragStart, { passive: false });
    playerList.addEventListener('touchmove', handleDragMove, { passive: false });
    playerList.addEventListener('touchend', handleDragEnd, { passive: true });
    playerList.addEventListener('mousedown', handleDragStart);
    document.addEventListener('mousemove', handleDragMove);
    document.addEventListener('mouseup', handleDragEnd);

    document.addEventListener('mouseup', handleScoreButtonUp);
    document.addEventListener('touchend', handleScoreButtonUp);
    document.addEventListener('touchcancel', handleScoreButtonCancel);

    // Edit modal
    btnDeletePlayer.addEventListener('click', () => {
      if (editingPlayerId) removePlayer(editingPlayerId);
    });

    btnConfirmEdit.addEventListener('click', confirmEdit);

    editNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') confirmEdit();
      if (e.key === 'Escape') closeEditModal();
    });

    colorPicker.addEventListener('click', (e) => {
      const swatch = e.target.closest('.color-swatch');
      if (swatch) selectColor(swatch.dataset.color);
    });

    editModal.addEventListener('click', (e) => {
      if (e.target === editModal) closeEditModal();
    });

    // Prevent double-tap zoom
    let lastTap = 0;
    document.addEventListener('touchend', (e) => {
      const now = Date.now();
      if (now - lastTap < 300) {
        e.preventDefault();
      }
      lastTap = now;
    }, { passive: false });
  }

  let activeButtonId = null;
  let activeButtonDelta = null;

  function handleScoreButtonDown(e) {
    const btn = e.target.closest('.score-btn');
    if (!btn) return;

    e.preventDefault(); // Prevent click event from also firing
    activeButtonId = btn.dataset.id;
    activeButtonDelta = parseInt(btn.dataset.delta, 10);
    startLongPress(activeButtonId, activeButtonDelta);
  }

  function handleScoreButtonUp(e) {
    const savedWasLongPress = wasLongPress;
    const savedId = activeButtonId;
    const savedDelta = activeButtonDelta;

    stopLongPress();

    if (!savedId) return;

    // Only trigger single increment if we didn't do a long press
    if (!savedWasLongPress) {
      changeScore(savedId, savedDelta, false);
    }

    activeButtonId = null;
    activeButtonDelta = null;
    wasLongPress = false;
  }

  function handleScoreButtonCancel() {
    stopLongPress();
    activeButtonId = null;
    activeButtonDelta = null;
    wasLongPress = false;
  }

  // Swipe to delete (left) or edit (right)
  // iOS edge protection: ignore swipes starting within 25px of screen edges
  const EDGE_THRESHOLD = 25;

  function handleSwipeStart(e) {
    const row = e.target.closest('.player-row');
    if (!row || e.target.closest('.score-btn') || e.target.closest('.drag-handle')) return;

    const touch = e.touches ? e.touches[0] : e;

    // Prevent conflict with iOS back/forward swipe gestures
    if (touch.clientX < EDGE_THRESHOLD || touch.clientX > window.innerWidth - EDGE_THRESHOLD) {
      return;
    }

    swipeStartX = touch.clientX;
    swipeStartY = touch.clientY;
    swipeRow = row.closest('.player-row-wrapper');
    swipeStartTime = Date.now();
    swipeDirection = null;
  }

  function handleSwipeMove(e) {
    if (!swipeRow || swipeStartX === null) return;

    const touch = e.touches ? e.touches[0] : e;
    const deltaX = touch.clientX - swipeStartX;
    const deltaY = touch.clientY - swipeStartY;

    // If more vertical than horizontal, cancel swipe
    if (Math.abs(deltaY) > Math.abs(deltaX) && Math.abs(deltaY) > 10) {
      snapBackRow();
      resetSwipe();
      return;
    }

    // Determine swipe direction once we have enough movement
    if (swipeDirection === null && Math.abs(deltaX) > 10) {
      swipeDirection = deltaX > 0 ? 'right' : 'left';
    }

    const playerRow = swipeRow.querySelector('.player-row');
    if (playerRow) {
      if (swipeDirection === 'left') {
        // Left swipe for delete - limit to -120px
        const swipeAmount = Math.max(deltaX, -120);
        playerRow.style.transform = `translateX(${swipeAmount}px)`;
      } else if (swipeDirection === 'right') {
        // Right swipe for edit - limit to 120px
        const swipeAmount = Math.min(deltaX, 120);
        playerRow.style.transform = `translateX(${swipeAmount}px)`;
      }
      playerRow.style.transition = 'none';
    }
  }

  function handleSwipeEnd(e) {
    if (!swipeRow || swipeStartX === null) return;

    const playerRow = swipeRow.querySelector('.player-row');
    if (!playerRow) {
      resetSwipe();
      return;
    }

    const touch = e.changedTouches ? e.changedTouches[0] : e;
    const deltaX = touch.clientX - swipeStartX;
    const velocity = Math.abs(deltaX) / (Date.now() - swipeStartTime);
    const playerId = swipeRow.dataset.id;

    // Left swipe - delete (instant with undo toast)
    if (swipeDirection === 'left' && (deltaX < -80 || (deltaX < -40 && velocity > 0.5))) {
      playerRow.style.transition = 'transform 0.2s ease-out';
      playerRow.style.transform = 'translateX(-100%)';

      const player = state.players.find(p => p.id === playerId);
      const playerName = player ? (player.name || 'player') : 'player';

      setTimeout(() => {
        pushUndo();
        state.players = state.players.filter(p => p.id !== playerId);
        state.originalOrder = state.originalOrder.filter(pid => pid !== playerId);
        delete playerDeltas[playerId];
        saveState();
        render();
        haptic('warning');

        showToast(`Deleted ${playerName}`, {
          showUndo: true,
          duration: 4000,
          onUndo: () => {
            undo();
            showToast('Restored');
          }
        });
      }, 200);
    }
    // Right swipe - edit
    else if (swipeDirection === 'right' && (deltaX > 80 || (deltaX > 40 && velocity > 0.5))) {
      playerRow.style.transition = 'transform 0.2s ease-out';
      playerRow.style.transform = 'translateX(0)';
      haptic('medium');
      openEditModal(playerId, false);
    }
    // Not enough to trigger action - snap back
    else {
      playerRow.style.transition = 'transform 0.2s ease-out';
      playerRow.style.transform = 'translateX(0)';
    }

    resetSwipe();
  }

  function snapBackRow() {
    if (swipeRow) {
      const playerRow = swipeRow.querySelector('.player-row');
      if (playerRow) {
        playerRow.style.transition = 'transform 0.2s ease-out';
        playerRow.style.transform = 'translateX(0)';
      }
    }
  }

  function resetSwipe() {
    swipeStartX = null;
    swipeStartY = null;
    swipeRow = null;
    swipeStartTime = null;
    swipeDirection = null;
  }

  // Drag to reorder
  function handleDragStart(e) {
    const handle = e.target.closest('.drag-handle');
    if (!handle) return;

    e.preventDefault();
    const playerId = handle.dataset.drag;
    const wrapper = handle.closest('.player-row-wrapper');
    if (!wrapper) return;

    draggedPlayer = playerId;
    const touch = e.touches ? e.touches[0] : e;
    dragStartY = touch.clientY;

    wrapper.classList.add('dragging');
    haptic('medium');

    // Store original positions
    const wrappers = playerList.querySelectorAll('.player-row-wrapper');
    wrappers.forEach(w => {
      const rect = w.getBoundingClientRect();
      w.dataset.originalTop = rect.top;
    });
  }

  function handleDragMove(e) {
    if (!draggedPlayer) return;

    e.preventDefault();
    const touch = e.touches ? e.touches[0] : e;
    const currentY = touch.clientY;
    const deltaY = currentY - dragStartY;

    const draggedWrapper = playerList.querySelector(`.player-row-wrapper[data-id="${draggedPlayer}"]`);
    if (!draggedWrapper) return;

    draggedWrapper.style.transform = `translateY(${deltaY}px)`;
    draggedWrapper.style.zIndex = '100';

    // Find which position we're over
    const wrappers = Array.from(playerList.querySelectorAll('.player-row-wrapper'));
    const draggedIndex = wrappers.findIndex(w => w.dataset.id === draggedPlayer);
    const draggedRect = draggedWrapper.getBoundingClientRect();
    const draggedCenter = draggedRect.top + draggedRect.height / 2;

    wrappers.forEach((wrapper, i) => {
      if (wrapper.dataset.id === draggedPlayer) return;

      const rect = wrapper.getBoundingClientRect();
      const center = rect.top + rect.height / 2;

      if (i < draggedIndex && draggedCenter < center + rect.height / 2) {
        wrapper.style.transform = `translateY(${draggedRect.height}px)`;
      } else if (i > draggedIndex && draggedCenter > center - rect.height / 2) {
        wrapper.style.transform = `translateY(-${draggedRect.height}px)`;
      } else {
        wrapper.style.transform = '';
      }
      wrapper.style.transition = 'transform 0.15s ease-out';
    });
  }

  function handleDragEnd(e) {
    if (!draggedPlayer) return;

    const draggedWrapper = playerList.querySelector(`.player-row-wrapper[data-id="${draggedPlayer}"]`);
    if (!draggedWrapper) {
      resetDrag();
      return;
    }

    const draggedRect = draggedWrapper.getBoundingClientRect();
    const draggedCenter = draggedRect.top + draggedRect.height / 2;

    // Calculate new position
    const wrappers = Array.from(playerList.querySelectorAll('.player-row-wrapper'));
    const draggedIndex = state.players.findIndex(p => p.id === draggedPlayer);
    let newIndex = draggedIndex;

    wrappers.forEach((wrapper, i) => {
      if (wrapper.dataset.id === draggedPlayer) return;
      const rect = wrapper.getBoundingClientRect();
      const center = parseFloat(wrapper.dataset.originalTop) + rect.height / 2;

      if (draggedCenter < center && i < newIndex) {
        newIndex = i;
      } else if (draggedCenter > center && i >= newIndex) {
        newIndex = i;
      }
    });

    // Move player in array
    if (newIndex !== draggedIndex) {
      pushUndo();
      const [player] = state.players.splice(draggedIndex, 1);
      state.players.splice(newIndex, 0, player);

      // Update original order for unsort
      const [orderId] = state.originalOrder.splice(
        state.originalOrder.indexOf(draggedPlayer), 1
      );
      const targetId = state.players[newIndex === 0 ? 0 : newIndex - 1]?.id;
      const targetOriginalIndex = targetId ? state.originalOrder.indexOf(targetId) : -1;
      state.originalOrder.splice(
        newIndex === 0 ? 0 : targetOriginalIndex + 1, 0, orderId
      );

      state.sortMode = 'none';
      saveState();
      haptic('success');
    }

    render();
    updateSortButton();
    resetDrag();
  }

  function resetDrag() {
    const wrappers = playerList.querySelectorAll('.player-row-wrapper');
    wrappers.forEach(w => {
      w.classList.remove('dragging');
      w.style.transform = '';
      w.style.zIndex = '';
      w.style.transition = '';
    });
    draggedPlayer = null;
    dragStartY = null;
  }

  // Shake to undo
  let lastShakeTime = 0;
  let shakeThreshold = 15; // Acceleration threshold
  let lastX = null, lastY = null, lastZ = null;

  function initShakeDetection() {
    if (!window.DeviceMotionEvent) return;

    // iOS 13+ requires permission
    if (typeof DeviceMotionEvent.requestPermission === 'function') {
      // Will request on first user interaction
      document.addEventListener('touchstart', requestMotionPermission, { once: true });
    } else {
      window.addEventListener('devicemotion', handleDeviceMotion);
    }
  }

  function requestMotionPermission() {
    DeviceMotionEvent.requestPermission()
      .then(response => {
        if (response === 'granted') {
          window.addEventListener('devicemotion', handleDeviceMotion);
        }
      })
      .catch(console.warn);
  }

  function handleDeviceMotion(e) {
    const acc = e.accelerationIncludingGravity;
    if (!acc) return;

    const { x, y, z } = acc;

    if (lastX !== null) {
      const deltaX = Math.abs(x - lastX);
      const deltaY = Math.abs(y - lastY);
      const deltaZ = Math.abs(z - lastZ);
      const totalDelta = deltaX + deltaY + deltaZ;

      if (totalDelta > shakeThreshold) {
        const now = Date.now();
        if (now - lastShakeTime > 1000) { // Debounce: 1 second between shakes
          lastShakeTime = now;
          handleShake();
        }
      }
    }

    lastX = x;
    lastY = y;
    lastZ = z;
  }

  function handleShake() {
    // Don't undo behind an open dialog (e.g. removing the player being named)
    const dialogOpen = !editModal.hidden ||
      document.querySelector('.celebration-overlay, .game-dialog-overlay');
    if (dialogOpen) return;
    if (undoStack.length > 0) {
      haptic('medium');
      undo();
      showToast('Shake undo!');
    }
  }

  // PWA install prompt
  function initPWA() {
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      showInstallBanner();
    });
  }

  function showInstallBanner() {
    if (!deferredInstallPrompt) return;

    // Only show if not already installed and user hasn't dismissed
    if (localStorage.getItem('pwa-install-dismissed')) return;

    const banner = document.createElement('div');
    banner.className = 'install-banner';
    banner.innerHTML = `
      <span>Install Scorekeeper for quick access!</span>
      <button class="install-btn">Install</button>
      <button class="install-dismiss">✕</button>
    `;

    banner.querySelector('.install-btn').addEventListener('click', async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const { outcome } = await deferredInstallPrompt.userChoice;
        if (outcome === 'accepted') {
          haptic('success');
        }
        deferredInstallPrompt = null;
      }
      banner.remove();
    });

    banner.querySelector('.install-dismiss').addEventListener('click', () => {
      localStorage.setItem('pwa-install-dismissed', 'true');
      banner.remove();
    });

    document.body.appendChild(banner);
  }

  // Increment picker
  const INCREMENT_OPTIONS = [1, 2, 5, 10, 25, 50, 100];
  let incrementPickerEl = null;

  function showIncrementPicker() {
    if (incrementPickerEl) {
      closeIncrementPicker();
      return;
    }

    incrementPickerEl = document.createElement('div');
    incrementPickerEl.className = 'increment-picker';
    incrementPickerEl.innerHTML = `
      <div class="increment-picker-label">Score Increment</div>
      <div class="increment-options">
        ${INCREMENT_OPTIONS.map(n => `
          <button class="increment-option ${state.increment === n ? 'selected' : ''}" data-increment="${n}">${n}</button>
        `).join('')}
      </div>
    `;

    incrementPickerEl.addEventListener('click', (e) => {
      const opt = e.target.closest('.increment-option');
      if (opt) {
        state.increment = parseInt(opt.dataset.increment, 10);
        saveState();
        render();
        updateIncrementLabel();
        closeIncrementPicker();
        haptic('light');
      }
    });

    document.getElementById('app').appendChild(incrementPickerEl);

    // Close on outside tap
    setTimeout(() => {
      document.addEventListener('click', handleIncrementOutsideClick);
    }, 0);
  }

  function handleIncrementOutsideClick(e) {
    if (incrementPickerEl && !incrementPickerEl.contains(e.target) && !e.target.closest('#btn-increment')) {
      closeIncrementPicker();
    }
  }

  function closeIncrementPicker() {
    if (incrementPickerEl) {
      incrementPickerEl.remove();
      incrementPickerEl = null;
      document.removeEventListener('click', handleIncrementOutsideClick);
    }
  }

  // Gesture hints (first-run onboarding)
  function showGestureHints() {
    if (localStorage.getItem('scorekeeper-hints-shown')) return;

    const overlay = document.createElement('div');
    overlay.className = 'gesture-hints-overlay';
    overlay.innerHTML = `
      <h2>Quick Tips</h2>
      <div class="gesture-hint">
        <div class="gesture-hint-icon" style="background:#0074D9">→</div>
        <div class="gesture-hint-text">
          <strong>Swipe Right</strong>
          Edit player name & color
        </div>
      </div>
      <div class="gesture-hint">
        <div class="gesture-hint-icon" style="background:#dc3545">←</div>
        <div class="gesture-hint-text">
          <strong>Swipe Left</strong>
          Delete a player
        </div>
      </div>
      <div class="gesture-hint">
        <div class="gesture-hint-icon" style="background:#555">⋮⋮</div>
        <div class="gesture-hint-text">
          <strong>Drag Handle</strong>
          Hold & drag to reorder
        </div>
      </div>
      <div class="gesture-hint">
        <div class="gesture-hint-icon" style="background:#555">📳</div>
        <div class="gesture-hint-text">
          <strong>Shake Phone</strong>
          Undo last action
        </div>
      </div>
      <div class="gesture-hint">
        <div class="gesture-hint-icon" style="background:#555">⏱</div>
        <div class="gesture-hint-text">
          <strong>Hold +/−</strong>
          Rapid score change
        </div>
      </div>
      <button class="gesture-hints-dismiss">Got it</button>
    `;

    overlay.querySelector('.gesture-hints-dismiss').addEventListener('click', () => {
      overlay.style.animation = 'none';
      overlay.style.opacity = '0';
      overlay.style.transition = 'opacity 0.2s';
      setTimeout(() => overlay.remove(), 200);
      localStorage.setItem('scorekeeper-hints-shown', 'true');
    });

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.querySelector('.gesture-hints-dismiss').click();
      }
    });

    document.body.appendChild(overlay);
  }

  // Start app
  init();
  initPWA();
  initShakeDetection();
})();
