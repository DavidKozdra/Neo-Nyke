// controller.js — UI controller factory.

export function createUIController(view) {
    const UIManagerCtor = window.KozEngine?.UI?.uiManager?.UIManager || window.UIManager || null;
    const manager = typeof UIManagerCtor === 'function' ? new UIManagerCtor({ autoRuntimeInit: false }) : null;
    const DialogueManagerCtor = Neo.KozDialogueApi.TypewriterDialogueManager || window.TypewriterDialogueManager || null;
    const WorldSpeechBubbleCtor = Neo.KozWorldSpeechApi.WorldSpeechBubbleManager || window.WorldSpeechBubbleManager || null;
    const dialogueRuntime = typeof DialogueManagerCtor === 'function'
      ? new DialogueManagerCtor({
        gameStateManager: Neo.gameStateManager,
        defaultSpeaker: 'GOD',
        typeSpeed: 0.028,
        autoAdvanceDelay: 1.35,
        autoUpdate: true,
        autoAdvanceEnabled: () => window.NeoSettings?.shouldAutoAdvanceCutscenes?.() === true,
        onCharRevealed: () => Neo.playSfx?.('dialogue'),
        onOpen: () => {
          Neo.clearGameplayInput();
          Neo.beginDialogueMusic?.();
        },
        onClose: () => {
          Neo.clearGameplayInput();
          Neo.endDialogueMusic?.();
        },
      })
      : null;
    const worldSpeechRuntime = typeof WorldSpeechBubbleCtor === 'function'
      ? new WorldSpeechBubbleCtor({ typeSpeed: 0.024, holdTime: 1.55, maxBubbles: 8 })
      : null;
    let menuBound = false;
    let restartBound = false;
    let activeState = 'menu';
    let hudUpdateHook = null;
    let challengePanelOpen = false;
    let runHistoryOpen = false;
    let syncSandboxPanelFieldsHook = null;
    let syncCustomCharacterPanelFieldsHook = null;
    let activeCustomBuilderStep = 1;
    let selectedCarouselKey = '';
    let characterPage = 0;
    let programmaticCarouselScrollUntil = 0;
    let runHistoryPage = 0;
    let runHistoryEntries = [];
    let runHistoryModeFilter = 'all';
    let selectedRunHistoryId = '';
    let activeRunHistoryTab = 'stats';
    let tutorialBannerCache = { open: null, text: null, hint: null, prevDisabled: null, nextDisabled: null };
    let objectiveEntriesCache = [];
    let objectiveTrackerVisible = false;
    let objectiveCompactMode = false;
    let objectiveExpanded = true;
    let tutorialMenuOfferVisible = false;
    let objectiveLayoutCache = null;
    let objectiveLayoutRequestSignature = '';
    let orientationPromptBound = false;
    let orientationPromptDismissed = false;
    let browserMultiplayerSession = null;
    let browserMultiplayerUnsubscribe = null;
    let browserMultiplayerGameView = null;
    let multiplayerRequestBusy = false;
    let multiplayerServiceState = 'checking';
    let multiplayerAvailabilityCheckId = 0;
    let multiplayerPublicLobbyRequestId = 0;
    let multiplayerPublicLobbyLoading = false;
    // The source stays near the other menu destinations for maintainability,
    // but at runtime Multiplayer is a true sibling page like Credits. Moving it
    // out of #start prevents main-menu sizing/visibility rules from leaking into
    // the dedicated screen.
    if (view.multiplayerPanel?.closest?.('#start')) document.body.append(view.multiplayerPanel);
    // True when the player has backed out of a live network match to the menu but
    // the session is still connected. The game view is torn down (no stray HUD),
    // yet the socket stays alive so the Multiplayer panel can offer "RETURN TO
    // GAME". While set, snapshot-driven auto-start is suppressed so a `running`
    // snapshot can't silently drag the player back into the match; only an
    // explicit resume (or a full dispose) clears it.
    let browserMultiplayerBackgrounded = false;
    try {
      orientationPromptDismissed = sessionStorage.getItem('neonyke:orientationPromptDismissed') === '1';
    } catch {
      orientationPromptDismissed = false;
    }
    const orientationPromptStates = new Set(['charselect', 'play', 'dying']);
    const dialogueRenderCache = { active: null, speaker: null, text: null, hint: null, portraitKey: null };
    const entityDialogueNodes = new Map();
    const hudRenderCache = {
      floor: null,
      level: null,
      xpText: null,
      gameTime: null,
      difficultyName: null,
      character: null,
      hpWidth: null,
      hpText: null,
      itemRaritySig: null,
      cdM: null,
      cdL: null,
      cdS: null,
      cdD: null,
      skills: { melee: null, laser: null, smash: null, dash: null },
    };
    const runHistoryPageSize = 8;

    // React to developer mode changes so UI updates live.
    function updateDeveloperModeUI(flag) {
      // The sprite editor is a permanent Credits utility now. Other developer
      // controls may still use this hook, but its launcher is no longer gated.
      view.sprEditorBtn?.classList.remove('hidden');
    }
    window.addEventListener('developer-mode-changed', (e) => updateDeveloperModeUI(!!e.detail));
    updateDeveloperModeUI(!!globalThis.developer_mode);

    function syncMultiplayerFeatureUI() {
      const enabled = globalThis.NeoNyke?.features?.isEnabled?.('multiplayer') === true;
      const serviceState = enabled ? multiplayerServiceState : 'disabled';
      const available = serviceState === 'online';
      view.multiplayerBtn?.classList.remove('hidden');
      if (view.multiplayerPanel) view.multiplayerPanel.dataset.multiplayerState = serviceState;
      if (view.multiplayerCreateRoom) view.multiplayerCreateRoom.disabled = !available || multiplayerRequestBusy;
      if (view.multiplayerJoinRoom) view.multiplayerJoinRoom.disabled = !available || multiplayerRequestBusy;
      if (view.multiplayerJoinClipboard) view.multiplayerJoinClipboard.disabled = !available || multiplayerRequestBusy;
      if (view.multiplayerRoomCode) view.multiplayerRoomCode.disabled = !available || multiplayerRequestBusy;
      if (view.multiplayerMode) view.multiplayerMode.disabled = !available || multiplayerRequestBusy;
      if (view.multiplayerVisibilityToggle) view.multiplayerVisibilityToggle.disabled = !available || multiplayerRequestBusy;
      if (view.multiplayerPublicLobbyRefresh) {
        view.multiplayerPublicLobbyRefresh.disabled = !available || multiplayerRequestBusy || multiplayerPublicLobbyLoading;
      }
      view.multiplayerPublicLobbyList?.querySelectorAll('button').forEach(button => {
        button.disabled = !available || multiplayerRequestBusy;
      });
      document.querySelectorAll('[data-multiplayer-mode-option]').forEach(button => {
        button.disabled = !available || multiplayerRequestBusy;
      });
      if (view.multiplayerDevelopmentNote) {
        view.multiplayerDevelopmentNote.textContent = serviceState === 'online'
          ? 'ONLINE'
          : serviceState === 'checking'
            ? 'CHECKING ONLINE SERVICES…'
            : serviceState === 'disabled'
              ? 'ONLINE DISABLED'
              : 'SERVER UNREACHABLE';
      }
    }

    async function refreshMultiplayerAvailability() {
      const checkId = ++multiplayerAvailabilityCheckId;
      if (globalThis.NeoNyke?.features?.isEnabled?.('multiplayer') !== true) {
        multiplayerServiceState = 'offline';
        syncMultiplayerFeatureUI();
        return false;
      }
      const Transport = globalThis.NeoNyke?.multiplayer?.CloudflareWebSocketTransport;
      if (typeof Transport !== 'function') {
        multiplayerServiceState = 'offline';
        syncMultiplayerFeatureUI();
        return false;
      }
      multiplayerServiceState = 'checking';
      syncMultiplayerFeatureUI();
      // A browser fetch can remain pending despite AbortSignal.timeout (notably
      // while a just-started local Worker finishes binding its socket). Do not
      // leave the lobby permanently disabled in that state. Time-bound the
      // actual promise too, then make one clean retry once the service has had
      // a moment to finish starting.
      const checkAvailability = async () => {
        const probe = new Transport();
        try {
          const result = await Promise.race([
            Promise.resolve(probe.checkAvailability?.({ timeoutMs: 4000 })),
            new Promise(resolve => setTimeout(() => resolve(false), 4_500)),
          ]);
          return result === true;
        } finally {
          probe.dispose?.();
        }
      };
      let available = await checkAvailability();
      if (!available) {
        await new Promise(resolve => setTimeout(resolve, 250));
        available = await checkAvailability();
      }
      if (checkId !== multiplayerAvailabilityCheckId) return multiplayerServiceState === 'online';
      multiplayerServiceState = available ? 'online' : 'offline';
      syncMultiplayerFeatureUI();
      return available;
    }

    function setMultiplayerModeChoice(mode) {
      const next = ['rival', 'boss_rush'].includes(mode) ? mode : 'coop';
      if (view.multiplayerMode) view.multiplayerMode.value = next;
      document.querySelectorAll('[data-multiplayer-mode-option]').forEach(button => {
        const active = button.dataset.multiplayerModeOption === next;
        button.classList.toggle('is-active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }

    function setMultiplayerVisibilityChoice(visibility) {
      const next = visibility === 'private' ? 'private' : 'public';
      const isPublic = next === 'public';
      if (view.multiplayerVisibilityToggle) {
        view.multiplayerVisibilityToggle.dataset.visibility = next;
        view.multiplayerVisibilityToggle.setAttribute('aria-pressed', isPublic ? 'true' : 'false');
        view.multiplayerVisibilityToggle.setAttribute('aria-label', isPublic
          ? 'Lobby visibility: Public. Activate to make private.'
          : 'Lobby visibility: Private. Activate to make public.');
        const hint = view.multiplayerVisibilityToggle.querySelector('small');
        if (hint) hint.textContent = isPublic ? 'Anyone can find and join' : 'Invite code required';
      }
      if (view.multiplayerVisibilityIcon) view.multiplayerVisibilityIcon.textContent = isPublic ? '🌐' : '🔒';
      if (view.multiplayerVisibilityLabel) view.multiplayerVisibilityLabel.textContent = isPublic ? 'PUBLIC' : 'PRIVATE';
    }

    function renderPublicLobbyList(rooms = []) {
      if (!view.multiplayerPublicLobbyList) return;
      const modeNames = { coop: 'CO-OP EXPEDITION', rival: 'RIVAL EXPEDITION', boss_rush: 'BOSS RUSH' };
      const items = rooms.map(room => {
        const item = document.createElement('div');
        item.setAttribute('role', 'listitem');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'multiplayer-public-lobby';
        button.dataset.roomCode = room.roomCode;
        button.setAttribute('aria-label', `Join public lobby ${room.roomCode}, ${room.players} of ${room.maxPlayers} players`);

        const code = document.createElement('span');
        code.className = 'multiplayer-public-lobby__code';
        code.textContent = `🌐 ${room.roomCode}`;
        const players = document.createElement('span');
        players.className = 'multiplayer-public-lobby__players';
        players.textContent = `${room.players}/${room.maxPlayers}`;
        const details = document.createElement('span');
        details.className = 'multiplayer-public-lobby__mode';
        const difficulty = String(room.difficultyKey || 'medium').replace(/_/g, ' ').toUpperCase();
        const pauseRule = room.pauseMode === 'vote' ? 'VOTE PAUSE' : 'SHARED PAUSE';
        details.textContent = `${modeNames[room.mode] || 'CO-OP EXPEDITION'} • ${difficulty} • ${pauseRule}`;
        button.append(code, players, details);
        button.addEventListener('click', () => {
          if (view.multiplayerRoomCode) view.multiplayerRoomCode.value = room.roomCode;
          void runBrowserMultiplayerAction(session => session.joinRoom(room.roomCode));
        });
        item.appendChild(button);
        return item;
      });
      view.multiplayerPublicLobbyList.replaceChildren(...items);
    }

    async function refreshPublicLobbies() {
      const requestId = ++multiplayerPublicLobbyRequestId;
      if (multiplayerServiceState !== 'online') {
        renderPublicLobbyList([]);
        if (view.multiplayerPublicLobbyStatus) view.multiplayerPublicLobbyStatus.textContent = 'Public lobbies are unavailable while the server is offline.';
        return [];
      }
      const Transport = globalThis.NeoNyke?.multiplayer?.CloudflareWebSocketTransport;
      if (typeof Transport !== 'function') return [];
      multiplayerPublicLobbyLoading = true;
      if (view.multiplayerPublicLobbyStatus) view.multiplayerPublicLobbyStatus.textContent = 'Finding public lobbies…';
      syncMultiplayerFeatureUI();
      const transport = new Transport();
      try {
        const rooms = await transport.listPublicSessions({ limit: 12 });
        if (requestId !== multiplayerPublicLobbyRequestId) return [];
        renderPublicLobbyList(rooms);
        if (view.multiplayerPublicLobbyStatus) {
          view.multiplayerPublicLobbyStatus.textContent = rooms.length
            ? `${rooms.length} public ${rooms.length === 1 ? 'lobby' : 'lobbies'} ready to join.`
            : 'No public lobbies are waiting. Create one or use an invite code.';
        }
        return rooms;
      } catch (error) {
        if (requestId !== multiplayerPublicLobbyRequestId) return [];
        renderPublicLobbyList([]);
        if (view.multiplayerPublicLobbyStatus) {
          view.multiplayerPublicLobbyStatus.textContent = error?.message || 'Could not load public lobbies.';
        }
        return [];
      } finally {
        transport.dispose?.();
        if (requestId === multiplayerPublicLobbyRequestId) {
          multiplayerPublicLobbyLoading = false;
          syncMultiplayerFeatureUI();
        }
      }
    }
    window.addEventListener('neo-feature-flags-changed', syncMultiplayerFeatureUI);
    syncMultiplayerFeatureUI();

    const MULTIPLAYER_CHARACTER_NAMES = {
      princess: 'PRINCESS',
      thorn_knight: 'THORN KNIGHT',
      metao: 'METAO',
      gelleh: 'GELLEH',
      mooggy: 'MOOGGY',
      turtle_boy: 'TURTLE BOY',
      sarge: 'SARGE',
      knave: 'KNAVE',
    };
    // Roster the authority accepts (mirrors ProtocolV1 PLAYER_CHARACTER enum).
    // Card metadata copied from the #charSelect champion panel so the lobby
    // cards look identical without sharing that panel's runtime state.
    const MULTIPLAYER_ROSTER = [
      { key: 'princess', rarity: 'princess', tag: 'princess', role: 'PRINCESS', hint: 'Easy starter' },
      { key: 'thorn_knight', rarity: 'knight', tag: 'knight', role: 'KNIGHT', hint: 'Bleed melee' },
      { key: 'metao', rarity: 'wizard', tag: 'wizard', role: 'WIZARD', hint: 'Long range' },
      { key: 'gelleh', rarity: 'god', tag: 'god', role: 'GOD', hint: 'Divine power' },
      { key: 'mooggy', rarity: 'knave', tag: 'knave', role: 'KNAVE', hint: 'Fast striker' },
      { key: 'turtle_boy', rarity: 'knight', tag: 'knight', role: 'KNIGHT', hint: 'Tanky, free laser' },
      { key: 'sarge', rarity: 'knight', tag: 'knight', role: 'KNIGHT', hint: 'Hammer brawler' },
      { key: 'knave', rarity: 'knave', tag: 'knave', role: 'KNAVE', hint: 'Fastest, fragile' },
    ];
    const MULTIPLAYER_SELECTABLE = MULTIPLAYER_ROSTER.map(entry => entry.key);
    const MULTIPLAYER_SLOT_COLORS = ['#9de9ff', '#d9a7ff', '#ffd98f', '#ff9fcf'];
    const MULTIPLAYER_MAX_SLOTS = 4;
    // The networked co-op lobby is a fully standalone overlay. It NEVER touches
    // Neo.gameMode / setGameState / #charSelect — those drive single-player and
    // split-screen local co-op, which are entirely separate from the network path.
    let coopLobbyOpen = false;
    let coopLobbyChatSignature = null;

    // Paint a hero sprite exactly the way the champion-select cards do, so the
    // lobby's copied cards render pixel-identically.
    function paintLobbyPortrait(canvas, characterKey, size = 76) {
      if (!(canvas instanceof HTMLCanvasElement)) return;
      const spriteKey = Neo.getCharacterSpriteKey?.(characterKey) || characterKey;
      const key = Neo.getPortraitSpriteKey?.(spriteKey) || spriteKey;
      if (canvas.dataset.portraitKey === key) return;
      canvas.dataset.portraitKey = key;
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      Neo.drawSpriteToCanvas?.(canvas, key, size);
    }

    function setCoopLobbyOpen(open) {
      coopLobbyOpen = !!open;
      view.coopLobby?.classList.toggle('hidden', !coopLobbyOpen);
      view.coopLobby?.setAttribute('aria-hidden', coopLobbyOpen ? 'false' : 'true');
      if (!coopLobbyOpen) {
        coopLobbyChatSignature = null;
        view.coopLobbyChatInput?.blur?.();
        if (view.coopLobbyChatInput) view.coopLobbyChatInput.value = '';
        if (view.coopLobbyChatStatus) view.coopLobbyChatStatus.textContent = '';
      }
      if (!coopLobbyOpen && coopHeroDetailSignature) {
        // Stop the dossier's move-preview loop and force a fresh render the
        // next time the lobby opens.
        coopHeroDetailSignature = '';
        Neo.MovePreview?.stop();
      }
    }

    // Reflect the authoritative lobby snapshot onto the standalone overlay.
    function renderCoopLobby(snapshot, members, localMember) {
      const inLobby = ['waiting', 'starting'].includes(snapshot.status) && !!snapshot.playerId;
      if (inLobby !== coopLobbyOpen) setCoopLobbyOpen(inLobby);
      if (!inLobby) return;

      if (view.coopLobbyRoomCode) {
        view.coopLobbyRoomCode.textContent = snapshot.roomCode || '';
      }
      const connectionNotices = Array.isArray(snapshot.connectionNotices) ? snapshot.connectionNotices : [];
      renderCoopSlots(members, snapshot.playerId);
      renderCoopActivity(connectionNotices);
      renderCoopLobbyChat(snapshot.chatMessages, members, snapshot.playerId);
      renderCoopPicker(localMember, snapshot.status);
      renderCoopHeroDetail(localMember, snapshot.status);

      if (view.coopLobbyPartyCount) {
        view.coopLobbyPartyCount.textContent = `${members.length} / ${Number(snapshot.lobbyState?.maxPlayers) || MULTIPLAYER_MAX_SLOTS}`;
      }
      const visibility = snapshot.lobbyState?.visibility === 'public' ? 'public' : 'private';
      if (view.coopLobbyVisibility) view.coopLobbyVisibility.dataset.visibility = visibility;
      if (view.coopLobbyVisibilityIcon) view.coopLobbyVisibilityIcon.textContent = visibility === 'public' ? '🌐' : '🔒';
      if (view.coopLobbyVisibilityLabel) view.coopLobbyVisibilityLabel.textContent = visibility.toUpperCase();
      const pauseMode = snapshot.lobbyState?.pauseMode === 'vote' ? 'vote' : 'shared';
      if (view.coopLobbyPauseMode) view.coopLobbyPauseMode.dataset.pauseMode = pauseMode;
      if (view.coopLobbyPauseModeState) view.coopLobbyPauseModeState.textContent = pauseMode === 'vote' ? 'ON' : 'OFF';
      if (view.coopLobbyPauseModeHint) view.coopLobbyPauseModeHint.textContent = pauseMode === 'vote'
        ? 'Majority vote required to pause or resume'
        : 'Anyone can pause or resume the party';
      if (view.coopLobbyPauseMode) {
        view.coopLobbyPauseMode.disabled = snapshot.status !== 'waiting' || !localMember;
        view.coopLobbyPauseMode.setAttribute('aria-checked', pauseMode === 'vote' ? 'true' : 'false');
      }

      const readyCount = members.filter(member => member.ready).length;
      const minPlayers = Number(snapshot.lobbyState?.minPlayers) || 2;
      if (view.coopLobbyStatus) {
        view.coopLobbyStatus.textContent = snapshot.status === 'starting'
          ? 'All players ready — entering the dungeon…'
          : members.length < minPlayers
            ? `Waiting for players (${members.length}/${minPlayers} minimum)…`
            : `${readyCount}/${members.length} ready — pick your hero, then ENTER DUNGEON.`;
      }
      if (view.coopLobbyReady) {
        const isReady = localMember?.ready === true;
        view.coopLobbyReady.textContent = isReady ? 'READY ✓' : 'READY UP';
        view.coopLobbyReady.classList.toggle('coop-lobby__ready--armed', isReady);
        view.coopLobbyReady.disabled = snapshot.status !== 'waiting' || !localMember;
      }
      const canChat = !!localMember && ['waiting', 'starting'].includes(snapshot.status);
      if (view.coopLobbyChatInput) view.coopLobbyChatInput.disabled = !canChat;
      if (view.coopLobbyChatSend) view.coopLobbyChatSend.disabled = !canChat;
    }

    function renderCoopSlots(members, localPlayerId) {
      if (!view.coopLobbySlots) return;
      const membersBySlot = new Map(members.map((member, fallbackIndex) => [
        Number.isInteger(Number(member.slotIndex)) ? Number(member.slotIndex) : fallbackIndex,
        member,
      ]));
      const slots = [];
      for (let index = 0; index < MULTIPLAYER_MAX_SLOTS; index += 1) {
        const member = membersBySlot.get(index) || null;
        const slot = document.createElement('div');
        slot.className = 'coop-slot';
        slot.setAttribute('role', 'listitem');
        slot.style.setProperty('--slot-color', MULTIPLAYER_SLOT_COLORS[index]);
        const isLocal = member && member.playerId === localPlayerId;
        slot.classList.toggle('coop-slot--empty', !member);
        slot.classList.toggle('coop-slot--local', !!isLocal);
        slot.classList.toggle('coop-slot--ready', !!member?.ready);

        const badge = document.createElement('span');
        badge.className = 'coop-slot__badge';
        badge.textContent = `P${index + 1}`;
        slot.appendChild(badge);

        if (member) {
          const art = document.createElement('canvas');
          art.className = 'coop-slot__art';
          art.width = 72;
          art.height = 72;
          art.setAttribute('aria-hidden', 'true');
          slot.appendChild(art);
          paintLobbyPortrait(art, member.characterKey || 'thorn_knight');

          const meta = document.createElement('div');
          meta.className = 'coop-slot__meta';
          const name = document.createElement('span');
          name.className = 'coop-slot__name';
          name.textContent = `${member.displayName || `Player ${index + 1}`}${isLocal ? ' (YOU)' : ''}`;
          const hero = document.createElement('span');
          hero.className = 'coop-slot__hero';
          hero.textContent = MULTIPLAYER_CHARACTER_NAMES[member.characterKey] || 'HERO';
          const status = document.createElement('span');
          status.className = 'coop-slot__status';
          status.textContent = member.ready ? 'READY ✓' : 'SELECTING HERO';
          meta.append(name, hero, status);
          slot.appendChild(meta);
        } else {
          const empty = document.createElement('span');
          empty.className = 'coop-slot__empty-label';
          empty.textContent = 'OPEN SLOT';
          slot.appendChild(empty);
        }
        slots.push(slot);
      }
      view.coopLobbySlots.replaceChildren(...slots);
    }

    function renderCoopActivity(notices = []) {
      if (!view.coopLobbyActivity) return;
      const label = document.createElement('span');
      label.className = 'coop-lobby__activity-label';
      label.textContent = 'LOBBY ACTIVITY';
      const recent = notices.slice(-3);
      if (!recent.length) {
        const empty = document.createElement('div');
        empty.className = 'coop-lobby__activity-empty';
        empty.textContent = 'No recent activity';
        view.coopLobbyActivity.replaceChildren(label, empty);
        return;
      }
      const rows = recent.map(notice => {
        const row = document.createElement('div');
        row.className = 'coop-lobby__activity-item';
        row.dataset.kind = notice.kind || 'disconnected';
        row.textContent = String(notice.message || 'Party connection changed.');
        return row;
      });
      view.coopLobbyActivity.replaceChildren(label, ...rows);
    }

    function renderCoopLobbyChat(messages = [], members = [], localPlayerId = '') {
      if (!view.coopLobbyChatLog) return;
      const visible = (Array.isArray(messages) ? messages : []).slice(-12);
      const signature = visible.map(message => `${message.messageId}:${message.text}`).join('|');
      if (signature === coopLobbyChatSignature) return;
      coopLobbyChatSignature = signature;
      if (!visible.length) {
        const empty = document.createElement('div');
        empty.className = 'coop-lobby__chat-empty';
        empty.textContent = 'Say hello to your party.';
        view.coopLobbyChatLog.replaceChildren(empty);
        return;
      }
      const membersByPlayer = new Map(members.map(member => [member.playerId, member]));
      const rows = visible.map(message => {
        const member = membersByPlayer.get(message.playerId);
        const slotIndex = Math.max(0, Math.min(MULTIPLAYER_SLOT_COLORS.length - 1,
          Math.trunc(Number(member?.slotIndex) || 0)));
        const row = document.createElement('div');
        row.className = 'coop-lobby__chat-message';
        row.classList.toggle('coop-lobby__chat-message--local', message.playerId === localPlayerId);
        row.style.setProperty('--chat-color', MULTIPLAYER_SLOT_COLORS[slotIndex]);
        const name = document.createElement('span');
        name.className = 'coop-lobby__chat-name';
        name.textContent = `${message.displayName || member?.displayName || 'Player'}: `;
        const text = document.createElement('span');
        text.textContent = String(message.text || '');
        row.append(name, text);
        return row;
      });
      view.coopLobbyChatLog.replaceChildren(...rows);
      view.coopLobbyChatLog.scrollTop = view.coopLobbyChatLog.scrollHeight;
    }

    function submitCoopLobbyChat(event) {
      event?.preventDefault?.();
      const input = view.coopLobbyChatInput;
      const text = String(input?.value || '').replace(/\s+/g, ' ').trim().slice(0, 180);
      if (!text || !browserMultiplayerSession) return;
      try {
        const sent = browserMultiplayerSession.sendChat(text);
        if (sent && input) input.value = '';
        if (view.coopLobbyChatStatus) view.coopLobbyChatStatus.textContent = '';
        input?.focus?.({ preventScroll: true });
      } catch (error) {
        if (view.coopLobbyChatStatus) {
          view.coopLobbyChatStatus.textContent = error?.message || 'Could not send that message.';
        }
      }
    }

    // ── Shared hero dossier ─────────────────────────────────────────────
    // Fills a .hero-detail-panel container with a character's full dossier:
    // portrait, stats, starting inventory, abilities with selectable
    // alt-kit options, and the hover readout with its live move preview.
    // Used by the single-player champion select and the networked co-op
    // lobby; callers differ only in where kit choices are stored and what
    // clicking a kit option does.
    function renderHeroDetailPanel(detail, selected, options = {}) {
      const disp = Neo.HERO_DISPLAY[selected] || (Neo.isCustomCharacterKey?.(selected) ? Neo.HERO_DISPLAY.custom_character : null);
      // The rebuild below replaces the move-preview canvas, so kill its
      // animation loop first; the readout seeding restarts it.
      Neo.MovePreview?.stop();
      if (!detail || !disp) return false;
      const getKitChoice = options.getKitChoice || (slot => Neo.getKitChoice(selected, slot));
      const onKitSelect = options.onKitSelect || ((slot, moveKey) => {
        Neo.setKitChoice?.(selected, slot, moveKey);
        Neo.updateCharacterSelectionUI?.();
      });
      const kitLocked = options.kitLocked === true;
      const STAT_ICON_KEYS = { HP: 'hp', DMG: 'attack', MOVE: 'speed', AOE: 'range' };
      const statsHtml = Neo.getCharacterDisplayStats(selected).map(s =>
        `<div class="char-stat-row" title="${Neo.escapeHtml(`${s.label}: ${s.value} — ${s.description}`)}"><canvas class="char-stat-icon" data-inv-ui-icon="${Neo.escapeHtml(STAT_ICON_KEYS[s.label] || 'crit')}" width="24" height="24" aria-hidden="true"></canvas><span class="stat-label">${Neo.escapeHtml(s.label)}</span><span class="stat-value">${Neo.escapeHtml(s.value)}</span>` +
        `<div class="stat-bar" role="meter" aria-label="${Neo.escapeHtml(`${s.label} ${s.value}`)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${s.pct}"><div class="stat-fill" style="width:${s.pct}%;background:${s.color}"></div></div></div>`
      ).join('');
      const defaultMoves = Neo.getDefaultMovesForCharacter(selected);
      const defaultWeapon = Neo.getDefaultWeaponForCharacter(selected);
      const slots = ['melee', 'laser', 'smash', 'dash'];
      const hasLoadoutChoices = slots.some(slot =>
        !(slot === 'melee' && defaultWeapon) && (Neo.KIT_ALTERNATIVES?.[selected]?.[slot]?.length || 0) > 1);
      // Feed the actual starting charge pool into the compact hover readout.
      // Thorn's regular Dash starts with two; Blade Filled Dash starts with one.
      const startingChargeCount = moveKey => {
        const moveDef = Neo.MOVE_DEFS[moveKey] || {};
        const fallback = Math.max(1, Number(moveDef.stackOverrides?.[selected] || moveDef.maxStacks || 1));
        return Math.max(1, Number(Neo.getMoveMaxStacks?.(moveKey, selected, null) || fallback));
      };
      const skillsHtml = slots.map(slot => {
        if (defaultMoves[slot] === null) return '';
        const slotLabel = Neo.SLOT_LABELS[slot] || Neo.titleCase(slot);
        // The melee (M1) slot is driven by the equipped weapon — characters
        // start with their signature weapon, so show that here rather than the
        // bare-hands `slash` fallback the move slot defaults to.
        if (slot === 'melee' && defaultWeapon) {
          const weaponDef = Neo.WEAPON_DEFS[defaultWeapon] || {};
          const weaponLabel = weaponDef.name || defaultWeapon || 'Unknown';
          const weaponDesc = weaponDef.description || '';
          const safeWeaponDesc = Neo.escapeHtml(weaponDesc);
          const safeWeaponName = Neo.escapeHtml(weaponLabel);
          return `<span class="hero-detail-skill-pip" tabindex="0" title="${safeWeaponDesc}" aria-label="${Neo.escapeHtml(`${slotLabel}: ${weaponLabel}. ${weaponDesc}`)}" data-skill-name="${safeWeaponName}" data-skill-desc="${safeWeaponDesc}" data-preview-slot="melee" data-preview-weapon="${Neo.escapeHtml(defaultWeapon)}">
          <canvas class="hero-detail-skill-icon" data-hero-weapon="${Neo.escapeHtml(defaultWeapon)}" width="24" height="24" aria-hidden="true"></canvas>
          <span class="hero-detail-skill-text">${Neo.escapeHtml(slotLabel)}: ${safeWeaponName}</span>
        </span>`;
        }
        const moveKey = String(defaultMoves[slot] || '');
        const moveDef = Neo.MOVE_DEFS[moveKey] || {};
        const moveLabel = moveDef.name || moveKey || 'Unknown';
        // If this character has alternative abilities for this slot, render the
        // options as a selectable row so the player can swap their kit here.
        const altOptions = Neo.KIT_ALTERNATIVES?.[selected]?.[slot];
        if (Array.isArray(altOptions) && altOptions.length > 1) {
          const chosen = getKitChoice(slot) || altOptions[0];
          const optionPips = altOptions.map(optKey => {
            const optDef = Neo.MOVE_DEFS[optKey] || {};
            const optLabel = optDef.name || optKey;
            const isSel = optKey === chosen;
            const safeDesc = Neo.escapeHtml(optDef.desc || '');
            const safeOptName = Neo.escapeHtml(optLabel);
            return `<button type="button" class="hero-detail-kit-option${isSel ? ' hero-detail-kit-option--sel' : ''}"
              data-kit-slot="${Neo.escapeHtml(slot)}" data-kit-move="${Neo.escapeHtml(optKey)}"
              data-skill-name="${safeOptName}" data-skill-desc="${safeDesc}"
              data-starting-charges="${startingChargeCount(optKey)}"
              data-preview-slot="${Neo.escapeHtml(slot)}" data-preview-move="${Neo.escapeHtml(optKey)}"
              title="${safeDesc}" aria-pressed="${isSel}"${kitLocked ? ' disabled' : ''}>
              <canvas class="hero-detail-skill-icon" data-hero-move="${Neo.escapeHtml(optKey)}" width="24" height="24" aria-hidden="true"></canvas>
              <span class="hero-detail-skill-text">${Neo.escapeHtml(optLabel)}</span>
              <span class="hero-detail-kit-state">${isSel ? 'Equipped' : kitLocked ? 'Locked' : 'Equip'}</span>
            </button>`;
          }).join('');
          return `<div class="hero-detail-skill-pip hero-detail-skill-pip--choice">
            <span class="hero-detail-skill-slot-label">${Neo.escapeHtml(slotLabel)} · ${kitLocked ? 'Loadout locked' : 'Choose one'}</span>
            <div class="hero-detail-kit-options" role="group" aria-label="${Neo.escapeHtml(slotLabel)} loadout">${optionPips}</div>
          </div>`;
        }
        const moveDesc = moveDef.desc || '';
        const safeMoveDesc = Neo.escapeHtml(moveDesc);
        const safeMoveName = Neo.escapeHtml(moveLabel);
        return `<span class="hero-detail-skill-pip" tabindex="0" title="${safeMoveDesc}" aria-label="${Neo.escapeHtml(`${slotLabel}: ${moveLabel}. ${moveDesc}`)}" data-skill-name="${safeMoveName}" data-skill-desc="${safeMoveDesc}" data-starting-charges="${startingChargeCount(moveKey)}" data-preview-slot="${Neo.escapeHtml(slot)}" data-preview-move="${Neo.escapeHtml(moveKey)}">
          <canvas class="hero-detail-skill-icon" data-hero-move="${Neo.escapeHtml(moveKey)}" width="24" height="24" aria-hidden="true"></canvas>
          <span class="hero-detail-skill-text">${Neo.escapeHtml(slotLabel)}: ${safeMoveName}</span>
        </span>`;
      }).join('');
      const startingItems = getCharacterStartingItems(selected);
      if (Neo.isCustomCharacterKey?.(selected) && Neo.getCustomCharacterSettings?.(selected).active) {
        const customRelics = Neo.getCustomCharacterSettings?.(selected).starterRelics || [];
        customRelics.forEach(key => { startingItems[key] = (Number(startingItems[key]) || 0) + 1; });
      }
      const inventoryKeys = Object.keys(startingItems).filter(key => Number(startingItems[key] || 0) > 0);
      const inventoryHtml = inventoryKeys.length
        ? inventoryKeys.map(key => {
          const count = Math.max(1, Math.round(Number(startingItems[key]) || 0));
          const item = Neo.itemRegistry?.get?.(key) || Neo.ITEM_DEFS[key] || {};
          const itemName = item.name || Neo.titleCase(String(key || '').replace(/_/g, ' '));
          const countText = count > 1 ? ` x${count}` : '';
          // Tooltip parity with the death screen: description on hover/focus.
          const tooltipText = item.description || 'No item description available.';
          const safeTooltip = Neo.escapeHtml(tooltipText);
          const safeAria = Neo.escapeHtml(`${itemName}${countText}. ${tooltipText}`);
          return `<span class="hero-detail-item-pip" tabindex="0" title="${safeTooltip}" aria-label="${safeAria}" data-tooltip="${safeTooltip}">
            <canvas class="hero-detail-item-icon" data-hero-item="${Neo.escapeHtml(key)}" width="20" height="20" aria-hidden="true"></canvas>
            <span>${Neo.escapeHtml(itemName)}${Neo.escapeHtml(countText)}</span>
          </span>`;
        }).join('')
        : '<span class="hero-detail-item-empty">No starter items</span>';
      const charDef = Neo.isCustomCharacterKey?.(selected)
        ? { ...(Neo.CHARACTER_DEFS.custom_character || {}), key: selected, name: Neo.getCustomCharacterSettings?.(selected).name || 'Custom' }
        : (Neo.CHARACTER_DEFS[selected] || {});
      detail.innerHTML =
        `<div class="hero-detail-portrait"><canvas class="hero-detail-sprite" width="192" height="192" aria-hidden="true"></canvas></div>` +
        `<div class="hero-detail-head"><span class="hero-detail-name">${Neo.escapeHtml(charDef.name || selected)}</span><span class="hero-detail-archetype">${Neo.escapeHtml(getCharacterRoleLabel(selected))}</span></div>` +
        `<div class="hero-detail-stats"><div class="hero-detail-section-label">Core stats</div>${statsHtml}</div>` +
        `<div class="hero-detail-inventory"><span class="hero-detail-inventory-label">Starting Inventory</span>${inventoryHtml}</div>` +
        `<div class="hero-detail-skills"><div class="hero-detail-section-label">${hasLoadoutChoices ? 'Ability loadout' : 'Starting abilities'}</div>${skillsHtml}</div>` +
        `<div class="hero-detail-skill-readout" data-skill-readout aria-live="polite">${detail.id === 'heroDetail' ? '<div class="hero-detail-demo-label">Ability preview</div>' : ''}<canvas class="hero-detail-skill-preview" data-skill-preview aria-hidden="true"></canvas><div class="hero-detail-skill-copy"><div class="hero-detail-skill-readout-head"><span class="hero-detail-skill-readout-name" data-skill-readout-name></span><span class="hero-detail-charge-meter" data-skill-readout-charges hidden><span class="hero-detail-charge-pips" data-skill-readout-charge-pips aria-hidden="true"></span><b data-skill-readout-charge-label></b></span></div><span class="hero-detail-skill-readout-desc" data-skill-readout-desc>Hover a move to see what it does.</span></div></div>`;
      const heroDetailSpriteKey = Neo.getCharacterSpriteKey?.(selected) || selected;
      Neo.drawSpriteToCanvas(detail.querySelector('.hero-detail-portrait canvas'), Neo.getPortraitSpriteKey?.(heroDetailSpriteKey) || heroDetailSpriteKey, 168, {
        tint: Neo.isCustomCharacterKey?.(selected) && !Neo.hasCustomCharacterSprite?.(selected) ? '#83f3ff' : null,
      });
      detail.querySelectorAll('[data-hero-move]').forEach(el => {
        const move = Neo.MOVE_DEFS[el.dataset.heroMove];
        if (move) Neo.drawMoveToastIcon(el, move);
      });
      detail.querySelectorAll('[data-hero-weapon]').forEach(el => {
        const weapon = Neo.WEAPON_DEFS[el.dataset.heroWeapon];
        if (weapon) Neo.drawWeaponToastIcon(el, weapon);
      });
      Neo.drawItemIconCanvases?.(detail, 'data-hero-item');
      detail.querySelectorAll('[data-inv-ui-icon]').forEach(el => {
        Neo.drawInventoryUiIcon?.(el, el.dataset.invUiIcon);
      });
      // Alt-kit selection: clicking an option saves the choice and re-renders.
      detail.querySelectorAll('[data-kit-move]').forEach(btn => {
        btn.addEventListener('click', () => {
          if (btn.disabled) return;
          const { kitSlot, kitMove } = btn.dataset;
          onKitSelect(kitSlot, kitMove);
          // Re-rendering replaces the button. Retain keyboard focus and show
          // the newly equipped move in the preview, including mobility slots.
          const replacement = [...detail.querySelectorAll('[data-kit-move]')].find(el =>
            el.dataset.kitSlot === kitSlot && el.dataset.kitMove === kitMove);
          replacement?.focus({ preventScroll: true });
        });
      });
      // Kit move descriptions: hovering (or focusing) a move feeds its
      // description into the readout below the grid. The last-hovered move
      // stays shown — we never clear back to a placeholder on mouseout — so
      // players can read the full text after moving the cursor away.
      const readout = detail.querySelector('[data-skill-readout]');
      const readoutName = readout?.querySelector('[data-skill-readout-name]');
      const readoutDesc = readout?.querySelector('[data-skill-readout-desc]');
      const readoutCharges = readout?.querySelector('[data-skill-readout-charges]');
      const readoutChargePips = readout?.querySelector('[data-skill-readout-charge-pips]');
      const readoutChargeLabel = readout?.querySelector('[data-skill-readout-charge-label]');
      if (readout && readoutName && readoutDesc) {
        const previewCanvas = readout.querySelector('[data-skill-preview]');
        const showSkill = (el) => {
          const name = el?.dataset.skillName || '';
          const desc = el?.dataset.skillDesc || '';
          if (!name && !desc) return;
          detail.querySelectorAll('.is-previewing').forEach(pip => pip.classList.remove('is-previewing'));
          el.classList.add('is-previewing');
          readoutName.textContent = name;
          readoutDesc.textContent = desc || 'No description available.';
          const chargeCount = Math.max(0, Number(el?.dataset.startingCharges || 0));
          if (readoutCharges && readoutChargePips && readoutChargeLabel) {
            readoutCharges.hidden = chargeCount < 1;
            readoutChargePips.replaceChildren(...Array.from({ length: chargeCount }, () => {
              const pip = document.createElement('i');
              pip.className = 'hero-detail-charge-pip';
              return pip;
            }));
            readoutChargeLabel.textContent = chargeCount === 1 ? '1 CHARGE' : `${chargeCount} CHARGES`;
          }
          // Live in-game demo of the hovered move next to its description.
          // Pass the character key: the sim builds a real player from it.
          if (previewCanvas && el.dataset.previewSlot) {
            Neo.MovePreview?.show(previewCanvas, {
              heroKey: selected,
              slot: el.dataset.previewSlot,
              moveKey: el.dataset.previewMove || '',
              weaponKey: el.dataset.previewWeapon || '',
            });
          }
        };
        const pips = detail.querySelectorAll('[data-skill-desc]');
        pips.forEach(el => {
          el.addEventListener('mouseenter', () => showSkill(el));
          el.addEventListener('focus', () => showSkill(el));
          // Fixed abilities also support an explicit tap to inspect on touch.
          if (!el.hasAttribute('data-kit-move')) el.addEventListener('click', () => showSkill(el));
        });
        // Seed the readout with the selected/chosen move so the panel never
        // opens empty and re-renders (e.g. after an alt-kit swap) keep a
        // meaningful default.
        const seed = detail.querySelector('.hero-detail-kit-option--sel[data-skill-desc]')
          || pips[0];
        if (seed) showSkill(seed);
      }
      return true;
    }

    // Build the hero picker from the SAME .char-card markup the single-player
    // champion select uses, so it inherits that panel's exact look and feels
    // familiar. Only the behaviour differs: a click broadcasts a co-op pick.
    function renderCoopPicker(localMember, status) {
      if (!view.coopLobbyPicker) return;
      const locked = status !== 'waiting' || localMember?.ready === true;
      view.coopLobbyPicker.classList.toggle('coop-lobby__picker--locked', locked);
      const selectedKey = localMember?.characterKey || 'thorn_knight';
      // The hidden Knave stays out of the co-op picker until he's been found in
      // single-player, so the lobby never spoils the easter egg.
      const knaveFound = !!Neo.metaProgress?.unlockedCharacters?.includes('knave');
      const roster = MULTIPLAYER_ROSTER.filter(entry => entry.key !== 'knave' || knaveFound);
      function updateCard(card, entry) {
        const selected = entry.key === selectedKey;
        card.classList.toggle('sel', selected);
        card.setAttribute('aria-pressed', selected ? 'true' : 'false');
        card.disabled = locked;
        const name = card.querySelector('.char-card-name')?.textContent || entry.key.toUpperCase();
        const hint = card.querySelector('.char-card-hint')?.textContent || entry.hint;
        card.setAttribute('aria-label', `${name}. ${hint}.${selected ? ' Selected.' : ''}`);
      }
      const existing = Array.from(view.coopLobbyPicker.children);
      if (existing.length === roster.length && existing.every((card, index) => card.dataset.char === roster[index].key)) {
        // Peer choices, chat and ready changes must not discard focused buttons
        // or repaint every portrait while a player is interacting with them.
        existing.forEach((card, index) => updateCard(card, roster[index]));
        return;
      }
      const cards = roster.map(entry => {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'char-card';
        card.dataset.char = entry.key;
        card.dataset.rarity = entry.rarity;

        const artWrap = document.createElement('div');
        artWrap.className = 'char-card-art-wrap';
        const art = document.createElement('canvas');
        art.className = 'char-card-art';
        art.width = 96;
        art.height = 96;
        art.setAttribute('aria-hidden', 'true');
        artWrap.appendChild(art);
        paintLobbyPortrait(art, entry.key);

        const header = document.createElement('div');
        header.className = 'char-card-header';
        const name = document.createElement('span');
        name.className = 'char-card-name';
        name.textContent = MULTIPLAYER_CHARACTER_NAMES[entry.key] || entry.key.toUpperCase();
        const tag = document.createElement('span');
        tag.className = `char-card-tag ${entry.tag}-tag`;
        const tagIcon = document.createElement('canvas');
        tagIcon.className = 'char-card-tag-icon';
        tagIcon.width = 18;
        tagIcon.height = 18;
        tagIcon.setAttribute('aria-hidden', 'true');
        tag.append(tagIcon, document.createTextNode(entry.role));
        Neo.drawInventoryUiIcon?.(tagIcon, `role-${entry.tag}`);
        header.append(name, tag);

        const hint = document.createElement('small');
        hint.className = 'char-card-hint';
        hint.textContent = entry.hint;

        card.append(artWrap, header, hint);
        updateCard(card, entry);
        card.addEventListener('click', () => {
          if (card.disabled) return;
          // Carry the player's saved single-player alt-kit picks into the room.
          browserMultiplayerSession?.setCharacter(entry.key, getLocalKitChoices(entry.key));
        });
        return card;
      });
      view.coopLobbyPicker.replaceChildren(...cards);
    }

    // The player's saved alt-kit picks for a character (non-default slots
    // only), in the shape the PLAYER_CHARACTER message carries.
    function getLocalKitChoices(characterKey) {
      const slots = Neo.KIT_ALTERNATIVES?.[characterKey] || {};
      const choices = {};
      Object.keys(slots).forEach(slot => {
        const choice = Neo.getKitChoice?.(characterKey, slot);
        if (choice && choice !== slots[slot][0]) choices[slot] = choice;
      });
      return choices;
    }

    // Track what the lobby dossier last rendered so snapshot spam does not
    // rebuild the panel (and restart its move preview) on every broadcast.
    let coopHeroDetailSignature = '';

    function renderCoopHeroDetail(localMember, status) {
      if (!view.coopLobbyHeroDetail) return;
      const selectedKey = localMember?.characterKey || 'thorn_knight';
      const locked = status !== 'waiting' || localMember?.ready === true;
      const kitChoices = { ...(localMember?.kitChoices || {}) };
      const signature = JSON.stringify([selectedKey, kitChoices, locked]);
      if (signature === coopHeroDetailSignature) return;
      coopHeroDetailSignature = signature;
      renderHeroDetailPanel(view.coopLobbyHeroDetail, selectedKey, {
        kitLocked: locked,
        // The authority's LOBBY_STATE echo is the source of truth in a room.
        getKitChoice: slot => kitChoices[slot] || null,
        onKitSelect: (slot, moveKey) => {
          // Save the pick locally too so single-player stays in sync, then
          // tell the authority; its LOBBY_STATE echo re-renders this panel.
          Neo.setKitChoice?.(selectedKey, slot, moveKey);
          browserMultiplayerSession?.setCharacter(selectedKey, { ...kitChoices, [slot]: moveKey });
        },
      });
    }

    function renderBrowserMultiplayerState(snapshot = {}) {
      const roomCode = snapshot.roomCode || '';
      const showRoomState = !!roomCode || ![undefined, '', 'disconnected'].includes(snapshot.status);
      view.multiplayerRoomState?.classList.toggle('hidden', !showRoomState);
      if (view.multiplayerRoomCodeDisplay) {
        view.multiplayerRoomCodeDisplay.textContent = roomCode ? `ROOM ${roomCode}` : '';
      }
      view.multiplayerRoomCodeShare?.classList.toggle('hidden', !roomCode);
      if (view.multiplayerCopyRoomCode) view.multiplayerCopyRoomCode.disabled = !roomCode;
      if (view.multiplayerCopyInviteLink) view.multiplayerCopyInviteLink.disabled = !roomCode;
      if (view.coopLobbyCopyRoomCode) view.coopLobbyCopyRoomCode.disabled = !roomCode;
      if (view.coopLobbyCopyInviteLink) view.coopLobbyCopyInviteLink.disabled = !roomCode;
      const latestError = snapshot.errors?.[snapshot.errors.length - 1];
      const statusMessages = {
        disconnected: 'Not connected.',
        connecting: 'Connecting to room authority…',
        handshaking: 'Checking build compatibility…',
        waiting: 'Connected. Waiting for 2–4 players to ready up.',
        starting: 'Match starting…',
        running: 'Authoritative movement test is running.',
        rejected: latestError?.message || 'The room rejected this client.',
        ended: 'Match ended.',
      };
      if (view.multiplayerRoomStatus) {
        view.multiplayerRoomStatus.textContent = latestError?.message || statusMessages[snapshot.status] || 'Preparing multiplayer…';
      }
      const members = Array.isArray(snapshot.lobbyState?.members) ? snapshot.lobbyState.members : [];
      const multiplayerMode = snapshot.lobbyState?.mode === 'rival' ? 'RIVAL'
        : snapshot.lobbyState?.mode === 'boss_rush' ? 'BOSS RUSH' : 'CO-OP';
      if (view.multiplayerRoomCodeDisplay && roomCode) view.multiplayerRoomCodeDisplay.textContent = `${multiplayerMode} • ROOM ${roomCode}`;
      const multiplayerCharacterNames = MULTIPLAYER_CHARACTER_NAMES;
      if (view.multiplayerMemberList) {
        view.multiplayerMemberList.replaceChildren(...members.map(member => {
          const row = document.createElement('div');
          const hero = multiplayerCharacterNames[member.characterKey] || 'HERO';
          row.textContent = `${member.displayName || 'Player'} — ${hero} — ${member.ready ? 'READY' : 'WAITING'}`;
          return row;
        }));
      }
      const localMember = members.find(member => member.playerId === snapshot.playerId);
      renderCoopLobby(snapshot, members, localMember);
      const canChooseCharacter = snapshot.status === 'waiting' && !!localMember;
      view.multiplayerCharacterPicker?.classList.toggle('hidden', !canChooseCharacter);
      if (view.multiplayerCharacter) {
        view.multiplayerCharacter.disabled = !canChooseCharacter || localMember?.ready === true;
        if (localMember?.characterKey && view.multiplayerCharacter.value !== localMember.characterKey) {
          view.multiplayerCharacter.value = localMember.characterKey;
        }
      }
      if (view.multiplayerReady) {
        const canReady = snapshot.status === 'waiting' && !!snapshot.playerId;
        view.multiplayerReady.classList.toggle('hidden', !canReady);
        view.multiplayerReady.disabled = !canReady || localMember?.ready === true;
        view.multiplayerReady.textContent = localMember?.ready ? 'READY ✓' : 'READY';
      }
      renderMultiplayerEndScreen(snapshot);
      if (snapshot.status === 'running' && snapshot.gameState && !browserMultiplayerBackgrounded) {
        startBrowserMultiplayerGameView();
      } else if (browserMultiplayerGameView?.active && ['disconnected', 'rejected', 'ended'].includes(snapshot.status)) {
        stopBrowserMultiplayerGameView();
      }
      // A backgrounded session whose match has since ended (or dropped) is no
      // longer resumable — drop the background flag so the resume card hides and
      // the session can be disposed normally.
      if (browserMultiplayerBackgrounded && ['disconnected', 'rejected', 'ended'].includes(snapshot.status)) {
        browserMultiplayerBackgrounded = false;
      }
      renderMultiplayerResumeCard(snapshot);
    }

    function renderMultiplayerEndScreen(snapshot = {}) {
      const runEnd = snapshot.runEnd;
      const visible = snapshot.status === 'ended' && !!runEnd;
      view.multiplayerEndScreen?.classList.toggle('hidden', !visible);
      if (!visible) return;

      const victory = runEnd.result === 'victory';
      if (view.multiplayerEndTitle) view.multiplayerEndTitle.textContent = victory ? 'EXPEDITION COMPLETE' : 'PARTY DEFEATED';
      const summary = runEnd.summary || {};
      const elapsed = Math.max(0, Math.round(Number(summary.elapsedSeconds || 0)));
      const minutes = Math.floor(elapsed / 60);
      const seconds = String(elapsed % 60).padStart(2, '0');
      if (view.multiplayerEndSummary) {
        view.multiplayerEndSummary.textContent = `Floor ${Math.max(1, Number(summary.floorNumber || 1))} • ${minutes}:${seconds} • ${summary.mode === 'rival' ? 'Rival Expedition' : 'Co-op Expedition'}`;
      }

      const members = Array.isArray(snapshot.lobbyState?.members) ? snapshot.lobbyState.members : [];
      const namesById = new Map(members.map(member => [member.playerId, member.displayName || member.playerId]));
      if (view.multiplayerEndPlayers) {
        const deaths = summary.runStats?.deathsByPlayer || {};
        const kills = summary.mode === 'rival'
          ? (summary.runStats?.playerKills || {})
          : (summary.runStats?.killsByPlayer || {});
        view.multiplayerEndPlayers.replaceChildren(...(summary.players || []).map(player => {
          const card = document.createElement('div');
          card.className = 'multiplayer-end-screen__player';
          const name = namesById.get(player.playerId) || player.playerId || 'Player';
          const hero = MULTIPLAYER_CHARACTER_NAMES[player.characterKey] || 'HERO';
          card.textContent = `${name} — ${hero} — ${Number(kills[player.playerId] || 0)} KOs / ${Number(deaths[player.playerId] || 0)} downs`;
          return card;
        }));
      }

      const localMember = members.find(member => member.playerId === snapshot.playerId);
      const readyCount = members.filter(member => member.rematchReady).length;
      const waitingForRematch = localMember?.rematchReady === true;
      if (view.multiplayerRematch) {
        view.multiplayerRematch.disabled = waitingForRematch;
        view.multiplayerRematch.textContent = waitingForRematch ? 'WAITING FOR PARTY…' : 'PLAY AGAIN';
      }
      if (view.multiplayerRematchStatus) {
        view.multiplayerRematchStatus.textContent = waitingForRematch
          ? `${readyCount}/${members.length} players ready for the rematch.`
          : 'Every connected player must choose Play Again.';
      }
    }

    // Is there a live network match we've backed away from that can be rejoined?
    function hasResumableBrowserMultiplayerGame() {
      if (!browserMultiplayerBackgrounded || !browserMultiplayerSession) return false;
      const status = browserMultiplayerSession.snapshot?.()?.status;
      return status === 'running' || status === 'starting';
    }

    function renderMultiplayerResumeCard(snapshot) {
      const status = snapshot?.status || browserMultiplayerSession?.snapshot?.()?.status;
      const resumable = hasResumableBrowserMultiplayerGame()
        || (browserMultiplayerBackgrounded && (status === 'running' || status === 'starting'));
      view.multiplayerResumeCard?.classList.toggle('hidden', !resumable);
      // Paint when it becomes visible: the card starts hidden, so an open-time
      // pass alone would miss the case where a match starts mid-session.
      if (resumable) Neo.drawModeIconCanvases?.(view.multiplayerResumeCard);
    }

    // Back out of a live network match to the menu WITHOUT disconnecting. Tears
    // the game view down (so no HUD/canvas bleeds into the menu) but keeps the
    // session so the Multiplayer panel can offer a return. Single Player and any
    // other non-network menu entry call this via Neo.detachBrowserMultiplayerGame
    // so a solo run can never boot on top of a live network view.
    function detachBrowserMultiplayerGame() {
      if (!browserMultiplayerSession) return false;
      const wasActive = !!browserMultiplayerGameView?.active;
      stopBrowserMultiplayerGameView();
      // Only mark backgrounded if there's actually a match to come back to.
      const status = browserMultiplayerSession.snapshot?.()?.status;
      browserMultiplayerBackgrounded = status === 'running' || status === 'starting';
      if (!browserMultiplayerBackgrounded) {
        // No live match — the session is just a stale lobby; dispose it outright
        // so nothing lingers.
        disposeBrowserMultiplayerSession();
        return wasActive;
      }
      renderMultiplayerResumeCard();
      return wasActive;
    }

    function resumeBrowserMultiplayerGame() {
      if (!hasResumableBrowserMultiplayerGame()) return;
      browserMultiplayerBackgrounded = false;
      setMultiplayerPanelOpen(false);
      startBrowserMultiplayerGameView();
      renderMultiplayerResumeCard();
    }

    function startBrowserMultiplayerGameView() {
      setCoopLobbyOpen(false);
      // The multiplayer panel is lobby furniture: room code, status line and the
      // member list. Once the match is running it sits on top of the real HUD as
      // a second, stale one, so close it the same way the lobby closes.
      setMultiplayerPanelOpen(false);
      if (browserMultiplayerGameView?.active || !browserMultiplayerSession) return;
      const GameView = globalThis.NeoNyke?.rendering?.CampaignPresentationAdapter
        || globalThis.NeoNyke?.rendering?.NetworkGameView;
      if (typeof GameView !== 'function') {
        if (view.multiplayerRoomStatus) view.multiplayerRoomStatus.textContent = 'Multiplayer game renderer failed to load.';
        return;
      }
      browserMultiplayerGameView = new GameView({
        session: browserMultiplayerSession,
        neo: Neo,
        canvas: Neo.canvas,
        context: Neo.ctx,
      });
      Neo.multiplayerGameView = browserMultiplayerGameView;
      browserMultiplayerGameView.start();
      // NetworkGameView starts in play and immediately reapplies the latest
      // authoritative pause snapshot. Do not overwrite that state here: this
      // path is also used when returning to an already-paused match.
    }

    function stopBrowserMultiplayerGameView() {
      const gameView = browserMultiplayerGameView;
      browserMultiplayerGameView = null;
      gameView?.stop?.();
      if (Neo.multiplayerGameView === gameView) Neo.multiplayerGameView = null;
      if (Neo.gameState === 'play') setNetworkGameState('menu');
    }

    // Drive the shared state machine so Neo.gameState tracks the network run.
    // gameStateManager is the canonical writer; assigning Neo.gameState directly
    // would be overwritten by its next onChange.
    function setNetworkGameState(state) {
      if (Neo.gameStateManager?.setState) Neo.gameStateManager.setState(state);
      else Neo.gameState = state;
    }

    let multiplayerCopyFeedbackTimer = null;
    let multiplayerInviteFeedbackTimer = null;

    function renderMultiplayerCopyFeedback(buttons, state, labels) {
      buttons.filter(Boolean).forEach(button => {
        const label = labels[state] || labels.idle;
        if (!button.classList.contains('coop-lobby__icon-btn')) button.textContent = label.text;
        button.dataset.copyState = state;
        button.setAttribute('aria-label', label.aria);
        if (button.classList.contains('coop-lobby__icon-btn')) button.title = label.aria;
      });
    }

    function setMultiplayerCopyFeedback(state = 'idle') {
      const buttons = [view.multiplayerCopyRoomCode, view.coopLobbyCopyRoomCode].filter(Boolean);
      if (!buttons.length) return;
      clearTimeout(multiplayerCopyFeedbackTimer);
      multiplayerCopyFeedbackTimer = null;
      const labels = {
        idle: { text: 'COPY CODE', aria: 'Copy multiplayer room code' },
        copied: { text: 'COPIED ✓', aria: 'Multiplayer room code copied' },
        error: { text: 'COPY FAILED', aria: 'Could not copy multiplayer room code' },
      };
      renderMultiplayerCopyFeedback(buttons, state, labels);
      if (state !== 'idle') {
        multiplayerCopyFeedbackTimer = setTimeout(() => setMultiplayerCopyFeedback('idle'), 1800);
      }
    }

    function setMultiplayerInviteFeedback(state = 'idle') {
      const buttons = [view.multiplayerCopyInviteLink, view.coopLobbyCopyInviteLink].filter(Boolean);
      if (!buttons.length) return;
      clearTimeout(multiplayerInviteFeedbackTimer);
      multiplayerInviteFeedbackTimer = null;
      const labels = {
        idle: { text: 'COPY INVITE', aria: 'Copy multiplayer invite link' },
        copied: { text: 'LINK COPIED ✓', aria: 'Multiplayer invite link copied' },
        error: { text: 'COPY FAILED', aria: 'Could not copy multiplayer invite link' },
      };
      renderMultiplayerCopyFeedback(buttons, state, labels);
      if (state !== 'idle') {
        multiplayerInviteFeedbackTimer = setTimeout(() => setMultiplayerInviteFeedback('idle'), 1800);
      }
    }

    async function copyTextToClipboard(text) {
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(text);
          copied = true;
        } catch {
          // Fall through for browsers that expose Clipboard API but deny it.
        }
      }
      if (!copied) {
        const fallback = document.createElement('textarea');
        fallback.value = text;
        fallback.setAttribute('readonly', '');
        fallback.style.position = 'fixed';
        fallback.style.opacity = '0';
        document.body.appendChild(fallback);
        try {
          fallback.select();
          copied = document.execCommand?.('copy') === true;
        } finally {
          fallback.remove();
        }
      }
      if (!copied) throw new Error('Clipboard copy is unavailable');
    }

    async function copyMultiplayerRoomCode() {
      const roomCode = browserMultiplayerSession?.roomCode;
      if (!roomCode) return;
      try {
        await copyTextToClipboard(roomCode);
        setMultiplayerCopyFeedback('copied');
      } catch {
        setMultiplayerCopyFeedback('error');
      }
    }

    async function copyMultiplayerInviteLink() {
      const roomCode = browserMultiplayerSession?.roomCode;
      const buildInviteUrl = globalThis.NeoNyke?.multiplayer?.buildMultiplayerInviteUrl;
      if (!roomCode || typeof buildInviteUrl !== 'function') return;
      try {
        const inviteUrl = buildInviteUrl(roomCode, window.location.href);
        await copyTextToClipboard(inviteUrl);
        setMultiplayerInviteFeedback('copied');
      } catch {
        setMultiplayerInviteFeedback('error');
      }
    }

    function disposeBrowserMultiplayerSession(reason = 'left') {
      stopBrowserMultiplayerGameView();
      browserMultiplayerBackgrounded = false;
      browserMultiplayerUnsubscribe?.();
      browserMultiplayerUnsubscribe = null;
      const disposedSession = browserMultiplayerSession;
      browserMultiplayerSession?.dispose?.(reason);
      browserMultiplayerSession = null;
      if (Neo.gameSession === disposedSession) Neo.gameSession = null;
      setMultiplayerCopyFeedback('idle');
      setMultiplayerInviteFeedback('idle');
      setCoopLobbyOpen(false);
      renderBrowserMultiplayerState({ status: 'disconnected' });
      renderMultiplayerResumeCard();
    }

    // Exposed so core game-state (which can't see browserMultiplayerSession) can
    // force a live network game off the screen before starting a solo run.
    // Returns true if a game view was actually torn down.
    Neo.detachBrowserMultiplayerGame = detachBrowserMultiplayerGame;
    Neo.hasResumableBrowserMultiplayerGame = hasResumableBrowserMultiplayerGame;

    async function runBrowserMultiplayerAction(action) {
      if (multiplayerRequestBusy) return;
      if (globalThis.NeoNyke?.features?.isEnabled?.('multiplayer') !== true) {
        if (view.multiplayerRoomStatus) view.multiplayerRoomStatus.textContent = 'Multiplayer is disabled in this build.';
        return;
      }
      if (multiplayerServiceState !== 'online' && !(await refreshMultiplayerAvailability())) {
        if (view.multiplayerRoomStatus) view.multiplayerRoomStatus.textContent = 'The multiplayer server is unreachable.';
        return;
      }
      const Session = globalThis.NeoNyke?.multiplayer?.BrowserMultiplayerSession;
      if (typeof Session !== 'function') {
        if (view.multiplayerRoomStatus) view.multiplayerRoomStatus.textContent = 'Multiplayer client failed to load.';
        return;
      }
      disposeBrowserMultiplayerSession();
      browserMultiplayerSession = new Session();
      Neo.gameSession = browserMultiplayerSession;
      browserMultiplayerUnsubscribe = browserMultiplayerSession.subscribe(renderBrowserMultiplayerState);
      multiplayerRequestBusy = true;
      syncMultiplayerFeatureUI();
      try {
        await action(browserMultiplayerSession);
        renderBrowserMultiplayerState(browserMultiplayerSession.snapshot());
      } catch (error) {
        renderBrowserMultiplayerState({
          roomCode: browserMultiplayerSession?.roomCode,
          status: 'rejected',
          errors: [{ message: error?.message || 'Could not connect to multiplayer.' }],
        });
        void refreshMultiplayerAvailability();
      } finally {
        multiplayerRequestBusy = false;
        syncMultiplayerFeatureUI();
      }
    }

    function getBrowserMultiplayerCreateOptions(mode, extra = {}) {
      const difficultyKey = String(Neo.selectedDifficulty || 'medium');
      const difficulty = Neo.getDifficultyDef?.(difficultyKey);
      return {
        mode,
        maxPlayers: 4,
        visibility: view.multiplayerVisibilityToggle?.dataset.visibility === 'private' ? 'private' : 'public',
        pauseMode: 'shared',
        difficultyKey,
        ...(difficulty ? { difficulty } : {}),
        ...extra,
      };
    }

    function joinBrowserMultiplayerInviteFromLocation() {
      const readInviteRoomCode = globalThis.NeoNyke?.multiplayer?.readMultiplayerInviteRoomCode;
      if (typeof readInviteRoomCode !== 'function') return false;
      const roomCode = readInviteRoomCode(window.location.href);
      if (!roomCode) return false;

      if (view.multiplayerRoomCode) view.multiplayerRoomCode.value = roomCode;
      setMultiplayerPanelOpen(true);
      if (globalThis.NeoNyke?.features?.isEnabled?.('multiplayer') !== true) {
        if (view.multiplayerRoomStatus) view.multiplayerRoomStatus.textContent = 'This invite cannot be joined because multiplayer is disabled in this build.';
        return true;
      }
      void runBrowserMultiplayerAction(session => session.joinRoom(roomCode));
      return true;
    }

    function resumeBrowserMultiplayerFromStorage() {
      const Session = globalThis.NeoNyke?.multiplayer?.BrowserMultiplayerSession;
      const descriptor = Session?.peekResumeDescriptor?.();
      if (!descriptor) return false;
      if (view.multiplayerRoomCode) view.multiplayerRoomCode.value = descriptor.roomId;
      setMultiplayerPanelOpen(true);
      void runBrowserMultiplayerAction(session => session.resumeLastSession());
      return true;
    }

    async function joinBrowserMultiplayerFromClipboard() {
      const parseClipboard = globalThis.NeoNyke?.multiplayer?.readMultiplayerRoomCodeFromClipboard;
      if (typeof parseClipboard !== 'function' || typeof navigator.clipboard?.readText !== 'function') {
        if (view.multiplayerRoomStatus) view.multiplayerRoomStatus.textContent = 'Clipboard reading is unavailable. Paste the invite into the room code box.';
        return;
      }
      try {
        const roomCode = parseClipboard(await navigator.clipboard.readText());
        if (!roomCode) {
          if (view.multiplayerRoomStatus) view.multiplayerRoomStatus.textContent = 'The clipboard does not contain a valid room code or Neo Nyke invite.';
          return;
        }
        if (view.multiplayerRoomCode) view.multiplayerRoomCode.value = roomCode;
        view.multiplayerJoinRoom?.click();
      } catch {
        if (view.multiplayerRoomStatus) view.multiplayerRoomStatus.textContent = 'Clipboard access was denied. Paste the invite into the room code box.';
      }
    }

    const CHARACTER_PAGE_SIZE = 8;
    const LOOP_CRYSTAL_PIXELS = [
      [2, 1], [3, 1], [4, 1], [1, 2], [5, 2], [1, 3], [5, 3],
      [1, 4], [5, 4], [2, 5], [3, 5], [4, 5], [2, 2], [4, 2],
      [2, 4], [4, 4], [3, 3],
    ];
    const LC = `<canvas class="loop-crystal-icon loop-crystal-icon--inline" width="24" height="24" data-loop-crystal-icon aria-hidden="true"></canvas>`;

    function drawLoopCrystalIcons(root = document) {
      if (typeof Neo.drawPixelIcon !== 'function') return;
      const canvases = root instanceof Element && root.matches?.('[data-loop-crystal-icon], .loop-crystal-icon')
        ? [root]
        : [...root.querySelectorAll?.('[data-loop-crystal-icon], .loop-crystal-icon') || []];
      canvases.forEach(canvas => Neo.drawPixelIcon(canvas, '#83f3ff', LOOP_CRYSTAL_PIXELS));
    }
    const getCharacterOrder = () => [
      'princess', 'thorn_knight', 'metao', 'gelleh', 'mooggy', 'turtle_boy', 'sarge', 'knave',
      ...(globalThis.NeoNyke?.content?.getPlayableEnemyCharacterKeys?.() || []),
      ...(Neo.getCustomCharacterKeys?.() || []),
    ];
    const CHARACTER_ROLE_LABELS = Object.freeze({
      princess: 'Power all-rounder',
      thorn_knight: 'Bleed bruiser',
      metao: 'Ranged caster',
      gelleh: 'Divine hybrid',
      mooggy: 'Mobile knave',
      turtle_boy: 'Tank · scaling',
      sarge: 'Heavy brawler',
      knave: 'Glass-cannon speed',
      custom_character: 'Custom loadout',
    });

    function getCharacterRoleLabel(characterKey) {
      if (Neo.isCustomCharacterKey?.(characterKey)) return CHARACTER_ROLE_LABELS.custom_character;
      const enemyRole = globalThis.NeoNyke?.content?.getPlayableEnemyDefinition?.(characterKey)?.roleLabel;
      return enemyRole || CHARACTER_ROLE_LABELS[characterKey] || 'Dungeon hero';
    }

    function getCharacterButton(characterKey) {
      return view.charButtons.find(button => button.dataset.char === characterKey) || null;
    }

    // Secret heroes carry `char-card--secret` until they're found. Pagination
    // must not count them: they own no page slot and are never revealed by the
    // page-visibility pass, which drives every card's `hidden` flag.
    function refreshCharacterButtons() {
      view.charButtons = [...document.querySelectorAll('#choose .char-card[data-char]')];
      return view.charButtons.filter(button => !button.classList.contains('char-card--secret'));
    }

    function renderPlayableEnemyRosterCards() {
      const track = document.getElementById('choose');
      const addButton = track?.querySelector('[data-add-custom-character]');
      if (!track || !addButton) return;
      const unlocked = new Set(Neo.metaProgress?.unlockedCharacters || []);
      const profiles = (globalThis.NeoNyke?.content?.PLAYABLE_ENEMY_ROSTER || [])
        .filter(profile => unlocked.has(profile.characterKey));
      const existing = [...track.querySelectorAll('[data-generated-enemy-character]')];
      if (existing.length === profiles.length
        && existing.every((button, index) => button.dataset.char === profiles[index]?.characterKey)) {
        return;
      }

      existing.forEach(node => node.remove());
      const fragment = document.createDocumentFragment();
      profiles.forEach(profile => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'char-card';
        button.dataset.char = profile.characterKey;
        button.dataset.rarity = profile.rarity;
        button.dataset.generatedEnemyCharacter = 'true';
        button.innerHTML = `
          <div class="char-card-art-wrap">
            <canvas class="char-card-art" data-char-sprite="${Neo.escapeHtml(profile.characterKey)}" width="96" height="96" aria-hidden="true"></canvas>
          </div>
          <div class="char-card-header">
            <span class="char-card-name">${Neo.escapeHtml(profile.name.toUpperCase())}</span>
            <span class="char-card-tag ${Neo.escapeHtml(profile.rarity)}-tag">ENEMY</span>
          </div>
          <small class="char-card-hint" data-base="${Neo.escapeHtml(profile.hint)}">${Neo.escapeHtml(profile.hint)}</small>
        `;
        fragment.appendChild(button);
      });
      track.insertBefore(fragment, addButton);
      refreshCharacterButtons();
    }

    function renderCustomRosterCards() {
      const track = document.getElementById('choose');
      const addButton = track?.querySelector('[data-add-custom-character]');
      if (!track || !addButton) return;
      track.querySelectorAll('[data-generated-custom-character]').forEach(node => node.remove());
      const customCharactersUnlocked = !!Neo.hasBeatenGame?.();
      addButton.hidden = !customCharactersUnlocked;
      if (!customCharactersUnlocked) {
        refreshCharacterButtons();
        updateCarouselArrowState(selectedCarouselKey);
        return;
      }
      const customs = Neo.normalizeCustomCharactersSettings?.(Neo.metaProgress?.customCharacters) || [];
      customs.forEach(custom => {
        const key = `custom_character_${custom.id}`;
        const button = document.createElement('button');
        button.className = 'char-card char-card--plus';
        button.dataset.char = key;
        button.dataset.rarity = 'custom';
        button.dataset.generatedCustomCharacter = 'true';
        button.innerHTML = `
          <div class="char-card-art-wrap char-card-art-wrap--plus">
            <span class="char-card-plus-mark" aria-hidden="true">+</span>
            <canvas class="char-card-art" data-char-sprite="${Neo.escapeHtml(key)}" width="96" height="96" aria-hidden="true"></canvas>
          </div>
          <div class="char-card-header">
            <span class="char-card-name" data-custom-character-card-name>${Neo.escapeHtml(custom.name || 'Custom')}</span>
            <span class="char-card-tag custom-tag">CUSTOM</span>
          </div>
          <small class="char-card-hint" data-base="Edit custom">Edit custom</small>
        `;
        track.insertBefore(button, addButton);
      });
      refreshCharacterButtons();
      updateCarouselArrowState(selectedCarouselKey);
    }

    function writeCustomCharacterSettings(characterKey, patch) {
      if (!Neo.metaProgress || !Neo.isCustomCharacterKey?.(characterKey)) return null;
      const id = characterKey.slice('custom_character_'.length);
      const list = Neo.normalizeCustomCharactersSettings?.(Neo.metaProgress.customCharacters) || [];
      const index = list.findIndex(entry => entry.id === id);
      const base = index >= 0 ? list[index] : Neo.normalizeCustomCharacterSettings?.({ id, active: true }, id);
      const nextPatch = typeof patch === 'function' ? patch(base) : patch;
      const next = Neo.normalizeCustomCharacterSettings?.({ ...base, ...nextPatch, id, active: true }, id) || { ...base, ...nextPatch, id, active: true };
      if (index >= 0) list[index] = next;
      else list.push(next);
      Neo.metaProgress.customCharacters = list;
      return next;
    }

    function isCarouselButtonSelectable(button) {
      return !!button && !button.disabled && !button.classList.contains('locked');
    }

    function scrollCharacterCardIntoView(characterKey, behavior = 'smooth') {
      const button = getCharacterButton(characterKey);
      if (!button) return;
      programmaticCarouselScrollUntil = Date.now() + 520;
      button.scrollIntoView({ behavior, block: 'nearest', inline: 'nearest' });
    }

    function updateCarouselArrowState(selected = selectedCarouselKey || Neo.chosenCharacter) {
      const carouselPrev = document.getElementById('carouselPrev');
      const carouselNext = document.getElementById('carouselNext');
      const status = document.getElementById('charPageStatus');
      const pagination = document.querySelector('#charSelect .char-roster-pagination');
      const cards = refreshCharacterButtons();
      const totalPages = Math.max(1, Math.ceil(cards.length / CHARACTER_PAGE_SIZE));
      const selectedIndex = cards.findIndex(button => button.dataset.char === selected);
      if (selectedIndex >= 0) characterPage = Math.floor(selectedIndex / CHARACTER_PAGE_SIZE);
      characterPage = Math.max(0, Math.min(totalPages - 1, characterPage));
      cards.forEach((button, index) => {
        button.hidden = Math.floor(index / CHARACTER_PAGE_SIZE) !== characterPage;
      });
      if (carouselPrev) carouselPrev.disabled = characterPage <= 0;
      if (carouselNext) carouselNext.disabled = characterPage >= totalPages - 1;
      if (status) status.textContent = `${characterPage + 1} / ${totalPages}`;
      if (pagination) pagination.hidden = totalPages <= 1;
    }

    function changeCharacterPage(delta) {
      const cards = refreshCharacterButtons();
      const totalPages = Math.max(1, Math.ceil(cards.length / CHARACTER_PAGE_SIZE));
      characterPage = Math.max(0, Math.min(totalPages - 1, characterPage + delta));
      cards.forEach((button, index) => {
        button.hidden = Math.floor(index / CHARACTER_PAGE_SIZE) !== characterPage;
      });
      const carouselPrev = document.getElementById('carouselPrev');
      const carouselNext = document.getElementById('carouselNext');
      const status = document.getElementById('charPageStatus');
      const pagination = document.querySelector('#charSelect .char-roster-pagination');
      if (carouselPrev) carouselPrev.disabled = characterPage <= 0;
      if (carouselNext) carouselNext.disabled = characterPage >= totalPages - 1;
      if (status) status.textContent = `${characterPage + 1} / ${totalPages}`;
      if (pagination) pagination.hidden = totalPages <= 1;
      const firstFocusable = cards.slice(characterPage * CHARACTER_PAGE_SIZE, (characterPage + 1) * CHARACTER_PAGE_SIZE)
        .find(isCarouselButtonSelectable);
      firstFocusable?.focus({ preventScroll: true });
    }

    function selectNearestCarouselCard(handlers) {
      const viewport = document.querySelector('.char-carousel-viewport');
      if (!viewport || Date.now() < programmaticCarouselScrollUntil) return;
      const viewportRect = viewport.getBoundingClientRect();
      const centerX = viewportRect.left + viewportRect.width / 2;
      let nearest = null;
      let nearestDistance = Infinity;
      for (const button of view.charButtons) {
        if (!isCarouselButtonSelectable(button)) continue;
        const rect = button.getBoundingClientRect();
        const distance = Math.abs((rect.left + rect.width / 2) - centerX);
        if (distance < nearestDistance) {
          nearest = button;
          nearestDistance = distance;
        }
      }
      const key = nearest?.dataset?.char || '';
      if (key && key !== selectedCarouselKey) {
        handlers.onCharacterSelect(key, nearest, { openCustomBuilder: false });
      } else {
        updateCarouselArrowState(key || selectedCarouselKey);
      }
    }

    function ensureRunHistoryPanelCanOverlayGame() {
      if (!view.runHistoryPanel || view.runHistoryPanel.parentElement === document.body) return;
      document.body.appendChild(view.runHistoryPanel);
    }

    function bindPracticePanelDrag() {
      const panel = view.practicePanel;
      const handle = panel?.querySelector('.practice-head');
      if (!panel || !handle || panel.dataset.dragBound === 'true') return;
      panel.dataset.dragBound = 'true';
      let drag = null;
      const clampPanel = (left, top) => {
        const rect = panel.getBoundingClientRect();
        const margin = 8;
        return {
          left: Neo.clamp(left, margin, Math.max(margin, window.innerWidth - rect.width - margin)),
          top: Neo.clamp(top, margin, Math.max(margin, window.innerHeight - rect.height - margin)),
        };
      };
      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        if (event.target instanceof Element && event.target.closest('button, input, select, textarea, a')) return;
        const rect = panel.getBoundingClientRect();
        drag = {
          pointerId: event.pointerId,
          dx: event.clientX - rect.left,
          dy: event.clientY - rect.top,
        };
        panel.classList.add('is-dragging');
        panel.style.right = 'auto';
        panel.style.left = `${rect.left}px`;
        panel.style.top = `${rect.top}px`;
        handle.setPointerCapture?.(event.pointerId);
        event.preventDefault();
      });
      handle.addEventListener('pointermove', event => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        const next = clampPanel(event.clientX - drag.dx, event.clientY - drag.dy);
        panel.style.left = `${next.left}px`;
        panel.style.top = `${next.top}px`;
      });
      const endDrag = event => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        drag = null;
        panel.classList.remove('is-dragging');
      };
      handle.addEventListener('pointerup', endDrag);
      handle.addEventListener('pointercancel', endDrag);
      // Keep a dragged panel on-screen when the viewport shrinks or the user
      // grows the panel past the edge with the corner resize grip.
      const reclampPanel = () => {
        if (drag || panel.classList.contains('hidden') || panel.style.left === '') return;
        const rect = panel.getBoundingClientRect();
        const next = clampPanel(rect.left, rect.top);
        panel.style.left = `${next.left}px`;
        panel.style.top = `${next.top}px`;
      };
      window.addEventListener('resize', reclampPanel);
      if (typeof ResizeObserver === 'function') new ResizeObserver(reclampPanel).observe(panel);
    }

    function getChallengeAccent(def) {
      const accent = String(def?.accent || '#8dd4ff').trim();
      return /^#[0-9a-f]{3,8}$/i.test(accent) ? accent : '#8dd4ff';
    }

    function getChallengeStatus(def, state) {
      if (!state.isUnlocked) return `LOCKED UNTIL ${def.unlockLoops} ${LC}`;
      if (state.isOwned) return state.isSelected ? 'ON · THIS RUN' : 'OFF · CLICK TO ENABLE';
      return `BUY ${def.cost} ${LC} · THEN TOGGLE`;
    }

    // --- Mod card rendering (challenges / chaos / legacy) ---
    // All three panes buy from the same Loop Crystal wallet, so they share one
    // card shape: pixel icon, name, description, then a footer that is either a
    // price tag (not owned) or an on/off pill (owned). Keeping the markup in one
    // place is what makes "am I spending crystals or just toggling?" read the
    // same everywhere.
    //
    // Buying is deliberately two-step. `armedModPurchase` holds the single card
    // currently asking for confirmation; the first click arms it, the second
    // spends. Only one card can be armed at a time, and any other panel action
    // disarms it, so an armed card can never linger and catch a later click.
    let armedModPurchase = '';

    function isModPurchaseArmed(category, key) {
      return armedModPurchase === `${category}:${key}`;
    }

    function armModPurchase(category, key) {
      armedModPurchase = `${category}:${key}`;
    }

    function disarmModPurchase() {
      const had = !!armedModPurchase;
      armedModPurchase = '';
      return had;
    }

    // The price footer is the load-bearing part of "it's clear we're buying":
    // it always shows the cost against the wallet, and says plainly when the
    // crystals aren't there.
    function renderModPriceFooter(cost, canAfford, armed) {
      if (armed) {
        return `<span class="mod-card__buy mod-card__buy--armed"><span class="mod-card__buy-line">CONFIRM · SPEND ${cost} ${LC}</span><small>Click again to buy · Esc cancels</small></span>`;
      }
      if (!canAfford) {
        return `<span class="mod-card__buy mod-card__buy--short"><span class="mod-card__buy-line">NEED ${cost} ${LC}</span><small>Not enough Loop Crystals</small></span>`;
      }
      return `<span class="mod-card__buy"><span class="mod-card__buy-line">BUY · ${cost} ${LC}</span><small>Spends Loop Crystals once</small></span>`;
    }

    function renderModToggleFooter(isSelected) {
      return isSelected
        ? '<span class="mod-card__toggle mod-card__toggle--on"><i aria-hidden="true">✓</i>ON THIS RUN<small>Click to turn off</small></span>'
        : '<span class="mod-card__toggle"><i aria-hidden="true">○</i>OFF<small>Owned · click to turn on</small></span>';
    }

    // `state` carries isUnlocked / isOwned / isSelected / canAfford / armed.
    // `options.permanent` marks legacy upgrades, which never toggle: once bought
    // they are simply active forever, so they get an OWNED badge, not a switch.
    function renderModCardContent(def, state, options = {}) {
      const category = options.category || 'challenge';
      const accent = getChallengeAccent(def);
      const iconKey = Neo.resolveModIconKey?.(def.key, category) || 'item';
      const meta = options.metaLabel || def.theme || 'Challenge';
      const reward = options.rewardLabel || def.reward || '';
      let footer;
      if (!state.isUnlocked) {
        footer = `<span class="mod-card__buy mod-card__buy--locked"><span class="mod-card__buy-line">LOCKED</span><small class="mod-card__buy-line">Reach ${def.unlockLoops} ${LC} to unlock</small></span>`;
      } else if (!state.isOwned) {
        footer = renderModPriceFooter(def.cost, state.canAfford, state.armed);
      } else if (options.permanent) {
        footer = '<span class="mod-card__toggle mod-card__toggle--owned"><i aria-hidden="true">✓</i>OWNED<small>Active in every run</small></span>';
      } else {
        footer = renderModToggleFooter(state.isSelected);
      }
      return `
        <span class="mod-card__icon-frame" style="--challenge-accent:${accent}">
          <canvas class="mod-card__icon" data-inv-ui-icon="${Neo.escapeHtml(iconKey)}" width="44" height="44" aria-hidden="true"></canvas>
        </span>
        <span class="challenge-btn__content mod-card__body">
          <span class="challenge-btn__top">
            <b>${Neo.escapeHtml(def.name)}</b>
            <span class="mod-card__meta">${Neo.escapeHtml(meta)}</span>
          </span>
          <span class="challenge-btn__desc">${Neo.escapeHtml(def.description)}</span>
          ${reward ? `<span class="challenge-btn__reward">${Neo.escapeHtml(reward)}</span>` : ''}
          <span class="mod-card__footer">${footer}</span>
        </span>
      `;
    }

    // Repaints every mod-card canvas under a root. Cards are rebuilt with
    // innerHTML on each update, so the canvases are fresh and always need a draw.
    function paintModCardIcons(root) {
      root?.querySelectorAll?.('.mod-card__icon[data-inv-ui-icon]').forEach(canvas => {
        Neo.drawInventoryUiIcon?.(canvas, canvas.dataset.invUiIcon);
      });
    }

    function renderChallengeButtonContent(def, state) {
      return renderModCardContent(def, state, {
        category: 'challenge',
        metaLabel: def.theme || 'Challenge',
        rewardLabel: def.reward || 'Challenge reward',
      });
    }

    // --- Architect first-floor editor ---
    // The editor works on a draft that only becomes the saved plan once it
    // validates (start + ladder + a connected path). An invalid draft is kept in
    // the UI so edits aren't lost, but never persisted as a usable plan.
    const ARCHITECT_GRID_SIZE = 9;
    const ARCHITECT_TYPE_LABELS = {
      start: 'S', exit: 'L', combat: '', treasure: 'T', shop: '$', anvil: 'A',
    };
    let architectTool = 'start';
    let architectDraft = null;

    function getArchitectDraft() {
      if (!architectDraft) {
        const saved = Neo.metaProgress?.chaosFirstFloorPlan;
        architectDraft = {
          gridSize: ARCHITECT_GRID_SIZE,
          cells: Array.isArray(saved?.cells) ? saved.cells.map(cell => ({ ...cell })) : [],
        };
      }
      return architectDraft;
    }

    function paintArchitectCell(gx, gy) {
      const draft = getArchitectDraft();
      const index = draft.cells.findIndex(cell => cell.gx === gx && cell.gy === gy);
      if (architectTool === 'erase') {
        if (index >= 0) draft.cells.splice(index, 1);
      } else {
        // start and exit are unique roles, so painting one moves it rather than
        // creating a second.
        if (architectTool === 'start' || architectTool === 'exit') {
          for (let i = draft.cells.length - 1; i >= 0; i -= 1) {
            if (draft.cells[i].type === architectTool) draft.cells.splice(i, 1);
          }
        }
        const existing = draft.cells.findIndex(cell => cell.gx === gx && cell.gy === gy);
        if (existing >= 0) draft.cells[existing].type = architectTool;
        else draft.cells.push({ gx, gy, type: architectTool });
      }
      const normalized = Neo.normalizeChaosFirstFloorPlan?.(draft) || null;
      Neo.metaProgress.chaosFirstFloorPlan = normalized;
      Neo.persistMetaSoon?.();
      renderArchitectEditor();
    }

    function renderArchitectEditor() {
      const editor = view.architectEditor;
      if (!editor) return;
      const active = (Neo.selectedChaos || []).includes('authored_first_floor');
      editor.classList.toggle('hidden', !active);
      if (!active) return;
      const draft = getArchitectDraft();
      const byKey = new Map(draft.cells.map(cell => [`${cell.gx},${cell.gy}`, cell]));
      if (view.architectGrid) {
        const cells = [];
        for (let gy = 0; gy < ARCHITECT_GRID_SIZE; gy += 1) {
          for (let gx = 0; gx < ARCHITECT_GRID_SIZE; gx += 1) {
            const cell = byKey.get(`${gx},${gy}`);
            const type = cell?.type || '';
            cells.push(`<button type="button" class="architect-cell${type ? ` architect-cell--${Neo.escapeHtml(type)}` : ''}" data-gx="${gx}" data-gy="${gy}" aria-label="Room ${gx + 1}, ${gy + 1}${type ? `: ${Neo.escapeHtml(type)}` : ''}">${Neo.escapeHtml(ARCHITECT_TYPE_LABELS[type] ?? '')}</button>`);
          }
        }
        view.architectGrid.innerHTML = cells.join('');
        view.architectGrid.style.setProperty('--architect-cols', String(ARCHITECT_GRID_SIZE));
      }
      if (view.architectStatus) {
        const hasStart = draft.cells.some(cell => cell.type === 'start');
        const hasExit = draft.cells.some(cell => cell.type === 'exit');
        const valid = !!Neo.normalizeChaosFirstFloorPlan?.(draft);
        view.architectStatus.textContent = !hasStart
          ? 'Place a start room.'
          : !hasExit
            ? 'Place a ladder room.'
            : valid
              ? `${draft.cells.length} rooms · plan ready`
              : 'Ladder is not reachable from the start.';
        view.architectStatus.classList.toggle('architect-status--bad', !valid);
      }
      view.architectTools?.forEach(button => {
        button.classList.toggle('active', button.dataset.architectTool === architectTool);
      });
    }

    function updateChaosSelection() {
      const selected = new Set(Neo.normalizeChaosSelection?.(Neo.selectedChaos || []) || []);
      const owned = Neo.getOwnedChaosSet?.() || new Set();
      const loopCrystals = Math.max(0, Number(Neo.metaProgress?.loopCrystals || 0));
      view.chaosButtons?.forEach(button => {
        const key = button.dataset.chaos || '';
        const def = Neo.CHAOS_DEFS?.[key];
        if (!def) return;
        const isOwned = owned.has(key);
        const isSelected = selected.has(key);
        const canAfford = loopCrystals >= Number(def.cost || 0);
        const armed = isModPurchaseArmed('chaos', key);
        button.style.setProperty('--challenge-accent', def.accent || '#8dd4ff');
        button.classList.add('mod-card');
        button.classList.toggle('purchased', isOwned);
        button.classList.toggle('sel', isSelected);
        button.classList.toggle('mod-card--buyable', !isOwned && canAfford);
        button.classList.toggle('mod-card--unaffordable', !isOwned && !canAfford);
        button.classList.toggle('mod-card--armed', armed);
        button.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        button.title = isOwned ? def.description : `${def.description} Cost: ${def.cost} Loop Crystals`;
        button.innerHTML = renderModCardContent(def, {
          isUnlocked: true, isOwned, isSelected, canAfford, armed,
        }, { category: 'chaos', metaLabel: 'Chaos', rewardLabel: '' });
      });
      if (view.chaosHint) {
        view.chaosHint.textContent = `${selected.size} ON THIS RUN${selected.size ? ' · NO CRYSTAL BONUS' : ''}`;
      }
      const chaosLoopCount = document.getElementById('chaosLoopCount');
      if (chaosLoopCount) chaosLoopCount.textContent = loopCrystals;
      drawLoopCrystalIcons(document.getElementById('challengePanel') || document);
      paintModCardIcons(view.modsChaosPane || document);
      renderArchitectEditor();
    }

    function getMetaChallengeContext() {
      const loopCrystals = Math.max(0, Number(Neo.metaProgress?.loopCrystals || 0));
      const unlocked = typeof Neo.getUnlockedChallengeSet === 'function'
        ? Neo.getUnlockedChallengeSet()
        : new Set((Neo.CHALLENGE_ORDER || []).filter(key => loopCrystals >= Number(Neo.CHALLENGE_DEFS[key]?.unlockLoops || 0)));
      const owned = typeof Neo.getOwnedChallengeSet === 'function'
        ? Neo.getOwnedChallengeSet()
        : new Set(Neo.normalizeChallengeSelection?.(Neo.metaProgress?.unlockedChallenges || []) || []);
      const selected = new Set(Neo.normalizeChallengeSelection?.(Neo.selectedChallenges || []) || []);
      return { loopCrystals, unlocked, owned, selected };
    }

    function renderMetaChallengeCard(key, context) {
      const def = Neo.CHALLENGE_DEFS[key];
      if (!def) return '';
      const isUnlocked = context.unlocked.has(key);
      const isOwned = context.owned.has(key);
      const isSelected = context.selected.has(key);
      const status = getChallengeStatus(def, { isUnlocked, isOwned, isSelected });
      const className = [
        'meta-challenge-card',
        !isUnlocked ? 'meta-challenge-card--locked' : '',
        isOwned ? 'meta-challenge-card--owned' : '',
        isSelected ? 'meta-challenge-card--active' : '',
      ].filter(Boolean).join(' ');
      return `<div class="${className}" style="--challenge-accent:${getChallengeAccent(def)}">
        <span class="meta-challenge-card__icon">${Neo.escapeHtml(def.icon || '!')}</span>
        <div class="meta-challenge-card__body">
          <div class="meta-challenge-card__top">
            <b>${Neo.escapeHtml(def.name)}</b>
            <em>${status}</em>
          </div>
          <div class="meta-challenge-card__tags">
            <span>${Neo.escapeHtml(def.theme || 'Challenge')}</span>
            <span>${Neo.escapeHtml(def.reward || 'Challenge reward')}</span>
          </div>
          <p>${Neo.escapeHtml(def.description)}</p>
        </div>
      </div>`;
    }

    function renderMetaProgressionInfo() {
      const context = getMetaChallengeContext();
      const selectedCount = context.selected.size;
      const ownedCount = context.owned.size;
      const challengeBonus = Math.max(0, Math.round(Neo.getActiveChallengeCrystalBonusMultiplier?.() || 0));
      const ownedLegacy = new Set(Neo.metaProgress?.unlockedLegacy || []);
      const legacyOrder = Neo.LEGACY_ORDER || [];
      const legacyCards = legacyOrder.map(key => {
        const def = Neo.LEGACY_UPGRADES[key];
        if (!def) return '';
        const isOwned = ownedLegacy.has(key);
        const status = isOwned ? 'UNLOCKED' : context.loopCrystals >= def.cost ? `BUY ${def.cost} ${LC}` : `NEED ${def.cost} ${LC}`;
        return `<div class="meta-legacy-card${isOwned ? ' meta-legacy-card--owned' : ''}">
          <span class="meta-legacy-card__sigil">${LC}</span>
          <div>
            <div class="meta-legacy-card__top">
              <b>${Neo.escapeHtml(def.name)}</b>
              <em>${status}</em>
            </div>
            <p>${Neo.escapeHtml(def.effect || def.description || '')}</p>
          </div>
        </div>`;
      }).join('');
      return `<div class="meta-info-layout">
        <div class="meta-crystal-overview">
          ${LC}
          <div class="meta-crystal-overview__balance"><b>${context.loopCrystals}</b><span>Loop Crystals</span></div>
          <p>Earned by completing loops. Spend them on run modifiers or permanent upgrades.</p>
        </div>
        <div class="meta-info-summary">
          <div class="meta-info-summary__stat"><span>Run Modifiers</span><b>${ownedCount}/${(Neo.CHALLENGE_ORDER || []).length}</b><small>${selectedCount} active · +${challengeBonus}% crystals</small></div>
          <div class="meta-info-summary__stat"><span>Permanent Upgrades</span><b>${ownedLegacy.size}/${legacyOrder.length}</b><small>Always active</small></div>
        </div>
        <section class="meta-info-section">
          <div class="meta-info-section__head">
            <h3>Challenge Shop <small>Run modifiers</small></h3>
            <span>${selectedCount} active</span>
          </div>
          <div class="meta-challenge-grid">
            ${(Neo.CHALLENGE_ORDER || []).map(key => renderMetaChallengeCard(key, context)).join('')}
          </div>
        </section>
        <section class="meta-info-section">
          <div class="meta-info-section__head">
            <h3>Legacy Upgrades <small>Permanent bonuses</small></h3>
            <span>${ownedLegacy.size}/${legacyOrder.length} unlocked</span>
          </div>
          <div class="meta-legacy-grid">${legacyCards}</div>
        </section>
      </div>`;
    }

    function isCompactObjectiveViewport() {
      return window.innerWidth <= 920;
    }

    function getObjectiveCompactSummary(entries = []) {
      if (!entries.length) return 'No objectives';
      const doneCount = entries.filter(entry => String(entry?.state || '') === 'done').length;
      const primary = entries.find(entry => String(entry?.state || '') !== 'done') || entries[0];
      const primaryText = String(primary?.text || '').trim();
      return `${doneCount}/${entries.length} done${primaryText ? ` • ${primaryText}` : ''}`;
    }

    function syncObjectiveTrackerCompactState() {
      if (!view.objectiveTracker) return;
      const compact = isCompactObjectiveViewport();
      if (compact !== objectiveCompactMode) {
        objectiveCompactMode = compact;
        objectiveExpanded = compact ? false : true;
      }

      if (!objectiveTrackerVisible) {
        view.objectiveTracker.classList.remove('objective-tracker--compact', 'objective-tracker--expanded');
        if (view.objectiveSummary) view.objectiveSummary.classList.add('hidden');
        if (view.objectiveList) view.objectiveList.classList.remove('hidden');
        if (view.objectiveToggle) {
          view.objectiveToggle.classList.add('hidden');
          view.objectiveToggle.setAttribute('aria-expanded', 'false');
        }
        return;
      }

      view.objectiveTracker.classList.toggle('objective-tracker--compact', objectiveCompactMode);
      view.objectiveTracker.classList.toggle('objective-tracker--expanded', !objectiveCompactMode || objectiveExpanded);
      if (view.objectiveToggle) {
        const showToggle = objectiveCompactMode;
        view.objectiveToggle.classList.toggle('hidden', !showToggle);
        view.objectiveToggle.setAttribute('aria-expanded', objectiveExpanded ? 'true' : 'false');
        view.objectiveToggle.textContent = objectiveExpanded ? 'Hide' : 'Show';
      }
      if (view.objectiveSummary) {
        const showSummary = objectiveCompactMode && !objectiveExpanded;
        view.objectiveSummary.classList.toggle('hidden', !showSummary);
        view.objectiveSummary.textContent = showSummary ? getObjectiveCompactSummary(objectiveEntriesCache) : '';
      }
      if (view.objectiveList) {
        view.objectiveList.classList.toggle('hidden', objectiveCompactMode && !objectiveExpanded);
      }
    }

    function setObjectiveLayout(layout) {
      if (!view.objectiveTracker) return;
      const objectiveHudEntry = window.NeoSettings?.getHudElements?.()?.objectives;
      const requestSignature = [
        layout?.left ?? '', layout?.top ?? '', layout?.right ?? '', layout?.bottom ?? '',
        window.innerWidth, window.innerHeight,
        objectiveHudEntry?.x ?? 0, objectiveHudEntry?.y ?? 0,
        objectiveHudEntry?.scale ?? '', objectiveHudEntry?.visible ?? '',
      ].join('|');
      if (requestSignature === objectiveLayoutRequestSignature) return;
      objectiveLayoutRequestSignature = requestSignature;
      const hasManualObjectiveOffset = !!objectiveHudEntry
        && (Number(objectiveHudEntry.x || 0) !== 0 || Number(objectiveHudEntry.y || 0) !== 0);
      if (hasManualObjectiveOffset) {
        if (objectiveLayoutCache !== null) {
          view.objectiveTracker.style.removeProperty('top');
          view.objectiveTracker.style.removeProperty('right');
          view.objectiveTracker.style.removeProperty('width');
          view.objectiveTracker.style.removeProperty('max-height');
          view.objectiveTracker.style.removeProperty('overflow-y');
          objectiveLayoutCache = null;
        }
        syncObjectiveTrackerCompactState();
        return;
      }
      if (!layout) {
        if (objectiveLayoutCache !== null) {
          view.objectiveTracker.style.removeProperty('top');
          view.objectiveTracker.style.removeProperty('right');
          view.objectiveTracker.style.removeProperty('width');
          view.objectiveTracker.style.removeProperty('max-height');
          view.objectiveTracker.style.removeProperty('overflow-y');
          objectiveLayoutCache = null;
        }
        return;
      }

      const margin = 8;
      const gap = window.innerWidth <= 920 ? 16 : 24;
      const trackerScale = Neo.clamp(Number(objectiveHudEntry?.scale || window.NeoSettings?.getAccess?.()?.hudScale || 1), 0.5, 2);
      const trackerAvailableWidth = Math.max(1, (window.innerWidth - margin * 2) / trackerScale);
      const trackerMinWidth = Math.min(216, trackerAvailableWidth);
      const trackerWidth = Math.round(Neo.clamp(window.innerWidth <= 920 ? 248 : 284, trackerMinWidth, trackerAvailableWidth));
      const maxRight = Math.max(margin, window.innerWidth - trackerWidth * trackerScale - margin);
      let right = Math.round(Neo.clamp(window.innerWidth - layout.left + gap, margin, maxRight));
      let top = Math.max(margin, Math.round(layout.top));
      let maxHeight = Math.floor(window.innerHeight - top - margin);

      // Keep objectives beside the minimap when possible; if vertical space is
      // too tight, drop below the map as the fallback.
      if (maxHeight < 184) {
        top = Math.max(margin, Math.round(layout.bottom + gap));
        right = Math.round(Neo.clamp(window.innerWidth - layout.right, margin, maxRight));
        maxHeight = Math.floor(window.innerHeight - top - margin);
      }

      const nextLayout = {
        top,
        right,
        width: trackerWidth,
        maxHeight: Math.max(148, maxHeight),
      };
      if (!objectiveLayoutCache
        || objectiveLayoutCache.top !== nextLayout.top
        || objectiveLayoutCache.right !== nextLayout.right
        || objectiveLayoutCache.width !== nextLayout.width
        || objectiveLayoutCache.maxHeight !== nextLayout.maxHeight) {
        view.objectiveTracker.style.top = `${nextLayout.top}px`;
        view.objectiveTracker.style.right = `${nextLayout.right}px`;
        view.objectiveTracker.style.width = `${nextLayout.width}px`;
        view.objectiveTracker.style.maxHeight = `${nextLayout.maxHeight}px`;
        view.objectiveTracker.style.overflowY = 'auto';
        objectiveLayoutCache = nextLayout;
      }
      syncObjectiveTrackerCompactState();
    }

    if (view.objectiveToggle) {
      view.objectiveToggle.addEventListener('click', () => {
        if (!objectiveCompactMode || !objectiveTrackerVisible) return;
        objectiveExpanded = !objectiveExpanded;
        syncObjectiveTrackerCompactState();
      });
    }

    if (view.objectiveClose) {
      // Closing the panel turns off the "Objective panel" gameplay setting, so it
      // stays hidden (and persists) until re-enabled from Settings.
      view.objectiveClose.addEventListener('click', () => {
        if (window.NeoSettings?.setShowObjectivePanel) {
          window.NeoSettings.setShowObjectivePanel(false);
        } else {
          objectiveTrackerVisible = false;
          view.objectiveTracker?.classList.add('hidden');
          view.objectiveTracker?.setAttribute('aria-hidden', 'true');
          syncObjectiveTrackerCompactState();
        }
      });
    }

    window.addEventListener('resize', () => {
      syncObjectiveTrackerCompactState();
    });

    function getVisibleRunHistoryEntries() {
      if (runHistoryModeFilter === 'all') return runHistoryEntries;
      return runHistoryEntries.filter(entry => Neo.normalizeGameMode(entry.mode) === runHistoryModeFilter);
    }

    function setTextIfChanged(node, nextValue) {
      if (!node) return;
      const value = String(nextValue ?? '');
      if (node.textContent !== value) node.textContent = value;
    }

    function getSkillCacheValue(skill) {
      if (!skill) return null;
      const timers = Array.isArray(skill.timers) ? skill.timers.join(',') : '';
      return `${skill.current}|${skill.max}|${!!skill.active}|${skill.charges}|${skill.maxCharges}|${timers}`;
    }

    function updateSkillCardIfChanged(name, skill) {
      if (!skill) return;
      const nextCache = getSkillCacheValue(skill);
      if (hudRenderCache.skills[name] === nextCache) return;
      hudRenderCache.skills[name] = nextCache;
      setSkillCard(name, skill.current, skill.max, !!skill.active, skill.charges, skill.maxCharges, skill.timers);
    }

    function renderRunHistoryModeTabs() {
      view.runHistoryModeTabs.forEach(tab => {
        const tabMode = tab.dataset.mode || 'all';
        const active = tabMode === runHistoryModeFilter;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-pressed', String(active));
      });
    }

    function makeContainer(element, visibleDisplay = '') {
      return {
        show() {
          if (!element) return;
          element.classList.remove('hidden');
          element.style.display = visibleDisplay;
        },
        hide() {
          if (!element) return;
          element.classList.add('hidden');
          element.style.display = 'none';
        },
      };
    }

    function setSkillCard(name, current, max, active = false, charges = 0, maxCharges = 1, timers = null) {
      const fill = name === 'melee' ? view.fillMelee
        : name === 'laser' ? view.fillLaser
          : name === 'smash' ? view.fillSmash
            : view.fillDash;
      const time = name === 'melee' ? view.timeMelee
        : name === 'laser' ? view.timeLaser
          : name === 'smash' ? view.timeSmash
            : view.timeDash;
      const card = view.actionCards[name];
      if (card) card.hidden = maxCharges === 0;
      const ready = charges > 0 && !active;
      // One fill fraction per recovering charge, derived from its own timer, so a
      // freshly-spent pip starts near empty instead of inheriting the progress of
      // an earlier in-flight timer (which made extra charges look auto-loaded).
      const pipFills = computePipFills(charges, maxCharges, max, current, timers);
      const partialCharge = pipFills[charges] || 0;
      const ratio = maxCharges <= 0 ? 0 : Neo.clamp((charges + partialCharge) / maxCharges, 0, 1);
      if (fill) fill.style.height = `${ratio * 100}%`;
      if (time) {
        time.textContent = active
          ? 'CAST'
          : maxCharges > 1 && charges > 0
            ? `${charges}/${maxCharges}`
            : ready
              ? 'READY'
              : current.toFixed(1);
      }
      if (card) {
        card.classList.toggle('ready', ready);
        updateSkillCharges(card, charges, maxCharges, pipFills);
      }
    }

    // Build a per-pip fill array of length maxCharges: charges in hand read full,
    // each recovering charge reads the progress of its own timer. Timers are
    // sorted most-progressed first so pips fill left-to-right as charges return.
    function computePipFills(charges, maxCharges, max, current, timers) {
      const fills = new Array(Math.max(0, maxCharges)).fill(0);
      for (let i = 0; i < charges && i < fills.length; i += 1) fills[i] = 1;
      if (max <= 0) return fills;
      const list = Array.isArray(timers) && timers.length
        ? timers.slice()
        : (current > 0 ? [current] : []);
      // Least time remaining first -> fullest pip first, placed after the held charges.
      list.sort((a, b) => a - b);
      for (let i = 0; i < list.length && charges + i < fills.length; i += 1) {
        fills[charges + i] = Neo.clamp(1 - (list[i] / max), 0, 1);
      }
      return fills;
    }

    // Render one pip per charge so skills with extra charges read at a glance:
    // filled pips = charges in hand, recovering pips fill from their own timers.
    function updateSkillCharges(card, charges, maxCharges, pipFills) {
      let pips = card.querySelector('.skill-charges');
      if (maxCharges <= 1) {
        if (pips) pips.remove();
        return;
      }
      if (!pips || pips.childElementCount !== maxCharges) {
        if (!pips) {
          pips = document.createElement('div');
          pips.className = 'skill-charges';
          card.appendChild(pips);
        }
        pips.replaceChildren();
        for (let i = 0; i < maxCharges; i += 1) {
          pips.appendChild(document.createElement('i'));
        }
      }
      const dots = pips.children;
      for (let i = 0; i < dots.length; i += 1) {
        const value = pipFills[i] || 0;
        const filled = i < charges;
        const filling = !filled && value > 0;
        dots[i].classList.toggle('full', filled);
        dots[i].classList.toggle('charging', filling);
        dots[i].style.setProperty('--pip', value);
      }
    }

    function resolveDialoguePortraitKey(speaker = '') {
      const raw = String(speaker || '').trim();
      if (!raw) return Neo.getPlayerSpriteKey();
      const normalized = raw
        .toLowerCase()
        .replace(/[^a-z0-9 ]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!normalized) return Neo.getPlayerSpriteKey();

      const directKey = normalized.replace(/ /g, '_');
      if (Neo.SPRITE_DEFS[directKey]) return directKey;

      const noRival = normalized.replace(/^rival\s+/, '');
      const noRivalKey = noRival.replace(/ /g, '_');
      if (Neo.SPRITE_DEFS[noRivalKey]) return noRivalKey;

      if (normalized.includes('knight')) return 'thorn_knight';
      if (normalized.includes('knave')) return 'artificer_knave';
      if (normalized.includes('thorn')) return 'thorn_knight';
      if (normalized.includes('princess')) return 'princess';
      // The Metao hero is sometimes addressed as "Mateo" in dialogue — accept
      // both spellings so the portrait still resolves to the metao sprite.
      if (normalized.includes('metao') || normalized.includes('mateo')) return 'metao';
      if (normalized.includes('gelleh') || normalized.includes('granialla')) return 'gelleh';
      if (normalized.includes('mooggy')) return 'mooggy';
      if (normalized.includes('sarge')) return 'sarge';
      if (normalized.includes('queen')) return 'queen_cult';
      if (normalized.includes('bulk') && normalized.includes('golem')) return 'bulk_golem';
      if (normalized.includes('artificer')) return 'artificer_knave';
      if (normalized.includes('antony') || normalized.includes('blemmye')) return 'antony_blemmye';
      if (normalized === 'devil') return 'handsome_devil';
      if (normalized.includes('handsome') && normalized.includes('devil')) return 'handsome_devil';
      if (normalized.includes('golem')) return 'golem';
      if (normalized.includes('god')) return 'god';
      if (normalized.includes('mirror')) return Neo.getPlayerSpriteKey();
      return 'hunter';
    }

    function renderDialogue() {

      if (!view.dialogueOverlay || !view.dialogueSpeaker || !view.dialogueText) return;
      const snapshot = dialogueRuntime?.getSnapshot?.() || { active: false, speaker: 'GOD', visibleText: '', isFullyTyped: false };


      if (dialogueRenderCache.active !== snapshot.active) {
        view.dialogueOverlay.classList.toggle('hidden', !snapshot.active);
        view.dialogueOverlay.style.display = snapshot.active ? 'flex' : 'none';
        view.dialogueOverlay.setAttribute('aria-hidden', snapshot.active ? 'false' : 'true');
        dialogueRenderCache.active = snapshot.active;
      }
      if (!snapshot.active) {
        dialogueRenderCache.portraitKey = null;
        if (view.dialoguePortrait instanceof HTMLCanvasElement) {
          const portraitCtx = view.dialoguePortrait.getContext('2d');
          portraitCtx?.clearRect(0, 0, view.dialoguePortrait.width, view.dialoguePortrait.height);
        }
        return;
      }

      const speaker = snapshot.speaker || 'GOD';
      const text = snapshot?.visibleText;

      if (dialogueRenderCache.speaker !== speaker) {
        view.dialogueSpeaker.textContent = speaker;
        dialogueRenderCache.speaker = speaker;
      }
      if (dialogueRenderCache.text !== text) {
        view.dialogueText.textContent = text;
        dialogueRenderCache.text = text;
      }
      if (view.dialoguePortrait instanceof HTMLCanvasElement) {

       const spriteKey = resolveDialoguePortraitKey(speaker);
        if (dialogueRenderCache.portraitKey !== spriteKey) {
          Neo.drawSpriteToCanvas(view.dialoguePortrait, Neo.getPortraitSpriteKey?.(spriteKey) || spriteKey, view.dialoguePortrait.width);
          dialogueRenderCache.portraitKey = spriteKey;

        }
      }
      if (view.dialogueHint) {
        const inputMode = window.NeoSettings?.getEffectiveInputMode?.() || 'keyboard';
        const inputLabel = inputMode === 'touch' ? 'TAP' : inputMode === 'gamepad' ? 'A BUTTON' : 'ENTER';
        const hint = `${inputLabel} TO ${snapshot.isFullyTyped ? 'CONTINUE' : 'SKIP'}`;
        if (dialogueRenderCache.hint !== hint) {
          view.dialogueHint.textContent = hint;
          dialogueRenderCache.hint = hint;
        }
      }
    }

    // Gallery cutscenes can run before the main game loop has started. Render
    // directly from manager changes as well as from tick(); the cache above
    // keeps this inexpensive during normal gameplay.
    dialogueRuntime?.onChange?.(renderDialogue);

    function renderEntityDialogue() {
      const layer = view.entityDialogueLayer;
      if (!layer) return;
      const bubbles = worldSpeechRuntime?.getActive?.() || [];
      layer.classList.toggle('hidden', bubbles.length === 0);
      layer.style.display = bubbles.length ? 'block' : 'none';
      layer.setAttribute('aria-hidden', bubbles.length ? 'false' : 'true');
      if (!bubbles.length) {
        if (entityDialogueNodes.size) {
          entityDialogueNodes.forEach(node => node.el.remove());
          entityDialogueNodes.clear();
        }
        return;
      }
      const rect = Neo.canvas.getBoundingClientRect();
      const scaleX = rect.width / Neo.canvas.width;
      const scaleY = rect.height / Neo.canvas.height;
      const activeKeys = new Set();
      bubbles.forEach((bubble, index) => {
        const key = String(bubble.id || `${bubble.speaker || ''}:${index}`);
        activeKeys.add(key);
        const screenX = (bubble.anchor.x - Neo.camera.x) * scaleX;
        const screenY = (bubble.anchor.y - Neo.camera.y - (bubble.offsetY || 48)) * scaleY;
        let node = entityDialogueNodes.get(key);
        if (!node) {
          const el = document.createElement('div');
          el.className = 'entity-dialogue-bubble';
          const textNode = document.createElement('div');
          textNode.className = 'entity-dialogue-text';
          el.appendChild(textNode);
          node = { el, textNode, nameNode: null, visible: false };
          entityDialogueNodes.set(key, node);
        }
        if (screenX < -140 || screenX > rect.width + 140 || screenY < -140 || screenY > rect.height + 80) {
          if (node.visible) {
            node.el.style.display = 'none';
            node.visible = false;
          }
          return;
        }
        const tone = bubble.tone || 'boss';
        if (node.el.dataset.tone !== tone) node.el.dataset.tone = tone;
        const left = `${screenX}px`;
        const top = `${screenY}px`;
        if (node.el.style.left !== left) node.el.style.left = left;
        if (node.el.style.top !== top) node.el.style.top = top;
        if (!node.visible) {
          node.el.style.display = '';
          node.visible = true;
        }
        const speaker = bubble.speaker || '';
        if (speaker) {
          if (!node.nameNode) {
            const name = document.createElement('div');
            name.className = 'entity-dialogue-name';
            node.nameNode = name;
            node.el.insertBefore(name, node.textNode);
          }
          if (node.nameNode.textContent !== speaker) node.nameNode.textContent = speaker;
        } else if (node.nameNode) {
          node.nameNode.remove();
          node.nameNode = null;
        }
        const text = bubble.visibleText || '';
        if (node.textNode.textContent !== text) node.textNode.textContent = text;
        if (!node.el.isConnected) layer.appendChild(node.el);
      });
      entityDialogueNodes.forEach((node, key) => {
        if (activeKeys.has(key)) return;
        node.el.remove();
        entityDialogueNodes.delete(key);
      });
    }

    function shouldShowOrientationPrompt(state = activeState) {
      if (orientationPromptDismissed) return false;
      if (!orientationPromptStates.has(state || 'menu')) return false;
      if (typeof window.matchMedia !== 'function') return false;
      return window.matchMedia('(orientation: portrait) and (max-width: 940px) and (pointer: coarse)').matches;
    }

    function updateOrientationPrompt(state = activeState) {
      const prompt = document.getElementById('orientationPrompt');
      if (!prompt) return;
      const show = shouldShowOrientationPrompt(state);
      prompt.classList.toggle('hidden', !show);
      prompt.setAttribute('aria-hidden', show ? 'false' : 'true');
    }

    async function tryLockLandscape() {
      const status = document.getElementById('orientationPromptStatus');
      if (status) status.textContent = 'Requesting landscape...';
      try {
        if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
          await document.documentElement.requestFullscreen();
        }
        if (screen.orientation?.lock) {
          await screen.orientation.lock('landscape');
          orientationPromptDismissed = true;
          try { sessionStorage.setItem('neonyke:orientationPromptDismissed', '1'); } catch {}
          updateOrientationPrompt();
          return;
        }
        throw new Error('orientation lock unavailable');
      } catch {
        if (status) status.textContent = 'Your browser will not rotate automatically here. Rotate the device or continue anyway.';
      }
    }

    function dismissOrientationPrompt() {
      orientationPromptDismissed = true;
      try { sessionStorage.setItem('neonyke:orientationPromptDismissed', '1'); } catch {}
      updateOrientationPrompt();
    }

    function bindOrientationPrompt() {
      if (orientationPromptBound) return;
      orientationPromptBound = true;
      const prompt = document.getElementById('orientationPrompt');
      prompt?.addEventListener('click', event => {
        const button = event.target instanceof Element ? event.target.closest('[data-orientation-action]') : null;
        if (!button) return;
        const action = button.getAttribute('data-orientation-action');
        if (action === 'lock') void tryLockLandscape();
        else if (action === 'continue') dismissOrientationPrompt();
      });
      window.addEventListener('resize', () => updateOrientationPrompt(), { passive: true });
      window.addEventListener('orientationchange', () => setTimeout(() => updateOrientationPrompt(), 120), { passive: true });
      updateOrientationPrompt();
    }

    function fallbackState(state) {
      const show = state || 'menu';
      if (document.body) document.body.dataset.neoState = show;
      updateOrientationPrompt(show);
      function setVisible(element, visible, displayValue = '') {
        if (!element) return;
        element.classList.toggle('hidden', !visible);
        element.style.display = visible ? displayValue : 'none';
      }
      view.start.classList.toggle('hidden',     show !== 'menu');
      view.charSelect?.classList.toggle('hidden', show !== 'charselect');
      view.dead.classList.toggle('hidden',      show !== 'dead');
      view.win.classList.toggle('hidden',       show !== 'win');
      const inventoryPause = !!Neo.inventoryPauseActive && !!view.invPanel && !view.invPanel.classList.contains('hidden');
      const pauseVisible = show === 'pause' && !inventoryPause;
      if (view.pause) {
        if (pauseVisible) {
          Neo.clearPanelCloseEffect?.(view.pause);
          view.pause.classList.remove('hidden');
          view.pause.setAttribute('aria-hidden', 'false');
          // Replay the same cinematic title component the main menu uses.
          // (The animator clears prior letters, so it's safe to call every time
          // the pause overlay opens — no wasHidden gate needed.)
          window.NeoAnimateMenuTitle?.(
            document.getElementById('pauseMenuLetters'),
            document.getElementById('pauseMenuSubtitle')
          );
        } else {
          if (!inventoryPause && !view.pause.classList.contains('hidden')) Neo.playPanelCloseEffect?.(view.pause);
          else if (inventoryPause) Neo.clearPanelCloseEffect?.(view.pause);
          view.pause.classList.add('hidden');
          view.pause.setAttribute('aria-hidden', 'true');
        }
      }
      const inPlay = show === 'play' || show === 'cutscene' || show === 'pause' || show === 'dialogue' || show === 'dying';
      setVisible(view.hud, false, 'none');
      setVisible(view.actionBar, show === 'play' || show === 'pause' || show === 'dying', '');
      setVisible(view.hudLower, show === 'play' || show === 'pause', '');
      setVisible(view.equipmentSlots, show === 'play' || show === 'pause', '');
      setVisible(view.playerStats, inPlay, '');
      setVisible(view.coinDisplay, inPlay, 'flex');
      setVisible(view.centerDisplay, inPlay, '');
      setVisible(view.objectiveTracker, inPlay, '');
      setVisible(view.dialogueOverlay, show === 'dialogue', 'flex');
      if (show !== 'play') setVisible(view.tutorialOverlay, false, 'flex');
      setVisible(view.entityDialogueLayer, inPlay, 'block');
      if (!inPlay && view.challengeStatus) {
        view.challengeStatus.classList.add('hidden');
        view.challengeStatus.setAttribute('aria-hidden', 'true');
      }
      if (show !== 'charselect') { setChallengePanelOpen(false); setLegacyPanelOpen(false); }
      if (show !== 'menu' && show !== 'pause') setRunHistoryOpen(false);
      if (show !== 'menu') { setAltModesPanelOpen(false); setCompetitivePanelOpen(false); setMultiplayerPanelOpen(false); setSandboxPanelOpen(false); }
      if (show !== 'charselect') setCustomCharacterPanelOpen(false);
      if (show !== 'menu') tutorialMenuOfferVisible = false;
      setVisible(view.endlessHud, inPlay && Neo.gameMode === 'endless', 'flex');
      const practicePanelVisible = inPlay && Neo.gameMode === 'practice' && Neo.practiceVariant === 'standard' && show !== 'dying';
      // 'flex' (not 'block') so the head/body column that makes the body
      // scroll inside a resized panel survives the inline display write.
      setVisible(view.practicePanel, practicePanelVisible, 'flex');
      view.practicePanel?.setAttribute('aria-hidden', practicePanelVisible ? 'false' : 'true');
      // Repaint on open so the mirror-knight icon tracks the character actually
      // in play, and so a mid-session atlas rebuild can't leave blank canvases.
      if (practicePanelVisible) Neo.paintPracticeEnemyIcons?.();
      const isBossRush = Neo.gameMode === 'boss_rush' || Neo.gameMode === 'rival_rumble';
      if (view.timerFloorSlot) view.timerFloorSlot.style.display = isBossRush ? 'none' : '';
      if (view.timerBossSlot) view.timerBossSlot.style.display = isBossRush ? '' : 'none';
      updateOrientationPrompt(show);
    }

    function blurIfFocusInside(panel) {
      const active = document.activeElement;
      if (active && panel?.contains(active)) active.blur();
    }

    function setChallengePanelOpen(open) {
      if (open) Neo.mountLazyPanel?.('challengePanel');
      challengePanelOpen = !!open;
      if (!challengePanelOpen) blurIfFocusInside(view.challengePanel);
      view.challengePanel?.classList.toggle('hidden', !challengePanelOpen);
      view.challengePanel?.setAttribute('aria-hidden', challengePanelOpen ? 'false' : 'true');
      view.challengeToggle?.setAttribute('aria-expanded', challengePanelOpen ? 'true' : 'false');
      if (!challengePanelOpen) legacyPanelOpen = false;
      // Never leave a purchase half-confirmed across an open/close cycle.
      if (disarmModPurchase()) Neo.updateCharacterSelectionUI?.();
    }

    let legacyPanelOpen = false;
    const MODS_TABS = new Set(['challenges', 'chaos', 'legacy']);
    function setModsTab(tab = 'challenges') {
      const next = MODS_TABS.has(tab) ? tab : 'challenges';
      legacyPanelOpen = next === 'legacy';
      // Leaving a pane cancels its pending buy, so returning later never lands
      // on a card that is still one click from spending.
      const wasArmed = disarmModPurchase();
      view.modsChallengesPane?.classList.toggle('hidden', next !== 'challenges');
      view.modsChaosPane?.classList.toggle('hidden', next !== 'chaos');
      view.modsLegacyPane?.classList.toggle('hidden', next !== 'legacy');
      view.modsTabs?.forEach(button => {
        const active = button.dataset.modsTab === next;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
        button.tabIndex = active ? 0 : -1;
      });
      if (wasArmed) Neo.updateCharacterSelectionUI?.();
    }

    function setLegacyPanelOpen(open) {
      legacyPanelOpen = !!open;
      if (legacyPanelOpen) {
        setModsTab('legacy');
        setChallengePanelOpen(true);
      }
    }

    let runHistoryView = 'info';
    let activeInfoTab = 'items';
    const infoSearchQueries = { items: '', scrolls: '', weapons: '', moves: '', enemies: '' };
    const searchableInfoTabs = new Set(['items', 'scrolls', 'weapons', 'moves', 'enemies']);
    // Tabs whose entries carry a rarity, so the Rarity/A–Z sort toggle is meaningful.
    const sortableInfoTabs = new Set(['items', 'weapons', 'moves']);
    // Per-tab sort mode: 'rarity' (default, groups by tier/slot) or 'name' (A–Z).
    const infoSortModes = { items: 'rarity', weapons: 'rarity', moves: 'rarity' };
    const compareByName = (a, b) => (a.name || '').localeCompare(b.name || '');
    // Returns the comparator for a tab: the supplied grouped comparator in 'rarity'
    // mode, or a pure A–Z compare in 'name' mode.
    function infoSortComparator(tab, groupedCompare) {
      return infoSortModes[tab] === 'name' ? compareByName : groupedCompare;
    }
    const infoTabResultLabels = {
      items: 'item',
      scrolls: 'scroll',
      weapons: 'weapon',
      moves: 'move',
      enemies: 'enemy',
      characters: 'character',
      meta: 'meta',
    };

    function infoEsc(value) {
      return Neo.escapeHtml ? Neo.escapeHtml(value) : String(value ?? '').replace(/[&<>"']/g, ch => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      }[ch]));
    }

    function setInfoResultStatus(tab, count) {
      if (!view.rhInfoResultStatus) return;
      const label = infoTabResultLabels[tab] || 'info';
      const query = infoSearchQueries[tab] || '';
      const suffix = query ? ` matching "${query}"` : '';
      view.rhInfoResultStatus.textContent = `${count} ${label} ${count === 1 ? 'entry' : 'entries'}${suffix}.`;
    }

    function getInfoResultSummary(tab, count) {
      const label = infoTabResultLabels[tab] || 'info';
      const query = infoSearchQueries[tab] || '';
      const suffix = query ? ` for "${infoEsc(query)}"` : '';
      return `<div class="info-result-summary">${count} ${infoEsc(label)} ${count === 1 ? 'entry' : 'entries'}${suffix}</div>`;
    }

    function setRunHistoryOpen(open) {
      if (open) {
        Neo.mountLazyPanel?.('runHistoryPanel');
        ensureRunHistoryPanelCanOverlayGame();
      }
      runHistoryOpen = !!open;
      if (!runHistoryOpen) blurIfFocusInside(view.runHistoryPanel);
      view.runHistoryPanel?.classList.toggle('hidden', !runHistoryOpen);
      view.runHistoryPanel?.setAttribute('aria-hidden', runHistoryOpen ? 'false' : 'true');
      if (view.runHistoryBtn) {
        view.runHistoryBtn.textContent = runHistoryOpen ? 'HIDE ARCHIVE' : 'ARCHIVE';
        view.runHistoryBtn.setAttribute('aria-expanded', runHistoryOpen ? 'true' : 'false');
      }
      if (open) {
        paintMenuTabIcons(view.runHistoryPanel);
        setRunHistoryView('info');
      }
    }

    function setRunHistoryView(view_) {
      runHistoryView = view_;
      const showAch     = view_ === 'achievements';
      const showProfile = view_ === 'profile';
      const showInfo    = view_ === 'info';
      const showBlog    = view_ === 'blog';
      const showRuns    = !showAch && !showProfile && !showInfo && !showBlog;
      view.runHistoryBody?.classList.toggle('hidden', !showRuns);
      view.runHistoryEmpty?.classList.toggle('hidden', true);
      view.achievementsList?.classList.toggle('hidden', !showAch);
      view.rhProfilePanel?.classList.toggle('hidden', !showProfile);
      view.rhInfoPanel?.classList.toggle('hidden', !showInfo);
      view.rhBlogPanel?.classList.toggle('hidden', !showBlog);
      const titles = { achievements: 'ACHIEVEMENTS', profile: 'PROFILE', runs: 'RUN HISTORY', info: 'ARCHIVE', blog: 'BLOG' };
      if (view.runHistoryPanelTitle) view.runHistoryPanelTitle.textContent = titles[view_] ?? 'ARCHIVE';
      view.runHistoryViewTabs?.forEach(t => {
        const active = t.dataset.view === view_;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
        t.tabIndex = active ? 0 : -1;
      });
      if (showAch) populateAchievementsPanel();
      else if (showProfile) {
        if (view.rhBankCoins)  view.rhBankCoins.textContent  = Neo.metaProgress.coins ?? 0;
        if (view.rhLoopCount)  view.rhLoopCount.textContent  = Neo.metaProgress.loopCrystals ?? 0;
        if (view.rhBestFloor)  view.rhBestFloor.textContent  = Neo.metaProgress.bestFloor ?? 1;
        if (view.rhSaveState)  view.rhSaveState.textContent  = view.saveState?.textContent ?? '—';
      }
      else if (showInfo) populateInfoPanel(activeInfoTab);
      else if (showBlog) window.dispatchEvent(new CustomEvent('neo:blog-tab-opened'));
      else { view.runHistoryEmpty?.classList.toggle('hidden', Neo.runHistory.length > 0); renderRunHistoryPage(); }
    }

    const ENEMY_INFO = [
      { key: 'hunter',          label: 'Hunter',          boss: false, hp: 52,   dmg: 12, speed: 96,  attackStyle: 'melee',   immunities: [],                                    desc: 'Relentless tracker that closes in fast and slashes. Low HP but high pressure.' },
      { key: 'charger',         label: 'Charger',         boss: false, hp: 68,   dmg: 14, speed: 118, attackStyle: 'dash',    immunities: [],                                    desc: 'Winds up then dashes straight at the player for heavy knockback damage.' },
      { key: 'laser',           label: 'Laser Unit',      boss: false, hp: 52,   dmg: 12, speed: 96,  attackStyle: 'ranged',  immunities: [],                                    desc: 'Fires a precision beam from range. Keeps distance and punishes slow movement.' },
      { key: 'knave',           label: 'Knave',           boss: false, hp: 68,   dmg: 14, speed: 118, attackStyle: 'melee',   immunities: [],                                    desc: 'Fast melee fighter with erratic movement. Hard to read at close range.' },
      { key: 'sniper',          label: 'Sniper',          boss: false, hp: 58,   dmg: 12, speed: 104, attackStyle: 'ranged',  immunities: [],                                    desc: 'Long-range shooter that aims carefully before firing a high-damage shot.' },
      { key: 'machine_gunner',  label: 'Machine Gunner',  boss: false, hp: 96,   dmg: 8,  speed: 112, attackStyle: 'burst',   immunities: [],                                    desc: 'Sprays bullets in rapid bursts. Low per-shot damage but overwhelming volume.' },
      { key: 'golem',           label: 'Golem',           boss: false, hp: 132,  dmg: 18, speed: 70,  attackStyle: 'melee',   immunities: ['bleed'],                             desc: 'Slow stone tank immune to bleed. High HP and damage make it dangerous up close.' },
      { key: 'cult_mage',       label: 'Cult Mage',       boss: false, hp: 84,   dmg: 18, speed: 58,  attackStyle: 'ranged',  immunities: [],                                    desc: 'Slow-moving caster that hurls powerful projectiles. Prioritise from a distance.' },
      { key: 'cult_follower',   label: 'Cult Follower',   boss: false, hp: 34,   dmg: 8,  speed: 138, attackStyle: 'melee',   immunities: [],                                    desc: 'Frail but extremely fast swarmer. Dangerous in groups.' },
      { key: 'summoner',        label: 'Summoner',        boss: false, hp: 120,  dmg: 12, speed: 66,  attackStyle: 'summon',  immunities: [],                                    desc: 'Hangs back and periodically summons reinforcements. Kill it first.' },
      { key: 'shield_unit',     label: 'Shield Unit',     boss: false, hp: 210,  dmg: 10, speed: 52,  attackStyle: 'melee',   immunities: ['bleed'],                             desc: 'Heavy armoured tank with a barrier. Bleed immune. Can boost nearby allies.' },
      { key: 'healer',          label: 'Healer',          boss: false, hp: 150,  dmg: 10, speed: 64,  attackStyle: 'support', immunities: [],                                    desc: 'Restores HP to nearby enemies on a cooldown. Eliminate it before it undoes your damage.' },
      { key: 'boss_spawner',    label: 'Boss Spawner',    boss: false, hp: 300,  dmg: 8,  speed: 42,  attackStyle: 'summon',  immunities: ['bleed'],                             desc: 'Immobile spawner that releases enemies on a timer. Destroy it before the countdown ends.' },
      { key: 'bulk_golem',      label: 'Bulk Golem',      boss: true,  hp: 1280, dmg: 31, speed: 88,  attackStyle: 'melee',   immunities: ['bleed'],                             desc: 'Boss. Massive golem that splits into smaller golems at low HP. Ground-slam AOE attack.' },
      { key: 'artificer_knave', label: 'Artificer Knave', boss: true,  hp: 1880, dmg: 20, speed: 124, attackStyle: 'melee',   immunities: [],                                    desc: 'Boss. High-speed multi-phase fighter. Becomes more aggressive at each phase threshold.' },
      { key: 'queen_cult',      label: 'Queen Cult',      boss: true,  hp: 912,  dmg: 20, speed: 96,  attackStyle: 'summon',  immunities: [],                                    desc: 'Boss. Cult leader that summons followers and mages while striking with projectiles.' },
      { key: 'antony_blemmye',  label: 'Anthony The Blessed Blemmye',  boss: true,  hp: 1250, dmg: 24, speed: 78,  attackStyle: 'melee',   immunities: ['bleed'],                             desc: 'Boss. Chest-faced bruiser. Up close he bites to drain HP or sweeps a wide slash; his hammer sends a shockwave forward and he charges a cold death ball at range.' },
      { key: 'handsome_devil',  label: 'Handsome Devil',  boss: true,  hp: 1700, dmg: 23, speed: 104, attackStyle: 'hazard',  immunities: ['fire'],                              desc: 'Floor 6 boss. Phase 1 raises red floor spikes and lava grids. Phase 2 fires red laser eyes.' },
      { key: 'bowman_bane',     label: "Bowman's Bane",   boss: true,  hp: 2400, dmg: 22, speed: 80,  attackStyle: 'beam',    immunities: [],                                    desc: 'Secret boss. Found by revisiting a cleared secret room. Drops lightning columns and sweeps a tracking beam. At half HP he unleashes Justice of Sonichu — a fan of room-spanning lightning bolts that strike across the arena.' },
      { key: 'mirror_knight',   label: 'Mirror Champion', boss: true,  hp: 0,    dmg: 0,  speed: 0,   attackStyle: 'mirror',  immunities: [],                                    desc: 'Elite. Copies the player\'s equipped moves and items. The perfect counter to your build.' },
      { key: 'mooggy',          label: 'Mooggy',          boss: false, hp: 0,    dmg: 0,  speed: 0,   attackStyle: 'assassin',immunities: ['bleed'],                             desc: 'White and black assassin cat with a red aura. Mirrors your stats and items, then fires rapid bleed-stacking eye lasers.' },
      { key: 'god',             label: 'GOD',             boss: true,  hp: 920,  dmg: 18, speed: 108, attackStyle: 'beam',    immunities: ['bleed', 'fire', 'poison', 'dark'],   desc: 'Final boss. Multi-phase deity with beam sweeps, nova blasts, and judgement strikes. Immune to all status effects.' },
    ];
    Neo.ENEMY_INFO = ENEMY_INFO;
    window.NeoI18n?.localizeNeo?.(Neo);

    function getCharacterStartingItems(characterKey) {
      return Neo.getCharacterStartingItems?.(characterKey) || {};
    }

    function getCharacterInfoLockNote(characterKey) {
      const unlocked = new Set(Neo.metaProgress?.unlockedCharacters || ['princess', 'thorn_knight', 'metao']);
      if (unlocked.has(characterKey)) return '';
      if (characterKey === 'gelleh') {
        return '<div class="info-char-card__lock">LOCKED: Defeat GOD</div>';
      }
      if (characterKey === 'mooggy') {
        const defeats = Math.max(0, Math.min(3, Number(Neo.metaProgress?.mooggyDefeats || 0)));
        return `<div class="info-char-card__lock">LOCKED: Defeat Mooggy ${defeats}/3</div>`;
      }
      if (characterKey === 'sarge') {
        return "<div class=\"info-char-card__lock\">LOCKED: Defeat Bowman's Bane</div>";
      }
      if (characterKey === 'turtle_boy') {
        return '<div class="info-char-card__lock">LOCKED: Equip Extending Staff + Turtle Wave together</div>';
      }
      // Knave is a secret unlock — never spell out how to find him.
      if (characterKey === 'knave') {
        return '<div class="info-char-card__lock">LOCKED: ???</div>';
      }
      return '<div class="info-char-card__lock">LOCKED</div>';
    }

    function normalizeInfoSearch(value) {
      return String(value || '').trim().toLowerCase();
    }

    function infoSearchMatches(entry, fields) {
      const query = normalizeInfoSearch(infoSearchQueries[activeInfoTab]);
      if (!query) return true;
      return fields(entry)
        .filter(value => value !== undefined && value !== null)
        .some(value => String(value).toLowerCase().includes(query));
    }

    function renderInfoEmpty(label) {
      const query = infoSearchQueries[activeInfoTab] || '';
      const suffix = query ? ` match "${infoEsc(query)}"` : ' are available';
      return `<div class="info-empty" role="status">No ${infoEsc(label)}${suffix}.</div>`;
    }

    function syncInfoSortControl(tab) {
      if (!view.rhInfoSort) return;
      const sortable = sortableInfoTabs.has(tab);
      view.rhInfoSort.classList.toggle('hidden', !sortable);
      view.rhInfoSort.disabled = !sortable;
      if (!sortable) return;
      // Moves group by slot rather than rarity, so label that option honestly.
      const groupedLabel = tab === 'moves' ? 'Sort: Slot' : 'Sort: Rarity';
      const rarityOption = view.rhInfoSort.querySelector('option[value="rarity"]');
      if (rarityOption) rarityOption.textContent = groupedLabel;
      view.rhInfoSort.value = infoSortModes[tab] || 'rarity';
    }

    function syncInfoSearchControl(tab) {
      syncInfoSortControl(tab);
      if (!view.rhInfoSearch) return;
      const searchable = searchableInfoTabs.has(tab);
      view.rhInfoSearch.classList.toggle('hidden', !searchable);
      view.rhInfoSearch.disabled = !searchable;
      if (!searchable) {
        view.rhInfoSearch.value = '';
        return;
      }
      const label = tab === 'items' ? 'items' : tab === 'scrolls' ? 'scrolls' : tab === 'weapons' ? 'weapons' : tab === 'moves' ? 'moves' : 'enemies';
      view.rhInfoSearch.placeholder = `Search ${label}...`;
      view.rhInfoSearch.setAttribute('aria-label', `Search ${label}`);
      view.rhInfoSearch.value = infoSearchQueries[tab] || '';
    }

    function handleTablistKeydown(event, tabs, activate) {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const enabledTabs = tabs.filter(tab => !tab.disabled);
      const currentIndex = enabledTabs.indexOf(event.currentTarget);
      if (currentIndex < 0) return;
      event.preventDefault();
      const last = enabledTabs.length - 1;
      const nextIndex = event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? last
          : event.key === 'ArrowLeft'
            ? (currentIndex - 1 + enabledTabs.length) % enabledTabs.length
            : (currentIndex + 1) % enabledTabs.length;
      const nextTab = enabledTabs[nextIndex];
      nextTab?.focus({ preventScroll: true });
      if (nextTab) activate(nextTab);
    }

    function populateInfoPanel(tab) {
      activeInfoTab = tab;
      if (!view.rhInfoContent) return;
      const activeInfoTabButton = view.rhInfoTabs?.find(t => t.dataset.infoTab === tab) || null;
      view.rhInfoTabs?.forEach(t => {
        const active = t.dataset.infoTab === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active ? 'true' : 'false');
        t.tabIndex = active ? 0 : -1;
      });
      if (activeInfoTabButton?.id) {
        view.rhInfoContent.setAttribute('aria-labelledby', activeInfoTabButton.id);
      }
      syncInfoSearchControl(tab);

      if (tab === 'items') {
        // 'green' (post-loop "lying" tier) sorts last. Unknown rarities fall back to
        // the end too, so a missing rarity never floats to the top via indexOf(-1).
        const rarityOrder = ['knight', 'wizard', 'god', 'blue', 'green'];
        const rarityRank = item => {
          const idx = rarityOrder.indexOf(item.rarity ?? item.category);
          return idx === -1 ? rarityOrder.length : idx;
        };
        const sorted = Object.values(Neo.ITEM_DEFS).sort(infoSortComparator('items', (a, b) => {
          const ri = rarityRank(a) - rarityRank(b);
          return ri !== 0 ? ri : compareByName(a, b);
        })).filter(item => infoSearchMatches(item, item_ => [
          item_.name,
          item_.key,
          item_.rarity,
          item_.category,
          item_.description,
        ]));
        setInfoResultStatus(tab, sorted.length);
        view.rhInfoContent.innerHTML = sorted.length ? `${getInfoResultSummary(tab, sorted.length)}<div class="info-grid" role="list">${sorted.map(item => {
          const rarity = item.rarity || item.category || 'knight';
          const rarityLabel = Neo.getRarityDisplayName?.(rarity) || rarity;
          return `<div class="info-card" role="listitem">
            <div class="info-card__header">
              <canvas class="info-card__icon" data-info-item="${infoEsc(item.key)}" width="32" height="32" aria-hidden="true"></canvas>
              <span class="info-card__name">${infoEsc(item.name)}</span>
              <span class="info-card__tag info-card__tag--${infoEsc(rarity)}">${infoEsc(rarityLabel)}</span>
            </div>
            <div class="info-card__desc">${infoEsc(item.description || '')}</div>
          </div>`;
        }).join('')}</div>` : renderInfoEmpty('items');
        Neo.drawItemIconCanvases?.(view.rhInfoContent, 'data-info-item');

      } else if (tab === 'scrolls') {
        // Scrolls are their own system (Neo.SCROLL_DEFS), shown on a dedicated tab
        // rather than mixed into the relic Items tab.
        const scrolls = Object.values(Neo.SCROLL_DEFS || {})
          .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
          .filter(scroll => infoSearchMatches(scroll, s => [s.name, s.key, s.description]));
        setInfoResultStatus(tab, scrolls.length);
        view.rhInfoContent.innerHTML = scrolls.length ? `${getInfoResultSummary(tab, scrolls.length)}<div class="info-grid" role="list">${scrolls.map(scroll => {
          return `<div class="info-card" role="listitem">
            <div class="info-card__header">
              <canvas class="info-card__icon" data-info-item="${infoEsc(scroll.key)}" width="32" height="32" aria-hidden="true"></canvas>
              <span class="info-card__name">${infoEsc(scroll.name)}</span>
              <span class="info-card__tag info-card__tag--knight">scroll</span>
            </div>
            <div class="info-card__desc">${infoEsc(scroll.description || '')}</div>
          </div>`;
        }).join('')}</div>` : renderInfoEmpty('scrolls');
        Neo.drawItemIconCanvases?.(view.rhInfoContent, 'data-info-item');

      } else if (tab === 'weapons') {
        const rarityOrder = ['knight', 'wizard', 'god'];
        const weaponRank = w => {
          const idx = rarityOrder.indexOf(w.rarity);
          return idx === -1 ? rarityOrder.length : idx;
        };
        const sorted = Object.values(Neo.WEAPON_DEFS).sort(infoSortComparator('weapons', (a, b) => {
          const ri = weaponRank(a) - weaponRank(b);
          return ri !== 0 ? ri : compareByName(a, b);
        })).filter(w => infoSearchMatches(w, weapon => [
          weapon.name,
          weapon.key,
          weapon.rarity,
          weapon.description,
        ]));
        setInfoResultStatus(tab, sorted.length);
        view.rhInfoContent.innerHTML = sorted.length ? `${getInfoResultSummary(tab, sorted.length)}<div class="info-grid" role="list">${sorted.map(w => {
          const rarity = w.rarity || 'knight';
          const wDmg = Neo.getDisplayDamage?.(w.key, 'weapon');
          return `<div class="info-card" role="listitem">
            <div class="info-card__header">
              <canvas class="info-card__icon" data-info-weapon="${infoEsc(w.key)}" width="32" height="32" aria-hidden="true"></canvas>
              <span class="info-card__name">${infoEsc(w.name)}</span>
              <span class="info-card__tag info-card__tag--${infoEsc(rarity)}">${infoEsc(rarity)}</span>
            </div>
            <div class="info-card__desc">${infoEsc(w.description || '')}</div>
            ${wDmg ? `<div class="info-card__stat">${infoEsc(wDmg.label)}</div>` : ''}
          </div>`;
        }).join('')}</div>` : renderInfoEmpty('weapons');
        view.rhInfoContent.querySelectorAll('[data-info-weapon]').forEach(el => {
          const w = Neo.WEAPON_DEFS[el.dataset.infoWeapon];
          if (w) Neo.drawWeaponToastIcon(el, w);
        });

      } else if (tab === 'moves') {
        const slotOrder = ['melee', 'laser', 'smash', 'dash'];
        const sorted = Object.values(Neo.MOVE_DEFS).sort(infoSortComparator('moves', (a, b) => {
          const si = slotOrder.indexOf(a.slot) - slotOrder.indexOf(b.slot);
          return si !== 0 ? si : compareByName(a, b);
        })).filter(m => infoSearchMatches(m, move => [
          move.name,
          move.key,
          move.slot,
          Neo.SLOT_LABELS[move.slot],
          move.exclusiveCharacter,
          move.desc,
        ]));
        setInfoResultStatus(tab, sorted.length);
        view.rhInfoContent.innerHTML = sorted.length ? `${getInfoResultSummary(tab, sorted.length)}<div class="info-grid" role="list">${sorted.map(m => {
          const slotLabel = Neo.SLOT_LABELS[m.slot] || m.slot;
          const exclusiveNames = Array.isArray(m.exclusiveCharacter) ? m.exclusiveCharacter : (m.exclusiveCharacter ? [m.exclusiveCharacter] : []);
          const exclusive = exclusiveNames.length
            ? `<br><em class="info-card__note">${exclusiveNames.map(c => infoEsc(Neo.titleCase(c.replace(/_/g, ' ')))).join(' / ')} only</em>`
            : '';
          const mDmg = Neo.getDisplayDamage?.(m.key, 'move');
          return `<div class="info-card" role="listitem">
            <div class="info-card__header">
              <canvas class="info-card__icon" data-info-move="${infoEsc(m.key)}" width="32" height="32" aria-hidden="true"></canvas>
              <span class="info-card__name">${infoEsc(m.name)}</span>
              <span class="info-card__tag info-card__tag--${infoEsc(m.slot)}">${infoEsc(slotLabel)}</span>
            </div>
            <div class="info-card__desc">${infoEsc(m.desc || '')}${exclusive}</div>
            ${mDmg ? `<div class="info-card__stat">${infoEsc(mDmg.label)}</div>` : ''}
          </div>`;
        }).join('')}</div>` : renderInfoEmpty('moves');
        view.rhInfoContent.querySelectorAll('[data-info-move]').forEach(el => {
          const move = Neo.MOVE_DEFS[el.dataset.infoMove];
          if (move) Neo.drawMoveToastIcon(el, move);
        });

      } else if (tab === 'enemies') {
        const attackStyleLabel = { melee: 'Melee', dash: 'Dash', ranged: 'Ranged', burst: 'Burst', summon: 'Summoner', support: 'Support', mirror: 'Mirror', assassin: 'Assassin', beam: 'Beam', hazard: 'Hazard' };
        const filteredEnemies = ENEMY_INFO.filter(e => infoSearchMatches(e, enemy => [
          enemy.label,
          enemy.key,
          enemy.boss ? 'boss' : 'enemy',
          enemy.attackStyle,
          attackStyleLabel[enemy.attackStyle],
          enemy.immunities.join(' '),
          enemy.hp,
          enemy.dmg,
          enemy.speed,
          enemy.desc,
        ]));
        setInfoResultStatus(tab, filteredEnemies.length);
        view.rhInfoContent.innerHTML = `
          ${getInfoResultSummary(tab, filteredEnemies.length)}
          <div class="info-enemy-layout">
            <div class="info-enemy-grid" role="list">${filteredEnemies.length ? filteredEnemies.map(e => {
              const tagClass = e.boss ? 'info-enemy-card__tag--boss' : 'info-enemy-card__tag--normal';
              return `<div class="info-enemy-card-wrap" role="listitem"><button class="info-enemy-card" data-enemy-select="${infoEsc(e.key)}" type="button" aria-pressed="false" aria-controls="infoEnemyDetail">
                <canvas class="info-enemy-card__sprite" data-info-enemy="${infoEsc(e.key)}" width="52" height="52" aria-hidden="true"></canvas>
                <span class="info-enemy-card__name">${infoEsc(e.label)}</span>
                <span class="info-enemy-card__tag ${tagClass}">${e.boss ? 'Boss' : 'Enemy'}</span>
              </button></div>`;
            }).join('') : renderInfoEmpty('enemies')}</div>
            <div class="info-enemy-detail hidden" id="infoEnemyDetail" role="region" aria-live="polite" aria-hidden="true" aria-labelledby="infoEnemyName">
              <canvas class="info-enemy-detail__sprite" id="infoEnemySprite" width="80" height="80" aria-hidden="true"></canvas>
              <div class="info-enemy-detail__name" id="infoEnemyName"></div>
              <div class="info-enemy-detail__tag-row" id="infoEnemyTagRow"></div>
              <div class="info-enemy-detail__stats" id="infoEnemyStats"></div>
              <div class="info-enemy-detail__desc" id="infoEnemyDesc"></div>
            </div>
          </div>`;
        view.rhInfoContent.querySelectorAll('[data-info-enemy]').forEach(el => {
          Neo.drawSpriteToCanvas(el, el.dataset.infoEnemy, 48);
        });
        const showEnemyDetail = (key) => {
          const e = ENEMY_INFO.find(x => x.key === key);
          if (!e) return;
          const detail = document.getElementById('infoEnemyDetail');
          const sprite = document.getElementById('infoEnemySprite');
          if (!detail || !sprite) return;
          detail.classList.remove('hidden');
          detail.setAttribute('aria-hidden', 'false');
          Neo.drawSpriteToCanvas(sprite, key, 76);
          document.getElementById('infoEnemyName').textContent = e.label;
          const isBoss = e.boss;
          const tagCls = isBoss ? 'info-enemy-card__tag--boss' : 'info-enemy-card__tag--normal';
          const styleLbl = attackStyleLabel[e.attackStyle] || e.attackStyle;
          document.getElementById('infoEnemyTagRow').innerHTML =
            `<span class="info-enemy-card__tag ${tagCls}">${isBoss ? 'Boss' : 'Enemy'}</span>` +
            `<span class="info-enemy-detail__style-tag">${infoEsc(styleLbl)}</span>`;
          const immHtml = e.immunities.length
            ? e.immunities.map(im => `<span class="info-enemy-detail__imm">${infoEsc(im)}</span>`).join('')
            : '<span class="info-enemy-detail__imm info-enemy-detail__imm--none">None</span>';
          const hpRow    = e.hp    ? `<div class="ied-stat"><span class="ied-stat__label">HP</span><span class="ied-stat__value">${e.hp}</span></div>` : '';
          const dmgRow   = e.dmg   ? `<div class="ied-stat"><span class="ied-stat__label">DMG</span><span class="ied-stat__value">${e.dmg}</span></div>` : '';
          const spdRow   = e.speed ? `<div class="ied-stat"><span class="ied-stat__label">SPD</span><span class="ied-stat__value">${e.speed}</span></div>` : '';
          document.getElementById('infoEnemyStats').innerHTML =
            `<div class="ied-stats-row">${hpRow}${dmgRow}${spdRow}</div>` +
            `<div class="ied-imm-row"><span class="ied-imm-label">Immune:</span>${immHtml}</div>`;
          document.getElementById('infoEnemyDesc').textContent = e.desc || '';
          view.rhInfoContent.querySelectorAll('[data-enemy-select]').forEach(card => {
            const selected = card.dataset.enemySelect === key;
            card.classList.toggle('info-enemy-card--selected', selected);
            card.setAttribute('aria-pressed', selected ? 'true' : 'false');
          });
        };
        view.rhInfoContent.querySelectorAll('[data-enemy-select]').forEach(card => {
          card.addEventListener('click', () => showEnemyDetail(card.dataset.enemySelect));
        });
        if (filteredEnemies.length) showEnemyDetail(filteredEnemies[0].key);

      } else if (tab === 'characters') {
        // Knave is a hidden easter-egg hero: he stays out of the compendium
        // entirely until found, so the roster never hints that he exists.
        const knaveFound = !!Neo.metaProgress?.unlockedCharacters?.includes('knave');
        const infoCharacters = Object.values(Neo.CHARACTER_DEFS)
          .filter(c => c.key !== 'custom_character' && (c.key !== 'knave' || knaveFound));
        setInfoResultStatus(tab, infoCharacters.length);
        view.rhInfoContent.innerHTML = `${getInfoResultSummary(tab, infoCharacters.length)}<div class="info-char-grid" role="list">${infoCharacters.map(c => {
          const display = Neo.HERO_DISPLAY[c.key] || {};
          const lockNote = getCharacterInfoLockNote(c.key);
          const statBars = Neo.getCharacterDisplayStats(c.key).map(s => {
            const pct = Math.max(0, Math.min(100, Number(s.pct) || 0));
            const label = String(s.label || '');
            return (
            `<div class="info-char-stat" title="${infoEsc(`${label}: ${s.value} — ${s.description}`)}">
              <span class="info-char-stat__label">${infoEsc(label)}</span>
              <div class="info-char-stat__bar" role="meter" aria-label="${infoEsc(`${label} ${s.value}`)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}">
                <div class="info-char-stat__fill" style="width:${pct}%;background:${infoEsc(s.color || '#f0c040')}"></div>
              </div>
              <span class="info-char-stat__value">${infoEsc(s.value)}</span>
            </div>`
            );
          }).join('');
          return `<div class="info-char-card" role="listitem">
            <canvas class="info-char-card__sprite" data-info-char="${infoEsc(c.key)}" width="64" height="64" aria-hidden="true"></canvas>
            <div class="info-char-card__body">
              <div class="info-char-card__name">${infoEsc(String(c.name || '').toUpperCase())}</div>
              <div class="info-char-card__lore">${infoEsc(display.lore || '')}</div>
              <div class="info-char-card__stats">${statBars}</div>
              ${lockNote}
            </div>
          </div>`;
        }).join('')}</div>`;
        view.rhInfoContent.querySelectorAll('[data-info-char]').forEach(el => {
          Neo.drawSpriteToCanvas(el, el.dataset.infoChar, 60);
        });
      } else if (tab === 'meta') {
        setInfoResultStatus(tab, 2);
        view.rhInfoContent.innerHTML = `${getInfoResultSummary(tab, 2)}${renderMetaProgressionInfo()}`;
        drawLoopCrystalIcons(view.rhInfoContent);
      }
    }

    async function populateAchievementsPanel() {
      if (!view.achievementsList) return;
      view.achievementsList.innerHTML = '<div class="ach-loading">Loading…</div>';
      const progressSnapshot = typeof window.achievementManager?.getProgressSnapshot === 'function'
        ? await window.achievementManager.getProgressSnapshot()
        : {};
      progressSnapshot.metaCoins = Math.max(
        Math.max(0, Number(progressSnapshot.metaCoins) || 0),
        Math.max(0, Number(Neo.metaProgress?.coins) || 0)
      );
      const cards = await Promise.all((window.ACHIEVEMENTS || []).map(async a => {
        const unlocked = await window.achievementManager?.isUnlocked(a.id);
        const progressDef = window.ACHIEVEMENT_PROGRESS?.[a.id];
        const progressMarkup = !unlocked && progressDef
          ? renderAchievementProgress(progressDef, progressSnapshot)
          : '';
        return `<div class="ach-card${unlocked ? '' : ' ach-card--locked'}">
          <canvas class="ach-icon" data-achievement-icon="${Neo.escapeHtml(a.id)}" width="44" height="44" aria-hidden="true"></canvas>
          <div>
            <div class="ach-name">${a.name}</div>
            <div class="ach-desc">${a.desc}</div>
            ${progressMarkup}
            <div class="${unlocked ? 'ach-unlocked-badge' : 'ach-locked-badge'}">${unlocked ? '✓ Unlocked  +1 ◆' : '— Locked'}</div>
          </div>
        </div>`;
      }));
      view.achievementsList.innerHTML = cards.join('');
      drawAchievementIcons(view.achievementsList);
    }

    function drawAchievementIcons(root) {
      root?.querySelectorAll?.('[data-achievement-icon]').forEach(canvas => {
        drawAchievementIcon(canvas, canvas.dataset.achievementIcon);
      });
    }

    const ACHIEVEMENT_ICON_REFS = {
      one_punch_man: { type: 'move', key: 'nimrod_stomp' },
      the_avatar: { type: 'item', key: 'overstimulate' },
      rival_rumble: { type: 'weapon', key: 'thorns_bleed_blade' },
      gotta_meet_god: { type: 'move', key: 'turtle_wave' },
      yeshua_is_king: { type: 'item', key: 'drink_master' },
      unkillable: { type: 'item', key: 'veggys_pendant' },
      hoarder: { type: 'item', key: 'wizards_paw' },
      glass_cannon: { type: 'pixel', color: '#e6fbff', pixels: [[3,0],[2,1],[4,1],[1,2],[5,2],[2,3],[3,3],[4,3],[2,4],[4,4],[1,5],[5,5],[3,6]] },
      floor_muncher: { type: 'pixel', color: '#8dd4ff', pixels: [[3,1],[2,2],[3,2],[4,2],[1,3],[3,3],[5,3],[3,4],[3,5],[3,6]] },
      overleveled: { type: 'pixel', color: '#f0c040', pixels: [[3,0],[2,2],[3,2],[4,2],[1,3],[2,3],[3,3],[4,3],[5,3],[2,4],[4,4],[1,6],[2,6],[3,6],[4,6],[5,6]] },
      shopping_spree: { type: 'item', key: 'rich_mans_luck' },
      loop_lord: { type: 'item', key: 'jesters_dice' },
      godloop: { type: 'enemy', key: 'god' },
      coin_goblin: { type: 'pixel', color: '#ffd15a', pixels: [[2,1],[3,1],[4,1],[1,2],[2,2],[3,2],[4,2],[5,2],[1,3],[2,3],[3,3],[4,3],[5,3],[1,4],[2,4],[3,4],[4,4],[5,4],[2,5],[3,5],[4,5]] },
      god_slayer: { type: 'enemy', key: 'god' },
      extinction: { type: 'enemy', key: 'hunter' },
      double_bane: { type: 'enemy', key: 'bowman_bane' },
      trial_master: { type: 'pixel', color: '#d7f6ff', pixels: [[1,1],[2,1],[3,1],[4,1],[5,1],[1,2],[3,2],[5,2],[1,3],[2,3],[3,3],[4,3],[5,3],[2,4],[3,4],[4,4],[3,5]] },
      the_long_haul: { type: 'pixel', color: '#78d7ff', pixels: [[1,2],[2,1],[3,2],[4,1],[5,2],[1,3],[2,4],[3,3],[4,4],[5,3]] },
      rush_hour: { type: 'enemy', key: 'god' },
      crown_thief: { type: 'item', key: 'rich_mans_luck' },
      mortal_no_more: { type: 'enemy', key: 'god' },
      against_all_odds: { type: 'item', key: 'jesters_dice' },
      master_huntsman: { type: 'enemy', key: 'sniper' },
      relic_alchemist: { type: 'item', key: 'wizards_paw' },
      seven_heroes_one_crown: { type: 'pixel', color: '#ffd27d', pixels: [[1,1],[2,3],[3,1],[4,3],[5,1],[1,4],[2,4],[3,4],[4,4],[5,4],[2,5],[3,5],[4,5]] },
    };

    function drawAchievementIcon(canvas, achievementId) {
      const ref = ACHIEVEMENT_ICON_REFS[achievementId] || { type: 'pixel', color: '#f0c040', pixels: [[3,1],[2,2],[3,2],[4,2],[1,3],[2,3],[3,3],[4,3],[5,3],[2,4],[3,4],[4,4],[3,5]] };
      if (ref.type === 'item' && Neo.ITEM_DEFS?.[ref.key]) {
        Neo.drawItemIconByKey?.(canvas, ref.key);
        return;
      }
      if (ref.type === 'move' && Neo.MOVE_DEFS?.[ref.key]) {
        Neo.drawMoveToastIcon?.(canvas, Neo.MOVE_DEFS[ref.key]);
        return;
      }
      if (ref.type === 'weapon' && Neo.WEAPON_DEFS?.[ref.key]) {
        Neo.drawWeaponToastIcon?.(canvas, Neo.WEAPON_DEFS[ref.key]);
        return;
      }
      if (ref.type === 'enemy') {
        Neo.drawSpriteToCanvas?.(canvas, ref.key, 40);
        return;
      }
      Neo.drawPixelIcon?.(canvas, ref.color || '#f0c040', ref.pixels || []);
    }

    function renderAchievementProgress(progressDef, progressSnapshot) {
      const target = Math.max(1, Number(progressDef.target) || 1);
      const rawValue = Math.max(0, Number(progressSnapshot?.[progressDef.key]) || 0);
      const value = Math.min(rawValue, target);
      const percent = Math.max(0, Math.min(100, (value / target) * 100));
      return `<div class="ach-progress" aria-label="${Neo.escapeHtml(progressDef.label)} ${value} of ${target}">
        <div class="ach-progress__meta">
          <span>${Neo.escapeHtml(progressDef.label)}</span>
          <b>${value.toLocaleString()} / ${target.toLocaleString()}</b>
        </div>
        <div class="ach-progress__track"><i style="width:${percent.toFixed(2)}%"></i></div>
      </div>`;
    }

    function setAchievementsPanelOpen(open) {
      setRunHistoryOpen(open);
      if (open) setRunHistoryView('achievements');
    }

    function setCreditsPanelOpen(open) {
      if (open) Neo.mountLazyPanel?.('creditsPanel');
      const panel = view.creditsPanel;
      // Credits is a full-viewport overlay, consistent with the other
      // secondary menu destinations. The main menu remains underneath.
      panel?.classList.toggle('hidden', !open);
      panel?.setAttribute('aria-hidden', open ? 'false' : 'true');
      view.creditsBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');

      if (open) {
        // Remove then re-add .is-open on the next frame so the fly-in
        // keyframes replay every time the page is opened.
        panel?.classList.remove('is-open');
        requestAnimationFrame(() => {
          panel?.classList.add('is-open');
          view.creditsClose?.focus({ preventScroll: true });
        });
      } else {
        panel?.classList.remove('is-open');
        view.creditsBtn?.focus({ preventScroll: true });
      }
    }

    function paintMenuTabIcons(root) {
      root?.querySelectorAll('.menu-tab-icon[data-inv-ui-icon]').forEach(canvas => {
        Neo.drawInventoryUiIcon?.(canvas, canvas.dataset.invUiIcon);
      });
    }

    function setAltModesPanelOpen(open) {
      view.altModesPanel?.classList.toggle('hidden', !open);
      view.altModesPanel?.setAttribute('aria-hidden', open ? 'false' : 'true');
      // The mode cards are static HTML, so nothing repaints their canvases on a
      // re-render the way the mods panel does — paint on open instead. Hidden
      // tabs are painted too: a canvas in a display:none panel still draws, so
      // switching tabs later needs no extra work.
      if (open) {
        Neo.drawModeIconCanvases?.(view.altModesPanel || document);
        paintMenuTabIcons(view.altModesPanel);
      }
    }

    // Selects an Alt Modes tab programmatically, so callers that arrive from
    // outside the tab bar (multiplayer BACK) land on the tab they came from.
    function selectAltModesTab(name) {
      const tab = document.querySelector(`.altmodes-tab[data-tab="${name}"]`);
      if (!tab) return;
      document.querySelectorAll('.altmodes-tab').forEach(t => {
        const active = t === tab;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', String(active));
        t.tabIndex = active ? 0 : -1;
      });
      document.querySelectorAll('.altmodes-tab-panel').forEach(p => p.classList.add('hidden'));
      tab.classList.add('active');
      document.querySelector(`.altmodes-tab-panel[data-panel="${name}"]`)?.classList.remove('hidden');
    }

    function setCompetitivePanelOpen(open) {
      view.competitivePanel?.classList.toggle('hidden', !open);
      view.competitivePanel?.setAttribute('aria-hidden', open ? 'false' : 'true');
      if (open) {
        setAltModesPanelOpen(false);
        initCompetitiveLeaderboard();
        Neo.drawModeIconCanvases?.(view.competitivePanel || document);
      }
    }

    // True when the multiplayer page was opened from the Alt Modes online tab,
    // so BACK returns there instead of dropping straight to the main menu.
    // Invite links and session resume open the page directly and skip this.
    let multiplayerOpenedFromAltModes = false;

    function setMultiplayerPanelOpen(open) {
      const shouldOpen = open === true;
      view.multiplayerPanel?.classList.toggle('hidden', !shouldOpen);
      view.multiplayerPanel?.setAttribute('aria-hidden', shouldOpen ? 'false' : 'true');
      view.multiplayerBtn?.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
      if (shouldOpen) {
        setAltModesPanelOpen(false);
        setCompetitivePanelOpen(false);
        renderMultiplayerResumeCard();
        void refreshMultiplayerAvailability().then(available => {
          if (available && !view.multiplayerPanel?.classList.contains('hidden')) void refreshPublicLobbies();
        });
        view.multiplayerPanel?.classList.remove('is-open');
        requestAnimationFrame(() => {
          view.multiplayerPanel?.classList.add('is-open');
          view.multiplayerBack?.focus?.({ preventScroll: true });
        });
      } else {
        view.multiplayerPanel?.classList.remove('is-open');
        // Restoring Alt Modes is BACK's job only: this also runs when a match
        // starts or the game leaves the menu, where the panel must stay shut.
        multiplayerOpenedFromAltModes = false;
        if (view.multiplayerPanel?.contains(document.activeElement)) {
          view.multiplayerBtn?.focus?.({ preventScroll: true });
        }
      }
    }

    // --- Competitive leaderboard ---
    let lbPage = 1;
    let lbLoading = false;
    let lbHasMore = true;
    let lbDebounceTimer = null;

    function initCompetitiveLeaderboard() {
      lbPage = 1;
      lbHasMore = true;
      const listEl = document.getElementById('competitiveLbList');
      const moreBtn = document.getElementById('competitiveLbMoreBtn');
      if (listEl) listEl.textContent = 'Loading...';
      if (moreBtn) moreBtn.style.display = 'none';
      renderCompetitiveServerStatus(Neo._competitiveServerState || { state: 'checking' });
      Neo.refreshCompetitiveSeed?.().catch(() => {});
      debouncedLoadLb(true);
    }

    function debouncedLoadLb(immediate) {
      clearTimeout(lbDebounceTimer);
      lbDebounceTimer = setTimeout(loadLbPage, immediate ? 0 : 300);
    }

    function loadLbPage() {
      if (lbLoading || !lbHasMore) return;
      lbLoading = true;
      const statusEl = document.getElementById('competitiveLbStatus');
      if (statusEl) statusEl.textContent = 'Loading...';
      Neo.fetchCompetitiveJson(`/leaderboard?page=${lbPage}`)
        .then(data => {
          const listEl = document.getElementById('competitiveLbList');
          const moreBtn = document.getElementById('competitiveLbMoreBtn');
          if (!listEl) return;
          if (lbPage === 1) listEl.innerHTML = '';
          const entries = (Array.isArray(data.data) ? data.data : []).filter(entry => entry?.result === 'win' && Number(entry.floor) >= 10);
          if (entries.length === 0) {
            if (lbPage === 1) listEl.textContent = 'No runs this week — be the first!';
          } else {
            const startRank = (lbPage - 1) * data.pageSize + 1;
            entries.forEach((entry, i) => {
              const rank = startRank + i;
              const charDef = Neo.CHARACTER_DEFS?.[entry.character];
              const charName = charDef ? escHtml(charDef.name) : '';
              const row = document.createElement('div');
              row.style.cssText = 'display:flex;gap:8px;align-items:baseline;border-bottom:1px solid rgba(255,255,255,0.06);padding:2px 0';
              row.innerHTML = `<span style="width:24px;text-align:right;color:#ffe566;font-weight:bold">${rank}.</span><span style="flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(entry.name)}</span>${charName ? `<span style="color:#7fb8ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:90px">${charName}</span>` : ''}<span style="color:#aaa">Fl.${entry.floor}</span>`;
              listEl.appendChild(row);
            });
          }
          lbHasMore = !!data.hasMore;
          lbPage += 1;
          if (moreBtn) moreBtn.style.display = lbHasMore ? '' : 'none';
          if (statusEl) statusEl.textContent = data.totalEntries ? `${data.totalEntries} entries total` : '';
        })
        .catch(error => {
          const listEl = document.getElementById('competitiveLbList');
          if (listEl && lbPage === 1) listEl.textContent = 'Server connection required to show Seed Speed Run results.';
          if (statusEl) statusEl.textContent = error?.message || '';
        })
        .finally(() => { lbLoading = false; });
    }

    function escHtml(str) {
      return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }

    function renderCompetitiveServerStatus(status = {}) {
      const state = status.state || 'checking';
      const statusEl = view.competitiveServerStatus || document.getElementById('competitiveServerStatus');
      const retryBtn = view.competitiveServerRetryBtn || document.getElementById('competitiveServerRetryBtn');
      const banner = document.getElementById('seedErrorBanner');
      const btn = view.altModeCompetitiveBtn || document.getElementById('altModeCompetitiveBtn');
      if (statusEl) {
        statusEl.className = `competitive-server-status competitive-server-status--${state}`;
        if (state === 'online') statusEl.textContent = status.seed ? `Server online - seed ${status.seed}` : 'Server online';
        else if (state === 'offline') statusEl.textContent = 'Server connection required';
        else statusEl.textContent = 'Checking server...';
      }
      if (banner) banner.classList.toggle('hidden', state !== 'offline');
      if (retryBtn) retryBtn.classList.toggle('hidden', state !== 'offline');
      if (btn) {
        btn.disabled = state !== 'online';
        btn.textContent = state === 'checking' ? 'CHECKING...' : state === 'offline' ? 'SERVER OFFLINE' : 'RUN SEED';
      }
    }

    function setSandboxPanelOpen(open) {
      if (open) Neo.mountLazyPanel?.('sandboxPanel');
      // Refresh fields from current settings each time the panel opens (settings
      // may have loaded from saved meta after initial wiring).
      if (open) syncSandboxPanelFieldsHook?.();
      else blurIfFocusInside(view.sandboxPanel);
      view.sandboxPanel?.classList.toggle('hidden', !open);
      view.sandboxPanel?.classList.toggle('sandbox-panel--open', open);
      view.sandboxPanel?.setAttribute('aria-hidden', open ? 'false' : 'true');
      view.altModesPanel?.classList.toggle('altmodes-panel--sandbox-open', open);
      view.altModeSandboxConfigBtn?.classList.toggle('is-active', open);
      document.getElementById('altModeSandboxCard')?.classList.toggle('altmode-card--configuring', open);
    }

    function setCustomBuilderStep(step) {
      activeCustomBuilderStep = Neo.clamp(Math.round(Number(step) || 1), 1, 3);
      const panel = view.customCharacterPanel;
      panel?.querySelectorAll('[data-custom-builder-step]').forEach(section => {
        const active = Number(section.dataset.customBuilderStep) === activeCustomBuilderStep;
        section.hidden = !active;
        section.classList.toggle('is-active', active);
        section.setAttribute('aria-hidden', active ? 'false' : 'true');
      });
      panel?.querySelectorAll('[data-custom-builder-step-button]').forEach(button => {
        const active = Number(button.dataset.customBuilderStepButton) === activeCustomBuilderStep;
        button.classList.toggle('is-active', active);
        if (active) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
      });
      const back = document.getElementById('customBuilderBack');
      const next = document.getElementById('customBuilderNext');
      const save = view.customCharacterSaveClose;
      const status = document.getElementById('customBuilderStepStatus');
      if (back) back.disabled = activeCustomBuilderStep === 1;
      if (next) {
        next.classList.toggle('hidden', activeCustomBuilderStep === 3);
        next.textContent = activeCustomBuilderStep === 1 ? 'Next: Loadout' : 'Next: Sprite';
      }
      save?.classList.toggle('hidden', activeCustomBuilderStep !== 3);
      if (status) status.textContent = `Step ${activeCustomBuilderStep} of 3`;
      if (activeCustomBuilderStep === 3) {
        void Neo.CustomSpriteEditor?.open?.(getEditingCustomCharacterKey());
      }
      panel?.querySelector('.sandbox-panel__dialog')?.scrollTo?.({ top: 0, behavior: 'smooth' });
    }

    function setCustomCharacterPanelOpen(open) {
      if (open && !Neo.hasBeatenGame?.()) return;
      if (open) Neo.mountLazyPanel?.('customCharacterPanel');
      if (open) {
        syncCustomCharacterPanelFieldsHook?.();
        setCustomBuilderStep(1);
      } else {
        blurIfFocusInside(view.customCharacterPanel);
        Neo.CustomSpriteEditor?.close?.().catch?.(error => console.warn('[CustomSprites] Close save failed.', error));
      }
      view.customCharacterPanel?.classList.toggle('hidden', !open);
      view.customCharacterPanel?.classList.toggle('sandbox-panel--open', open);
      view.customCharacterPanel?.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
    function getEditingCustomCharacterKey() {
      const key = String(Neo.editingCustomCharacterKey || Neo.chosenCharacter || '');
      if (Neo.isCustomCharacterKey?.(key)) return key;
      const first = Neo.getCustomCharacterKeys?.()[0];
      return first || Neo.createCustomCharacter?.() || '';
    }

    function renderRunHistoryDetail() {
      const visibleEntries = getVisibleRunHistoryEntries();
      const selected = visibleEntries.find(entry => entry.id === selectedRunHistoryId) || visibleEntries[0] || null;
      view.runHistoryTabs.forEach(tab => {
        const active = (tab.dataset.tab || 'stats') === activeRunHistoryTab;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-selected', String(active));
        tab.tabIndex = active ? 0 : -1;
        if (active) view.runHistoryTabPanel?.setAttribute('aria-labelledby', tab.id);
      });
      if (!selected) {
        if (view.runHistoryHero) view.runHistoryHero.innerHTML = '';
        if (view.runHistoryTabPanel) view.runHistoryTabPanel.innerHTML = '';
        return;
      }
      if (view.runHistoryHero) {
        view.runHistoryHero.innerHTML = Neo.renderRunHistoryHero(selected);
        Neo.hydrateRunHistorySprites(view.runHistoryHero);
      }
      if (view.runHistoryTabPanel) {
        view.runHistoryTabPanel.innerHTML = Neo.renderRunHistoryTabContent(selected, activeRunHistoryTab);
        Neo.hydrateRunHistorySprites(view.runHistoryTabPanel);
      }
    }

    function renderRunHistoryPage() {
      renderRunHistoryModeTabs();
      const visibleEntries = getVisibleRunHistoryEntries();
      const totalPages = Math.max(1, Math.ceil(visibleEntries.length / runHistoryPageSize));
      runHistoryPage = Neo.clamp(runHistoryPage, 0, totalPages - 1);
      const start = runHistoryPage * runHistoryPageSize;
      const visiblePageEntries = visibleEntries.slice(start, start + runHistoryPageSize);
      if (!visibleEntries.some(entry => entry.id === selectedRunHistoryId)) {
        selectedRunHistoryId = visibleEntries[0]?.id || '';
      }
      if (view.runHistoryEmpty) view.runHistoryEmpty.classList.toggle('hidden', visibleEntries.length > 0);
      if (view.runHistoryList) {
        view.runHistoryList.innerHTML = visiblePageEntries.map(entry => Neo.renderRunHistoryListEntry(entry, entry.id === selectedRunHistoryId)).join('');
        view.runHistoryList.classList.toggle('hidden', visibleEntries.length === 0);
        view.runHistoryList.scrollTop = 0;
        Neo.hydrateRunHistorySprites(view.runHistoryList);
      }
      renderRunHistoryDetail();
      if (view.runHistoryPageLabel) {
        view.runHistoryPageLabel.textContent = visibleEntries.length
          ? `Page ${runHistoryPage + 1} / ${totalPages}`
          : 'Page 0 / 0';
      }
      if (view.runHistoryPrev) view.runHistoryPrev.disabled = runHistoryPage <= 0;
      if (view.runHistoryNext) view.runHistoryNext.disabled = runHistoryPage >= totalPages - 1 || visibleEntries.length === 0;
    }

    if (manager && typeof manager.registerScreen === 'function') {
      manager.registerScreen('coinDisplay', {
        create: () => makeContainer(view.coinDisplay, 'flex'),
        validStates: ['play', 'cutscene', 'pause', 'dialogue'],
      });
      manager.registerScreen('centerDisplay', {
        create: () => makeContainer(view.centerDisplay, ''),
        validStates: ['play', 'cutscene', 'pause', 'dialogue'],
      });
      manager.registerScreen('playerStats', {
        create: () => makeContainer(view.playerStats, ''),
        validStates: ['play', 'cutscene', 'pause', 'dialogue'],
      });
      manager.registerScreen('actionBar', {
        create: () => makeContainer(view.actionBar, ''),
        validStates: ['play', 'pause'],
      });
      manager.registerScreen('hudLower', {
        create: () => makeContainer(view.hudLower, ''),
        validStates: ['play', 'pause'],
      });
      manager.registerScreen('equipmentSlots', {
        create: () => makeContainer(view.equipmentSlots, ''),
        validStates: ['play', 'pause'],
      });
      manager.registerScreen('dialogue', {
        create: () => makeContainer(view.dialogueOverlay, 'flex'),
        show: renderDialogue,
        update: renderDialogue,
        validStates: ['dialogue'],
      });
      manager.registerScreen('entityDialogue', {
        create: () => makeContainer(view.entityDialogueLayer, 'block'),
        show: renderEntityDialogue,
        update: renderEntityDialogue,
        validStates: ['play', 'cutscene', 'pause', 'dialogue'],
      });
      manager.registerScreen('start', { create: () => makeContainer(view.start, ''), validStates: ['menu'] });
      manager.registerScreen('charSelect', { create: () => makeContainer(view.charSelect, ''), validStates: ['charselect'] });
      manager.registerScreen('dead', { create: () => makeContainer(view.dead, ''), validStates: ['dead'] });
      manager.registerScreen('win', { create: () => makeContainer(view.win, ''), validStates: ['win'] });
      manager.registerScreen('pause', { create: () => makeContainer(view.pause, ''), validStates: ['pause'] });
      if (Neo.gameStateManager && typeof manager.bindToStateManager === 'function') {
        manager.bindToStateManager(Neo.gameStateManager, { initialSync: true });
      }
    }

    if (Neo.gameStateManager && typeof Neo.gameStateManager.onChange === 'function') {
      Neo.gameStateManager.onChange((_from, to) => {
        activeState = to || 'menu';
        Neo.gameState = activeState;
        fallbackState(activeState);
      });
    }

    return {
      setState(state) {
        activeState = state || 'menu';
        if (Neo.gameStateManager && typeof Neo.gameStateManager.getState === 'function' && Neo.gameStateManager.getState() !== state) {
          Neo.gameStateManager.setState(state);
          return;
        }
        if (manager && typeof manager.onGameStateChange === 'function') manager.onGameStateChange(state);
        fallbackState(state);
      },
      setHudUpdateHook(hook) {
        hudUpdateHook = typeof hook === 'function' ? hook : null;
      },
      tick(dt = 0) {
        if (dialogueRuntime?.update && !dialogueRuntime?.usesAutoUpdate?.()) dialogueRuntime.update(dt);
        if (worldSpeechRuntime?.update) worldSpeechRuntime.update(dt);
        if (manager && typeof manager.updateAll === 'function') {
          manager.updateAll();
        } else {
          renderDialogue();
          renderEntityDialogue();
        }
        if ((activeState === 'play' || activeState === 'dying') && hudUpdateHook) hudUpdateHook();
      },
      bindMenuActions(handlers) {
        if (menuBound) return;
        bindOrientationPrompt();
        ensureRunHistoryPanelCanOverlayGame();
        renderPlayableEnemyRosterCards();
        renderCustomRosterCards();
        const rosterTrack = document.getElementById('choose');
        rosterTrack?.addEventListener('click', event => {
          const addButton = event.target instanceof Element ? event.target.closest('[data-add-custom-character]') : null;
          if (addButton) {
            if (!Neo.hasBeatenGame?.()) return;
            const newKey = Neo.createCustomCharacter?.();
            if (!newKey) return;
            Neo.editingCustomCharacterKey = newKey;
            renderCustomRosterCards();
            const button = getCharacterButton(newKey);
            handlers.onCharacterSelect(newKey, button, { openCustomBuilder: true });
            scrollCharacterCardIntoView(newKey);
            return;
          }
          const button = event.target instanceof Element ? event.target.closest('#choose .char-card[data-char]') : null;
          if (!button) return;
          handlers.onCharacterSelect(button.dataset.char || '', button);
        });

        // Page through a bounded set of cards so roster growth never changes
        // the size of the selection screen.
        const carouselPrev = document.getElementById('carouselPrev');
        const carouselNext = document.getElementById('carouselNext');
        carouselPrev?.addEventListener('click', () => changeCharacterPage(-1));
        carouselNext?.addEventListener('click', () => changeCharacterPage(1));

        // Grid navigation mirrors familiar character-select screens: one arrow
        // press moves one visible cell and immediately previews that hero.
        rosterTrack?.addEventListener('keydown', event => {
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
          const current = event.target instanceof Element ? event.target.closest('.char-card[data-char]') : null;
          if (!current) return;
          const cards = refreshCharacterButtons().filter(button => !button.hidden);
          const currentIndex = cards.indexOf(current);
          if (currentIndex < 0) return;
          const template = getComputedStyle(rosterTrack).gridTemplateColumns;
          const columnCount = Math.max(1, String(template || '').split(' ').filter(Boolean).length);
          const step = event.key === 'ArrowLeft' ? -1
            : event.key === 'ArrowRight' ? 1
              : event.key === 'ArrowUp' ? -columnCount
                : event.key === 'ArrowDown' ? columnCount
                  : 0;
          let nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? cards.length - 1 : currentIndex + step;
          while (nextIndex >= 0 && nextIndex < cards.length && !isCarouselButtonSelectable(cards[nextIndex])) {
            nextIndex += event.key === 'Home' ? 1 : event.key === 'End' ? -1 : step;
          }
          const next = cards[nextIndex];
          if (!isCarouselButtonSelectable(next)) return;
          event.preventDefault();
          next.focus({ preventScroll: true });
          handlers.onCharacterSelect(next.dataset.char || '', next, { openCustomBuilder: false });
          scrollCharacterCardIntoView(next.dataset.char || '');
        });

        view.difficultyButtons.forEach(button => {
          button.addEventListener('click', () => {
            handlers.onDifficultySelect(button.dataset.difficulty || '', button);
          });
        });

        // Sandbox Lab panel: visual "game hacking" controls moved to Alt Modes.
        function getSandboxEnemySpriteKey(type) {
          if (type === 'laser') return 'laser';
          if (type === 'boss_spawner') return 'cult_mage';
          return type;
        }

        const sandboxSearch = { enemies: '' };
        // Unified item-picker state: each surface owns a { query, rarities } pair
        // that Neo.ItemPicker reads when filtering and rendering.
        const itemPickerState = {
          items: { query: '', rarities: new Set() },
          startItems: { query: '', rarities: new Set() },
          customRelics: { query: '', rarities: new Set() },
        };
        // Which relics the custom character currently has selected; kept in sync
        // from syncCustomCharacterPanelFields() so the picker can style them active.
        const customRelicSelection = new Set();
        // False until each picker has rendered its controls markup once; afterwards
        // re-renders patch the chips in place so a live search keeps its caret.
        let itemPickerControlsReady = false;
        let customRelicControlsReady = false;
        const SANDBOX_CONFIG_TABS = ['rules', 'loadout', 'gear', 'pools'];
        const SANDBOX_RULE_PRESETS = Object.freeze({
          standard: Object.freeze({
            enemyStatMultiplier: 1, enemySpeedMultiplier: 1, enemyDamageMultiplier: 1,
            playerDamageMultiplier: 1, startingCoins: 0, startingLevel: 1,
            godMode: false, unlockEverything: false,
          }),
          power_trip: Object.freeze({
            enemyStatMultiplier: 1, enemySpeedMultiplier: 1, enemyDamageMultiplier: 1,
            playerDamageMultiplier: 2.5, startingCoins: 250, startingLevel: 10,
            godMode: false, unlockEverything: true,
          }),
          mayhem: Object.freeze({
            enemyStatMultiplier: 1.75, enemySpeedMultiplier: 1.35, enemyDamageMultiplier: 1.65,
            playerDamageMultiplier: 2, startingCoins: 100, startingLevel: 8,
            godMode: false, unlockEverything: true,
          }),
          invincible: Object.freeze({
            enemyStatMultiplier: 2, enemySpeedMultiplier: 1.4, enemyDamageMultiplier: 2,
            playerDamageMultiplier: 4, startingCoins: 999, startingLevel: 25,
            godMode: true, unlockEverything: true,
          }),
        });
        let activeSandboxConfigTab = 'rules';

        function setSandboxConfigTab(tab, focus = false) {
          const next = SANDBOX_CONFIG_TABS.includes(tab) ? tab : 'rules';
          activeSandboxConfigTab = next;
          document.querySelectorAll('[data-sbox-tab]').forEach(button => {
            const active = button.dataset.sboxTab === next;
            button.classList.toggle('is-active', active);
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', active ? 'true' : 'false');
            button.tabIndex = active ? 0 : -1;
            if (active && focus) button.focus();
          });
          document.querySelectorAll('#sandboxGrid > [data-sandbox-section]').forEach(section => {
            const active = section.dataset.sandboxSection === next;
            section.hidden = !active;
            section.classList.toggle('is-active', active);
          });
        }

        function getActiveSandboxRulePreset() {
          return Object.entries(SANDBOX_RULE_PRESETS).find(([, preset]) => (
            Object.entries(preset).every(([key, value]) => Neo.sandboxSettings?.[key] === value)
          ))?.[0] || '';
        }

        function updateSandboxPresetState() {
          const presetKey = getActiveSandboxRulePreset();
          document.querySelectorAll('[data-sbox-preset]').forEach(button => {
            button.classList.toggle('is-active', button.dataset.sboxPreset === presetKey);
          });
        }

        function applySandboxRulePreset(key) {
          const preset = SANDBOX_RULE_PRESETS[key];
          if (!preset) return;
          Neo.sandboxSettings = Neo.normalizeSandboxSettings({ ...Neo.sandboxSettings, ...preset });
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        }

        function normalizeSandboxSearchValue(value) {
          return String(value || '').trim().toLowerCase();
        }

        function enemyMatchesSandboxSearch(type, query) {
          if (!query) return true;
          const key = String(type || '').toLowerCase();
          const label = String(Neo.getEnemyLabel(type) || type).toLowerCase();
          return key.includes(query) || label.includes(query);
        }

        function renderSandboxEmptyState(text) {
          return `<div class="sandbox-empty">${Neo.escapeHtml(text)}</div>`;
        }

        function hydrateSandboxTokenIcons() {
          view.sandboxEnemyList?.querySelectorAll('[data-sbox-enemy-icon]').forEach(el => {
            const key = String(el.dataset.sboxEnemyIcon || 'hunter');
            Neo.drawSpriteToCanvas(el, getSandboxEnemySpriteKey(key), 22);
          });
        }

        // Re-renders one item-picker surface: its search/rarity controls plus the
        // filtered token grid. All three item-choice surfaces go through here so
        // they share one search, one rarity filter and one token markup.
        function renderItemPickerSurface(name, { preserveSearchValue = false } = {}) {
          const picker = Neo.ItemPicker;
          if (!picker) return;
          const state = itemPickerState[name];
          const keys = Neo.ITEM_KEYS || [];
          const surfaces = {
            items: {
              controls: view.sandboxItemControls,
              list: view.sandboxItemList,
              searchPlaceholder: 'Search items...',
              searchLabel: 'Search items',
              opts: {
                dataAttr: 'data-sbox-item',
                iconAttr: 'data-sbox-item-icon',
                isActive: key => Neo.sandboxSettings.allowedItems.includes(key),
                emptyText: 'No items match your filters.',
              },
            },
            startItems: {
              controls: view.sandboxStartItemControls,
              list: view.sandboxStartItemList,
              searchPlaceholder: 'Search starting items...',
              searchLabel: 'Search starting inventory items',
              opts: {
                mode: 'stepper',
                dataAttr: 'data-sbox-start-item',
                iconAttr: 'data-sbox-start-item-icon',
                stepAttr: 'data-sbox-start-item-key',
                getCount: key => {
                  const starting = Neo.sandboxSettings.startingItems;
                  return starting && typeof starting === 'object' ? Number(starting[key]) || 0 : 0;
                },
                emptyText: 'No starting items match your filters.',
              },
            },
            customRelics: {
              controls: view.customCharacterRelicControls,
              list: view.customCharacterRelicList,
              searchPlaceholder: 'Search relics...',
              searchLabel: 'Search starter relics',
              opts: {
                dataAttr: 'data-custom-relic',
                iconAttr: 'data-custom-relic-icon',
                isActive: key => customRelicSelection.has(key),
                emptyText: 'No relics match your filters.',
              },
            },
          };
          const surface = surfaces[name];
          if (!surface) return;
          // Rewriting the controls markup would drop the search caret, so once the
          // controls exist only the chips' pressed state is refreshed in place.
          if (surface.controls) {
            if (preserveSearchValue) {
              surface.controls.querySelectorAll('[data-item-picker-rarity]').forEach(chip => {
                const tier = String(chip.dataset.itemPickerRarity || '');
                const on = tier ? state.rarities.has(tier) : state.rarities.size === 0;
                chip.classList.toggle('is-active', on);
                chip.setAttribute('aria-pressed', on ? 'true' : 'false');
              });
            } else {
              surface.controls.innerHTML = picker.renderControls(keys, state, {
                searchPlaceholder: surface.searchPlaceholder,
                searchLabel: surface.searchLabel,
              });
            }
          }
          picker.renderList(surface.list, keys, state, surface.opts);
        }

        function renderSandboxTokenLists() {
          const enemyQuery = normalizeSandboxSearchValue(sandboxSearch.enemies);

          if (view.sandboxEnemyList) {
            const filteredEnemies = Neo.SANDBOX_ENEMY_TYPES.filter(type => enemyMatchesSandboxSearch(type, enemyQuery));
            view.sandboxEnemyList.innerHTML = filteredEnemies.length
              ? filteredEnemies.map(type => {
              const active = Neo.sandboxSettings.allowedEnemies.includes(type);
              const label = Neo.getEnemyLabel(type);
              return `<button class="sandbox-token${active ? ' is-active' : ''}" data-sbox-enemy="${type}" type="button">`
                + `<canvas class="sandbox-token__icon" data-sbox-enemy-icon="${Neo.escapeHtml(type)}" width="28" height="28" aria-hidden="true"></canvas>`
                + `<span class="sandbox-token__label">${Neo.escapeHtml(label)}</span>`
                + `</button>`;
            }).join('')
              : renderSandboxEmptyState('No enemy types match your search.');
          }
          // Called on every settings sync (toggling a single item re-syncs the
          // whole panel), so keep any live search field and its caret intact.
          const keepSearch = { preserveSearchValue: itemPickerControlsReady };
          renderItemPickerSurface('items', keepSearch);
          renderItemPickerSurface('startItems', keepSearch);
          itemPickerControlsReady = true;
          hydrateSandboxTokenIcons();
        }

        // Move-loadout options are static; build the visible button groups once.
        function buildSandboxMoveLoadoutOptions() {
          if (!view.sandboxMoveLoadout) return;
          view.sandboxMoveLoadout.querySelectorAll('[data-sbox-move-options]').forEach(group => {
            const slot = group.dataset.sboxMoveOptions;
            const moves = Object.keys(Neo.MOVE_DEFS).filter(key => Neo.MOVE_DEFS[key].slot === slot);
            group.innerHTML = `<button class="sandbox-move-option sandbox-move-option--default" data-sbox-move-option="" data-sbox-move-option-slot="${Neo.escapeHtml(slot)}" type="button" aria-pressed="false">Default</button>`
              + moves.map(key => {
                const move = Neo.MOVE_DEFS[key];
                const name = move.name || key;
                return `<button class="sandbox-move-option" data-sbox-move-option="${Neo.escapeHtml(key)}" data-sbox-move-option-slot="${Neo.escapeHtml(slot)}" type="button" aria-pressed="false" title="${Neo.escapeHtml(move.desc || name)}">`
                  + `<canvas class="sandbox-move-option__icon" data-sbox-move-option-icon="${Neo.escapeHtml(key)}" width="22" height="22" aria-hidden="true"></canvas>`
                  + `<span class="sandbox-move-option__label">${Neo.escapeHtml(name)}</span>`
                  + `</button>`;
              }).join('');
            group.querySelectorAll('[data-sbox-move-option-icon]').forEach(canvas => {
              const move = Neo.MOVE_DEFS[canvas.dataset.sboxMoveOptionIcon];
              if (move) Neo.drawMoveToastIcon(canvas, move);
            });
          });
        }

        // Weapon-loadout options are static; build the single button group once.
        // Any weapon in WEAPON_DEFS is selectable (sandbox tool), with Default
        // meaning "use the character's default weapon".
        function buildSandboxWeaponLoadoutOptions() {
          if (!view.sandboxWeaponLoadout) return;
          const group = view.sandboxWeaponLoadout.querySelector('[data-sbox-weapon-options]');
          if (!group) return;
          group.innerHTML = `<button class="sandbox-move-option sandbox-move-option--default" data-sbox-weapon-option="" type="button" aria-pressed="false">Default</button>`
            + Neo.WEAPON_KEYS.map(key => {
              const weapon = Neo.WEAPON_DEFS[key];
              const name = weapon?.name || key;
              return `<button class="sandbox-move-option" data-sbox-weapon-option="${Neo.escapeHtml(key)}" type="button" aria-pressed="false" title="${Neo.escapeHtml(weapon?.description || name)}">`
                + `<canvas class="sandbox-move-option__icon" data-sbox-weapon-option-icon="${Neo.escapeHtml(key)}" width="22" height="22" aria-hidden="true"></canvas>`
                + `<span class="sandbox-move-option__label">${Neo.escapeHtml(name)}</span>`
                + `</button>`;
            }).join('');
          group.querySelectorAll('[data-sbox-weapon-option-icon]').forEach(canvas => {
            const weapon = Neo.WEAPON_DEFS[canvas.dataset.sboxWeaponOptionIcon];
            if (weapon) Neo.drawWeaponToastIcon(canvas, weapon);
          });
        }

        function buildCustomCharacterMoveOptions() {
          if (!view.customCharacterMoveLoadout) return;
          view.customCharacterMoveLoadout.querySelectorAll('[data-custom-move-options]').forEach(group => {
            const slot = group.dataset.customMoveOptions;
            const moves = Object.keys(Neo.MOVE_DEFS).filter(key => Neo.MOVE_DEFS[key].slot === slot);
            group.innerHTML = moves.map(key => {
              const move = Neo.MOVE_DEFS[key];
              const name = move.name || key;
              return `<button class="sandbox-move-option" data-custom-move-option="${Neo.escapeHtml(key)}" data-custom-move-option-slot="${Neo.escapeHtml(slot)}" type="button" aria-pressed="false" title="${Neo.escapeHtml(move.desc || name)}">`
                + `<canvas class="sandbox-move-option__icon" data-custom-move-option-icon="${Neo.escapeHtml(key)}" width="22" height="22" aria-hidden="true"></canvas>`
                + `<span class="sandbox-move-option__label">${Neo.escapeHtml(name)}</span>`
                + `</button>`;
            }).join('');
            group.querySelectorAll('[data-custom-move-option-icon]').forEach(canvas => {
              const move = Neo.MOVE_DEFS[canvas.dataset.customMoveOptionIcon];
              if (move) Neo.drawMoveToastIcon(canvas, move);
            });
          });
        }

        function buildCustomCharacterWeaponOptions() {
          if (!view.customCharacterWeaponLoadout) return;
          const group = view.customCharacterWeaponLoadout.querySelector('[data-custom-weapon-options]');
          if (!group) return;
          group.innerHTML = Neo.WEAPON_KEYS.map(key => {
            const weapon = Neo.WEAPON_DEFS[key];
            const name = weapon?.name || key;
            return `<button class="sandbox-move-option" data-custom-weapon-option="${Neo.escapeHtml(key)}" type="button" aria-pressed="false" title="${Neo.escapeHtml(weapon?.description || name)}">`
              + `<canvas class="sandbox-move-option__icon" data-custom-weapon-option-icon="${Neo.escapeHtml(key)}" width="22" height="22" aria-hidden="true"></canvas>`
              + `<span class="sandbox-move-option__label">${Neo.escapeHtml(name)}</span>`
              + `</button>`;
          }).join('');
          group.querySelectorAll('[data-custom-weapon-option-icon]').forEach(canvas => {
            const weapon = Neo.WEAPON_DEFS[canvas.dataset.customWeaponOptionIcon];
            if (weapon) Neo.drawWeaponToastIcon(canvas, weapon);
          });
        }

        let customLoadoutOptionsReady = false;
        function syncCustomCharacterPanelFields() {
          if (!Neo.metaProgress) return;
          if (!customLoadoutOptionsReady) {
            buildCustomCharacterMoveOptions();
            buildCustomCharacterWeaponOptions();
            customLoadoutOptionsReady = true;
          }
          const customKey = getEditingCustomCharacterKey();
          const custom = Neo.getCustomCharacterSettings?.(customKey) || {};
          if (view.customCharacterName) view.customCharacterName.value = custom.name || 'Plus';
          view.customCharacterMoveLoadout?.querySelectorAll('[data-custom-move-slot]').forEach(slotNode => {
            const slot = slotNode.dataset.customMoveSlot;
            const selectedKey = custom.moveLoadout?.[slot] || '';
            const selectedMove = Neo.MOVE_DEFS[selectedKey];
            const selectedLabel = slotNode.querySelector('[data-custom-move-slot-selected]');
            if (selectedLabel) selectedLabel.textContent = selectedMove?.name || 'Unknown';
            slotNode.querySelectorAll('[data-custom-move-option]').forEach(button => {
              const active = button.dataset.customMoveOption === selectedKey;
              button.classList.toggle('is-active', active);
              button.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
          });
          view.customCharacterWeaponLoadout?.querySelectorAll('[data-custom-weapon-slot]').forEach(slotNode => {
            const selectedKey = custom.weaponLoadout?.weapon || '';
            const selectedWeapon = Neo.WEAPON_DEFS[selectedKey];
            const selectedLabel = slotNode.querySelector('[data-custom-weapon-slot-selected]');
            if (selectedLabel) selectedLabel.textContent = selectedWeapon?.name || 'Unknown';
            slotNode.querySelectorAll('[data-custom-weapon-option]').forEach(button => {
              const active = button.dataset.customWeaponOption === selectedKey;
              button.classList.toggle('is-active', active);
              button.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
          });
          view.customCharacterPanel?.querySelectorAll('[data-custom-stat-param]').forEach(row => {
            const param = row.dataset.customStatParam;
            const value = custom[param];
            if (value === undefined) return;
            const slider = row.querySelector('.sandbox-slider');
            const numInput = row.querySelector('.sandbox-num');
            if (slider) slider.value = String(value);
            if (numInput) numInput.value = String(value);
          });
          // Mirror the saved relic picks into the shared selection set the unified
          // item picker reads when marking tokens active. This runs on every relic
          // click, so only build the controls markup the first time.
          customRelicSelection.clear();
          (custom.starterRelics || []).forEach(key => customRelicSelection.add(key));
          renderItemPickerSurface('customRelics', { preserveSearchValue: customRelicControlsReady });
          customRelicControlsReady = true;
          void Neo.CustomSpriteEditor?.open?.(customKey);
        }

        let sandboxLoadoutOptionsReady = false;
        function syncSandboxPanelFields() {
          if (!sandboxLoadoutOptionsReady) {
            buildSandboxMoveLoadoutOptions();
            buildSandboxWeaponLoadoutOptions();
            sandboxLoadoutOptionsReady = true;
          }
          document.querySelectorAll('#sandboxGrid .sandbox-row').forEach(row => {
            const param = row.dataset.sboxParam;
            if (!param) return;
            const slider = row.querySelector('.sandbox-slider');
            const numInput = row.querySelector('.sandbox-num');
            const value = Neo.sandboxSettings[param];
            if (slider && value !== undefined) slider.value = value;
            if (numInput && value !== undefined) numInput.value = value;
          });
          if (view.sandboxGodMode) view.sandboxGodMode.checked = !!Neo.sandboxSettings.godMode;
          if (view.sandboxUnlockEverything) view.sandboxUnlockEverything.checked = !!Neo.sandboxSettings.unlockEverything;
          view.sandboxMoveLoadout?.querySelectorAll('[data-sbox-move-slot]').forEach(slotNode => {
            const slot = slotNode.dataset.sboxMoveSlot;
            const selectedKey = Neo.sandboxSettings.moveLoadout?.[slot] || '';
            const selectedMove = Neo.MOVE_DEFS[selectedKey];
            const selectedLabel = slotNode.querySelector('[data-sbox-move-slot-selected]');
            if (selectedLabel) selectedLabel.textContent = selectedMove?.name || 'Default';
            slotNode.querySelectorAll('[data-sbox-move-option]').forEach(button => {
              const active = button.dataset.sboxMoveOption === selectedKey;
              button.classList.toggle('is-active', active);
              button.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
          });
          view.sandboxWeaponLoadout?.querySelectorAll('[data-sbox-weapon-slot]').forEach(slotNode => {
            const selectedKey = Neo.sandboxSettings.weaponLoadout?.weapon || '';
            const selectedWeapon = Neo.WEAPON_DEFS[selectedKey];
            const selectedLabel = slotNode.querySelector('[data-sbox-weapon-slot-selected]');
            if (selectedLabel) selectedLabel.textContent = selectedWeapon?.name || 'Default';
            slotNode.querySelectorAll('[data-sbox-weapon-option]').forEach(button => {
              const active = button.dataset.sboxWeaponOption === selectedKey;
              button.classList.toggle('is-active', active);
              button.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
          });
          if (view.sandboxEnemySearch) view.sandboxEnemySearch.value = sandboxSearch.enemies;
          renderSandboxTokenLists();
          updateSandboxPresetState();
        }
        syncSandboxPanelFieldsHook = syncSandboxPanelFields;
        syncCustomCharacterPanelFieldsHook = syncCustomCharacterPanelFields;

        document.querySelectorAll('#sandboxGrid .sandbox-row').forEach(row => {
          const param = row.dataset.sboxParam;
          if (!param) return;
          const slider = row.querySelector('.sandbox-slider');
          const numInput = row.querySelector('.sandbox-num');
          const integerParam = param === 'startingCoins' || param === 'startingLevel';
          function applyValue(raw) {
            const parsed = integerParam ? parseInt(raw, 10) : parseFloat(raw);
            const min = Number(slider?.min ?? 0);
            const max = Number(slider?.max ?? 1);
            const fallback = Number(slider?.value ?? 0);
            const clamped = Math.min(max, Math.max(min, Number.isFinite(parsed) ? parsed : fallback));
            const rounded = integerParam ? Math.round(clamped) : Math.round(clamped * 100) / 100;
            if (slider) slider.value = String(rounded);
            if (numInput) numInput.value = String(rounded);
            Neo.sandboxSettings[param] = rounded;
            updateSandboxPresetState();
            Neo.persistMetaSoon();
          }
          slider?.addEventListener('input', () => applyValue(slider.value));
          numInput?.addEventListener('change', () => applyValue(numInput.value));
        });

        view.sandboxGodMode?.addEventListener('change', () => {
          Neo.sandboxSettings.godMode = !!view.sandboxGodMode?.checked;
          updateSandboxPresetState();
          Neo.persistMetaSoon();
        });

        view.sandboxUnlockEverything?.addEventListener('change', () => {
          Neo.sandboxSettings.unlockEverything = !!view.sandboxUnlockEverything?.checked;
          updateSandboxPresetState();
          Neo.persistMetaSoon();
        });

        document.querySelector('.sandbox-config-nav')?.addEventListener('click', event => {
          const button = event.target instanceof Element ? event.target.closest('[data-sbox-tab]') : null;
          if (button) setSandboxConfigTab(button.dataset.sboxTab || 'rules');
        });
        document.querySelector('.sandbox-config-nav')?.addEventListener('keydown', event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          const current = SANDBOX_CONFIG_TABS.indexOf(activeSandboxConfigTab);
          const nextIndex = event.key === 'Home' ? 0
            : event.key === 'End' ? SANDBOX_CONFIG_TABS.length - 1
              : (current + (event.key === 'ArrowRight' ? 1 : -1) + SANDBOX_CONFIG_TABS.length) % SANDBOX_CONFIG_TABS.length;
          event.preventDefault();
          setSandboxConfigTab(SANDBOX_CONFIG_TABS[nextIndex], true);
        });
        document.querySelector('.sandbox-presets')?.addEventListener('click', event => {
          const button = event.target instanceof Element ? event.target.closest('[data-sbox-preset]') : null;
          if (button) applySandboxRulePreset(button.dataset.sboxPreset || '');
        });

        view.sandboxMoveLoadout?.addEventListener('click', event => {
          const button = event.target instanceof Element ? event.target.closest('[data-sbox-move-option]') : null;
          if (!button) return;
          const slot = button.dataset.sboxMoveOptionSlot;
          if (!Neo.sandboxSettings.moveLoadout || typeof Neo.sandboxSettings.moveLoadout !== 'object') {
            Neo.sandboxSettings.moveLoadout = { melee: '', laser: '', smash: '', dash: '' };
          }
          Neo.sandboxSettings.moveLoadout[slot] = button.dataset.sboxMoveOption || '';
          Neo.sandboxSettings = Neo.normalizeSandboxSettings(Neo.sandboxSettings);
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });

        view.sandboxWeaponLoadout?.addEventListener('click', event => {
          const button = event.target instanceof Element ? event.target.closest('[data-sbox-weapon-option]') : null;
          if (!button) return;
          if (!Neo.sandboxSettings.weaponLoadout || typeof Neo.sandboxSettings.weaponLoadout !== 'object') {
            Neo.sandboxSettings.weaponLoadout = { weapon: '' };
          }
          Neo.sandboxSettings.weaponLoadout.weapon = button.dataset.sboxWeaponOption || '';
          Neo.sandboxSettings = Neo.normalizeSandboxSettings(Neo.sandboxSettings);
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });

        view.customCharacterName?.addEventListener('change', () => {
          if (!Neo.metaProgress) return;
          const customKey = getEditingCustomCharacterKey();
          writeCustomCharacterSettings(customKey, custom => ({
            ...custom,
            name: String(view.customCharacterName?.value || '').trim().slice(0, 24) || 'Plus',
          }));
          Neo.persistMetaSoon();
          renderCustomRosterCards();
          syncCustomCharacterPanelFields();
          Neo.updateCharacterSelectionUI?.();
        });

        view.customCharacterMoveLoadout?.addEventListener('click', event => {
          const button = event.target instanceof Element ? event.target.closest('[data-custom-move-option]') : null;
          if (!button || !Neo.metaProgress) return;
          const slot = button.dataset.customMoveOptionSlot;
          const customKey = getEditingCustomCharacterKey();
          writeCustomCharacterSettings(customKey, custom => ({
            ...custom,
            moveLoadout: {
              ...(custom.moveLoadout || {}),
              [slot]: button.dataset.customMoveOption || '',
            },
          }));
          Neo.persistMetaSoon();
          syncCustomCharacterPanelFields();
          Neo.updateCharacterSelectionUI?.();
        });

        view.customCharacterWeaponLoadout?.addEventListener('click', event => {
          const button = event.target instanceof Element ? event.target.closest('[data-custom-weapon-option]') : null;
          if (!button || !Neo.metaProgress) return;
          const customKey = getEditingCustomCharacterKey();
          writeCustomCharacterSettings(customKey, custom => ({
            ...custom,
            weaponLoadout: { weapon: button.dataset.customWeaponOption || '' },
          }));
          Neo.persistMetaSoon();
          syncCustomCharacterPanelFields();
          Neo.updateCharacterSelectionUI?.();
        });

        view.customCharacterPanel?.querySelectorAll('[data-custom-stat-param]').forEach(row => {
          const param = row.dataset.customStatParam;
          const slider = row.querySelector('.sandbox-slider');
          const numInput = row.querySelector('.sandbox-num');
          function applyValue(raw) {
            if (!Neo.metaProgress) return;
            const min = Number(slider?.min ?? Neo.CUSTOM_CHARACTER_STAT_MIN ?? 0.5);
            const max = Number(slider?.max ?? Neo.CUSTOM_CHARACTER_STAT_MAX ?? 1.5);
            const fallback = Number(slider?.value ?? 1);
            const parsed = parseFloat(raw);
            const clamped = Math.min(max, Math.max(min, Number.isFinite(parsed) ? parsed : fallback));
            const rounded = Math.round(clamped * 100) / 100;
            if (slider) slider.value = String(rounded);
            if (numInput) numInput.value = String(rounded);
            const customKey = getEditingCustomCharacterKey();
            writeCustomCharacterSettings(customKey, custom => ({ ...custom, [param]: rounded }));
            Neo.persistMetaSoon();
            Neo.updateCharacterSelectionUI?.();
          }
          slider?.addEventListener('input', () => applyValue(slider.value));
          numInput?.addEventListener('change', () => applyValue(numInput.value));
        });

        view.customCharacterRelicList?.addEventListener('click', event => {
          const button = event.target instanceof Element ? event.target.closest('[data-custom-relic]') : null;
          if (!button || !Neo.metaProgress) return;
          const customKey = getEditingCustomCharacterKey();
          const relicKey = button.dataset.customRelic || '';
          if (!Neo.ITEM_KEYS.includes(relicKey)) return;
          const custom = Neo.getCustomCharacterSettings?.(customKey) || {};
          const current = Array.isArray(custom.starterRelics) ? custom.starterRelics.slice() : [];
          const next = current.includes(relicKey)
            ? current.filter(key => key !== relicKey)
            : [...current, relicKey].slice(-2);
          writeCustomCharacterSettings(customKey, { ...custom, starterRelics: next });
          Neo.persistMetaSoon();
          syncCustomCharacterPanelFields();
          Neo.updateCharacterSelectionUI?.();
        });

        view.sandboxEnemySearch?.addEventListener('input', () => {
          sandboxSearch.enemies = String(view.sandboxEnemySearch?.value || '');
          renderSandboxTokenLists();
        });

        // Search + rarity chips for every item-picker surface are delegated once
        // here; each re-renders only its own grid.
        Neo.ItemPicker?.attachControls(view.sandboxItemControls, itemPickerState.items,
          opts => renderItemPickerSurface('items', opts));
        Neo.ItemPicker?.attachControls(view.sandboxStartItemControls, itemPickerState.startItems,
          opts => renderItemPickerSurface('startItems', opts));
        Neo.ItemPicker?.attachControls(view.customCharacterRelicControls, itemPickerState.customRelics,
          opts => renderItemPickerSurface('customRelics', opts));

        view.sandboxEnemyList?.addEventListener('click', event => {
          const btn = event.target instanceof Element ? event.target.closest('[data-sbox-enemy]') : null;
          if (!btn) return;
          const type = String(btn.dataset.sboxEnemy || '');
          if (!Neo.SANDBOX_ENEMY_TYPES.includes(type)) return;
          if (Neo.sandboxSettings.allowedEnemies.includes(type)) {
            Neo.sandboxSettings.allowedEnemies = Neo.sandboxSettings.allowedEnemies.filter(key => key !== type);
          } else {
            Neo.sandboxSettings.allowedEnemies = [...Neo.sandboxSettings.allowedEnemies, type];
          }
          Neo.sandboxSettings = Neo.normalizeSandboxSettings(Neo.sandboxSettings);
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });

        view.sandboxItemList?.addEventListener('click', event => {
          const btn = event.target instanceof Element ? event.target.closest('[data-sbox-item]') : null;
          if (!btn) return;
          const key = String(btn.dataset.sboxItem || '');
          if (!Neo.ITEM_KEYS.includes(key)) return;
          if (Neo.sandboxSettings.allowedItems.includes(key)) {
            Neo.sandboxSettings.allowedItems = Neo.sandboxSettings.allowedItems.filter(itemKey => itemKey !== key);
          } else {
            Neo.sandboxSettings.allowedItems = [...Neo.sandboxSettings.allowedItems, key];
          }
          Neo.sandboxSettings = Neo.normalizeSandboxSettings(Neo.sandboxSettings);
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });

        view.sandboxEnemiesAll?.addEventListener('click', () => {
          Neo.sandboxSettings.allowedEnemies = Neo.SANDBOX_ENEMY_TYPES.slice();
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });
        view.sandboxEnemiesNone?.addEventListener('click', () => {
          Neo.sandboxSettings.allowedEnemies = [];
          Neo.sandboxSettings = Neo.normalizeSandboxSettings(Neo.sandboxSettings);
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });
        view.sandboxItemsAll?.addEventListener('click', () => {
          Neo.sandboxSettings.allowedItems = Neo.ITEM_KEYS.slice();
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });
        view.sandboxItemsNone?.addEventListener('click', () => {
          Neo.sandboxSettings.allowedItems = [];
          Neo.sandboxSettings = Neo.normalizeSandboxSettings(Neo.sandboxSettings);
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });
        view.sandboxStartItemList?.addEventListener('click', event => {
          const stepBtn = event.target instanceof Element ? event.target.closest('[data-sbox-start-step]') : null;
          if (!stepBtn) return;
          const key = String(stepBtn.dataset.sboxStartItemKey || '');
          if (!Neo.ITEM_KEYS.includes(key)) return;
          const delta = parseInt(stepBtn.dataset.sboxStartStep, 10) || 0;
          const current = Neo.sandboxSettings.startingItems && typeof Neo.sandboxSettings.startingItems === 'object'
            ? { ...Neo.sandboxSettings.startingItems }
            : {};
          const next = Math.max(0, Math.min(99, (Math.round(Number(current[key]) || 0)) + delta));
          if (next > 0) current[key] = next; else delete current[key];
          Neo.sandboxSettings.startingItems = current;
          Neo.sandboxSettings = Neo.normalizeSandboxSettings(Neo.sandboxSettings);
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });
        view.sandboxStartItemsAll?.addEventListener('click', () => {
          const map = {};
          for (const key of Neo.ITEM_KEYS) map[key] = 1;
          Neo.sandboxSettings.startingItems = map;
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });
        view.sandboxStartItemsNone?.addEventListener('click', () => {
          Neo.sandboxSettings.startingItems = {};
          syncSandboxPanelFields();
          Neo.persistMetaSoon();
        });
        view.sandboxReset?.addEventListener('click', () => {
          Neo.sandboxSettings = Neo.normalizeSandboxSettings(Neo.SANDBOX_DEFAULT_SETTINGS);
          syncSandboxPanelFields();
          setSandboxConfigTab('rules');
          Neo.persistMetaSoon();
        });
        view.sandboxSaveClose?.addEventListener('click', handlers.onCloseSandboxConfig);
        view.sandboxClose?.addEventListener('click', handlers.onCloseSandboxConfig);
        view.sandboxPanelBackdrop?.addEventListener('click', handlers.onCloseSandboxConfig);
        view.customCharacterReset?.addEventListener('click', () => {
          if (!Neo.metaProgress) return;
          const customKey = getEditingCustomCharacterKey();
          const id = customKey.slice('custom_character_'.length);
          writeCustomCharacterSettings(customKey, { ...(Neo.normalizeCustomCharacterSettings?.({ id, active: true }, id) || {}), id, active: true });
          void Neo.CustomSpriteEditor?.restoreTemplate?.();
          syncCustomCharacterPanelFields();
          Neo.persistMetaSoon();
          renderCustomRosterCards();
          Neo.updateCharacterSelectionUI?.();
        });
        view.customCharacterPanel?.querySelectorAll('[data-custom-builder-step-button]').forEach(button => {
          button.addEventListener('click', () => setCustomBuilderStep(button.dataset.customBuilderStepButton));
        });
        document.getElementById('customBuilderBack')?.addEventListener('click', () => {
          setCustomBuilderStep(activeCustomBuilderStep - 1);
        });
        document.getElementById('customBuilderNext')?.addEventListener('click', () => {
          setCustomBuilderStep(activeCustomBuilderStep + 1);
        });
        view.customCharacterRemove?.addEventListener('click', () => {
          if (!Neo.metaProgress) return;
          const customKey = getEditingCustomCharacterKey();
          Neo.removeCustomCharacter?.(customKey);
          Neo.editingCustomCharacterKey = '';
          renderCustomRosterCards();
          Neo.persistMetaSoon();
          Neo.updateCharacterSelectionUI?.();
          handlers.onCloseCustomCharacterBuilder();
        });
        view.customCharacterSaveClose?.addEventListener('click', async () => {
          view.customCharacterSaveClose.disabled = true;
          try {
            if (Neo.metaProgress) {
              const customKey = getEditingCustomCharacterKey();
              const custom = Neo.getCustomCharacterSettings?.(customKey) || {};
              writeCustomCharacterSettings(customKey, {
                ...custom,
                name: String(view.customCharacterName?.value || custom.name || '').trim().slice(0, 24) || custom.name || 'Plus',
              });
              Neo.persistMetaSoon();
              await Neo.CustomSpriteEditor?.flush?.();
              renderCustomRosterCards();
              Neo.updateCharacterSelectionUI?.();
            }
            handlers.onCloseCustomCharacterBuilder();
          } catch (error) {
            console.warn('[CustomSprites] Save & Close failed.', error);
          } finally {
            view.customCharacterSaveClose.disabled = false;
          }
        });
        view.customCharacterClose?.addEventListener('click', handlers.onCloseCustomCharacterBuilder);
        view.customCharacterBackdrop?.addEventListener('click', handlers.onCloseCustomCharacterBuilder);
        // Both panels refresh from saved state on open. Building their grids and
        // drawing hundreds of hidden icons here delays the first usable menu.

        view.challengeButtons.forEach(button => {
          button.addEventListener('click', () => {
            handlers.onChallengeSelect(button.dataset.challenge || '', button);
          });
        });
        view.challengeToggle?.addEventListener('click', handlers.onToggleChallenges);
        view.challengeClose?.addEventListener('click', () => setChallengePanelOpen(false));
        view.modsTabs?.forEach(tab => {
          tab.addEventListener('click', () => setModsTab(tab.dataset.modsTab || 'challenges'));
          tab.addEventListener('keydown', event => handleTablistKeydown(event, view.modsTabs, nextTab => {
            setModsTab(nextTab.dataset.modsTab || 'challenges');
          }));
        });
        view.chaosButtons?.forEach(button => {
          button.addEventListener('click', () => {
            handlers.onChaosSelect(button.dataset.chaos || '');
          });
        });
        view.architectTools?.forEach(button => {
          button.addEventListener('click', () => {
            architectTool = button.dataset.architectTool || 'start';
            renderArchitectEditor();
          });
        });
        view.architectGrid?.addEventListener('click', event => {
          const cell = event.target?.closest?.('.architect-cell');
          if (!cell) return;
          paintArchitectCell(Number(cell.dataset.gx), Number(cell.dataset.gy));
        });
        view.architectClear?.addEventListener('click', () => {
          architectDraft = { gridSize: ARCHITECT_GRID_SIZE, cells: [] };
          Neo.metaProgress.chaosFirstFloorPlan = null;
          Neo.persistMetaSoon?.();
          renderArchitectEditor();
        });
        view.legacyButtons?.forEach(button => {
          button.addEventListener('click', () => {
            handlers.onLegacySelect(button.dataset.legacy || '');
          });
        });
        view.runHistoryBtn?.addEventListener('click', handlers.onToggleRunHistory);
        document.getElementById('metaLoopPill')?.addEventListener('click', () => {
          activeInfoTab = 'meta';
          setRunHistoryOpen(true);
          populateInfoPanel('meta');
        });
        view.runHistoryClose?.addEventListener('click', () => setRunHistoryOpen(false));
        view.runHistoryViewTabs?.forEach(tab => {
          tab.addEventListener('click', () => setRunHistoryView(tab.dataset.view || 'info'));
          tab.addEventListener('keydown', event => handleTablistKeydown(event, view.runHistoryViewTabs, nextTab => {
            setRunHistoryView(nextTab.dataset.view || 'info');
          }));
        });
        view.rhInfoTabs?.forEach(tab => {
          tab.addEventListener('click', () => populateInfoPanel(tab.dataset.infoTab || 'items'));
          tab.addEventListener('keydown', event => handleTablistKeydown(event, view.rhInfoTabs, nextTab => {
            populateInfoPanel(nextTab.dataset.infoTab || 'items');
          }));
        });
        view.rhInfoSearch?.addEventListener('input', () => {
          if (!searchableInfoTabs.has(activeInfoTab)) return;
          infoSearchQueries[activeInfoTab] = view.rhInfoSearch.value || '';
          populateInfoPanel(activeInfoTab);
        });
        view.rhInfoSort?.addEventListener('change', () => {
          if (!sortableInfoTabs.has(activeInfoTab)) return;
          infoSortModes[activeInfoTab] = view.rhInfoSort.value === 'name' ? 'name' : 'rarity';
          populateInfoPanel(activeInfoTab);
        });
        view.runHistoryPrev?.addEventListener('click', () => {
          runHistoryPage = Math.max(0, runHistoryPage - 1);
          renderRunHistoryPage();
        });
        view.runHistoryNext?.addEventListener('click', () => {
          runHistoryPage += 1;
          renderRunHistoryPage();
        });
        view.runHistoryList?.addEventListener('click', event => {
          const target = event.target instanceof Element ? event.target.closest('[data-run-id]') : null;
          if (!target) return;
          selectedRunHistoryId = target.dataset.runId || '';
          renderRunHistoryPage();
        });
        view.runHistoryHero?.addEventListener('click', event => {
          const btn = event.target instanceof Element ? event.target.closest('[data-rerun-id]') : null;
          if (!btn) return;
          handlers.onRerunFromHistory(btn.dataset.rerunId);
        });
        view.runHistoryTabs.forEach(tab => {
          tab.id = `runHistory-${tab.dataset.tab || 'stats'}Tab`;
          tab.setAttribute('role', 'tab');
          tab.setAttribute('aria-controls', 'runHistoryTabPanel');
          tab.addEventListener('keydown', event => {
            const tabs = view.runHistoryTabs;
            const index = tabs.indexOf(tab);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
              : event.key === 'ArrowRight' ? (index + 1) % tabs.length
              : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : -1;
            if (next < 0) return;
            event.preventDefault();
            tabs[next].focus();
            tabs[next].click();
          });
          tab.addEventListener('click', () => {
            activeRunHistoryTab = tab.dataset.tab || 'stats';
            renderRunHistoryDetail();
          });
        });
        view.runHistoryModeTabs.forEach(tab => {
          tab.addEventListener('click', () => {
            const mode = tab.dataset.mode || 'all';
            runHistoryModeFilter = mode === 'all' ? 'all' : Neo.normalizeGameMode(mode);
            runHistoryPage = 0;
            renderRunHistoryPage();
          });
        });
        view.go.addEventListener('click', handlers.onStartNew);
        view.storySkipTutorial?.addEventListener('change', () => {
          if (!Neo.metaProgress) return;
          Neo.metaProgress.storySkipTutorial = !!view.storySkipTutorial.checked;
          Neo.persistMetaSoon?.();
          Neo.updateCharacterSelectionUI?.();
        });
        view.seed.addEventListener('keydown', event => {
          if (event.key === 'Enter') handlers.onStartNew();
        });
        // Networked co-op lobby: standalone overlay controls (never #charSelect).
        view.coopLobbyReady?.addEventListener('click', () => {
          const snap = browserMultiplayerSession?.snapshot?.() || {};
          const isReady = snap.lobbyState?.members?.find(m => m.playerId === snap.playerId)?.ready === true;
          browserMultiplayerSession?.setReady(!isReady);
        });
        view.coopLobbyLeave?.addEventListener('click', () => {
          disposeBrowserMultiplayerSession();
          setMultiplayerPanelOpen(false);
        });
        view.coopLobbyChatForm?.addEventListener('submit', submitCoopLobbyChat);
        window.addEventListener('keydown', event => {
          if (!coopLobbyOpen || event.code !== 'KeyT' || event.ctrlKey || event.metaKey || event.altKey) return;
          if (event.target?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
          event.preventDefault();
          view.coopLobbyChatInput?.focus?.({ preventScroll: true });
        });
        view.continueBtn?.addEventListener('click', handlers.onContinue);
        view.deleteRunBtn?.addEventListener('click', handlers.onDeleteRun);
        view.dialogueOverlay?.addEventListener('click', handlers.onAdvanceDialogue);
        view.storyModeBtn?.addEventListener('click', handlers.onOpenStorySelect);
        view.sprEditorBtn?.addEventListener('click', handlers.onOpenSprEditor);
        view.firstTipBtn?.addEventListener('click', handlers.onDismissFirstTip);
        // New main-menu nav
        view.newRunBtn?.addEventListener('click', handlers.onOpenCharacterSelect);
        view.multiplayerBtn?.addEventListener('click', () => {
          setMultiplayerPanelOpen(true);
          multiplayerOpenedFromAltModes = true;
        });
        view.multiplayerCreateRoom?.addEventListener('click', () => {
          const mode = ['rival', 'boss_rush'].includes(view.multiplayerMode?.value) ? view.multiplayerMode.value : 'coop';
          void runBrowserMultiplayerAction(session => session.createRoom(getBrowserMultiplayerCreateOptions(mode)));
        });
        view.multiplayerVisibilityToggle?.addEventListener('click', () => {
          setMultiplayerVisibilityChoice(view.multiplayerVisibilityToggle.dataset.visibility === 'public' ? 'private' : 'public');
        });
        setMultiplayerVisibilityChoice(view.multiplayerVisibilityToggle?.dataset.visibility || 'public');
        view.coopLobbyPauseMode?.addEventListener('click', () => {
          if (!browserMultiplayerSession || browserMultiplayerSession.status !== 'waiting') return;
          const current = browserMultiplayerSession.snapshot()?.lobbyState?.pauseMode;
          try {
            browserMultiplayerSession.setPauseMode(current === 'vote' ? 'shared' : 'vote');
          } catch { /* authority snapshot will keep the rendered setting accurate */ }
        });
        view.multiplayerJoinRoom?.addEventListener('click', () => {
          const code = view.multiplayerRoomCode?.value || '';
          void runBrowserMultiplayerAction(session => session.joinRoom(code));
        });
        view.multiplayerJoinClipboard?.addEventListener('click', () => {
          void joinBrowserMultiplayerFromClipboard();
        });
        view.multiplayerPublicLobbyRefresh?.addEventListener('click', () => {
          void refreshPublicLobbies();
        });
        document.querySelectorAll('[data-multiplayer-mode-option]').forEach(button => {
          button.addEventListener('click', () => {
            setMultiplayerModeChoice(button.dataset.multiplayerModeOption || 'coop');
          });
        });
        setMultiplayerModeChoice(view.multiplayerMode?.value || 'coop');
        view.multiplayerRoomCode?.addEventListener('input', () => {
          view.multiplayerRoomCode.value = view.multiplayerRoomCode.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, '').slice(0, 8);
        });
        view.multiplayerRoomCode?.addEventListener('keydown', event => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          view.multiplayerJoinRoom?.click();
        });
        view.multiplayerReady?.addEventListener('click', () => browserMultiplayerSession?.setReady(true));
        view.multiplayerRematch?.addEventListener('click', () => {
          if (!browserMultiplayerSession) return;
          view.multiplayerRematch.disabled = true;
          view.multiplayerRematch.textContent = 'REQUESTING…';
          try {
            browserMultiplayerSession.requestRematch(true);
          } catch {
            view.multiplayerRematch.disabled = false;
            view.multiplayerRematch.textContent = 'PLAY AGAIN';
          }
        });
        view.multiplayerEndMenu?.addEventListener('click', () => {
          disposeBrowserMultiplayerSession();
          setMultiplayerPanelOpen(false);
        });
        view.multiplayerCharacter?.addEventListener('change', () => {
          browserMultiplayerSession?.setCharacter(view.multiplayerCharacter.value);
        });
        document.getElementById('pauseLeaveServer')?.addEventListener('click', () => {
          disposeBrowserMultiplayerSession();
          setMultiplayerPanelOpen(false);
        });
        view.multiplayerResumeBtn?.addEventListener('click', () => {
          resumeBrowserMultiplayerGame();
        });
        view.multiplayerCopyRoomCode?.addEventListener('click', () => {
          void copyMultiplayerRoomCode();
        });
        view.multiplayerCopyInviteLink?.addEventListener('click', () => {
          void copyMultiplayerInviteLink();
        });
        view.coopLobbyCopyRoomCode?.addEventListener('click', () => {
          void copyMultiplayerRoomCode();
        });
        view.coopLobbyCopyInviteLink?.addEventListener('click', () => {
          void copyMultiplayerInviteLink();
        });

        // ── Custom lobby code ────────────────────────────────────────────
        // The pencil swaps the displayed code for an input. Committing tears
        // the room down and creates a new one under the requested code, since
        // a Durable Object's name IS the room code and cannot be renamed. The
        // server claims the code or returns 409, which we surface inline
        // rather than silently handing back a different room.
        function setRoomCodeEditing(editing) {
          const shell = view.coopLobbyRoomCode?.closest('.coop-lobby__code');
          if (shell) shell.dataset.editing = String(editing);
          if (view.coopLobbyRoomCode) view.coopLobbyRoomCode.hidden = editing;
          if (view.coopLobbyRoomCodeInput) view.coopLobbyRoomCodeInput.hidden = !editing;
          if (view.coopLobbyEditRoomCode) view.coopLobbyEditRoomCode.hidden = editing;
          if (view.coopLobbyCopyRoomCode) view.coopLobbyCopyRoomCode.hidden = editing;
          if (view.coopLobbyCopyInviteLink) view.coopLobbyCopyInviteLink.hidden = editing;
          if (view.coopLobbyConfirmRoomCode) view.coopLobbyConfirmRoomCode.hidden = !editing;
          if (view.coopLobbyCancelRoomCode) view.coopLobbyCancelRoomCode.hidden = !editing;
          if (!editing) showRoomCodeError('');
          if (editing && view.coopLobbyRoomCodeInput) {
            view.coopLobbyRoomCodeInput.value = view.coopLobbyRoomCode?.textContent?.trim() || '';
            view.coopLobbyRoomCodeInput.focus();
            view.coopLobbyRoomCodeInput.select();
          }
        }

        function showRoomCodeError(message) {
          const node = view.coopLobbyRoomCodeError;
          if (!node) return;
          node.textContent = message || '';
          node.hidden = !message;
        }

        async function commitRoomCode() {
          const raw = String(view.coopLobbyRoomCodeInput?.value || '').trim().toUpperCase();
          const current = view.coopLobbyRoomCode?.textContent?.trim() || '';
          if (!raw || raw === current) { setRoomCodeEditing(false); return; }
          // Mirrors the server's ROOM_CODE_PATTERN so a bad code fails here
          // instead of after a round trip. I/O/0/1 are excluded from the
          // alphabet because they are ambiguous when read aloud.
          if (!/^[A-HJ-NP-Z2-9]{4,8}$/.test(raw)) {
            showRoomCodeError('4–8 letters or numbers. No I, O, 0 or 1.');
            return;
          }
          showRoomCodeError('');
          const mode = ['rival', 'boss_rush'].includes(view.multiplayerMode?.value) ? view.multiplayerMode.value : 'coop';
          // runBrowserMultiplayerAction handles its own failures (it renders a
          // rejected snapshot rather than rethrowing), so confirm success by
          // checking the code we actually ended up with instead of catching.
          await runBrowserMultiplayerAction(session => session.createRoom(getBrowserMultiplayerCreateOptions(mode, { roomCode: raw })));
          const applied = String(browserMultiplayerSession?.roomCode || '').toUpperCase();
          if (applied === raw) {
            setRoomCodeEditing(false);
            return;
          }
          const rejection = browserMultiplayerSession?.snapshot?.()?.errors?.slice(-1)[0];
          showRoomCodeError(/in use|taken|409/i.test(rejection?.message || '')
            ? 'That code is already in use — try another.'
            : (rejection?.message || 'Could not claim that code.'));
        }

        view.coopLobbyEditRoomCode?.addEventListener('click', () => setRoomCodeEditing(true));
        view.coopLobbyCancelRoomCode?.addEventListener('click', () => setRoomCodeEditing(false));
        view.coopLobbyConfirmRoomCode?.addEventListener('click', () => { void commitRoomCode(); });
        view.coopLobbyRoomCodeInput?.addEventListener('keydown', event => {
          if (event.key === 'Enter') { event.preventDefault(); void commitRoomCode(); }
          if (event.key === 'Escape') { event.preventDefault(); setRoomCodeEditing(false); }
        });
        view.coopLobbyRoomCodeInput?.addEventListener('input', () => showRoomCodeError(''));
        // Backing out of the panel keeps a live match connected in the background
        // (detach, don't disconnect) so the resume card can bring the player back.
        // A stale lobby with no running match is disposed outright by detach().
        // To fully quit a match, use the lobby's LEAVE or the pause Leave Server.
        view.multiplayerBack?.addEventListener('click', () => {
          const returnToAltModes = multiplayerOpenedFromAltModes;
          if (browserMultiplayerSession) detachBrowserMultiplayerGame();
          else disposeBrowserMultiplayerSession();
          setMultiplayerPanelOpen(false);
          if (returnToAltModes) {
            setAltModesPanelOpen(true);
            selectAltModesTab('online');
          }
        });
        view.charBackBtn?.addEventListener('click', handlers.onCloseCharacterSelect);
        // Alt modes panel
        view.altModesBtn?.addEventListener('click', () => setAltModesPanelOpen(true));
        view.altModesClose?.addEventListener('click', () => setAltModesPanelOpen(false));
        view.competitiveClose?.addEventListener('click', () => {
          setCompetitivePanelOpen(false);
          setAltModesPanelOpen(true);
        });
        view.creditsBtn?.addEventListener('click', () => setCreditsPanelOpen(true));
        view.creditsClose?.addEventListener('click', () => setCreditsPanelOpen(false));
        document.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && view.creditsPanel && !view.creditsPanel.classList.contains('hidden')) {
            setCreditsPanelOpen(false);
          }
        });
        view.altModeEndlessBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('endless');
        });
        view.altModeSurvivalBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('survival');
        });
        view.altModePracticeBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('practice');
        });
        view.altModeChallengePracticeBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('challenge_practice');
        });
        view.altModeBeamPracticeBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('beam_practice');
        });
        view.altModeBossRushBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('boss_rush');
        });
        view.altModeRivalRumbleBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('rival_rumble');
        });
        view.altModeTreasureHuntBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('treasure_hunt');
        });
        view.altModeSeedSpeedRunBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          setCompetitivePanelOpen(true);
        });
        view.altModeCoopBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('coop');
        });
        view.altModePvpBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onOpenAltModeCharSelect('pvp');
        });
        view.altModeCompetitiveBtn?.addEventListener('click', () => {
          setCompetitivePanelOpen(false);
          handlers.onOpenAltModeCharSelect('competitive');
        });
        view.competitiveServerRetryBtn?.addEventListener('click', () => {
          renderCompetitiveServerStatus({ state: 'checking' });
          initCompetitiveLeaderboard();
        });
        document.getElementById('competitiveLbMoreBtn')?.addEventListener('click', () => debouncedLoadLb(true));
        view.mpLobbyBack?.addEventListener('click', () => {
          Neo.closeMpLobby();
          setAltModesPanelOpen(true);
        });
        view.mpLobby1Btn?.addEventListener('click', () => {
          Neo.mpPlayerCount = 1;
          Neo.closeMpLobby();
          Neo.charSelectPhase = 'p1';
          Neo.setGameState('charselect');
          Neo.updateCharacterSelectionUI();
        });
        view.mpLobby2Btn?.addEventListener('click', () => {
          Neo.mpPlayerCount = 2;
          Neo.closeMpLobby();
          Neo.charSelectPhase = 'p1';
          Neo.setGameState('charselect');
          Neo.updateCharacterSelectionUI();
        });
        document.getElementById('mpLobby3Btn')?.addEventListener('click', () => {
          Neo.mpPlayerCount = 3;
          Neo.closeMpLobby();
          Neo.charSelectPhase = 'p1';
          Neo.setGameState('charselect');
          Neo.updateCharacterSelectionUI();
        });
        document.getElementById('mpLobby4Btn')?.addEventListener('click', () => {
          Neo.mpPlayerCount = 4;
          Neo.closeMpLobby();
          Neo.charSelectPhase = 'p1';
          Neo.setGameState('charselect');
          Neo.updateCharacterSelectionUI();
        });
        // Alt modes tabs
        document.querySelectorAll('.altmodes-tab').forEach(tab => {
          tab.addEventListener('click', () => selectAltModesTab(tab.dataset.tab));
          tab.addEventListener('keydown', event => handleTablistKeydown(event,
            [...document.querySelectorAll('.altmodes-tab')], nextTab => selectAltModesTab(nextTab.dataset.tab)));
        });
        view.altModeSandboxConfigBtn?.addEventListener('click', handlers.onOpenSandboxConfig);
        view.altModeSandboxBtn?.addEventListener('click', () => {
          setAltModesPanelOpen(false);
          handlers.onStartSandbox();
        });
        // Practice panel toggle. A user resize writes an inline height that
        // would otherwise keep the collapsed panel tall, so stash and restore
        // it around the collapse instead of fighting it in CSS.
        view.practicePanelToggle?.addEventListener('click', () => {
          const collapsed = view.practicePanelBody?.classList.toggle('hidden');
          const panel = view.practicePanel;
          if (!panel) return;
          if (collapsed) {
            if (panel.style.height) panel.dataset.expandedHeight = panel.style.height;
            panel.style.height = 'auto';
          } else {
            panel.style.height = panel.dataset.expandedHeight || '';
          }
        });
        bindPracticePanelDrag();
        view.practiceSearch?.addEventListener('input', () => {
          Neo.filterPracticePanel?.(view.practiceSearch.value);
        });
        // Escape clears the filter first, and only blurs once it is already
        // empty, so one key does not both clear and drop focus.
        view.practiceSearch?.addEventListener('keydown', event => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          if (view.practiceSearch.value) {
            view.practiceSearch.value = '';
            Neo.filterPracticePanel?.('');
          } else {
            view.practiceSearch.blur();
          }
        });
        view.practiceMaxHpSlider?.addEventListener('input', () => {
          Neo.setPracticeMaxHp(view.practiceMaxHpSlider.value);
        });
        view.practiceMaxHpNum?.addEventListener('change', () => {
          Neo.setPracticeMaxHp(view.practiceMaxHpNum.value);
        });
        view.practiceClearBtn?.addEventListener('click', () => { Neo.enemies.length = 0; });
        view.practiceHealBtn?.addEventListener('click', () => {
          if (!Neo.player) return;
          Neo.player.hp = Neo.player.maxHp;
          Neo.updateHud();
        });
        view.practiceGiveItemBtn?.addEventListener('click', () => {
          if (!Neo.player) return;
          const key = Neo.rollItemDrop({ elite: true, stream: 'loot' });
          if (key) Neo.collectItem(key);
        });
        if (view.practiceEnemyGrid) Neo.buildPracticeEnemyGrid();
        const joinedMultiplayerInvite = joinBrowserMultiplayerInviteFromLocation();
        if (!joinedMultiplayerInvite) resumeBrowserMultiplayerFromStorage();
        menuBound = true;
      },
      bindRestartActions(actions) {
        if (restartBound) return;
        const defaultRestart = typeof actions === 'function' ? actions : actions?.onWinRestart;
        view.deadRestart?.addEventListener('click', defaultRestart);
        view.winRestart?.addEventListener('click', defaultRestart);
        view.deadActions?.forEach(button => {
          button.addEventListener('click', () => {
            const action = button.dataset.deadAction || 'retry-current';
            if (typeof actions === 'function') actions();
            else actions?.onDeadAction?.(action);
          });
        });
        view.winActions?.forEach(button => {
          button.addEventListener('click', () => {
            const action = button.dataset.winAction || 'new-seed';
            if (typeof actions === 'function') actions();
            else actions?.onWinAction?.(action);
          });
        });
        restartBound = true;
      },
      playDialogue(lines, options) {
        const started = dialogueRuntime?.start?.(lines, options);
        renderDialogue();
        return !!started;
      },
      advanceDialogue() {
        const advanced = dialogueRuntime?.advance?.();
        renderDialogue();
        return !!advanced;
      },
      closeDialogue() {
        const closed = dialogueRuntime?.close?.();
        renderDialogue();
        return !!closed;
      },
      isDialogueOpen() {
        return !!dialogueRuntime?.isOpen?.();
      },
      resolveDialoguePortraitKey,
      sayAtWorldAnchor(input) {
        const id = worldSpeechRuntime?.say?.(input);
        renderEntityDialogue();
        return id || null;
      },
      setSaveState(text) { view.saveState.textContent = text; },
      setChallengePanelOpen,
      setLegacyPanelOpen,
      isModPurchaseArmed,
      armModPurchase,
      disarmModPurchase,
      setRunHistoryOpen,
      setSandboxPanelOpen,
      setCustomCharacterPanelOpen,
      setAchievementsPanelOpen,
      setMenuMeta(coins, bestFloor, loopCrystals, saveState) {
        view.bankCoins.textContent = coins;
        view.bestFloor.textContent = bestFloor;
        if (view.loopCount) view.loopCount.textContent = loopCrystals;
        view.saveState.textContent = saveState;
        // An in-progress run means the player has already been through (or
        // explicitly skipped) onboarding — don't dangle the tutorial offer in
        // front of someone who has an active save to resume.
        view.storyModeBtn?.classList.remove('hidden');
        view.sprEditorBtn?.classList.remove('hidden');
      },
      showFirstTip(tip) {
        if (!view.firstTipOverlay || !tip) return;
        if (view.firstTipIcon) view.firstTipIcon.textContent = tip.icon || '★';
        if (view.firstTipTitle) view.firstTipTitle.textContent = tip.title || 'TIP';
        if (view.firstTipBody) view.firstTipBody.textContent = tip.body || '';
        view.firstTipOverlay.classList.remove('hidden');
        view.firstTipOverlay.setAttribute('aria-hidden', 'false');
        view.firstTipBtn?.focus?.();
      },
      hideFirstTip() {
        if (!view.firstTipOverlay) return;
        view.firstTipOverlay.classList.add('hidden');
        view.firstTipOverlay.setAttribute('aria-hidden', 'true');
      },
      setRunSummary(summary) {
        const hasRun = !!summary;
        // Main menu: show/hide Continue button
        view.continueBtn?.classList.toggle('hidden', !hasRun);
        view.runSummary.textContent = summary || '';
      },
      setRunHistory(entries) {
        runHistoryEntries = Neo.normalizeRunHistory(entries);
        runHistoryPage = 0;
        runHistoryModeFilter = 'all';
        selectedRunHistoryId = runHistoryEntries[0]?.id || '';
        activeRunHistoryTab = 'stats';
        renderRunHistoryPage();
      },
      updateCharacterSelection(unlocked, selected) {
        renderPlayableEnemyRosterCards();
        renderCustomRosterCards();
        const previousCarouselKey = selectedCarouselKey;
        selectedCarouselKey = selected || previousCarouselKey;
        // A pending tutorial replay can't run as Sarge until he's unlocked
        // (he stays playable in normal runs once earned — this only affects
        // the tutorial flow when the prereq somehow isn't met yet).
        const sargeTutorialBlocked = !!Neo.isSargeTutorialBlocked?.();
        const customCharactersUnlocked = !!Neo.hasBeatenGame?.();
        const isSelectable = (itemKey) =>
          unlocked.has(itemKey)
          && !(itemKey === 'sarge' && sargeTutorialBlocked)
          && (!Neo.isCustomCharacterKey?.(itemKey) || customCharactersUnlocked);
        const unlockText = (itemKey) => {
          if (Neo.isCustomCharacterKey?.(itemKey)) {
            if (!customCharactersUnlocked) return 'Locked';
            return Neo.getCustomCharacterSettings?.(itemKey).active ? 'Edit custom' : 'Empty slot';
          }
          if (itemKey === 'sarge' && sargeTutorialBlocked) return 'Unlock the full roster first';
          if (unlocked.has(itemKey)) {
            return globalThis.NeoNyke?.content?.getPlayableEnemyDefinition?.(itemKey)?.hint || '';
          }
          if (itemKey === 'gelleh') return 'Unlock: beat GOD';
          if (itemKey === 'mooggy') {
            const mooggyProgress = Math.max(0, Math.min(3, Number(Neo.metaProgress?.mooggyDefeats || 0)));
            return `Unlock: Mooggy ${mooggyProgress}/3`;
          }
          if (itemKey === 'sarge') return "Unlock: defeat Bowman's Bane";
          if (itemKey === 'turtle_boy') return 'Unlock: equip Extending Staff + Turtle Wave';
          // Knave is a secret: the card gives no hint about how to find him.
          if (itemKey === 'knave') return '???';
          return 'Locked';
        };

        const addCustomButton = document.querySelector('[data-add-custom-character]');
        if (addCustomButton) {
          addCustomButton.hidden = !customCharactersUnlocked;
          addCustomButton.classList.toggle('locked', !customCharactersUnlocked);
          addCustomButton.disabled = !customCharactersUnlocked;
          const addHint = addCustomButton.querySelector('small');
          const addHintText = customCharactersUnlocked ? 'New custom' : 'Locked';
          if (addHint) addHint.textContent = addHintText;
          addCustomButton.setAttribute('aria-label', `Add custom character. ${addHintText}.`);
        }

        view.charButtons.forEach(button => {
          const itemKey = button.dataset.char;
          const hint = button.querySelector('small');
          const spriteCanvas = button.querySelector('[data-char-sprite]');
          if (Neo.isCustomCharacterKey?.(itemKey)) {
            const custom = Neo.getCustomCharacterSettings?.(itemKey) || {};
            const fallbackName = 'Custom';
            const customName = custom.active ? (custom.name || fallbackName) : fallbackName;
            button.classList.toggle('char-card--empty-custom', !custom.active);
            button.querySelector('[data-custom-character-card-name]')?.replaceChildren(document.createTextNode(customName.toUpperCase()));
          } else {
            button.classList.remove('char-card--empty-custom');
          }
          // Knave is the hidden hero: his card doesn't exist in the carousel at
          // all until the credits easter egg reveals him. `char-card--secret`
          // (not `hidden`) keeps him out, because `hidden` is owned by the
          // pagination pass and would be cleared on the next page update.
          if (itemKey === 'knave') {
            const revealed = unlocked.has('knave');
            button.classList.toggle('char-card--secret', !revealed);
            if (!revealed) {
              button.classList.remove('sel');
              button.disabled = true;
              button.hidden = true;
              return;
            }
          }
          button.classList.toggle('locked', !isSelectable(itemKey));
          button.classList.toggle('sel', selected === itemKey);
          button.disabled = !isSelectable(itemKey);
          const statusText = unlockText(itemKey);
          if (hint) hint.textContent = statusText;
          button.setAttribute('aria-pressed', selected === itemKey ? 'true' : 'false');
          const displayName = button.querySelector('.char-card-name')?.textContent?.trim() || Neo.CHARACTER_DEFS?.[itemKey]?.name || itemKey;
          button.setAttribute('aria-label', `${displayName}. ${statusText || 'Available'}.${selected === itemKey ? ' Selected.' : ''}`);
          if (spriteCanvas) {
            const cardSpriteKey = Neo.getCharacterSpriteKey?.(itemKey) || itemKey;
            Neo.drawSpriteToCanvas(spriteCanvas, Neo.getPortraitSpriteKey?.(cardSpriteKey) || cardSpriteKey, 76, {
              alpha: isSelectable(itemKey) ? 1 : 0.42,
              tint: Neo.isCustomCharacterKey?.(itemKey) && !Neo.hasCustomCharacterSprite?.(itemKey) ? '#83f3ff' : null,
            });
          }
          button.querySelectorAll('[data-inv-ui-icon]').forEach(canvas => {
            Neo.drawInventoryUiIcon?.(canvas, canvas.dataset.invUiIcon);
          });
        });
        document.querySelectorAll('[data-char-add-sprite]').forEach(canvas => {
          Neo.drawSpriteToCanvas(canvas, 'thorn_knight', 76, { tint: '#83f3ff', alpha: 0.72 });
        });
        const charLoopCount = document.getElementById('charLoopCount');
        if (charLoopCount) charLoopCount.textContent = Math.max(0, Number(Neo.metaProgress?.loopCrystals || 0));
        const charWallet = document.querySelector('#charSelect .charselect-crystal-wallet');
        if (charWallet) drawLoopCrystalIcons(charWallet);

        // The roster is a native scrolling carousel; clear old transform offsets
        // from prior builds and keep the selected card centered.
        const track = document.getElementById('choose');
        if (track) track.style.transform = '';

        updateCarouselArrowState(selected);
        if (selected && selected !== previousCarouselKey) {
          window.requestAnimationFrame(() => scrollCharacterCardIntoView(selected, previousCarouselKey ? 'smooth' : 'auto'));
        }

        // ── Go button: disable if selected character is locked ─
        const goBtn = document.getElementById('go');
        if (goBtn) {
          const inactiveCustom = Neo.isCustomCharacterKey?.(selected) && !Neo.getCustomCharacterSettings?.(selected).active;
          goBtn.disabled = !isSelectable(selected) || inactiveCustom;
        }

        // ── Hero detail panel (shared renderer, also used by the co-op lobby) ─
        renderHeroDetailPanel(document.getElementById('heroDetail'), selected);

      },
      updateDifficultySelection(unlocked, selected, loopCrystals) {
        const selectedDef = Neo.getDifficultyDef(selected);
        view.difficultyButtons.forEach(button => {
          const key = button.dataset.difficulty === 'custom' ? 'custom' : Neo.normalizeDifficulty(button.dataset.difficulty || '');
          const def = Neo.getDifficultyDef(key);
          const isUnlocked = unlocked.has(key);
          button.classList.toggle('sel', selected === key);
          button.classList.toggle('locked', !isUnlocked);
          button.disabled = !isUnlocked;
          button.title = isUnlocked ? def.description : `Unlock at ${def.unlockLoops} Loop Crystals`;
        });
      
      },
      updateChallengeSelection(unlocked, owned, selected, loopCrystals, bankCoins) {
        view.challengeButtons.forEach(button => {
          const key = button.dataset.challenge || '';
          const def = Neo.CHALLENGE_DEFS[key];
          if (!def) return;
          const isUnlocked = unlocked.has(key);
          const isOwned = owned.has(key);
          const isSelected = selected.includes(key);
          const canAfford = loopCrystals >= Number(def.cost || 0);
          const armed = isModPurchaseArmed('challenge', key);
          button.style.setProperty('--challenge-accent', getChallengeAccent(def));
          button.classList.add('mod-card');
          button.classList.toggle('locked', !isUnlocked);
          button.classList.toggle('purchased', isOwned);
          button.classList.toggle('sel', isSelected);
          button.classList.toggle('mod-card--buyable', isUnlocked && !isOwned && canAfford);
          button.classList.toggle('mod-card--unaffordable', isUnlocked && !isOwned && !canAfford);
          button.classList.toggle('mod-card--armed', armed);
          button.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
          button.disabled = !isUnlocked;
          button.title = !isUnlocked
            ? `Unlock at ${def.unlockLoops} Loop Crystals`
            : isOwned
              ? def.description
              : `${def.description} Cost: ${def.cost} Loop Crystals`;
          button.innerHTML = renderChallengeButtonContent(def, {
            isUnlocked, isOwned, isSelected, canAfford, armed,
          });
        });
        paintModCardIcons(view.modsChallengesPane || document);
        if (view.challengeHint) {
          const activeCount = selected.length;
          const bonusCrystals = Math.max(0, Math.round(Neo.getActiveChallengeCrystalBonusMultiplier()));
          view.challengeHint.textContent = `${activeCount} ON THIS RUN${bonusCrystals ? ` · +${bonusCrystals}% CRYSTALS` : ' · NO EXTRA RULES'}`;
        }
        const challengeToggleStatus = document.getElementById('challengeToggleStatus');
        if (challengeToggleStatus) challengeToggleStatus.textContent = `${selected.length} challenge${selected.length === 1 ? '' : 's'}`;
        const challengeLoopCount = document.getElementById('challengeLoopCount');
        if (challengeLoopCount) challengeLoopCount.textContent = loopCrystals;
        drawLoopCrystalIcons(document.getElementById('challengePanel') || document);
        if (activeInfoTab === 'meta' && view.rhInfoContent) {
          view.rhInfoContent.innerHTML = renderMetaProgressionInfo();
          drawLoopCrystalIcons(view.rhInfoContent);
        }
      },
      updateChaosSelection,
      updateLegacySelection(owned, loopCrystals) {
        view.legacyButtons.forEach(button => {
          const key = button.dataset.legacy || '';
          const def = Neo.LEGACY_UPGRADES[key];
          if (!def) return;
          const isOwned = owned.has(key);
          const canAfford = loopCrystals >= def.cost;
          const armed = isModPurchaseArmed('legacy', key);
          // Legacy defs carry no accent of their own; the pane's green reads as
          // "permanent" against the challenge/chaos colors.
          button.style.setProperty('--challenge-accent', '#9fdca9');
          button.classList.add('mod-card', 'mod-card--legacy');
          button.classList.toggle('owned', isOwned);
          button.classList.toggle('purchased', isOwned);
          button.classList.toggle('mod-card--buyable', !isOwned && canAfford);
          button.classList.toggle('mod-card--unaffordable', !isOwned && !canAfford);
          button.classList.toggle('mod-card--armed', armed);
          button.disabled = isOwned;
          button.title = isOwned
            ? `${def.description} (already unlocked)`
            : `${def.description} Cost: ${def.cost} Loop Crystals`;
          button.innerHTML = renderModCardContent(def, {
            isUnlocked: true, isOwned, isSelected: false, canAfford, armed,
          }, { category: 'legacy', metaLabel: 'Permanent', rewardLabel: def.effect, permanent: true });
        });
        paintModCardIcons(view.modsLegacyPane || document);
        if (view.legacyHint) {
          const ownedCount = Neo.LEGACY_ORDER.filter(k => owned.has(k)).length;
          view.legacyHint.textContent = `${ownedCount} / ${Neo.LEGACY_ORDER.length} UNLOCKED`;
        }
        const legacyToggleStatus = document.getElementById('legacyToggleStatus');
        if (legacyToggleStatus) {
          const ownedCount = Neo.LEGACY_ORDER.filter(k => owned.has(k)).length;
          legacyToggleStatus.textContent = `${ownedCount} legacy`;
        }
        const legacyLoopCount = document.getElementById('legacyLoopCount');
        if (legacyLoopCount) legacyLoopCount.textContent = loopCrystals;
          drawLoopCrystalIcons(document.getElementById('challengePanel') || document);
        if (activeInfoTab === 'meta' && view.rhInfoContent) {
          view.rhInfoContent.innerHTML = renderMetaProgressionInfo();
          drawLoopCrystalIcons(view.rhInfoContent);
        }
      },
      setItemStatus(items) {
        Neo.ITEM_KEYS.forEach(key => {
          const count = Number(items[key] || 0);
          view.itemSlots[key]?.classList.toggle('on', count > 0);
          if (view.itemCounts[key]) view.itemCounts[key].textContent = String(count);
        });
      },
      setObjective(text) { view.objective.textContent = text; },
      setTutorialBanner(text, visible) {
        if (Neo.tutorialController) return;
        // Stay open while the inventory pause holds during the tutorial, so the
        // banner doesn't blink out the moment a panel pauses the game.
        const playableForBanner = Neo.gameState === 'play' || Neo.isFirstRunTutorialEngaged?.();
        const open = !!visible && !!text && playableForBanner;
        if (view.tutorialOverlay && tutorialBannerCache.open !== open) {
          view.tutorialOverlay.classList.toggle('hidden', !open);
          view.tutorialOverlay.setAttribute('aria-hidden', open ? 'false' : 'true');
          view.tutorialOverlay.style.display = open ? 'flex' : 'none';
          tutorialBannerCache.open = open;
        }
        if (view.tutorialSpeaker && open && view.tutorialSpeaker.textContent !== 'TUTORIAL') {
          view.tutorialSpeaker.textContent = 'TUTORIAL';
        }
        const nextText = open ? String(text || '') : '';
        if (view.tutorialText && tutorialBannerCache.text !== nextText) {
          view.tutorialText.textContent = nextText;
          tutorialBannerCache.text = nextText;
        }
        const nextHint = open ? 'Use Previous/Next. Press K or click Skip Tutorial' : '';
        if (view.tutorialHint && tutorialBannerCache.hint !== nextHint) {
          view.tutorialHint.textContent = nextHint;
          tutorialBannerCache.hint = nextHint;
        }
        const stepOrder = Neo.getTutorialStepOrder();
        const stepIndex = stepOrder.indexOf(Neo.tutorialState?.step || 'move');
        const prevDisabled = !open || stepIndex <= 0;
        const nextDisabled = !open || stepIndex < 0 || stepIndex >= (stepOrder.length - 1);
        if (view.tutorialPrevBtn && tutorialBannerCache.prevDisabled !== prevDisabled) {
          view.tutorialPrevBtn.disabled = prevDisabled;
          tutorialBannerCache.prevDisabled = prevDisabled;
        }
        if (view.tutorialNextBtn && tutorialBannerCache.nextDisabled !== nextDisabled) {
          view.tutorialNextBtn.disabled = nextDisabled;
          tutorialBannerCache.nextDisabled = nextDisabled;
        }
      },
      setObjectiveList(roomLabel, entries = []) {
        if (!view.objectiveTracker || !view.objectiveList) return;
        const panelEnabled = window.NeoSettings?.showObjectivePanel?.() !== false;
        // Stay visible while the inventory pauses the game during the first-run
        // tutorial, so the "Open Inventory" step can be seen ticking off live.
        const playableForObjectives = Neo.gameState === 'play' || Neo.isFirstRunTutorialEngaged?.();
        const visible = panelEnabled && playableForObjectives && entries.length > 0;
        objectiveTrackerVisible = visible;
        objectiveEntriesCache = Array.isArray(entries) ? entries.slice() : [];
        view.objectiveTracker.classList.toggle('hidden', !visible);
        view.objectiveTracker.setAttribute('aria-hidden', visible ? 'false' : 'true');
        if (view.objectiveRoomLabel) view.objectiveRoomLabel.textContent = String(roomLabel || 'ROOM').toUpperCase();
        view.objectiveList.innerHTML = entries.map(entry => (
          `<li data-state="${Neo.escapeHtml(entry.state || 'todo')}">${Neo.escapeHtml(entry.text || '')}</li>`
        )).join('');
        syncObjectiveTrackerCompactState();
      },
      setObjectiveLayout,
      setHudValues(payload) {
        if (hudRenderCache.floor !== payload.floor) {
          hudRenderCache.floor = payload.floor;
          setTextIfChanged(view.fl, payload.floor);
        }
        if (hudRenderCache.level !== payload.level) {
          hudRenderCache.level = payload.level;
          setTextIfChanged(view.lv, payload.level);
        }
        if (hudRenderCache.xpText !== payload.xpText) {
          hudRenderCache.xpText = payload.xpText;
          setTextIfChanged(view.xp, payload.xpText);
        }
        if (view.gameTime && hudRenderCache.gameTime !== payload.gameTime) {
          hudRenderCache.gameTime = payload.gameTime;
          setTextIfChanged(view.gameTime, payload.gameTime);
        }
        const difficultyName = String(payload.difficultyName || '').toUpperCase();
        if (hudRenderCache.difficultyName !== difficultyName) {
          hudRenderCache.difficultyName = difficultyName;
          if (view.difficultyLabel) setTextIfChanged(view.difficultyLabel, difficultyName);
          else if (view.difficultyDisplay) setTextIfChanged(view.difficultyDisplay, difficultyName);
        }
        if (view.itemRarityCounts && payload.itemRarityCounts) {
          const c = payload.itemRarityCounts;
          // Single signature gate over all five tiers — cheaper than per-badge
          // diffing and keeps the conditional blue/green reveal in one place.
          const raritySig = `${c.white || 0}|${c.purple || 0}|${c.red || 0}|${c.blue || 0}|${c.green || 0}`;
          if (hudRenderCache.itemRaritySig !== raritySig) {
            hudRenderCache.itemRaritySig = raritySig;
            Neo.applyRarityCountBadges?.(view.itemRarityCounts, c);
          }
        }
        if (hudRenderCache.character !== payload.character) {
          hudRenderCache.character = payload.character;
          setTextIfChanged(view.charName, payload.character);
        }
        const hpWidth = `${Math.max(0, payload.hp / payload.maxHp) * 100}%`;
        if (hudRenderCache.hpWidth !== hpWidth) {
          hudRenderCache.hpWidth = hpWidth;
          if (view.hpFill && view.hpFill.style.width !== hpWidth) view.hpFill.style.width = hpWidth;
        }
        const hpText = String(Math.ceil(payload.hp));
        if (hudRenderCache.hpText !== hpText) {
          hudRenderCache.hpText = hpText;
          setTextIfChanged(view.hpTxt, hpText);
        }
        const cdM = payload.meleeCd.toFixed(1);
        const cdL = payload.laserCd.toFixed(1);
        const cdS = payload.smashCd.toFixed(1);
        const cdD = payload.dashCd.toFixed(1);
        if (view.cdM && hudRenderCache.cdM !== cdM) {
          hudRenderCache.cdM = cdM;
          setTextIfChanged(view.cdM, cdM);
        }
        if (view.cdL && hudRenderCache.cdL !== cdL) {
          hudRenderCache.cdL = cdL;
          setTextIfChanged(view.cdL, cdL);
        }
        if (view.cdS && hudRenderCache.cdS !== cdS) {
          hudRenderCache.cdS = cdS;
          setTextIfChanged(view.cdS, cdS);
        }
        if (view.cdD && hudRenderCache.cdD !== cdD) {
          hudRenderCache.cdD = cdD;
          setTextIfChanged(view.cdD, cdD);
        }
        if (payload.skills) {
          updateSkillCardIfChanged('melee', payload.skills.melee);
          updateSkillCardIfChanged('laser', payload.skills.laser);
          updateSkillCardIfChanged('smash', payload.skills.smash);
          updateSkillCardIfChanged('dash', payload.skills.dash);
        }
      },
      setCompetitiveServerStatus(status) {
        renderCompetitiveServerStatus(status);
      },
      setCompetitivePanelOpen(open) {
        setCompetitivePanelOpen(open);
      },
      setCompetitiveSubmitStatus(status = {}) {
        const el = view.deadCompetitiveStatus || document.getElementById('deadCompetitiveStatus');
        if (!el) return;
        const state = status.state || 'idle';
        el.className = `competitive-submit-status competitive-submit-status--${state}`;
        el.classList.toggle('hidden', state === 'idle');
        if (state === 'submitting') el.textContent = 'Submitting Seed Speed Run to the server...';
        else if (state === 'ok') el.textContent = status.rank ? `Seed Speed Run submitted - rank #${status.rank}.` : 'Seed Speed Run submitted.';
        else if (state === 'error') el.textContent = status.message || 'Could not submit Seed Speed Run. Server connection is required for leaderboard credit.';
        else el.textContent = '';
      },
      // Shared run-end progress block: the "UNLOCKED THIS RUN" list plus the
      // lifetime hero/achievement tallies. `prefix` is 'dead' or 'win'.
      async setRunSummaryPanel(prefix) {
        const wrap = view[`${prefix}UnlocksWrap`];
        const list = view[`${prefix}Unlocks`];
        const heroEl = view[`${prefix}HeroProgress`];
        const achEl = view[`${prefix}AchProgress`];

        // ── Unlocked-this-run list ──────────────────────────────────────────
        const unlocks = Array.isArray(Neo.runUnlocks) ? Neo.runUnlocks : [];
        if (list && wrap) {
          if (unlocks.length === 0) {
            wrap.classList.add('hidden');
            list.innerHTML = '';
          } else {
            wrap.classList.remove('hidden');
            list.innerHTML = unlocks.map(u => {
              const isChar = u.type === 'character';
              return `<div class="run-unlock-chip run-unlock-chip--${Neo.escapeHtml(u.type)}" style="--unlock-color:${Neo.escapeHtml(u.color || '#ffd27d')}">
                ${isChar
                  ? `<canvas class="run-unlock-portrait" width="40" height="40" data-unlock-sprite="${Neo.escapeHtml(u.key)}"></canvas>`
                  : `<span class="run-unlock-glyph">${Neo.escapeHtml(u.icon || '★')}</span>`}
                <span class="run-unlock-meta">
                  <span class="run-unlock-kicker">${Neo.escapeHtml(u.kicker || 'UNLOCKED')}</span>
                  <span class="run-unlock-name">${Neo.escapeHtml(u.name || u.key)}</span>
                </span>
              </div>`;
            }).join('');
            // Paint the hero portraits onto their canvases.
            list.querySelectorAll('[data-unlock-sprite]').forEach(cnv => {
              const key = cnv.getAttribute('data-unlock-sprite');
              if (typeof Neo.drawSpriteToCanvas === 'function' && Neo.resolveKillerSprite) {
                Neo.drawSpriteToCanvas(cnv, Neo.resolveKillerSprite(key), cnv.width);
              }
            });
          }
        }

        // ── Lifetime tallies ────────────────────────────────────────────────
        const totalHeroes = Object.keys(Neo.CHARACTER_DEFS || {}).filter(key => key !== 'custom_character').length || 5;
        const unlockedHeroes = new Set(Neo.metaProgress?.unlockedCharacters || []).size;
        if (heroEl) heroEl.textContent = `${unlockedHeroes}/${totalHeroes}`;

        const totalAch = (window.ACHIEVEMENTS || []).length;
        if (achEl) {
          achEl.textContent = `…/${totalAch}`;
          try {
            const records = (await window.achievementManager?.exportAll?.()) || [];
            const achievementIds = new Set((window.ACHIEVEMENTS || []).map(a => a.id));
            const unlockedAch = records.filter(r => r && achievementIds.has(r.id)).length;
            achEl.textContent = `${unlockedAch}/${totalAch}`;
          } catch {
            achEl.textContent = `—/${totalAch}`;
          }
        }
      },
      setDeadScreen(entry) {
        const killer = Neo.resolveKillerPresentation(entry);
        const fmt = (n) => String(n ?? '—');
        const fmtTime = (s) => {
          const m = Math.floor(s / 60);
          const sec = Math.floor(s % 60);
          return `${m}:${sec.toString().padStart(2, '0')}`;
        };
        if (view.deadKillerCanvas) {
          Neo.drawKillerPresentation(view.deadKillerCanvas, killer, 120);
        }
        if (view.deadKillerName) view.deadKillerName.textContent = killer.label;
        // Endless mode is single-floor, so the FLOOR stat is repurposed to show
        // the wave reached — the meaningful score for that mode.
        const isEndlessEntry = entry.mode === 'endless';
        if (view.deadFloorLabel) view.deadFloorLabel.textContent = isEndlessEntry ? 'WAVE' : 'FLOOR';
        if (view.deadFloor) view.deadFloor.textContent = isEndlessEntry ? fmt(entry.endlessWave) : `${fmt(entry.floor)}/10`;
        if (view.deadLevel) view.deadLevel.textContent = fmt(entry.level);
        if (view.deadKills) view.deadKills.textContent = fmt(entry.kills);
        if (view.deadTime) view.deadTime.textContent = fmtTime(entry.elapsedSeconds || 0);
        if (view.deadCoins) view.deadCoins.textContent = fmt(entry.coins);
        if (view.deadCoinIcon && typeof Neo.drawPixelIcon === 'function') {
          Neo.drawPixelIcon(view.deadCoinIcon, '#ffd15a', [
            [2, 1], [3, 1], [4, 1],
            [1, 2], [2, 2], [3, 2], [4, 2], [5, 2],
            [1, 3], [2, 3], [3, 3], [4, 3], [5, 3],
            [1, 4], [2, 4], [3, 4], [4, 4], [5, 4],
            [2, 5], [3, 5], [4, 5],
          ]);
        }
        if (view.deadLoopCrystals) view.deadLoopCrystals.textContent = fmt(Number(Neo.metaProgress?.loopCrystals || 0));
        if (view.deadLoopIcon && typeof Neo.drawPixelIcon === 'function') {
          Neo.drawPixelIcon(view.deadLoopIcon, '#83f3ff', [
            [2, 1], [3, 1], [4, 1],
            [1, 2], [5, 2],
            [1, 3], [5, 3],
            [1, 4], [5, 4],
            [2, 5], [3, 5], [4, 5],
            [2, 2], [4, 2], [2, 4], [4, 4],
            [3, 3],
          ]);
        }
        if (view.deadDifficulty) view.deadDifficulty.textContent = (entry.difficultyName || entry.difficulty || '—').toUpperCase();
        if (view.deadDifficultyIcon && typeof Neo.drawDifficultyIconOn === 'function') {
          const difficultyKey = String(entry.difficulty || Neo.selectedDifficulty || 'easy').toLowerCase();
          Neo.drawDifficultyIconOn(view.deadDifficultyIcon, difficultyKey);
        }
        this.setCompetitiveSubmitStatus(Neo.gameMode === 'competitive' ? (Neo._competitiveSubmitStatus || { state: 'idle' }) : { state: 'idle' });
        const reviveButton = view.deadActions?.find(button => button.dataset.deadAction === 'revive');
        if (reviveButton) {
          const cost = Neo.getReviveCost();
          const crystals = Number(Neo.metaProgress.loopCrystals || 0);
          reviveButton.innerHTML = cost > 0
            ? `REVIVE ${cost} <canvas class="dead-action-lc-icon" width="20" height="20"></canvas>`
            : 'REVIVE FREE';
          const reviveIcon = reviveButton.querySelector('.dead-action-lc-icon');
          if (reviveIcon && typeof Neo.drawPixelIcon === 'function') {
            Neo.drawPixelIcon(reviveIcon, '#83f3ff', [
              [2, 1], [3, 1], [4, 1],
              [1, 2], [5, 2],
              [1, 3], [5, 3],
              [1, 4], [5, 4],
              [2, 5], [3, 5], [4, 5],
              [2, 2], [4, 2], [2, 4], [4, 4],
              [3, 3],
            ]);
          }
          reviveButton.disabled = crystals < cost;
          reviveButton.title = cost === 0
            ? 'Free revive'
            : crystals < cost
              ? `Need ${cost} Loop Crystal${cost === 1 ? '' : 's'}`
              : `Spend ${cost} Loop Crystal${cost === 1 ? '' : 's'} to revive`;
        }

        // ── Records row ────────────────────────────────────────────────────
        if (view.deadRecords) {
          const nr = entry._newRecords || {};
          const records = Neo.deriveRunRecords(Neo.runHistory, Neo.metaProgress);
          // Endless mode swaps the FLOOR best for the WAVE best — floor is always 1.
          const progressBest = entry.mode === 'endless'
            ? { label: 'WAVE', val: fmt(records.endlessWave), isNew: nr.endlessWave }
            : { label: 'FLOOR', val: `${records.floor}/10`, isNew: nr.floor };
          const bests = [
            progressBest,
            { label: 'KILLS',  val: fmt(records.kills),            isNew: nr.kills },
            { label: 'LEVEL',  val: fmt(records.level),            isNew: nr.level },
            { label: 'TIME',   val: fmtTime(records.time),         isNew: nr.time  },
            { label: 'COINS',  val: fmt(records.coins),            isNew: nr.coins },
          ];
          view.deadRecords.innerHTML = bests.map(b =>
            `<div class="dead-record${b.isNew ? ' dead-record--new' : ''}">
              <span class="dead-record-label">${b.label}</span>
              <span class="dead-record-val">${b.val}</span>
              ${b.isNew ? '<span class="dead-record-badge">NEW</span>' : ''}
            </div>`
          ).join('');
        }

        // ── Item icon cards with pagination ────────────────────────────────
        if (view.deadItems) {
          const items = Array.isArray(entry.items) ? entry.items : [];
          const PAGE_SIZE = 5;
          let itemPage = 0;
          const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));

          const renderItemPage = () => {
            view.deadItems.innerHTML = '';
            if (items.length === 0) {
              view.deadItems.innerHTML = '<span class="dead-items-empty">None</span>';
            } else {
              const slice = items.slice(itemPage * PAGE_SIZE, itemPage * PAGE_SIZE + PAGE_SIZE);
              slice.forEach(item => {
                const itemDef = Neo.itemRegistry?.get(item.key) || Neo.ITEM_DEFS[item.key] || {};
                const rc = { knight: 'knight', white: 'knight', wizard: 'wizard', purple: 'wizard', god: 'god', red: 'god', blue: 'blue' }[item.rarity] || 'knight';
                const card = document.createElement('div');
                card.className = `dead-item-card dead-item-card--${rc}`;
                card.tabIndex = 0;
                const cnv = document.createElement('canvas');
                cnv.width = 32;
                cnv.height = 32;
                cnv.className = 'dead-item-icon';
                Neo.drawItemToastIcon(cnv, { ...itemDef, key: item.key, rarity: item.rarity, color: itemDef.color, accent: itemDef.accent });
                const label = document.createElement('span');
                label.className = 'dead-item-name';
                const itemName = item.name || itemDef.name || item.key || 'Unknown';
                const labelText = item.count > 1 ? `${itemName} ×${item.count}` : itemName;
                const tooltipText = itemDef.description || item.description || 'No item description available.';
                label.textContent = labelText;
                card.title = tooltipText;
                card.setAttribute('aria-label', `${labelText}. ${tooltipText}`);
                card.dataset.tooltip = tooltipText;
                card.appendChild(cnv);
                card.appendChild(label);
                view.deadItems.appendChild(card);
              });
            }
            if (view.deadItemsPage) view.deadItemsPage.textContent = totalPages > 1 ? `${itemPage + 1}/${totalPages}` : '';
            if (view.deadItemsPrev) view.deadItemsPrev.disabled = itemPage <= 0;
            if (view.deadItemsNext) view.deadItemsNext.disabled = itemPage >= totalPages - 1;
            if (view.deadItemsPrev) view.deadItemsPrev.classList.toggle('hidden', totalPages <= 1);
            if (view.deadItemsNext) view.deadItemsNext.classList.toggle('hidden', totalPages <= 1);
            if (view.deadItemsPage) view.deadItemsPage.classList.toggle('hidden', totalPages <= 1);
          };

          if (view.deadItemsPrev) {
            view.deadItemsPrev.onclick = () => { itemPage = Math.max(0, itemPage - 1); renderItemPage(); };
          }
          if (view.deadItemsNext) {
            view.deadItemsNext.onclick = () => { itemPage = Math.min(totalPages - 1, itemPage + 1); renderItemPage(); };
          }
          renderItemPage();
        }
        void this.setRunSummaryPanel('dead');
      },
      setWinInfo(text) { if (view.winInfo) view.winInfo.textContent = text; },
      setWinScreen(entry) {
        const fmt = (n) => String(n ?? '—');
        const fmtTime = (s) => {
          const m = Math.floor(s / 60);
          const sec = Math.floor(s % 60);
          return `${m}:${sec.toString().padStart(2, '0')}`;
        };
        if (view.winFloor) view.winFloor.textContent = `${fmt(entry.floor)}/10`;
        if (view.winLevel) view.winLevel.textContent = fmt(entry.level);
        if (view.winKills) view.winKills.textContent = fmt(entry.kills);
        if (view.winTime) view.winTime.textContent = fmtTime(entry.elapsedSeconds || 0);
        if (view.winCoins) view.winCoins.textContent = fmt(entry.coins);
        if (view.winCoinIcon && typeof Neo.drawPixelIcon === 'function') {
          Neo.drawPixelIcon(view.winCoinIcon, '#ffd15a', [
            [2, 1], [3, 1], [4, 1],
            [1, 2], [2, 2], [3, 2], [4, 2], [5, 2],
            [1, 3], [2, 3], [3, 3], [4, 3], [5, 3],
            [1, 4], [2, 4], [3, 4], [4, 4], [5, 4],
            [2, 5], [3, 5], [4, 5],
          ]);
        }
        if (view.winDifficulty) view.winDifficulty.textContent = (entry.difficultyName || entry.difficulty || '—').toUpperCase();
        view.winActions?.forEach(button => {
          if (button.dataset.winAction === 'loop') button.classList.toggle('hidden', entry.mode === 'story');
        });

        const earned = Number(entry.loopCrystalsEarned || 0);
        const totalAfter = Number(Neo.metaProgress?.loopCrystals || 0);
        if (view.winCrystalsEarned) view.winCrystalsEarned.textContent = `+${earned}`;
        if (view.winCrystalsTotal) view.winCrystalsTotal.textContent = String(totalAfter);

        if (view.winItems) {
          const items = Array.isArray(entry.items) ? entry.items : [];
          const PAGE_SIZE = 5;
          let itemPage = 0;
          const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));

          const renderItemPage = () => {
            view.winItems.innerHTML = '';
            if (items.length === 0) {
              view.winItems.innerHTML = '<span class="dead-items-empty">None</span>';
            } else {
              const slice = items.slice(itemPage * PAGE_SIZE, itemPage * PAGE_SIZE + PAGE_SIZE);
              slice.forEach(item => {
                const itemDef = Neo.ITEM_DEFS[item.key] || {};
                const rc = { knight: 'knight', white: 'knight', wizard: 'wizard', purple: 'wizard', god: 'god', red: 'god', blue: 'blue' }[item.rarity] || 'knight';
                const card = document.createElement('div');
                card.className = `dead-item-card dead-item-card--${rc}`;
                const cnv = document.createElement('canvas');
                cnv.width = 32;
                cnv.height = 32;
                cnv.className = 'dead-item-icon';
                Neo.drawItemToastIcon(cnv, { ...itemDef, key: item.key, rarity: item.rarity, color: itemDef.color, accent: itemDef.accent });
                const label = document.createElement('span');
                label.className = 'dead-item-name';
                label.textContent = item.count > 1 ? `${item.name} ×${item.count}` : item.name;
                card.appendChild(cnv);
                card.appendChild(label);
                view.winItems.appendChild(card);
              });
            }
            if (view.winItemsPage) view.winItemsPage.textContent = totalPages > 1 ? `${itemPage + 1}/${totalPages}` : '';
            if (view.winItemsPrev) view.winItemsPrev.disabled = itemPage <= 0;
            if (view.winItemsNext) view.winItemsNext.disabled = itemPage >= totalPages - 1;
            if (view.winItemsPrev) view.winItemsPrev.classList.toggle('hidden', totalPages <= 1);
            if (view.winItemsNext) view.winItemsNext.classList.toggle('hidden', totalPages <= 1);
            if (view.winItemsPage) view.winItemsPage.classList.toggle('hidden', totalPages <= 1);
          };

          if (view.winItemsPrev) view.winItemsPrev.onclick = () => { itemPage = Math.max(0, itemPage - 1); renderItemPage(); };
          if (view.winItemsNext) view.winItemsNext.onclick = () => { itemPage = Math.min(totalPages - 1, itemPage + 1); renderItemPage(); };
          renderItemPage();
        }
        void this.setRunSummaryPanel('win');
        Neo.playSfx?.('victory');
        // Celebrate the victory itself with a confetti burst from the top corners.
        if (typeof Neo.spawnConfetti === 'function') {
          Neo.spawnConfetti({ x: window.innerWidth * 0.25, y: window.innerHeight * 0.18, count: 90 });
          Neo.spawnConfetti({ x: window.innerWidth * 0.75, y: window.innerHeight * 0.18, count: 90 });
        }
      },
    };
  }

Neo.createUIController = createUIController;
