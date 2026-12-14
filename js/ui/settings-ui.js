(function Settings() {
  const STORE_KEY = 'neonyke:settings';
  const REPLAY_TUTORIAL_KEY = 'neonyke:replayTutorialNextRun';

  const DEFAULT_EQUIPMENT_SLOT_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8'];
  const DEFAULT_BINDINGS = {
    up:'w', down:'s', left:'a', right:'d', dash:'shift', inventory:'i', interact:'e', ascend:' ', smash:'r', slash:'lmb', laser:'rmb',
    activateAll:' ',
    tool1:'1', tool2:'2', tool3:'3', tool4:'4', tool5:'5', tool6:'6', tool7:'7', tool8:'8',
  };
  const DEFAULT_TOUCH_BINDINGS = { touchA:'slash', touchB:'laser', touchY:'smash', touchX:'ascend', touchDash:'dash' };
  const DEFAULT_GAMEPAD_BINDINGS = {
    0:'slash', 1:'dash', 2:'laser', 3:'smash',
    4:'inventory', 5:'dash', 6:'activateAll', 7:'interact',
    8:'inventory', 9:'pause', 10:'ascend', 11:'interact',
  };
  const TOUCH_BUTTON_NAMES = {
    touchA: 'A BUTTON', touchB: 'B BUTTON', touchX: 'X BUTTON',
    touchY: 'Y BUTTON', touchDash: 'DASH BUTTON',
  };
  const GAMEPAD_BUTTON_NAMES = {
    0: 'A', 1: 'B', 2: 'X', 3: 'Y',
    4: 'LB', 5: 'RB', 6: 'LT', 7: 'RT',
    8: 'VIEW', 9: 'MENU', 10: 'L3', 11: 'R3',
  };
  const GAMEPAD_ACTIONS = [
    ['none', 'None'], ['slash', 'Slash'], ['laser', 'Laser'], ['smash', 'Smash'], ['dash', 'Dash'],
    ['ascend', 'Climb / Exit'], ['interact', 'Interact'], ['inventory', 'Inventory'],
    ['activateAll', 'Activate All Tools'], ['pause', 'Pause'],
    ['tool1', 'Tool Slot 1'], ['tool2', 'Tool Slot 2'], ['tool3', 'Tool Slot 3'], ['tool4', 'Tool Slot 4'],
    ['tool5', 'Tool Slot 5'], ['tool6', 'Tool Slot 6'], ['tool7', 'Tool Slot 7'], ['tool8', 'Tool Slot 8'],
  ];
  const DEFAULT_VOLUME   = { master:20, sfx:80, music:20, soundLevels:{} };
  const DEFAULT_ACCESS   = { reduceFlash:false, reduceMotion:false, reduceParticles:false, highContrast:false, screenShake:true, rumble:true, shopCanAfford:'#4caf50', shopCantAfford:'#e05555', hudScale:1, fontScale:1 };
  const DEFAULT_GAMEPLAY = { pauseInventory:true, pauseOnBlur:true, bloodMultiplier:1, bloodOnHit:true, performanceMode:true, objectivePanel:true, cutsceneAutoAdvance:false };
  const BLOOD_MULTIPLIER_MIN = 1;
  const BLOOD_MULTIPLIER_MAX = 10;
  // applyHudElements() runs during module initialization, before the settings
  // controls below are wired. Keep this query with the other eager state so
  // effectiveHudRenderScale() can safely consult it on the first render.
  const compactHudViewportQuery = window.matchMedia?.('(max-width: 920px)') || null;

  function normalizeBloodMultiplier(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULT_GAMEPLAY.bloodMultiplier;
    return Math.max(BLOOD_MULTIPLIER_MIN, Math.min(BLOOD_MULTIPLIER_MAX, Math.round(n)));
  }

  const HUD_SCALE_MIN = 0.5;
  const HUD_SCALE_MAX = 2.0;
  const HUD_SCALE_STEP = 0.1;
  const MINIMAP_ICON_SCALE_MIN = 0.4;
  const MINIMAP_ICON_SCALE_MAX = 1.0;
  const MINIMAP_ICON_SCALE_STEP = 0.05;
  function normalizeHudScale(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULT_ACCESS.hudScale;
    return Math.max(HUD_SCALE_MIN, Math.min(HUD_SCALE_MAX, Math.round(n / HUD_SCALE_STEP) * HUD_SCALE_STEP));
  }

  function normalizeMinimapIconScale(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0.72;
    return Math.max(MINIMAP_ICON_SCALE_MIN, Math.min(MINIMAP_ICON_SCALE_MAX,
      Math.round(n / MINIMAP_ICON_SCALE_STEP) * MINIMAP_ICON_SCALE_STEP));
  }

  const FONT_SCALE_MIN = 0.8;
  const FONT_SCALE_MAX = 1.6;
  const FONT_SCALE_STEP = 0.05;
  function normalizeFontScale(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) {
      
      return DEFAULT_ACCESS.fontScale;
    }
    return Math.max(FONT_SCALE_MIN, Math.min(FONT_SCALE_MAX, Math.round(n / FONT_SCALE_STEP) * FONT_SCALE_STEP));
  }

  // ── Per-element HUD layout ────────────────────────────────────────────────────
  // The six widgets the legacy global HUD-scale slider drove. Each gets its own
  // scale + visibility now; the global slider is kept as the fallback default so
  // old saves and the "everything" knob still work. `cssVar` feeds a transform in
  // style.css; `hideClass` toggles a body class that hides just that widget.
  const HUD_ELEMENTS = [
    { key: 'coins',      label: 'Coins & Loop',     selector: '#coinDisplay',       cssVar: '--hud-scale-coins',      xVar: '--hud-x-coins',      yVar: '--hud-y-coins',      hideClass: 'hud-hide-coins' },
    { key: 'center',     label: 'Timer / Floor',    selector: '#centerDisplay',     cssVar: '--hud-scale-center',     xVar: '--hud-x-center',     yVar: '--hud-y-center',     hideClass: 'hud-hide-center' },
    { key: 'objectives', label: 'Objective Panel',  selector: '#objectiveTracker',  cssVar: '--hud-scale-objectives', xVar: '--hud-x-objectives', yVar: '--hud-y-objectives', hideClass: 'hud-hide-objectives' },
    { key: 'stats',      label: 'Player Stats',     selector: '#playerStats',       cssVar: '--hud-scale-stats',      xVar: '--hud-x-stats',      yVar: '--hud-y-stats',      hideClass: 'hud-hide-stats', renderScale: 2, compactRenderScale: 1 },
    { key: 'actions',    label: 'Action Bar',       selector: '#actionBar',         cssVar: '--hud-scale-actions',    xVar: '--hud-x-actions',    yVar: '--hud-y-actions',    hideClass: 'hud-hide-actions', renderScale: 1.5, compactRenderScale: 1 },
    { key: 'equipment',  label: 'Tool Slots',       selector: '#equipmentSlots',    cssVar: '--hud-scale-equipment',  xVar: '--hud-x-equipment',  yVar: '--hud-y-equipment',  hideClass: 'hud-hide-equipment' },
    // The new-item pickup toast stack (#itemNotifyStack). DOM widget with its own
    // scale/offset/visibility, independent of the coin display it sits beneath.
    { key: 'itemnotify', label: 'Item Pickups',     selector: '#itemNotifyStack',   cssVar: '--hud-scale-itemnotify', xVar: '--hud-x-itemnotify', yVar: '--hud-y-itemnotify', hideClass: 'hud-hide-itemnotify', defaultScale: 1.4, touchDefaultScale: 1.2 },
    // The status-toast stack (#statusToastStack) — relic "Ready" cues and "Copied"
    // bonuses. Bottom-center DOM widget, separate from item pickups so it reads as
    // a status update, not a new-item card. Default 1.2 (20% above its base size).
    { key: 'statustoast', label: 'Status Cues',     selector: '#statusToastStack',   cssVar: '--hud-scale-statustoast', xVar: '--hud-x-statustoast', yVar: '--hud-y-statustoast', hideClass: 'hud-hide-statustoast', defaultScale: 1.2, touchDefaultScale: 1.2 },
    // The minimap is drawn on the canvas, not a DOM widget, so it has no CSS vars.
    // drawMinimap() reads its scale/visibility/offsets from getHudElements().
    { key: 'minimap',    label: 'Minimap',          cssVar: null, xVar: null, yVar: null, hideClass: null, canvas: true, defaultScale: 1.25 },
    // The boss health bar is also canvas-drawn. drawBossHealthBars() reads its
    // scale/visibility/offsets from getHudElements().
    { key: 'bossbar',    label: 'Boss Health Bar',  cssVar: null, xVar: null, yVar: null, hideClass: null, canvas: true, renderScale: 2, top: 92, compactTop: 84 },
  ];

  // Per-element movement range, in screen pixels. Large enough to place any
  // anchor anywhere on current desktop/mobile screens; drag remains the primary
  // precise control while sliders provide numeric adjustment.
  const HUD_OFFSET_MIN = -4096;
  const HUD_OFFSET_MAX = 4096;
  const HUD_OFFSET_STEP = 2;
  function normalizeHudOffset(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.max(HUD_OFFSET_MIN, Math.min(HUD_OFFSET_MAX, Math.round(n / HUD_OFFSET_STEP) * HUD_OFFSET_STEP));
  }

  const HUD_OVERLAP_GAP = 10;
  const HUD_OVERLAP_SOLVE_MAX_PASSES = 6;
  const HUD_OVERLAP_SCALE_MAX_ATTEMPTS = 30;
  const hudLayoutRegistry = window.KozEngine?.UI?.components?.hudLayout?.HudLayoutRegistry
    ? new window.KozEngine.UI.components.hudLayout.HudLayoutRegistry(HUD_ELEMENTS, { minScale: HUD_SCALE_MIN, maxScale: HUD_SCALE_MAX })
    : null;

  function defaultHudElements() {
    if (hudLayoutRegistry) return hudLayoutRegistry.createState();
    const out = {};
    HUD_ELEMENTS.forEach(el => { out[el.key] = { scale: null, visible: true, x: 0, y: 0 }; });
    return out;
  }

  // scale === null means "inherit the global HUD scale". Otherwise clamp it.
  function normalizeHudElement(entry) {
    const scale = entry?.scale === null || entry?.scale === undefined
      ? null
      : normalizeHudScale(entry.scale);
    return {
      scale,
      visible: entry?.visible !== false,
      x: normalizeHudOffset(entry?.x),
      y: normalizeHudOffset(entry?.y),
      iconScale: entry?.iconScale === null || entry?.iconScale === undefined
        ? null
        : normalizeMinimapIconScale(entry.iconScale),
    };
  }

  function normalizeHudElements(raw) {
    const out = defaultHudElements();
    if (raw && typeof raw === 'object') {
      HUD_ELEMENTS.forEach(el => {
        if (raw[el.key]) out[el.key] = normalizeHudElement(raw[el.key]);
      });
    }
    return out;
  }

  // ── Theme system ─────────────────────────────────────────────────────────────

  const THEME_VARS = [
    { key: '--menu-bg-deep',          label: 'Background Deep',    type: 'color' },
    { key: '--menu-bg-soft',          label: 'Background Soft',    type: 'color' },
    { key: '--menu-surface',          label: 'Surface',            type: 'color' },
    { key: '--menu-surface-strong',   label: 'Surface Strong',     type: 'color' },
    { key: '--menu-border',           label: 'Border',             type: 'color' },
    { key: '--menu-border-strong',    label: 'Border Strong',      type: 'color' },
    { key: '--menu-text',             label: 'Text',               type: 'color' },
    { key: '--menu-text-muted',       label: 'Text Muted',         type: 'color' },
    { key: '--menu-text-soft',        label: 'Text Soft',          type: 'color' },
    { key: '--menu-accent',           label: 'Accent',             type: 'color' },
    { key: '--menu-accent-strong',    label: 'Accent Strong',      type: 'color' },
    { key: '--menu-glow',             label: 'Glow',               type: 'color' },
    { key: '--menu-shadow',           label: 'Shadow',             type: 'color' },
    { key: '--menu-danger',           label: 'Danger',             type: 'color' },
  ];

  const PRESET_THEMES = {
    dark: {
      name: 'Neo Reliquary',
      vars: {
        '--menu-bg-deep':         'rgba(7,9,13,.98)',
        '--menu-bg-soft':         'rgba(13,17,21,.96)',
        '--menu-surface':         'rgba(18,23,28,.96)',
        '--menu-surface-strong':  'rgba(27,35,40,.98)',
        '--menu-border':          'rgba(82,98,105,.66)',
        '--menu-border-strong':   'rgba(101,217,232,.78)',
        '--menu-text':            '#e6ddc7',
        '--menu-text-muted':      '#a7a08f',
        '--menu-text-soft':       '#a1a49a',
        '--menu-accent':          '#65d9e8',
        '--menu-accent-strong':   '#d2fbff',
        '--menu-glow':            'rgba(101,217,232,.18)',
        '--menu-shadow':          'rgba(0,2,4,.72)',
        '--menu-danger':          '#f06b68',
      },
    },
    light: {
      name: 'Parchment',
      vars: {
        '--menu-bg-deep':         'rgba(42,32,18,.97)',
        '--menu-bg-soft':         'rgba(58,44,26,.95)',
        '--menu-surface':         'rgba(78,58,34,.92)',
        '--menu-surface-strong':  'rgba(98,74,42,.97)',
        '--menu-border':          'rgba(210,165,80,.38)',
        '--menu-border-strong':   'rgba(240,200,110,.65)',
        '--menu-text':            '#fdf3dc',
        '--menu-text-muted':      '#e8c97a',
        '--menu-text-soft':       '#c4a055',
        '--menu-accent':          '#d4a830',
        '--menu-accent-strong':   '#f5d060',
        '--menu-glow':            'rgba(210,168,48,.32)',
        '--menu-shadow':          'rgba(20,12,4,.58)',
        '--menu-danger':          '#e06030',
      },
    },
    princess: {
      name: 'Princess',
      vars: {
        '--menu-bg-deep':         'rgba(34,10,28,.97)',
        '--menu-bg-soft':         'rgba(52,18,46,.95)',
        '--menu-surface':         'rgba(72,26,62,.92)',
        '--menu-surface-strong':  'rgba(92,34,76,.97)',
        '--menu-border':          'rgba(245,126,189,.36)',
        '--menu-border-strong':   'rgba(255,180,220,.66)',
        '--menu-text':            '#fff0f8',
        '--menu-text-muted':      '#ffc2e0',
        '--menu-text-soft':       '#d98bb8',
        '--menu-accent':          '#f47ebd',
        '--menu-accent-strong':   '#ffd1ea',
        '--menu-glow':            'rgba(245,126,189,.34)',
        '--menu-shadow':          'rgba(28,4,22,.52)',
        '--menu-danger':          '#ff6f9f',
      },
    },
    nature: {
      name: 'Nature',
      vars: {
        '--menu-bg-deep':         'rgba(8,16,10,.97)',
        '--menu-bg-soft':         'rgba(14,26,17,.95)',
        '--menu-surface':         'rgba(20,38,24,.92)',
        '--menu-surface-strong':  'rgba(26,50,30,.97)',
        '--menu-border':          'rgba(80,180,100,.30)',
        '--menu-border-strong':   'rgba(120,220,140,.55)',
        '--menu-text':            '#e8f5e9',
        '--menu-text-muted':      '#a5d6a7',
        '--menu-text-soft':       '#70b872',
        '--menu-accent':          '#4caf50',
        '--menu-accent-strong':   '#a5d6a7',
        '--menu-glow':            'rgba(76,175,80,.30)',
        '--menu-shadow':          'rgba(2,10,4,.60)',
        '--menu-danger':          '#ef5350',
      },
    },
  };

  // Empty by default (not 'dark') so the princess character can supply the
  // princess UI theme as its default. The base CSS :root already renders the
  // dark look, and the 'dark' preset is identical to it, so an empty active
  // theme is visually unchanged for non-princess characters. Once the player
  // explicitly picks any preset (including dark) it counts as an override and
  // wins over the character default. See syncCharacterUiTheme() in player.js.
  let activeTheme = '';
  let customThemeVars = { ...PRESET_THEMES.dark.vars };
  let savedThemes = {};

  function resolveColor(cssVal) {
    // Convert rgba(...) to #rrggbb hex for color inputs (alpha is dropped for simplicity)
    const m = cssVal.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (m) return '#' + [m[1],m[2],m[3]].map(n => parseInt(n).toString(16).padStart(2,'0')).join('');
    if (cssVal.startsWith('#') && cssVal.length === 7) return cssVal;
    if (cssVal.startsWith('#') && cssVal.length === 4) {
      return '#' + cssVal.slice(1).split('').map(c => c+c).join('');
    }
    return '#888888';
  }

  function applyThemeVars(vars) {
    const root = document.documentElement;
    THEME_VARS.forEach(({ key }) => {
      if (vars[key] !== undefined) root.style.setProperty(key, vars[key]);
    });
  }

  function applyTheme(key) {
    activeTheme = key;
    if (PRESET_THEMES[key]) {
      customThemeVars = { ...PRESET_THEMES[key].vars };
      applyThemeVars(PRESET_THEMES[key].vars);
    } else if (savedThemes[key]) {
      customThemeVars = { ...savedThemes[key].vars };
      applyThemeVars(savedThemes[key].vars);
    }
    refreshThemeUI();
  }

  function refreshThemeUI() {
    // Preset cards
    const presetsEl = document.getElementById('themePresets');
    if (!presetsEl) return;
    const allThemes = { ...PRESET_THEMES, ...savedThemes };
    presetsEl.innerHTML = '';
    Object.entries(allThemes).forEach(([key, def]) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'theme-card' + (activeTheme === key ? ' theme-card--active' : '');
      card.dataset.themeKey = key;
      const swatch = Object.values(def.vars).slice(6, 10).map(c =>
        `<span class="theme-swatch" style="background:${c}"></span>`
      ).join('');
      card.innerHTML = `<span class="theme-card-name">${def.name}</span><span class="theme-card-swatches">${swatch}</span>`;
      card.addEventListener('click', () => {
        applyTheme(key);
        save();
      });
      presetsEl.appendChild(card);
    });

    // Color pickers
    const varsEl = document.getElementById('themeVars');
    if (!varsEl) return;
    varsEl.innerHTML = '';
    THEME_VARS.forEach(({ key, label }) => {
      const row = document.createElement('div');
      row.className = 'theme-var-row';
      const hexVal = resolveColor(customThemeVars[key] || '#888888');
      row.innerHTML =
        `<label class="theme-var-label" for="theme-${key}">${label}</label>` +
        `<input type="color" id="theme-${key}" class="theme-var-picker" data-var="${key}" value="${hexVal}">` +
        `<span class="theme-var-hex">${hexVal}</span>`;
      row.querySelector('.theme-var-picker').addEventListener('input', e => {
        const hex = e.target.value;
        customThemeVars[key] = hex;
        row.querySelector('.theme-var-hex').textContent = hex;
        document.documentElement.style.setProperty(key, hex);
        // If a preset was active, switch to custom mode
        if (PRESET_THEMES[activeTheme]) activeTheme = '_custom';
        refreshPresetCards();
      });
      varsEl.appendChild(row);
    });

    // Name input reflects active theme if it's a saved one
    const nameInput = document.getElementById('themeNameInput');
    if (nameInput && savedThemes[activeTheme]) nameInput.value = savedThemes[activeTheme].name;
    else if (nameInput && PRESET_THEMES[activeTheme]) nameInput.value = '';
  }

  function refreshPresetCards() {
    document.querySelectorAll('.theme-card').forEach(card => {
      card.classList.toggle('theme-card--active', card.dataset.themeKey === activeTheme);
    });
  }

  // ── State ─────────────────────────────────────────────────────────────────────

  let bindings = { ...DEFAULT_BINDINGS };
  let touchBindings = { ...DEFAULT_TOUCH_BINDINGS };
  let gamepadBindings = { ...DEFAULT_GAMEPAD_BINDINGS };
  let controlMode = null;
  let touchControlsEnabled = null;
  let lastInputMode = '';
  let volume   = { ...DEFAULT_VOLUME };
  let access   = { ...DEFAULT_ACCESS };
  let gameplay = { ...DEFAULT_GAMEPLAY };
  let hudElements = defaultHudElements();
  let language = 'system';

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (!s) return;
      if (s.bindings)     bindings     = { ...DEFAULT_BINDINGS, ...s.bindings };
      if (s.touchBindings) touchBindings = { ...DEFAULT_TOUCH_BINDINGS, ...s.touchBindings };
      if (s.gamepadBindings) gamepadBindings = { ...DEFAULT_GAMEPAD_BINDINGS, ...s.gamepadBindings };
      if (s.controlMode === 'desktop' || s.controlMode === 'mobile') controlMode = s.controlMode;
      if (s.touchControlsEnabled !== undefined) touchControlsEnabled = s.touchControlsEnabled !== false;
      if (s.volume)       volume       = { ...DEFAULT_VOLUME,   ...s.volume };
      if (s.access)       access       = { ...DEFAULT_ACCESS,   ...s.access };
      if (s.gameplay)     gameplay     = { ...DEFAULT_GAMEPLAY, ...s.gameplay };
      if (s.hudElements)  hudElements  = normalizeHudElements(s.hudElements);
      if (s.language)     language     = window.NeoI18n?.normalizeLanguage?.(s.language) || 'system';
      if (s.access?.bloodMultiplier !== undefined && s.gameplay?.bloodMultiplier === undefined) {
        gameplay.bloodMultiplier = s.access.bloodMultiplier;
      }
      gameplay.bloodMultiplier = normalizeBloodMultiplier(gameplay.bloodMultiplier);
      delete access.bloodMultiplier;
      if (s.activeTheme)  activeTheme  = s.activeTheme;
      if (s.savedThemes && typeof s.savedThemes === 'object') savedThemes = s.savedThemes;
      if (s.customThemeVars && typeof s.customThemeVars === 'object') customThemeVars = { ...customThemeVars, ...s.customThemeVars };
    } catch {}
  }

  function save() {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      bindings, touchBindings, gamepadBindings, controlMode, touchControlsEnabled,
      volume, access, gameplay, hudElements, language, activeTheme, savedThemes, customThemeVars,
    }));
    window.dispatchEvent(new CustomEvent('neo:settings-changed'));
  }

  function applyLanguage() {
    window.NeoI18n?.setLanguage?.(language).catch(error => {
      console.warn('Could not apply language setting:', error);
    });
  }

  function applyAccess() {
    document.documentElement.classList.toggle('acc-reduce-flash',    access.reduceFlash);
    document.documentElement.classList.toggle('acc-reduce-motion',   access.reduceMotion);
    document.documentElement.classList.toggle('acc-high-contrast',   access.highContrast);
    const root = document.documentElement;
    root.style.setProperty('--shop-can-afford',  access.shopCanAfford  || DEFAULT_ACCESS.shopCanAfford);
    root.style.setProperty('--shop-cant-afford', access.shopCantAfford || DEFAULT_ACCESS.shopCantAfford);
    root.style.setProperty('--hud-scale', String(normalizeHudScale(access.hudScale)));
    root.style.setProperty('--font-scale', String(normalizeFontScale(access.fontScale)));
  }

  // Push each HUD element's resolved scale + visibility to the DOM. The preview
  // reads effectiveHudScale() too, so Auto/default sizing has one source of truth
  // instead of drifting between a JS default and a separate CSS fallback.
  function applyHudElements() {
    const root = document.documentElement;
    HUD_ELEMENTS.forEach(el => {
      const entry = hudElements[el.key] || {};
      // Canvas-drawn widgets (minimap) have no CSS vars — drawMinimap() reads
      // their scale/visibility from getHudElements() each frame instead.
      if (el.canvas) return;
      root.style.setProperty(el.cssVar, String(effectiveHudRenderScale(el.key)));
      const x = normalizeHudOffset(entry.x);
      const y = normalizeHudOffset(entry.y);
      if (x) root.style.setProperty(el.xVar, `${x}px`); else root.style.removeProperty(el.xVar);
      if (y) root.style.setProperty(el.yVar, `${y}px`); else root.style.removeProperty(el.yVar);
      root.classList.toggle(el.hideClass, entry.visible === false);
    });
  }

  // ── Mobile detection ─────────────────────────────────────────────────────────
  function isTouchDevice() {
    return window.matchMedia('(hover: none) and (pointer: coarse)').matches ||
           ('ontouchstart' in window) ||
           (navigator.maxTouchPoints > 0);
  }

  function noteInputMode(mode) {
    if (!['keyboard', 'touch', 'gamepad'].includes(mode)) return;
    lastInputMode = mode;
  }

  // Prompts follow the most recently used device. Merely showing the touch
  // overlay must not pin every hint to touch or suppress a connected pad.
  function getEffectiveInputMode() {
    if (lastInputMode) return lastInputMode;
    if (window.NeoGamepad?.[0]?.active) return 'gamepad';
    if (touchControlsEnabled || controlMode === 'mobile') return 'touch';
    if ((window.NeoGamepad?.getConnectedPads?.().length || 0) > 0) return 'gamepad';
    return 'keyboard';
  }

  function getActionBindingLabel(action, fallback = '', requestedMode = null) {
    const mode = requestedMode || getEffectiveInputMode();
    if (mode === 'touch') {
      const entry = Object.entries(touchBindings).find(([, value]) => value === action);
      if (entry) return TOUCH_BUTTON_NAMES[entry[0]] || '';
      if (action === 'inventory') return 'MENU → INVENTORY';
      if (action === 'interact') return 'TAP THE PROMPT';
      if (action === 'pause') return 'MENU → PAUSE';
      if (action === 'activateAll' || /^tool[1-8]$/.test(action)) return 'TAP A TOOL SLOT';
      return 'UNBOUND';
    }
    if (mode === 'gamepad') {
      const entry = Object.entries(gamepadBindings).find(([, value]) => value === action);
      return entry ? (GAMEPAD_BUTTON_NAMES[Number(entry[0])] || '') : 'UNBOUND';
    }
    return keyLabel(bindings[action]) || String(fallback || '').toUpperCase();
  }

  function applyControlsSectionVisibility() {
    const mode = controlMode || (isTouchDevice() ? 'mobile' : 'desktop');
    const desktopSec = document.querySelector('.controls-desktop-section');
    const mobileSec  = document.querySelector('.controls-mobile-section');
    if (desktopSec) desktopSec.style.display = mode === 'desktop' ? '' : 'none';
    if (mobileSec)  mobileSec.style.display  = mode === 'mobile' ? '' : 'none';
    document.querySelectorAll('.control-profile-btn').forEach(btn => {
      const active = btn.dataset.controlProfile === mode;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  // A real, player-chosen theme override. 'dark' is identical to the base CSS
  // :root, so it reads as "no override" and lets a character supply its own
  // default theme (the princess character supplies the princess theme).
  function hasExplicitTheme() {
    return !!activeTheme && activeTheme !== 'dark' &&
      (activeTheme === '_custom' || !!PRESET_THEMES[activeTheme] || !!savedThemes[activeTheme]);
  }

  // Resolve the menu-color vars that should currently be in effect:
  //   1. an explicit settings override always wins;
  //   2. otherwise the princess character supplies the princess theme;
  //   3. otherwise the base CSS :root (dark) look.
  // Called on boot and whenever the active character / settings change so the
  // princess theme tracks the chosen character without overwriting the saved
  // setting. See syncCharacterUiTheme() in player.js for the matching body class.
  function applyEffectiveTheme(uiCharacterKey) {
    if (hasExplicitTheme()) {
      if (activeTheme === '_custom') applyThemeVars(customThemeVars);
      else applyThemeVars((PRESET_THEMES[activeTheme] || savedThemes[activeTheme]).vars);
    } else if (uiCharacterKey === 'princess') {
      applyThemeVars(PRESET_THEMES.princess.vars);
    } else {
      applyThemeVars(PRESET_THEMES.dark.vars);
    }
  }

  load();
  if (!controlMode) controlMode = isTouchDevice() ? 'mobile' : 'desktop';
  if (touchControlsEnabled === null) touchControlsEnabled = controlMode === 'mobile';
  applyAccess();
  applyHudElements();
  applyControlsSectionVisibility();
  applyLanguage();
  // Apply the effective theme on boot (before any UI is queried). The active
  // character isn't known yet here, so this resolves to the explicit override
  // or the base look; syncCharacterUiTheme() re-runs it once a character loads.
  applyEffectiveTheme(window.Neo?.getUiCharacterKey?.());

  // Equipment tool slot keys, in slot order, honoring custom bindings.
  // Falls back to the default letter for any slot left unbound.
  function getEquipmentSlotKeys() {
    return DEFAULT_EQUIPMENT_SLOT_KEYS.map((def, i) => {
      const v = bindings['tool' + (i + 1)];
      return String(v || def).toUpperCase();
    });
  }

  window.NeoSettings = {
    getBindings: () => bindings,
    getTouchBindings: () => touchBindings,
    getGamepadBindings: () => ({ ...gamepadBindings }),
    getControlMode: () => controlMode,
    isTouchControlsEnabled: () => touchControlsEnabled,
    noteInputMode,
    getEffectiveInputMode,
    getActionBindingLabel,
    getEquipmentSlotKeys,
    getActivateAllKey: () => String(bindings.activateAll || ' '),
    // Display label for a bound action (e.g. 'smash' -> 'R'), honoring rebinds.
    getBindingLabel: action => keyLabel(bindings[action]),
    getHudLayoutRegistry: () => hudLayoutRegistry,
    getAccess: () => access,
    getGameplay: () => gameplay,
    shouldPauseInventory: () => gameplay.pauseInventory !== false,
    shouldPauseOnBlur: () => gameplay.pauseOnBlur !== false,
    getBloodMultiplier: () => normalizeBloodMultiplier(gameplay.bloodMultiplier),
    shouldBloodOnHit: () => gameplay.bloodOnHit !== false,
    isPerformanceMode: () => gameplay.performanceMode !== false,
    showObjectivePanel: () => gameplay.objectivePanel !== false,
    shouldAutoAdvanceCutscenes: () => gameplay.cutsceneAutoAdvance === true,
    getLanguage: () => language,
    setShowObjectivePanel: on => {
      gameplay.objectivePanel = !!on;
      const el = document.getElementById('gameplayObjectivePanel');
      if (el) el.checked = !!on;
      save();
      window.Neo?.refreshObjectiveTracker?.();
    },
    getVolume: () => volume,
    getHudElements: () => hudElements,
    getHudElementDefs: () => HUD_ELEMENTS.map(el => ({ key: el.key, label: el.label })),
    getHudRenderMultiplier,
    getHudAnchor,
    correctHudLayout: () => scheduleHudOverlapCorrection({ saveAfter: true }),
    // True when the player has explicitly picked a theme (anything but the base
    // dark look), in which case it overrides any character-default theme.
    hasExplicitTheme,
    // Apply the menu-color vars that should be in effect for the given UI
    // character, honoring an explicit override first. Called by
    // syncCharacterUiTheme() in player.js on character / settings changes.
    applyEffectiveTheme,
  };

  window.addEventListener('keydown', () => noteInputMode('keyboard'), true);
  window.addEventListener('pointerdown', event => {
    noteInputMode(event.pointerType === 'touch' ? 'touch' : 'keyboard');
  }, true);
  window.addEventListener('touchstart', () => noteInputMode('touch'), { capture: true, passive: true });

  const modal = document.getElementById('settingsModal');
  const SettingsUIManagerCtor = window.KozEngine?.UI?.uiManager?.UIManager || window.UIManager || null;
  const settingsUi = SettingsUIManagerCtor ? new SettingsUIManagerCtor({ autoRuntimeInit: false }) : null;
  let settingsOpen = false;
  let settingsReturnFocus = null;

  if (settingsUi && typeof settingsUi.registerScreen === 'function') {
    const modalScreen = {
      show() {
        modal.classList.remove('hidden');
        modal.style.pointerEvents = 'auto';
        settingsOpen = true;
      },
      hide() {
        modal.classList.add('hidden');
        modal.style.pointerEvents = '';
        settingsOpen = false;
        save();
      },
    };
    settingsUi.registerScreen('settingsModal', {
      create: () => modalScreen,
      validStates: [],
    });
    modalScreen.hide();
  }

  // ── View mode (2D / third-person 3D / first-person 3D) ─────────────────────
  // The mode itself lives in the 3D renderer module (window.Neo.setViewMode,
  // persisted under its own localStorage keys, shared with the F4/F6 hotkeys).
  // These buttons just call into it and mirror its state. Note the renderer is
  // an ES module and loads AFTER this classic deferred script, so all access is
  // optional and state is synced lazily (on modal open + on change events).
  const viewModeButtons = Array.from(document.querySelectorAll('.view-mode-btn'));
  function syncViewModeButtons() {
    const mode = window.Neo?.getViewMode?.() || '2d';
    viewModeButtons.forEach(btn => btn.classList.toggle('is-active', btn.dataset.viewMode === mode));
  }
  viewModeButtons.forEach(btn => btn.addEventListener('click', () => {
    window.Neo?.setViewMode?.(btn.dataset.viewMode);
    syncViewModeButtons();
  }));
  window.addEventListener('neo-view-mode-changed', syncViewModeButtons);

  function openSettings() {
    settingsReturnFocus = document.activeElement;
    window.Neo?.mountLazyPanel?.('settingsModal');
    stopListening();
    refreshGamepadStatus();
    syncViewModeButtons();
    // sfx.js may register its catalog after this module's first synchronous pass
    // (module vs. classic-defer load order), so populate lazily if still empty.
    const soundHost = document.getElementById('soundLevels');
    if (soundHost && !soundHost.children.length) buildSoundLevels();
    if (settingsUi && typeof settingsUi.showScreen === 'function') {
      settingsUi.showScreen('settingsModal');
    }
    else {
      settingsOpen = true;
      modal.classList.remove('hidden');
      modal.style.pointerEvents = 'auto';
    }
    document.getElementById('settingsClose')?.focus();
  }

  function closeSettings() {
    stopListening();
    if (settingsUi && typeof settingsUi.hideScreen === 'function') {
      settingsUi.hideScreen('settingsModal');
    }
    else {
      settingsOpen = false;
      modal.classList.add('hidden');
      modal.style.pointerEvents = '';
      save();
    }
    if (settingsReturnFocus?.isConnected) settingsReturnFocus.focus?.();
    settingsReturnFocus = null;
  }

  modal.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || !settingsOpen) return;
    const controls = Array.from(modal.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'))
      .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
    const first = controls[0], last = controls.at(-1);
    if (!first) return;
    if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) {
      event.preventDefault(); first.focus();
    }
  });

  document.getElementById('settingsBtn').addEventListener('click', openSettings);
  document.getElementById('settingsClose').addEventListener('click', closeSettings);
  modal.addEventListener('click', e => { if (e.target === modal) closeSettings(); });
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && settingsOpen) closeSettings(); });

  const uiTabs = window.KozEngine?.UI?.tabController;
  const settingsTabs = uiTabs?.createTabController?.(modal, {
    tabSelector: '.stab',
    panelSelector: '.stab-panel',
    panelForTab: tab => document.getElementById('stab-' + tab),
    onChange: tab => {
      if (tab === 'theme') refreshThemeUI();
      if (tab === 'controls') applyControlsSectionVisibility();
    },
  });
  settingsTabs?.bind();

  let listeningBtn = null;
  const uiComponents = window.KozEngine?.UI?.components || {};
  const keyboardControlEditor = uiComponents.controlEditor?.ControlEditor
    ? new uiComponents.controlEditor.ControlEditor({ bindings, defaults: DEFAULT_BINDINGS, onChange: () => save() })
    : null;

  function keyLabel(v) {
    const labels = { lmb: 'LMB', rmb: 'RMB', ' ': 'SPACE', shift: 'SHIFT', control: 'CTRL', arrowup: '↑', arrowdown: '↓', arrowleft: '←', arrowright: '→' };
    return window.KozEngine?.UI?.controlBindings?.formatBinding?.(v, labels) || String(v ?? '').toUpperCase();
  }

  function label(action) {
    return keyLabel(bindings[action]);
  }

  function refreshBindButtons() {
    modal.querySelectorAll('.bind-btn').forEach(b => { b.textContent = label(b.dataset.action); });
  }

  function refreshTouchBindControls() {
    modal.querySelectorAll('.mobile-bind-select').forEach(select => {
      const key = select.dataset.touchbind;
      if (!key) return;
      select.value = touchBindings[key] || DEFAULT_TOUCH_BINDINGS[key] || 'slash';
    });
  }

  function stopListening() {
    if (!listeningBtn) return;
    listeningBtn.classList.remove('listening');
    listeningBtn = null;
    refreshBindButtons();
  }

  refreshTouchBindControls();

  const touchControlsEnabledEl = document.getElementById('touchControlsEnabled');
  if (touchControlsEnabledEl) {
    touchControlsEnabledEl.checked = touchControlsEnabled;
    touchControlsEnabledEl.addEventListener('change', () => {
      touchControlsEnabled = touchControlsEnabledEl.checked;
      save();
    });
  }

  modal.querySelectorAll('.control-profile-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.controlProfile;
      if (next !== 'desktop' && next !== 'mobile') return;
      controlMode = next;
      applyControlsSectionVisibility();
      save();
    });
  });

  function refreshGamepadBindControls() {
    modal.querySelectorAll('.gamepad-bind-select').forEach(select => {
      if (!select.options.length) {
        GAMEPAD_ACTIONS.forEach(([value, text]) => select.add(new Option(text, value)));
      }
      select.value = gamepadBindings[select.dataset.gamepadButton] || 'none';
    });
  }

  refreshGamepadBindControls();

  function refreshGamepadStatus() {
    const status = document.getElementById('gamepadStatus');
    if (!status) return;
    const pads = window.NeoGamepad?.getConnectedPads?.() || [];
    if (!pads.length) {
      status.textContent = 'No gamepad detected. Press any button after connecting one.';
      return;
    }
    status.textContent = pads
      .map(pad => `P${Number(pad.index ?? 0) + 1}: ${pad.id || 'Gamepad'} (${pad.mapping === 'standard' ? 'standard mapping' : 'non-standard mapping — using compatibility layout'})`)
      .join('  ·  ');
  }

  refreshGamepadStatus();
  window.addEventListener('neo:gamepad-changed', refreshGamepadStatus);
  window.setInterval(refreshGamepadStatus, 1000);

  modal.querySelectorAll('.gamepad-bind-select').forEach(select => {
    select.addEventListener('change', () => {
      gamepadBindings[select.dataset.gamepadButton] = String(select.value || 'none');
      refreshGamepadMapperActions();
      save();
    });
  });

  document.getElementById('resetGamepadBindings')?.addEventListener('click', () => {
    gamepadBindings = { ...DEFAULT_GAMEPAD_BINDINGS };
    refreshGamepadBindControls();
    refreshGamepadMapperActions();
    save();
  });

  modal.querySelectorAll('.mobile-bind-select').forEach(select => {
    select.addEventListener('change', () => {
      const key = select.dataset.touchbind;
      if (!key) return;
      const previousAction = touchBindings[key] || DEFAULT_TOUCH_BINDINGS[key] || 'slash';
      const nextAction = String(select.value || previousAction);
      window.KozEngine?.UI?.controlBindings?.assignExclusiveBinding?.(touchBindings, key, nextAction, DEFAULT_TOUCH_BINDINGS);
      refreshTouchBindControls();
      save();
    });
  });

  document.getElementById('resetTouchBindings')?.addEventListener('click', () => {
    touchBindings = { ...DEFAULT_TOUCH_BINDINGS };
    refreshTouchBindControls();
    save();
  });

  const pauseInventoryEl = document.getElementById('gameplayPauseInventory');
  if (pauseInventoryEl) {
    pauseInventoryEl.checked = gameplay.pauseInventory !== false;
    pauseInventoryEl.addEventListener('change', () => {
      gameplay.pauseInventory = pauseInventoryEl.checked;
      save();
    });
  }

  const pauseOnBlurEl = document.getElementById('gameplayPauseOnBlur');
  if (pauseOnBlurEl) {
    pauseOnBlurEl.checked = gameplay.pauseOnBlur !== false;
    pauseOnBlurEl.addEventListener('change', () => {
      gameplay.pauseOnBlur = pauseOnBlurEl.checked;
      save();
    });
  }

  const bloodSlider = document.getElementById('gameplayBloodMultiplier');
  const bloodVal    = document.getElementById('gameplayBloodMultiplierVal');
  if (bloodSlider && bloodVal) {
    gameplay.bloodMultiplier = normalizeBloodMultiplier(gameplay.bloodMultiplier);
    bloodSlider.value = gameplay.bloodMultiplier;
    bloodVal.textContent = `${gameplay.bloodMultiplier}×`;
    bloodSlider.addEventListener('input', () => {
      gameplay.bloodMultiplier = normalizeBloodMultiplier(bloodSlider.value);
      bloodSlider.value = gameplay.bloodMultiplier;
      bloodVal.textContent = `${gameplay.bloodMultiplier}×`;
      save();
    });
  }

  const bloodOnHitEl = document.getElementById('gameplayBloodOnHit');
  if (bloodOnHitEl) {
    bloodOnHitEl.checked = gameplay.bloodOnHit !== false;
    bloodOnHitEl.addEventListener('change', () => {
      gameplay.bloodOnHit = bloodOnHitEl.checked;
      save();
    });
  }

  const performanceModeEl = document.getElementById('gameplayPerformanceMode');
  if (performanceModeEl) {
    performanceModeEl.checked = gameplay.performanceMode !== false;
    performanceModeEl.addEventListener('change', () => {
      gameplay.performanceMode = performanceModeEl.checked;
      save();
    });
  }

  const objectivePanelEl = document.getElementById('gameplayObjectivePanel');
  if (objectivePanelEl) {
    objectivePanelEl.checked = gameplay.objectivePanel !== false;
    objectivePanelEl.addEventListener('change', () => {
      gameplay.objectivePanel = objectivePanelEl.checked;
      save();
      // Apply immediately so the panel hides/shows without needing a room change.
      window.Neo?.refreshObjectiveTracker?.();
    });
  }

  const cutsceneAutoAdvanceEl = document.getElementById('gameplayCutsceneAutoAdvance');
  if (cutsceneAutoAdvanceEl) {
    cutsceneAutoAdvanceEl.checked = gameplay.cutsceneAutoAdvance === true;
    cutsceneAutoAdvanceEl.addEventListener('change', () => {
      gameplay.cutsceneAutoAdvance = cutsceneAutoAdvanceEl.checked;
      save();
    });
  }

  refreshBindButtons();

  modal.querySelectorAll('.bind-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (listeningBtn === btn) { stopListening(); return; }
      stopListening();
      listeningBtn = btn;
      keyboardControlEditor?.begin(btn.dataset.action);
      btn.classList.add('listening');
      btn.textContent = '...';
    });
  });

  window.addEventListener('keydown', e => {
    if (!listeningBtn) return;
    if (e.key === 'Escape') { stopListening(); return; }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (keyboardControlEditor) keyboardControlEditor.captureKeyboard(e);
    else bindings[listeningBtn.dataset.action] = e.key.toLowerCase();
    stopListening();
    save();
  }, true);

  document.getElementById('stab-controls').addEventListener('mousedown', e => {
    if (!listeningBtn) return;
    const action = listeningBtn.dataset.action;
    if (action !== 'slash' && action !== 'laser') return;
    e.preventDefault();
    if (keyboardControlEditor) keyboardControlEditor.assign(action, e.button === 2 ? 'rmb' : 'lmb');
    else bindings[action] = e.button === 2 ? 'rmb' : 'lmb';
    stopListening();
    save();
  }, true);

  document.getElementById('resetBindings').addEventListener('click', () => {
    bindings = { ...DEFAULT_BINDINGS };
    if (keyboardControlEditor) keyboardControlEditor.bindings = bindings;
    stopListening();
    save();
  });

  const audioSettings = uiComponents.audioSettings?.AudioSettings
    ? new uiComponents.audioSettings.AudioSettings({ state: volume, onChange: key => {
      save();
      if (key === 'sfx') refreshSoundLevelDefaults();
    } })
    : null;
  [['volMaster','volMasterVal','master'],['volSfx','volSfxVal','sfx'],['volMusic','volMusicVal','music']].forEach(([id, valId, key]) => {
    const el = document.getElementById(id), val = document.getElementById(valId);
    if (audioSettings) {
      audioSettings.bindRange(el, val, key);
      return;
    }
    el.value = volume[key];
    val.textContent = volume[key];
    el.addEventListener('input', () => {
      volume[key] = Number(el.value);
      val.textContent = el.value;
      save();
      // The SFX slider is the baseline for any sound the player hasn't overridden,
      // so its un-set rows need to re-read their displayed default.
      if (key === 'sfx') refreshSoundLevelDefaults();
    });
  });

  const languageSelect = document.getElementById('languageSelect');
  function refreshLanguageOptions() {
    if (!languageSelect || !window.NeoI18n) return;
    languageSelect.innerHTML = '';
    window.NeoI18n.supportedLanguages.forEach(lang => {
      const option = document.createElement('option');
      option.value = lang.code;
      option.textContent = window.NeoI18n.t(lang.labelKey);
      languageSelect.appendChild(option);
    });
    languageSelect.value = language;
  }
  if (languageSelect && window.NeoI18n) {
    refreshLanguageOptions();
    languageSelect.addEventListener('change', () => {
      language = window.NeoI18n.normalizeLanguage(languageSelect.value);
      save();
      applyLanguage();
    });
    window.addEventListener('neo:i18n-ready', refreshLanguageOptions);
  }

  buildSoundLevels();

  function escapeAttr(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
  }

  // Build one volume slider per registered sound, grouped into collapsible
  // categories. A row is "overridden" when the player has set an explicit level;
  // otherwise it tracks the SFX slider and shows that as its placeholder value.
  function buildSoundLevels() {
    const host = document.getElementById('soundLevels');
    if (!host) return;
    const catalog = window.Neo?.getSoundCatalog?.();
    // Leave the host empty (not an error message) when the catalog isn't ready
    // yet, so openSettings() retries the build once sfx.js has registered.
    if (!catalog || !catalog.sounds?.length) { host.innerHTML = ''; return; }
    if (!volume.soundLevels) volume.soundLevels = {};

    const byCategory = new Map();
    catalog.sounds.forEach((s) => {
      if (!byCategory.has(s.category)) byCategory.set(s.category, []);
      byCategory.get(s.category).push(s);
    });
    const order = catalog.categoryOrder.filter((c) => byCategory.has(c));

    host.innerHTML = order.map((cat) => {
      const rows = byCategory.get(cat).map((s) => `
        <div class="sound-row" data-sound="${escapeAttr(s.id)}" data-default="${s.defaultLevel}">
          <label class="vol-label" for="snd_${escapeAttr(s.id)}">${escapeAttr(s.label)}</label>
          <input class="vol-slider" id="snd_${escapeAttr(s.id)}" type="range" min="0" max="100" step="1">
          <span class="vol-val"></span>
        </div>`).join('');
      // First category open by default, rest collapsed.
      const open = cat === order[0] ? ' open' : '';
      return `<details class="sound-cat"${open}><summary>${escapeAttr(cat)}</summary>${rows}</details>`;
    }).join('');

    host.querySelectorAll('.sound-row').forEach((row) => {
      const id = row.dataset.sound;
      const slider = row.querySelector('input');
      const val = row.querySelector('.vol-val');
      const override = volume.soundLevels[id];
      const isSet = override != null;
      slider.value = isSet ? override : effectiveDefaultLevel(row);
      val.textContent = slider.value;
      row.classList.toggle('is-overridden', isSet);
      slider.addEventListener('input', () => {
        volume.soundLevels[id] = Number(slider.value);
        val.textContent = slider.value;
        row.classList.add('is-overridden');
        save();
      });
    });
  }

  // The level an un-overridden sound actually plays at: its authored baseline
  // (data-default, 0-100) scaled by the SFX slider. Mirrors getSoundGain in sfx.js.
  function effectiveDefaultLevel(row) {
    const baseline = Number(row.dataset.default);
    const sfx = Number(volume.sfx) || 0;
    return Math.round((Number.isFinite(baseline) ? baseline : 100) / 100 * sfx);
  }

  // After the SFX baseline changes, pull un-overridden rows up/down to match.
  function refreshSoundLevelDefaults() {
    const host = document.getElementById('soundLevels');
    if (!host) return;
    host.querySelectorAll('.sound-row').forEach((row) => {
      if (row.classList.contains('is-overridden')) return;
      const slider = row.querySelector('input');
      const val = row.querySelector('.vol-val');
      slider.value = effectiveDefaultLevel(row);
      val.textContent = slider.value;
    });
  }

  const soundLevelsReset = document.getElementById('soundLevelsReset');
  if (soundLevelsReset) {
    soundLevelsReset.addEventListener('click', () => {
      volume.soundLevels = {};
      save();
      buildSoundLevels();
    });
  }

  [['accReduceFlash','reduceFlash'],['accReduceMotion','reduceMotion'],['accReduceParticles','reduceParticles'],['accHighContrast','highContrast'],['accScreenShake','screenShake'],['accRumble','rumble']].forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.checked = access[key] !== false;
    el.addEventListener('change', () => {
      access[key] = el.checked;
      // Turning rumble off mid-game should silence any motor immediately.
      if (key === 'rumble' && !el.checked) window.Neo?.stopRumble?.();
      save();
      applyAccess();
    });
  });

  [['accShopCanAfford','shopCanAfford'],['accShopCantAfford','shopCantAfford']].forEach(([id, key]) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = access[key] || DEFAULT_ACCESS[key];
    el.addEventListener('input', () => { access[key] = el.value; save(); applyAccess(); });
  });

  const hudScaleSlider = document.getElementById('accHudScale');
  const hudScaleVal    = document.getElementById('accHudScaleVal');
  if (hudScaleSlider && hudScaleVal) {
    const fmt = v => `${Math.round(normalizeHudScale(v) * 100)}%`;
    hudScaleSlider.value = normalizeHudScale(access.hudScale);
    hudScaleVal.textContent = fmt(access.hudScale);
    hudScaleSlider.addEventListener('input', () => {
      access.hudScale = normalizeHudScale(hudScaleSlider.value);
      hudScaleVal.textContent = fmt(access.hudScale);
      save();
      applyAccess();
      // Rows/preview on "Auto" inherit this value, so refresh their readouts.
      HUD_ELEMENTS.forEach(el => refreshHudElementRow(el.key));
      refreshHudPreviewBoxes();
    });
  }

  const fontScaleSlider = document.getElementById('accFontScale');
  const fontScaleVal    = document.getElementById('accFontScaleVal');
  if (fontScaleSlider && fontScaleVal) {
    const fmt = v => `${Math.round(normalizeFontScale(v) * 100)}%`;
    fontScaleSlider.value = normalizeFontScale(access.fontScale);
    fontScaleVal.textContent = fmt(access.fontScale);
    fontScaleSlider.addEventListener('input', () => {
      access.fontScale = normalizeFontScale(fontScaleSlider.value);
      fontScaleVal.textContent = fmt(access.fontScale);
      save();
      applyAccess();
    });
  }

  // ── Per-element HUD layout rows + schematic preview ─────────────────────────
  // Each row carries a scale slider (50–200%, plus an "Auto" floor that inherits
  // the global HUD scale) and a show/hide toggle. The preview overlay mirrors the
  // same state on labelled boxes so the player sees the result before closing.
  const hudRowEls = {};

  function effectiveHudScale(key) {
    const entry = hudElements[key] || {};
    const def = HUD_ELEMENTS.find(el => el.key === key);
    const defaultScale = isTouchDevice()
      ? (def?.touchDefaultScale ?? def?.defaultScale)
      : def?.defaultScale;
    return entry.scale === null || entry.scale === undefined
      ? normalizeHudScale(defaultScale ?? access.hudScale)
      : normalizeHudScale(entry.scale);
  }

  function isCompactHudViewport() {
    // Viewport-only media queries stay current across resize/orientation changes
    // without forcing layout while the settings module is updating HUD styles.
    return compactHudViewportQuery ? compactHudViewportQuery.matches : window.innerWidth <= 920;
  }

  function getHudRenderMultiplier(key) {
    const def = HUD_ELEMENTS.find(el => el.key === key);
    const multiplier = isCompactHudViewport()
      ? (def?.compactRenderScale ?? def?.renderScale)
      : def?.renderScale;
    return Number.isFinite(Number(multiplier)) ? Number(multiplier) : 1;
  }

  function effectiveHudRenderScale(key) {
    return effectiveHudScale(key) * getHudRenderMultiplier(key);
  }

  function getHudAnchor(key, axis) {
    const def = HUD_ELEMENTS.find(el => el.key === key);
    const compactKey = `compact${String(axis || '').charAt(0).toUpperCase()}${String(axis || '').slice(1)}`;
    const value = isCompactHudViewport() ? (def?.[compactKey] ?? def?.[axis]) : def?.[axis];
    return Number.isFinite(Number(value)) ? Number(value) : null;
  }

  function effectiveHudPreviewScale(key, viewportScale = 1) {
    return effectiveHudRenderScale(key) * viewportScale;
  }

  function formatHudElementScale(entry) {
    if (!entry || entry.scale === null || entry.scale === undefined) return 'Auto';
    return `${Math.round(normalizeHudScale(entry.scale) * 100)}%`;
  }

  function getHudPreviewViewportSize() {
    const width = Math.max(1, window.innerWidth);
    const height = Math.max(1, window.innerHeight);
    // Mobile gameplay is landscape-first. Settings can still be opened while
    // the device is portrait, but projecting that narrow menu viewport makes
    // every real HUD widget collapse into the top edge of the editor. Preview
    // the landscape playfield the player will actually return to instead.
    const simulatedLandscape = (isTouchDevice() || controlMode === 'mobile') && height > width;
    return simulatedLandscape
      ? { width: height, height: width, simulatedLandscape }
      : { width, height, simulatedLandscape };
  }

  function getHudPreviewRatios(frame = document.getElementById('hudPreviewFrame')) {
    const rect = frame?.getBoundingClientRect?.();
    // Absolute preview children are laid out inside the frame's border. Use the
    // client box, not the outer bounding box, so the editor border cannot add a
    // few pixels of position/scale drift on every edge.
    const width = frame?.clientWidth || rect?.width || 0;
    const height = frame?.clientHeight || rect?.height || 0;
    const viewport = getHudPreviewViewportSize();
    return {
      x: width ? width / viewport.width : 0.5,
      y: height ? height / viewport.height : 0.5,
    };
  }

  function syncHudPreviewFrameSize() {
    const frame = document.getElementById('hudPreviewFrame');
    if (!frame) return;
    const gap = window.innerWidth <= 720 ? 96 : 140;
    const viewport = getHudPreviewViewportSize();
    const availableW = Math.max(260, window.innerWidth * 0.92);
    const availableH = Math.max(180, window.innerHeight - gap);
    const previewScale = Math.min(1, availableW / viewport.width, availableH / viewport.height);
    const width = viewport.width * previewScale;
    const height = viewport.height * previewScale;
    frame.style.width = `${width}px`;
    frame.style.height = `${height}px`;
    frame.dataset.previewOrientation = viewport.simulatedLandscape ? 'landscape' : 'viewport';
  }

  function getLiveHudElement(key) {
    if (key === 'itemnotify') window.Neo?.ensureItemNotifyStack?.();
    if (key === 'statustoast') window.Neo?.ensureStatusToastStack?.();
    const def = HUD_ELEMENTS.find(el => el.key === key);
    return def?.selector ? document.querySelector(def.selector) : null;
  }

  let hudPreviewLayoutSnapshot = {};

  function captureLiveHudLayoutSnapshot() {
    if (getHudPreviewViewportSize().simulatedLandscape) {
      hudPreviewLayoutSnapshot = {};
      return hudPreviewLayoutSnapshot;
    }
    const snapshot = {};
    const root = document.documentElement;
    HUD_ELEMENTS.forEach(def => {
      if (def.canvas) return;
      const live = getLiveHudElement(def.key);
      if (!live) return;
      // Gameplay hides the HUD while menus are open, and a user-hidden widget
      // has a root hide class. Reveal it only for this synchronous measurement;
      // no frame can paint between removal and restoration.
      const hadHiddenClass = live.classList.contains('hidden');
      const hadRootHideClass = !!def.hideClass && root.classList.contains(def.hideClass);
      if (hadHiddenClass) live.classList.remove('hidden');
      if (hadRootHideClass) root.classList.remove(def.hideClass);
      const rect = live.getBoundingClientRect();
      if (hadRootHideClass) root.classList.add(def.hideClass);
      if (hadHiddenClass) live.classList.add('hidden');
      if (rect.width > 0 && rect.height > 0) {
        snapshot[def.key] = {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
          width: rect.width,
          height: rect.height,
        };
      }
    });

    hudPreviewLayoutSnapshot = snapshot;
    return snapshot;
  }

  function syncPreviewAnchorFromLiveCss(box, key, ratio) {
    const live = getLiveHudElement(key);
    if (!live) return false;
    const style = getComputedStyle(live);
    const px = property => {
      const value = Number.parseFloat(style[property]);
      return Number.isFinite(value) ? value : null;
    };

    if (key === 'equipment') {
      box.style.right = '0px';
    } else if (px('left') !== null) {
      box.style.left = `${px('left') * ratio.x}px`;
    } else if (px('right') !== null) {
      box.style.right = `${px('right') * ratio.x}px`;
    }

    if (px('top') !== null) {
      box.style.top = `${px('top') * ratio.y}px`;
    } else if (px('bottom') !== null) {
      box.style.bottom = `${px('bottom') * ratio.y}px`;
    }
    return true;
  }

  function setHudPreviewAnchor(box, key, ratio) {
    box.dataset.previewSizedFromBounds = 'false';
    box.style.top = '';
    box.style.right = '';
    box.style.bottom = '';
    box.style.left = '';
    box.style.width = '';
    box.style.height = '';
    // In a portrait mobile menu there are no meaningful live landscape bounds
    // to capture. The percentage anchors on the preview classes are the
    // landscape HUD schematic and remain editable through the same offsets.
    if (getHudPreviewViewportSize().simulatedLandscape) return;
    const liveBounds = hudPreviewLayoutSnapshot[key];
    if (liveBounds?.width > 0 && liveBounds?.height > 0) {
      box.style.top = `${liveBounds.top * ratio.y}px`;
      box.style.left = `${liveBounds.left * ratio.x}px`;
      box.style.right = 'auto';
      box.style.bottom = 'auto';
      box.style.width = `${liveBounds.width * ratio.x}px`;
      box.style.height = `${liveBounds.height * ratio.y}px`;
      box.dataset.previewSizedFromBounds = 'live';
      return;
    }
    if (key !== 'minimap' && key !== 'bossbar') {
      syncPreviewAnchorFromLiveCss(box, key, ratio);
      return;
    }
    if (key === 'bossbar') {
      const layoutState = window.Neo?.bossBarLayoutState;
      const bounds = layoutState?.viewportBounds || null;
      const entry = hudElements.bossbar || {};
      if (bounds && Number.isFinite(bounds.left) && Number.isFinite(bounds.top)
        && Number.isFinite(bounds.right) && Number.isFinite(bounds.bottom)) {
        const capturedOffsetX = Number(layoutState?.offsetX || 0);
        const capturedOffsetY = Number(layoutState?.offsetY || 0);
        const capturedHudScale = Number(layoutState?.hudScale);
        const scaleRatio = Number.isFinite(capturedHudScale) && capturedHudScale > 0
          ? effectiveHudScale('bossbar') / capturedHudScale
          : 1;
        const capturedCenterX = (bounds.left + bounds.right) / 2;
        box.style.top = `${(bounds.top - capturedOffsetY) * ratio.y}px`;
        box.style.left = `${(capturedCenterX - capturedOffsetX) * ratio.x}px`;
        box.style.width = `${Math.max(24, (bounds.right - bounds.left) * ratio.x * scaleRatio)}px`;
        box.style.height = `${Math.max(8, (bounds.bottom - bounds.top) * ratio.y * scaleRatio)}px`;
        box.dataset.previewSizedFromBounds = 'canvas';
      } else {
        box.style.top = `${(getHudAnchor('bossbar', 'top') ?? 92) * ratio.y}px`;
        box.style.left = '50%';
      }
    } else if (key === 'minimap') {
      const layoutState = window.Neo?.minimapLayoutState;
      const bounds = layoutState?.viewportBounds || null;
      const layoutOffsetX = Number(layoutState?.offsetX);
      const layoutOffsetY = Number(layoutState?.offsetY);
      const entry = hudElements.minimap || {};
      const offsetX = Number.isFinite(layoutOffsetX) ? normalizeHudOffset(layoutOffsetX) : normalizeHudOffset(entry.x);
      const offsetY = Number.isFinite(layoutOffsetY) ? normalizeHudOffset(layoutOffsetY) : normalizeHudOffset(entry.y);
      if (bounds
        && Number.isFinite(bounds.top)
        && Number.isFinite(bounds.right)
        && Number.isFinite(bounds.bottom)
        && Number.isFinite(bounds.left)) {
        // The captured bounds already include the scale used by the live canvas.
        // Apply only the delta from that captured scale so resizing remains live
        // while the paused HUD preview is open, without double-scaling the box.
        const capturedHudScale = Number(layoutState?.hudScale);
        const scaleRatio = Number.isFinite(capturedHudScale) && capturedHudScale > 0
          ? effectiveHudScale('minimap') / capturedHudScale
          : 1;
        box.style.top = `${(bounds.top - offsetY) * ratio.y}px`;
        box.style.right = `${(window.innerWidth - (bounds.right - offsetX)) * ratio.x}px`;
        box.style.width = `${Math.max(24, (bounds.right - bounds.left) * ratio.x * scaleRatio)}px`;
        box.style.height = `${Math.max(24, (bounds.bottom - bounds.top) * ratio.y * scaleRatio)}px`;
        box.dataset.previewSizedFromBounds = 'canvas';
      } else {
        // Match drawMinimap()'s live top-right anchor when no captured canvas
        // bounds exist yet, such as opening HUD Layout from menus.
        box.style.top = `${(window.innerWidth <= 920 ? 8 : 12) * ratio.y}px`;
        box.style.right = `${(window.innerWidth <= 920 ? 8 : 12) * ratio.x}px`;
        box.style.width = '';
        box.style.height = '';
      }
    }
  }

  function refreshHudPreviewBoxes() {
    // The preview frame stands in for the whole screen. Convert real HUD pixel
    // nudges into frame-local pixels per axis so dragging matches the sliders.
    syncHudPreviewFrameSize();
    captureLiveHudLayoutSnapshot();
    const frame = document.getElementById('hudPreviewFrame');
    const ratio = getHudPreviewRatios(frame);
    const viewportScale = Math.min(ratio.x || 1, ratio.y || 1);
    HUD_ELEMENTS.forEach(el => {
      const box = document.querySelector(`.hud-preview-box[data-preview="${el.key}"]`);
      if (!box) return;
      setHudPreviewAnchor(box, el.key, ratio);
      const entry = hudElements[el.key] || {};
      const hidden = entry.visible === false;
      box.classList.toggle('hud-preview-box--hidden', hidden);
      const visibilityButton = box.querySelector('.hud-preview-eye');
      visibilityButton?.setAttribute('aria-label', `Show ${el.label}`);
      visibilityButton?.setAttribute('aria-pressed', hidden ? 'false' : 'true');
      // Compose the per-element scale + offset onto whatever centering transform
      // the anchor already applies, so the box moves/grows like the real widget.
      // Stats and actions include their fixed live HUD multipliers here too.
      const base = box.classList.contains('hud-preview-box--center')
        || box.classList.contains('hud-preview-box--actions')
        || box.classList.contains('hud-preview-box--bossbar')
        || box.classList.contains('hud-preview-box--statustoast')
        ? 'translateX(-50%) '
        : box.classList.contains('hud-preview-box--equipment')
          ? 'translateY(-50%) '
          : '';
      const ox = normalizeHudOffset(entry.x) * ratio.x;
      const oy = normalizeHudOffset(entry.y) * ratio.y;
      const nudge = (ox || oy) ? `translate(${ox}px, ${oy}px) ` : '';
      const boundsMode = box.dataset.previewSizedFromBounds;
      const sizedFromLiveBounds = boundsMode === 'live';
      const sizedFromCanvasBounds = boundsMode === 'canvas';
      const scale = effectiveHudPreviewScale(el.key, viewportScale);
      box.style.transform = sizedFromLiveBounds
        ? 'none'
        : sizedFromCanvasBounds ? `${base}${nudge}` : `${base}${nudge}scale(${scale})`;
      // Preview widgets shrink to fit mobile. Keep their controls at usable
      // screen size instead of shrinking the hit areas along with the artwork.
      box.style.setProperty('--hud-preview-control-scale', String(sizedFromLiveBounds || sizedFromCanvasBounds ? 1 : 1 / Math.max(0.01, scale)));
      const widget = box.querySelector('.hud-preview-widget');
      if (widget) {
        widget.style.setProperty('transform', sizedFromLiveBounds ? `scale(${scale})` : 'none', 'important');
        widget.style.setProperty('transform-origin', 'center', 'important');
      }
    });
    const selectedKey = document.getElementById('hudPreviewElement')?.value;
    const visibility = document.getElementById('hudPreviewVisibility');
    const selected = HUD_ELEMENTS.find(el => el.key === selectedKey);
    if (visibility && selected) {
      const shown = hudElements[selectedKey]?.visible !== false;
      visibility.textContent = shown ? 'Shown' : 'Hidden';
      visibility.setAttribute('aria-label', `Show ${selected.label}`);
      visibility.setAttribute('aria-pressed', String(shown));
    }
  }

  let hudOverlapCorrectionRaf = null;

  function getHudPreviewBoxRect(box, frameRect, ratio) {
    const rect = box?.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const frame = document.getElementById('hudPreviewFrame');
    const originLeft = frameRect.left + Number(frame?.clientLeft || 0);
    const originTop = frameRect.top + Number(frame?.clientTop || 0);
    return {
      left: ratio.x ? (rect.left - originLeft) / ratio.x : 0,
      top: ratio.y ? (rect.top - originTop) / ratio.y : 0,
      right: ratio.x ? (rect.right - originLeft) / ratio.x : 0,
      bottom: ratio.y ? (rect.bottom - originTop) / ratio.y : 0,
      width: ratio.x ? rect.width / ratio.x : 0,
      height: ratio.y ? rect.height / ratio.y : 0,
    };
  }

  function rectsOverlap(a, b, gap = HUD_OVERLAP_GAP) {
    return a.left < b.right + gap
      && a.right + gap > b.left
      && a.top < b.bottom + gap
      && a.bottom + gap > b.top;
  }

  function moveHudElementBy(key, dx, dy) {
    if (!hudElements[key]) return false;
    const prevX = normalizeHudOffset(hudElements[key].x);
    const prevY = normalizeHudOffset(hudElements[key].y);
    const nextX = normalizeHudOffset(prevX + dx);
    const nextY = normalizeHudOffset(prevY + dy);
    if (nextX === prevX && nextY === prevY) return false;
    hudElements[key].x = nextX;
    hudElements[key].y = nextY;
    return true;
  }

  function reduceHudElementScale(key) {
    if (!hudElements[key]) return false;
    const prev = effectiveHudScale(key);
    const next = normalizeHudScale(Math.max(HUD_SCALE_MIN, prev - HUD_SCALE_STEP));
    if (next >= prev) return false;
    hudElements[key].scale = next;
    return true;
  }

  function nudgeRect(rect, dx, dy, viewportW, viewportH) {
    rect.left += dx;
    rect.right += dx;
    rect.top += dy;
    rect.bottom += dy;
    if (rect.left < HUD_OVERLAP_GAP) {
      const fix = HUD_OVERLAP_GAP - rect.left;
      rect.left += fix;
      rect.right += fix;
    }
    if (rect.right > viewportW - HUD_OVERLAP_GAP) {
      const fix = viewportW - HUD_OVERLAP_GAP - rect.right;
      rect.left += fix;
      rect.right += fix;
    }
    if (rect.top < HUD_OVERLAP_GAP) {
      const fix = HUD_OVERLAP_GAP - rect.top;
      rect.top += fix;
      rect.bottom += fix;
    }
    if (rect.bottom > viewportH - HUD_OVERLAP_GAP) {
      const fix = viewportH - HUD_OVERLAP_GAP - rect.bottom;
      rect.top += fix;
      rect.bottom += fix;
    }
  }

  function chooseHudOverlapNudge(moving, fixed, viewportW, viewportH) {
    const candidates = [
      { dx: fixed.right + HUD_OVERLAP_GAP - moving.left, dy: 0 },
      { dx: fixed.left - HUD_OVERLAP_GAP - moving.right, dy: 0 },
      { dx: 0, dy: fixed.bottom + HUD_OVERLAP_GAP - moving.top },
      { dx: 0, dy: fixed.top - HUD_OVERLAP_GAP - moving.bottom },
    ].filter(c => Number.isFinite(c.dx) && Number.isFinite(c.dy));
    let best = null;
    candidates.forEach(candidate => {
      const test = { ...moving };
      nudgeRect(test, candidate.dx, candidate.dy, viewportW, viewportH);
      const dx = test.left - moving.left;
      const dy = test.top - moving.top;
      const stillOverlaps = rectsOverlap(test, fixed);
      const score = (stillOverlaps ? 1000000 : 0) + Math.abs(dx) + Math.abs(dy);
      if (!best || score < best.score) best = { dx, dy, score };
    });
    return best || { dx: 0, dy: 0 };
  }

  function correctHudPreviewOverlaps({ saveAfter = false } = {}) {
    const frame = document.getElementById('hudPreviewFrame');
    if (!frame) return false;
    const previewViewport = getHudPreviewViewportSize();
    const viewportW = previewViewport.width;
    const viewportH = previewViewport.height;
    const measure = () => {
      refreshHudPreviewBoxes();
      const frameRect = frame.getBoundingClientRect?.();
      if (!frameRect?.width || !frameRect?.height) return [];
      const ratio = getHudPreviewRatios(frame);
      return HUD_ELEMENTS
        .map((el, idx) => {
          const entry = hudElements[el.key] || {};
          if (entry.visible === false) return null;
          const box = document.querySelector(`.hud-preview-box[data-preview="${el.key}"]`);
          const rect = getHudPreviewBoxRect(box, frameRect, ratio);
          return rect ? { key: el.key, idx, rect } : null;
        })
        .filter(Boolean);
    };
    const findOverlaps = measured => {
      const overlaps = [];
      for (let i = 0; i < measured.length; i += 1) {
        for (let j = i + 1; j < measured.length; j += 1) {
          if (rectsOverlap(measured[i].rect, measured[j].rect)) {
            overlaps.push([measured[i], measured[j]]);
          }
        }
      }
      return overlaps;
    };

    let changed = false;
    for (let attempt = 0; attempt <= HUD_OVERLAP_SCALE_MAX_ATTEMPTS; attempt += 1) {
      const measured = measure();
      if (!measured.length) break;
      for (let pass = 0; pass < HUD_OVERLAP_SOLVE_MAX_PASSES; pass += 1) {
        let movedThisPass = false;
        for (let i = 0; i < measured.length; i += 1) {
          for (let j = i + 1; j < measured.length; j += 1) {
            let fixed = measured[i];
            let moving = measured[j];
            if (!rectsOverlap(fixed.rect, moving.rect)) continue;
            // Keep the canvas minimap's top-right default stable. If overlap
            // correction is needed, move the neighboring HUD widget instead.
            if (moving.key === 'minimap' && fixed.key !== 'minimap') {
              fixed = measured[j];
              moving = measured[i];
            }
            const nudge = chooseHudOverlapNudge(moving.rect, fixed.rect, viewportW, viewportH);
            if (!nudge.dx && !nudge.dy) continue;
            nudgeRect(moving.rect, nudge.dx, nudge.dy, viewportW, viewportH);
            if (moveHudElementBy(moving.key, nudge.dx, nudge.dy)) {
              movedThisPass = true;
              changed = true;
            }
          }
        }
        if (!movedThisPass) break;
      }
      const remaining = findOverlaps(measure());
      if (!remaining.length) break;
      const shrinkTarget = remaining
        .flat()
        .sort((a, b) => (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height))[0];
      if (!shrinkTarget || !reduceHudElementScale(shrinkTarget.key)) break;
      changed = true;
    }

    if (changed) {
      applyHudElements();
      HUD_ELEMENTS.forEach(el => refreshHudElementRow(el.key));
      refreshHudPreviewBoxes();
      if (saveAfter) save();
    }
    return changed;
  }

  function scheduleHudOverlapCorrection(options = {}) {
    if (hudOverlapCorrectionRaf) return;
    const overlay = document.getElementById('hudPreviewOverlay');
    if (!overlay) return;
    const wasHidden = overlay.classList.contains('hidden');
    const wasAriaHidden = overlay.getAttribute('aria-hidden');
    if (wasHidden) {
      overlay.classList.remove('hidden');
      overlay.setAttribute('aria-hidden', 'true');
      overlay.style.visibility = 'hidden';
      overlay.style.pointerEvents = 'none';
    }
    hudOverlapCorrectionRaf = requestAnimationFrame(() => {
      hudOverlapCorrectionRaf = null;
      populateHudPreviewContent();
      correctHudPreviewOverlaps(options);
      if (wasHidden) {
        overlay.classList.add('hidden');
        overlay.setAttribute('aria-hidden', wasAriaHidden || 'true');
        overlay.style.visibility = '';
        overlay.style.pointerEvents = '';
      }
    });
  }

  function formatHudOffset(value) {
    const n = normalizeHudOffset(value);
    return n === 0 ? '0' : `${n > 0 ? '+' : ''}${n}`;
  }

  function refreshHudElementRow(key) {
    const refs = hudRowEls[key];
    if (!refs) return;
    const entry = hudElements[key] || {};
    const hidden = entry.visible === false;
    refs.row.classList.toggle('hud-element-row--hidden', hidden);
    refs.slider.value = entry.scale === null || entry.scale === undefined
      ? HUD_SCALE_MIN
      : normalizeHudScale(entry.scale);
    refs.val.textContent = entry.scale === null || entry.scale === undefined
      ? `Auto (${Math.round(effectiveHudScale(key) * 100)}%)`
      : formatHudElementScale(entry);
    if (refs.xSlider) {
      refs.xSlider.value = normalizeHudOffset(entry.x);
      refs.xVal.textContent = formatHudOffset(entry.x);
      refs.ySlider.value = normalizeHudOffset(entry.y);
      refs.yVal.textContent = formatHudOffset(entry.y);
    }
    if (refs.iconSlider) {
      refs.iconSlider.value = entry.iconScale === null || entry.iconScale === undefined
        ? normalizeMinimapIconScale(undefined)
        : normalizeMinimapIconScale(entry.iconScale);
      refs.iconVal.textContent = entry.iconScale === null || entry.iconScale === undefined
        ? `Auto (${Math.round(normalizeMinimapIconScale(undefined) * 100)}%)`
        : `${Math.round(normalizeMinimapIconScale(entry.iconScale) * 100)}%`;
    }
    refs.vis.setAttribute('aria-pressed', hidden ? 'false' : 'true');
    refs.vis.textContent = hidden ? 'Hidden' : 'Shown';
  }

  function buildHudElementRows() {
    const host = document.getElementById('hudElementRows');
    if (!host || host.childElementCount) return;
    HUD_ELEMENTS.forEach(el => {
      const row = document.createElement('div');
      row.className = 'hud-element-row';
      const name = document.createElement('span');
      name.className = 'hud-element-row__name';
      name.textContent = el.label;
      const scaleCap = document.createElement('span');
      scaleCap.className = 'hud-element-row__cap';
      scaleCap.textContent = 'Scale';
      // Slider min is one step below HUD_SCALE_MIN so the leftmost notch means
      // "Auto" (inherit global scale) rather than a fixed 50%.
      const slider = document.createElement('input');
      slider.type = 'range';
      slider.name = `hud-${el.key}-scale`;
      slider.setAttribute('aria-label', `${el.label} scale`);
      slider.className = 'hud-element-row__slider';
      slider.min = String(HUD_SCALE_MIN - HUD_SCALE_STEP);
      slider.max = String(HUD_SCALE_MAX);
      slider.step = String(HUD_SCALE_STEP);
      const val = document.createElement('span');
      val.className = 'hud-element-row__val';
      const vis = document.createElement('button');
      vis.type = 'button';
      vis.className = 'hud-element-row__vis';

      // Second line: X/Y position sliders (screen pixels, applied before scale).
      const offsetRow = document.createElement('div');
      offsetRow.className = 'hud-element-row__offsets';
      const makeOffset = (axisLabel) => {
        const wrap = document.createElement('label');
        wrap.className = 'hud-element-offset';
        const cap = document.createElement('span');
        cap.className = 'hud-element-offset__axis';
        cap.textContent = axisLabel;
        const sl = document.createElement('input');
        sl.type = 'range';
        sl.name = `hud-${el.key}-${axisLabel.toLowerCase()}-offset`;
        sl.className = 'hud-element-offset__slider';
        sl.min = String(HUD_OFFSET_MIN);
        sl.max = String(HUD_OFFSET_MAX);
        sl.step = String(HUD_OFFSET_STEP);
        const rv = document.createElement('span');
        rv.className = 'hud-element-offset__val';
        wrap.append(cap, sl, rv);
        offsetRow.appendChild(wrap);
        return { sl, rv };
      };
      const xOff = makeOffset('X');
      const yOff = makeOffset('Y');

      let iconSlider = null;
      let iconVal = null;
      if (el.key === 'minimap') {
        const iconRow = document.createElement('label');
        iconRow.className = 'hud-element-offset hud-element-offset--icons';
        const iconLabel = document.createElement('span');
        iconLabel.className = 'hud-element-offset__axis';
        iconLabel.textContent = 'Icons';
        iconSlider = document.createElement('input');
        iconSlider.type = 'range';
        iconSlider.name = 'hud-minimap-icon-scale';
        iconSlider.className = 'hud-element-offset__slider';
        iconSlider.min = String(MINIMAP_ICON_SCALE_MIN);
        iconSlider.max = String(MINIMAP_ICON_SCALE_MAX);
        iconSlider.step = String(MINIMAP_ICON_SCALE_STEP);
        iconVal = document.createElement('span');
        iconVal.className = 'hud-element-offset__val';
        iconRow.append(iconLabel, iconSlider, iconVal);
        offsetRow.appendChild(iconRow);
      }

      const rowChildren = [name, scaleCap, slider, val, vis];
      rowChildren.push(offsetRow);
      row.append(...rowChildren);
      host.appendChild(row);
      hudRowEls[el.key] = {
        row, slider, val, vis,
        xSlider: xOff?.sl || null, xVal: xOff?.rv || null,
        ySlider: yOff?.sl || null, yVal: yOff?.rv || null,
        iconSlider, iconVal,
      };

      slider.addEventListener('input', () => {
        const raw = Number(slider.value);
        hudElements[el.key].scale = raw < HUD_SCALE_MIN ? null : normalizeHudScale(raw);
        applyHudElements();
        refreshHudElementRow(el.key);
        refreshHudPreviewBoxes();
        save();
      });
      const onOffset = (axis, sliderEl) => () => {
        hudElements[el.key][axis] = normalizeHudOffset(sliderEl.value);
        applyHudElements();
        refreshHudElementRow(el.key);
        refreshHudPreviewBoxes();
        save();
      };
      xOff?.sl.addEventListener('input', onOffset('x', xOff.sl));
      yOff?.sl.addEventListener('input', onOffset('y', yOff.sl));
      iconSlider?.addEventListener('input', () => {
        hudElements[el.key].iconScale = normalizeMinimapIconScale(iconSlider.value);
        refreshHudElementRow(el.key);
        refreshHudPreviewBoxes();
        save();
      });
      vis.addEventListener('click', () => {
        hudElements[el.key].visible = hudElements[el.key].visible === false;
        applyHudElements();
        refreshHudElementRow(el.key);
        refreshHudPreviewBoxes();
        save();
      });
      refreshHudElementRow(el.key);
    });
  }
  buildHudElementRows();

  // Fill the preview mock widgets from save data so "Preview layout" shows the
  // player's real numbers (current run when one exists, otherwise meta records).
  // Field markers are data-preview-field="..." inside each .hud-preview-box--mock.
  function populateHudPreviewContent() {
    const frame = document.getElementById('hudPreviewFrame');
    if (!frame) return;
    const meta = Neo.metaProgress || {};
    const run = Neo.activeRun || null;
    const runPlayer = run?.player || null;
    const setField = (key, value) => {
      const el = frame.querySelector(`[data-preview-field="${key}"]`);
      if (el) el.textContent = String(value);
    };

    // Coins & Loop — current run coins if mid-run, else lifetime/meta coins.
    setField('coins', Number(runPlayer?.coins ?? meta.coins ?? 0));
    setField('loop', Number(meta.loopCrystals || 0));

    // Timer / Floor row.
    const floor = Number(run?.floor ?? meta.bestFloor ?? 1);
    setField('floor', floor);
    setField('timer', runPlayer ? (Neo.ui?.timerDisplay?.textContent || '0:00') : '0:00');
    const diffKey = run?.difficulty || meta.selectedDifficulty || Neo.selectedDifficulty;
    setField('difficulty', String(Neo.getDifficultyDef?.(diffKey)?.name || diffKey || 'EASY').toUpperCase());
    const rarity = Neo.getItemRarityCounts?.(runPlayer || { items: {} }) || { white: 0, purple: 0, red: 0, blue: 0, green: 0, black: 0 };
    setField('rarityWhite', rarity.white);
    setField('rarityPurple', rarity.purple);
    setField('rarityRed', rarity.red);
    // Blue (Artificer) / green (Knave) badges only appear once owned — mirror the
    // live HUD's conditional reveal in the preview too. Toggle the badge wrapper,
    // not the inner count span that holds the data-preview-field marker.
    [['rarityBlue', rarity.blue], ['rarityGreen', rarity.green], ['rarityBlack', rarity.black]].forEach(([field, value]) => {
      const el = frame.querySelector(`[data-preview-field="${field}"]`);
      if (!el) return;
      el.textContent = String(value || 0);
      const badge = el.closest('.rarity-count') || el;
      badge.style.display = Number(value || 0) > 0 ? '' : 'none';
    });

    // Objective panel room label.
    const roomLabel = run && Neo.currentRoom ? Neo.getRoomLabel?.(Neo.currentRoom.type) : 'ROOM';
    setField('roomLabel', String(roomLabel || 'ROOM').toUpperCase());

    // Player stats card.
    const charKey = runPlayer?.character || meta.selectedCharacter || Neo.chosenCharacter;
    const charDef = Neo.CHARACTER_DEFS?.[charKey] || Neo.CHARACTER_DEFS?.thorn_knight || {};
    setField('character', String(charDef.name || charKey || 'CHARACTER').toUpperCase());
    if (runPlayer) {
      setField('hp', Neo.formatHpText?.(runPlayer.hp, runPlayer.maxHp) || `${runPlayer.hp}/${runPlayer.maxHp}`);
      setField('level', `Lv.${runPlayer.level || 1}`);
      setField('xp', `${runPlayer.xp || 0}/${runPlayer.xpToNext || 0}`);
    }

    // Pixel icons for the coin/loop canvases (same art as the live HUD).
    if (typeof Neo.drawPixelIcon === 'function') {
      const coinPx = [[2,1],[3,1],[4,1],[1,2],[2,2],[3,2],[4,2],[5,2],[1,3],[2,3],[3,3],[4,3],[5,3],[1,4],[2,4],[3,4],[4,4],[5,4],[2,5],[3,5],[4,5]];
      const loopPx = [[2,1],[3,1],[4,1],[1,2],[5,2],[1,3],[5,3],[1,4],[5,4],[2,5],[3,5],[4,5],[2,2],[4,2],[2,4],[4,4],[3,3]];
      const coinIcon = frame.querySelector('[data-preview-coin-icon]');
      const loopIcon = frame.querySelector('[data-preview-loop-icon]');
      if (coinIcon) Neo.drawPixelIcon(coinIcon, '#ffd15a', coinPx);
      if (loopIcon) Neo.drawPixelIcon(loopIcon, '#83f3ff', loopPx);
    }
    const itemNotifyIcon = frame.querySelector('[data-preview-item-notify-icon]');
    if (itemNotifyIcon && typeof Neo.drawItemToastIcon === 'function') {
      const previewItem = Neo.ITEM_DEFS?.neo_knife || {
        key: 'neo_knife',
        name: 'Neo-Knife',
        rarity: 'knight',
        color: '#f4f6fb',
      };
      Neo.drawItemToastIcon(itemNotifyIcon, previewItem);
    }

    // Status-cue preview icon — use the keen_eye relic so it reads as a "Ready" cue.
    const statusToastIcon = frame.querySelector('[data-preview-status-toast-icon]');
    if (statusToastIcon && typeof Neo.drawItemToastIcon === 'function') {
      const previewRelic = Neo.ITEM_DEFS?.keen_eye || {
        key: 'keen_eye',
        name: 'Keen Eye',
        rarity: 'wizard',
        color: '#9ec6ff',
      };
      Neo.drawItemToastIcon(statusToastIcon, previewRelic);
    }

    // Tool slots — show the live run's equipped tools when present, else placeholders.
    const equipHost = frame.querySelector('[data-preview-equipment]');
    if (equipHost) {
      const keys = getEquipmentSlotKeys();
      const slots = Array.isArray(runPlayer?.equipmentSlots) ? runPlayer.equipmentSlots : [];
      equipHost.querySelectorAll('.equip-slot').forEach((slot, idx) => {
        const itemKey = slots[idx] || '';
        const def = itemKey ? (Neo.itemRegistry?.get?.(itemKey) || Neo.ITEM_DEFS?.[itemKey]) : null;
        slot.classList.toggle('is-empty', !def);
        const keyEl = slot.querySelector('.equip-slot__key');
        if (keyEl) keyEl.textContent = keys[idx] || '';
      });
    }
  }

  document.getElementById('hudLayoutResetBtn')?.addEventListener('click', () => {
    hudElements = defaultHudElements();
    applyHudElements();
    HUD_ELEMENTS.forEach(el => refreshHudElementRow(el.key));
    refreshHudPreviewBoxes();
    save();
  });

  const overlayReturnFocus = new WeakMap();
  function focusOverlay(overlay, closeId) {
    if (!overlayReturnFocus.has(overlay)) overlayReturnFocus.set(overlay, document.activeElement);
    document.getElementById(closeId)?.focus();
  }
  function restoreOverlayFocus(overlay) {
    const previous = overlayReturnFocus.get(overlay);
    overlayReturnFocus.delete(overlay);
    if (previous?.isConnected) previous.focus?.();
  }
  function bindOverlayKeyboard(id, close) {
    document.getElementById(id)?.addEventListener('keydown', event => {
      const overlay = event.currentTarget;
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); close(); return;
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(overlay.querySelectorAll('button, input, select, textarea, a[href], [tabindex]'))
        .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (!first) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    });
  }

  function openHudLayoutEditor() {
    window.Neo?.mountLazyPanel?.('hudPreviewOverlay');
    const overlay = document.getElementById('hudPreviewOverlay');
    if (!overlay) return;
    populateHudPreviewContent();
    // Reveal first so the frame has real layout — refreshHudPreviewBoxes() measures
    // getBoundingClientRect() to derive the preview scale/offset ratios, which read
    // as zero while the overlay is still display:none. Re-render after a frame so
    // the boxes sync to the correct scale on open instead of waiting for a resize.
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    focusOverlay(overlay, 'hudPreviewClose');
    refreshHudPreviewBoxes();
    // Do not auto-solve overlaps here. That routine changes saved offsets and
    // scales, which made the preview silently resize the live HUD just by opening.
    requestAnimationFrame(refreshHudPreviewBoxes);
  }
  document.getElementById('hudLayoutPreviewBtn')?.addEventListener('click', openHudLayoutEditor);
  const hudPreviewClose = () => {
    const overlay = document.getElementById('hudPreviewOverlay');
    if (!overlay) return;
    overlay.classList.add('hidden');
    overlay.setAttribute('aria-hidden', 'true');
    restoreOverlayFocus(overlay);
    // If the tutorial opened this editor as its HUD step, closing ("Done")
    // counts as finishing the step and advances the tutorial.
    if (window.Neo?.tutorialController?.getLiveStepId?.() === 'hud_layout') {
      window.Neo.tutorialController.signal('hud-layout-edit', { via: 'done' });
    }
  };
  // Let the tutorial drive the HUD layout editor as a guided step.
  window.NeoSettings.openHudLayoutEditor = openHudLayoutEditor;
  window.NeoSettings.closeHudLayoutEditor = hudPreviewClose;
  window.NeoSettings.isHudLayoutEditorOpen = () =>
    !document.getElementById('hudPreviewOverlay')?.classList.contains('hidden');
  document.getElementById('hudPreviewClose')?.addEventListener('click', hudPreviewClose);
  bindOverlayKeyboard('hudPreviewOverlay', hudPreviewClose);
  document.getElementById('hudPreviewOverlay')?.addEventListener('click', e => {
    if (e.target.id === 'hudPreviewOverlay') hudPreviewClose();
  });
  window.addEventListener('resize', () => {
    applyHudElements();
    refreshHudPreviewBoxes();
  });
  window.addEventListener('orientationchange', () => {
    applyHudElements();
    if (window.NeoSettings.isHudLayoutEditorOpen()) refreshHudPreviewBoxes();
  });

  // ── Controller mapper / detector overlay ──────────────────────────────────
  // Live diagram that confirms the pad is detected and lights up each physical
  // button as it's pressed, with its current bound action shown beneath. Reads
  // straight from window.NeoGamepad (slot 0 — the first connected pad) while the
  // overlay is open. The overlay counts as a blocking panel, so gamepadControls
  // is already in UI-navigation mode and won't fire game actions while we test.
  const gamepadActionLabel = value => {
    const found = GAMEPAD_ACTIONS.find(([v]) => v === String(value));
    return found ? found[1] : '—';
  };

  function refreshGamepadMapperActions() {
    document.querySelectorAll('[data-gp-act]').forEach(el => {
      const action = gamepadBindings[el.dataset.gpAct] || DEFAULT_GAMEPAD_BINDINGS[el.dataset.gpAct] || 'none';
      el.textContent = action === 'none' ? '' : gamepadActionLabel(action);
    });
  }

  let gamepadMapperRaf = null;
  function pollGamepadMapper() {
    const overlay = document.getElementById('gamepadMapperOverlay');
    if (!overlay || overlay.classList.contains('hidden')) { gamepadMapperRaf = null; return; }

    const pads = window.NeoGamepad || [];
    const slot = Array.prototype.find.call(pads, s => s?.connected) || null;
    const status = document.getElementById('gamepadMapperStatus');
    if (status) {
      if (slot) {
        const standard = slot.mapping === 'standard';
        status.textContent = `Detected: ${slot.id || 'Gamepad'} (${standard ? 'standard mapping' : 'non-standard — using compatibility layout'})`;
        status.classList.add('is-connected');
      } else {
        status.textContent = 'No controller detected. Connect one and press any button.';
        status.classList.remove('is-connected');
      }
    }

    // Light pressed buttons (buttonStates is indexed by standard slot).
    overlay.querySelectorAll('[data-gp-button]').forEach(el => {
      const pressed = !!slot?.buttonStates?.[Number(el.dataset.gpButton)];
      el.classList.toggle('lit', pressed);
    });

    // Nudge the stick hats so the sticks visibly respond.
    const setHat = (sel, x, y) => {
      const hat = overlay.querySelector(`${sel} .gp-stick__hat`);
      if (hat) hat.style.transform = `translate(${(x || 0) * 18}px, ${(y || 0) * 18}px)`;
    };
    setHat('.gp-stick--l', slot?.moveX, slot?.moveY);
    setHat('.gp-stick--r', slot?.aimX, slot?.aimY);

    gamepadMapperRaf = requestAnimationFrame(pollGamepadMapper);
  }

  document.getElementById('gamepadMapperBtn')?.addEventListener('click', () => {
    const overlay = document.getElementById('gamepadMapperOverlay');
    if (!overlay) return;
    refreshGamepadMapperActions();
    overlay.classList.remove('hidden');
    overlay.setAttribute('aria-hidden', 'false');
    focusOverlay(overlay, 'gamepadMapperClose');
    if (!gamepadMapperRaf) gamepadMapperRaf = requestAnimationFrame(pollGamepadMapper);
  });
  const gamepadMapperClose = () => {
    const overlay = document.getElementById('gamepadMapperOverlay');
    if (!overlay) return;
    overlay.classList.add('hidden');
    overlay.setAttribute('aria-hidden', 'true');
    restoreOverlayFocus(overlay);
    if (gamepadMapperRaf) { cancelAnimationFrame(gamepadMapperRaf); gamepadMapperRaf = null; }
  };
  document.getElementById('gamepadMapperClose')?.addEventListener('click', gamepadMapperClose);
  bindOverlayKeyboard('gamepadMapperOverlay', gamepadMapperClose);
  document.getElementById('gamepadMapperOverlay')?.addEventListener('click', e => {
    if (e.target.id === 'gamepadMapperOverlay') gamepadMapperClose();
  });

  function toggleHudElementVisibility(key) {
    if (!hudElements[key]) return;
    hudElements[key].visible = hudElements[key].visible === false;
    applyHudElements();
    refreshHudElementRow(key);
    refreshHudPreviewBoxes();
    save();
  }
  const hudPreviewElement = document.getElementById('hudPreviewElement');
  HUD_ELEMENTS.forEach(el => {
    if (!hudPreviewElement) return;
    const option = document.createElement('option');
    option.value = el.key; option.textContent = el.label;
    hudPreviewElement.appendChild(option);
  });
  hudPreviewElement?.addEventListener('change', refreshHudPreviewBoxes);
  document.getElementById('hudPreviewVisibility')?.addEventListener('click', () => {
    toggleHudElementVisibility(hudPreviewElement?.value);
  });

  function setHudElementOffset(key, x, y) {
    if (!hudElements[key]) return;
    hudElements[key].x = normalizeHudOffset(x);
    hudElements[key].y = normalizeHudOffset(y);
    applyHudElements();
    refreshHudElementRow(key);
    refreshHudPreviewBoxes();
    save();
  }

  function setHudElementScale(key, scale) {
    if (!hudElements[key]) return;
    hudElements[key].scale = normalizeHudScale(scale);
    applyHudElements();
    refreshHudElementRow(key);
    refreshHudPreviewBoxes();
    save();
  }

  function getHudPreviewResizeDirection(key) {
    if (key === 'objectives' || key === 'equipment' || key === 'minimap') return { x: -1, y: 1 };
    if (key === 'stats' || key === 'actions') return { x: 1, y: -1 };
    return { x: 1, y: 1 };
  }

  // Drag a widget directly in the preview to set the same X/Y offsets exposed by
  // the sliders. Drag the corner grip to set scale. Visibility is toggled only via
  // the dedicated eye button (added below), never by clicking the box body.
  let hudPreviewDrag = null;
  let hudPreviewResize = null;
  document.querySelectorAll('.hud-preview-box').forEach(box => {
    if (!box.querySelector('.hud-preview-resize')) {
      const resize = document.createElement('span');
      resize.className = 'hud-preview-resize';
      resize.setAttribute('aria-hidden', 'true');
      box.appendChild(resize);
    }

    // Dedicated visibility toggle: an eye button (with a red strike when hidden).
    // Only this button toggles the element on/off, so dragging or tapping the box
    // body can't accidentally turn a HUD widget off.
    if (!box.querySelector('.hud-preview-eye')) {
      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'hud-preview-eye';
      eye.innerHTML = '<span class="hud-preview-eye__icon" aria-hidden="true"></span>';
      box.appendChild(eye);
      const toggleVisibility = e => {
        e.preventDefault();
        e.stopPropagation();
        toggleHudElementVisibility(box.dataset.preview);
      };
      // Stop pointer events from starting a drag/resize on the box underneath.
      eye.addEventListener('pointerdown', e => e.stopPropagation());
      eye.addEventListener('click', toggleVisibility);
    }

    const resizeHandle = box.querySelector('.hud-preview-resize');
    resizeHandle?.addEventListener('pointerdown', e => {
      const key = box.dataset.preview;
      if (!hudElements[key]) return;
      if (e.button !== undefined && e.button !== 0) return;
      const rect = box.getBoundingClientRect();
      box.setPointerCapture?.(e.pointerId);
      box.classList.add('hud-preview-box--resizing');
      hudPreviewResize = {
        key,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startScale: effectiveHudScale(key),
        direction: getHudPreviewResizeDirection(key),
        startDiagonal: Math.max(32, Math.hypot(rect.width, rect.height)),
        moved: false,
      };
      e.preventDefault();
      e.stopPropagation();
    });

    box.addEventListener('pointerdown', e => {
      if (e.target?.classList?.contains('hud-preview-resize')) return;
      const key = box.dataset.preview;
      const def = HUD_ELEMENTS.find(el => el.key === key);
      if (!hudElements[key] || !def) return;
      if (e.button !== undefined && e.button !== 0) return;
      const entry = hudElements[key] || {};
      box.setPointerCapture?.(e.pointerId);
      box.classList.add('hud-preview-box--dragging');
      hudPreviewDrag = {
        key,
        pointerId: e.pointerId,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startX: normalizeHudOffset(entry.x),
        startY: normalizeHudOffset(entry.y),
        moved: false,
      };
      e.preventDefault();
    });

    box.addEventListener('pointermove', e => {
      if (hudPreviewResize && hudPreviewResize.pointerId === e.pointerId && hudPreviewResize.key === box.dataset.preview) {
        const dx = e.clientX - hudPreviewResize.startClientX;
        const dy = e.clientY - hudPreviewResize.startClientY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) hudPreviewResize.moved = true;
        const dir = hudPreviewResize.direction || { x: 1, y: 1 };
        const drag = (dx * dir.x + dy * dir.y) / Math.SQRT2;
        const nextScale = hudPreviewResize.startScale + (drag / hudPreviewResize.startDiagonal) * hudPreviewResize.startScale;
        setHudElementScale(hudPreviewResize.key, nextScale);
        e.preventDefault();
        return;
      }
      if (!hudPreviewDrag || hudPreviewDrag.pointerId !== e.pointerId || hudPreviewDrag.key !== box.dataset.preview) return;
      const frame = document.getElementById('hudPreviewFrame');
      const ratio = getHudPreviewRatios(frame);
      const dx = ratio.x ? (e.clientX - hudPreviewDrag.startClientX) / ratio.x : 0;
      const dy = ratio.y ? (e.clientY - hudPreviewDrag.startClientY) / ratio.y : 0;
      if (Math.abs(e.clientX - hudPreviewDrag.startClientX) > 3 || Math.abs(e.clientY - hudPreviewDrag.startClientY) > 3) {
        hudPreviewDrag.moved = true;
      }
      setHudElementOffset(hudPreviewDrag.key, hudPreviewDrag.startX + dx, hudPreviewDrag.startY + dy);
      e.preventDefault();
    });

    const endDrag = e => {
      if (hudPreviewResize && hudPreviewResize.pointerId === e.pointerId && hudPreviewResize.key === box.dataset.preview) {
        box.releasePointerCapture?.(e.pointerId);
        box.classList.remove('hud-preview-box--resizing');
        hudPreviewResize = null;
        e.preventDefault();
        return;
      }
      if (!hudPreviewDrag || hudPreviewDrag.pointerId !== e.pointerId || hudPreviewDrag.key !== box.dataset.preview) return;
      box.releasePointerCapture?.(e.pointerId);
      box.classList.remove('hud-preview-box--dragging');
      hudPreviewDrag = null;
      e.preventDefault();
    };
    box.addEventListener('pointerup', endDrag);
    box.addEventListener('pointercancel', endDrag);

  });

  const playTutorialEl = document.getElementById('settingsPlayTutorial');
  if (playTutorialEl) {
    playTutorialEl.addEventListener('click', () => {
      localStorage.setItem(REPLAY_TUTORIAL_KEY, '1');
      document.getElementById('settingsClose')?.click();
      setTimeout(() => document.getElementById('newRunBtn')?.click(), 0);
    });
  }

  // ── Theme save / delete ───────────────────────────────────────────────────────
  document.getElementById('themeSaveBtn').addEventListener('click', () => {
    const nameInput = document.getElementById('themeNameInput');
    const name = (nameInput.value || '').trim();
    if (!name) { nameInput.focus(); return; }
    const slug = name.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    savedThemes[slug] = { name, vars: { ...customThemeVars } };
    activeTheme = slug;
    save();
    refreshThemeUI();
  });

  document.getElementById('themeDeleteBtn').addEventListener('click', () => {
    if (!savedThemes[activeTheme]) return;
    delete savedThemes[activeTheme];
    // Clear the override and fall back to the effective theme: the princess
    // character's theme, or the base look for everyone else.
    activeTheme = '';
    applyEffectiveTheme(window.Neo?.getUiCharacterKey?.());
    save();
    refreshThemeUI();
  });

  const usernameInput = document.getElementById('usernameInput');
  if (usernameInput) {
    const syncUsername = () => {
      if (window.Neo?.metaProgress) {
        usernameInput.value = window.Neo.metaProgress.username || '';
      }
    };
    syncUsername();
    window.addEventListener('neo:meta-loaded', syncUsername);
    usernameInput.addEventListener('input', () => {
      const val = usernameInput.value.trim().slice(0, 24);
      if (window.Neo?.metaProgress) {
        window.Neo.metaProgress.username = val;
        window.Neo.persistMetaSoon?.();
      }
    });
  }

  const birthdayInput = document.getElementById('birthdayInput');
  if (birthdayInput) {
    const syncBirthday = () => {
      if (window.Neo?.metaProgress)
        birthdayInput.value = window.Neo.metaProgress.birthday || '';
    };
    syncBirthday();
    window.addEventListener('neo:meta-loaded', syncBirthday);
    birthdayInput.addEventListener('change', () => {
      if (window.Neo?.metaProgress) {
        window.Neo.metaProgress.birthday = birthdayInput.value || '';
        window.Neo.persistMetaSoon?.();
        window._checkSpecialDaysNow?.();
      }
    });
  }

  // ── Special days + birthday modal ─────────────────────────────
  (function initSpecialDays() {
    const bdModal  = document.getElementById('birthdayModal');
    const bdClose  = document.getElementById('birthdayClose');
    const bdDismiss = document.getElementById('birthdayDismiss');
    const bdMonsters = document.getElementById('birthdayMonsters');
    const banner   = document.getElementById('specialDayBanner');
    const bannerIcon = document.getElementById('specialDayIcon');
    const bannerText = document.getElementById('specialDayText');

    // Hardcoded special days (mirrors server NOTICES for offline use)
    const SPECIAL_DAYS = [
      { id: 'kiah-birthday', type: 'birthday', mmdd: '04-06', title: "Happy Birthday, Kiah!", icon: '🎂', accent: '#f47ebd' },
      { id: 'christmas',     type: 'holiday',  mmdd: '12-25', title: "Merry Christmas!",      icon: '🎄', accent: '#4caf50' },
      { id: 'festival-of-lights', type: 'holiday', mmdd: '12-01', mmddEnd: '12-08', title: "Festival of Lights", icon: '🕎', accent: '#4fc3f7' },
    ];

    function todayMmdd() {
      const d = new Date();
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      return `${mm}-${dd}`;
    }

    function mmddToNum(s) { const [m, d] = s.split('-'); return Number(m) * 100 + Number(d); }

    function matchesDay(entry) {
      const today = mmddToNum(todayMmdd());
      const start = mmddToNum(entry.mmdd);
      const end   = entry.mmddEnd ? mmddToNum(entry.mmddEnd) : start;
      return today >= start && today <= end;
    }

    function isUserBirthday(storedValue) {
      if (!storedValue) return false;
      const [, mm, dd] = storedValue.split('-');
      return `${String(mm).padStart(2,'0')}-${String(dd).padStart(2,'0')}` === todayMmdd();
    }

    // Birthday modal monsters
    const MONSTER_KEYS = ['hunter','cult_follower','cult_mage','sniper','knave','charger','laser','golem','bulk_golem','queen_cult','artificer_knave','antony_blemmye','handsome_devil','god'];
    const MONSTER_NAMES = { hunter:'Hunter', cult_follower:'Cultist', cult_mage:'Mage', sniper:'Sniper', knave:'Knave', charger:'Charger', laser:'Laser', golem:'Golem', bulk_golem:'Bulk Golem', queen_cult:'Queen', artificer_knave:'Artificer', antony_blemmye:'Antony', handsome_devil:'Devil', god:'GOD' };

    function populateMonsters() {
      if (!bdMonsters || bdMonsters.childElementCount > 0) return;
      MONSTER_KEYS.forEach(key => {
        const wrap = document.createElement('div');
        wrap.className = 'bd-monster';
        const cv = document.createElement('canvas');
        cv.width = 48; cv.height = 48;
        cv.className = 'bd-monster__canvas';
        const label = document.createElement('span');
        label.className = 'bd-monster__name';
        label.textContent = MONSTER_NAMES[key] || key;
        wrap.appendChild(cv);
        wrap.appendChild(label);
        bdMonsters.appendChild(wrap);
        if (window.Neo?.drawSpriteToCanvas) window.Neo.drawSpriteToCanvas(cv, key, 48);
      });
    }

    function openBirthdayModal() {
      if (!bdModal) return;
      populateMonsters();
      bdModal.classList.remove('hidden');
      bdModal.setAttribute('aria-hidden', 'false');
    }

    function closeBirthdayModal() {
      if (!bdModal) return;
      bdModal.classList.add('hidden');
      bdModal.setAttribute('aria-hidden', 'true');
    }

    bdClose?.addEventListener('click', closeBirthdayModal);
    bdDismiss?.addEventListener('click', closeBirthdayModal);
    bdModal?.addEventListener('click', e => { if (e.target === bdModal) closeBirthdayModal(); });

    function showBanner(entry, label) {
      if (!banner) return;
      banner.style.setProperty('--special-day-accent', entry.accent || '#a8c8ff');
      if (bannerIcon) bannerIcon.textContent = entry.icon || '★';
      if (bannerText) bannerText.textContent = label;
      banner.classList.remove('hidden');
    }

    let checked = false;
    function checkAndShow(force = false) {
      if (checked && !force) return;
      checked = true;
      const meta = window.Neo?.metaProgress;

      // User's own birthday
      if (isUserBirthday(meta?.birthday)) {
        const name = meta?.username?.trim();
        openBirthdayModal();
        showBanner(
          { icon: '🎂', accent: '#ffd700' },
          name ? `HAPPY BIRTHDAY, ${name.toUpperCase()}!` : 'HAPPY BIRTHDAY, DUNGEON GOD!'
        );
        return;
      }

      // Global special days
      for (const entry of SPECIAL_DAYS) {
        if (matchesDay(entry)) {
          showBanner(entry, entry.title.toUpperCase());
          return;
        }
      }
    }

    window.addEventListener('neo:meta-loaded', checkAndShow);
    if (window.Neo?.metaProgress) checkAndShow();
    window._checkSpecialDaysNow = () => checkAndShow(true);
  })();

  // ── Blog / notices panel ───────────────────────────────────────
  (function initBlogPanel() {
    const SERVER = window.NEO_SERVER_URL || 'https://neonyke.davidkozdra.workers.dev/api';
    const blogList = document.getElementById('rhBlogList');
    let loaded = false;

    function renderNotices(notices) {
      if (!blogList) return;
      if (!notices || notices.length === 0) {
        blogList.innerHTML = '<p class="rh-blog-empty">No posts yet.</p>';
        return;
      }
      // Separate special days from updates/events
      const today = (() => { const d = new Date(); return (d.getMonth()+1)*100 + d.getDate(); })();
      const active = notices.filter(n => {
        if (!n.mmdd) return true; // blog posts always show
        const s = n.mmdd.split('-'); const start = Number(s[0])*100+Number(s[1]);
        if (n.mmddEnd) { const e = n.mmddEnd.split('-'); const end = Number(e[0])*100+Number(e[1]); return today >= start && today <= end; }
        return today === start;
      });
      const rest = notices.filter(n => !n.mmdd);
      const toShow = [...active, ...rest.filter(n => !active.includes(n))];

      blogList.innerHTML = toShow.map(n => `
        <div class="rh-blog-card" style="--blog-accent:${n.accent || '#a8c8ff'}">
          <div class="rh-blog-card__head">
            <span class="rh-blog-card__title">${n.title}</span>
            ${n.date ? `<span class="rh-blog-card__date">${n.date}</span>` : ''}
          </div>
          <p class="rh-blog-card__body">${n.body || ''}</p>
        </div>
      `).join('');
    }

    function loadBlog() {
      if (loaded) return;
      loaded = true;
      if (!blogList) return;
      blogList.innerHTML = '<p class="rh-blog-empty">Loading…</p>';
      fetch(`${SERVER}/notices`, { signal: AbortSignal.timeout(4000) })
        .then(r => r.ok ? r.json() : Promise.reject(r.status))
        .then(data => renderNotices(data.notices || []))
        .catch(() => {
          blogList.innerHTML = '<p class="rh-blog-empty">Could not load updates (server offline?).</p>';
        });
    }

    // Load when blog tab is clicked
    window.addEventListener('neo:blog-tab-opened', loadBlog);
    window._loadBlogPanel = loadBlog;
  })();

  document.getElementById('dataExport').addEventListener('click', async () => {
    if (!window.NeoDataAdapter) { alert('Data system not ready.'); return; }
    const data = await window.NeoDataAdapter.exportAll();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `neonyke-save-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  document.getElementById('dataImport').addEventListener('click', () => {
    document.getElementById('dataImportFile').click();
  });

  document.getElementById('dataImportFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!window.NeoDataAdapter) { alert('Data system not ready.'); return; }
      await window.NeoDataAdapter.importAll(data);
      window.location.reload();
    } catch {
      alert('Invalid save file.');
    }
    e.target.value = '';
  });

  document.getElementById('dataDelete').addEventListener('click', async () => {
    if (!confirm('Delete ALL save data? This cannot be undone.')) return;
    const button = document.getElementById('dataDelete');
    if (button) {
      button.disabled = true;
      button.textContent = 'Deleting...';
    }
    try {
      if (!window.NeoDataAdapter) throw new Error('Data system not ready.');
      await window.NeoDataAdapter.deleteAll();
      window.location.reload();
    } catch (error) {
      console.error('Failed to delete save data', error);
      alert('Could not delete all save data. Check the console for details.');
      if (button) {
        button.disabled = false;
        button.textContent = 'Delete';
      }
    }
  });
})();
