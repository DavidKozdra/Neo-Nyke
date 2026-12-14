#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';

const args = process.argv.slice(2);
const baseUrl = (args[0] || 'http://127.0.0.1:5184').replace(/\/$/, '');
const outputDir = path.resolve(args[1] || '/tmp/neonyke-project-e2e');
const deviceArg = args.find(arg => arg.startsWith('--device='))?.split('=')[1];
const devices = deviceArg ? [deviceArg] : ['desktop', 'mobile'];
const checksArg = args.find(arg => arg.startsWith('--checks='))?.split('=')[1];
const selectedChecks = checksArg?.split(',');
if (selectedChecks?.some(name => !['tools','credits','unlocked','gameplay','language','extras','services'].includes(name))) throw new Error('Unknown check group');
await fs.mkdir(outputDir, { recursive: true });
const report = { baseUrl, selectedChecks: selectedChecks || 'all', devices, startedAt: new Date().toISOString(), states: [], checks: [], errors: [] };
const browser = await chromium.launch({ headless: true });
const save = () => fs.writeFile(path.join(outputDir, 'report.json'), JSON.stringify(report, null, 2));
try {
  for (const device of devices) {
    const context = await browser.newContext({ viewport: device === 'mobile' ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      isMobile: device === 'mobile', hasTouch: device === 'mobile', serviceWorkers: 'block', acceptDownloads: true });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => report.errors.push({ device, url: page.url(), message: error.message }));
    const check = async (name, run) => {
      if (selectedChecks && !selectedChecks.some(group => group === 'tools' ? name.endsWith(' page') : name.startsWith(group))) return;
      try { const evidence = await run(); report.checks.push({ device, name, passed: true, evidence }); }
      catch (error) {
        report.checks.push({ device, name, passed: false, error: error.message });
        console.error(`FAIL ${device}/${name}: ${error.message}`);
        await page.screenshot({ path: path.join(outputDir, `${device}-${name.replace(/[^a-z0-9]+/gi,'-')}-failure.png`) }).catch(() => {});
      }
      await save();
    };
    const dismissOrientation = async () => {
      const dismiss = page.locator('#orientationPrompt:not(.hidden) [data-orientation-action="continue"]');
      if (await dismiss.isVisible()) await dismiss.click();
    };
    const home = async () => {
      await page.goto(`${baseUrl}/index.html`);
      await page.waitForFunction(() => globalThis.Neo?.gameState === 'menu' && !document.querySelector('#bootLoading'));
      await dismissOrientation();
    };
    const audit = async name => {
      await page.evaluate(() => document.fonts.ready);
      // Capture the opened UI after finite entrance transitions settle. Keep
      // normal animation enabled, and never wait on looping canvas/title FX.
      await page.evaluate(() => Promise.all(document.getAnimations()
        .filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map(animation => animation.finished.catch(() => {}))));
      const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze();
      const layout = await page.evaluate(() => ({ width: innerWidth, documentWidth: document.documentElement.scrollWidth,
        focus: document.activeElement?.id, title: document.title }));
      report.states.push({ device, name, url: page.url(), layout,
        violations: result.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, helpUrl: v.helpUrl,
          nodes: v.nodes.map(n => ({ target: n.target, html: n.html, failureSummary: n.failureSummary })) })),
        incomplete: result.incomplete.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) })) });
      console.log(`${device}/${name}: ${result.violations.length} accessibility rules failing`);
      await save();
    };
    const practice = async () => {
      await home();
      await page.locator('#altModesBtn').click();
      await page.locator('.altmodes-tab[data-tab="testing"]').click();
      await page.locator('#altModePracticeBtn').click();
      await dismissOrientation();
      await page.locator('#choose [data-char="thorn_knight"]').click();
      await page.locator('#go').click();
      await page.waitForFunction(() => Neo.gameState === 'play' && Neo.player && !Neo.isOverlayBlockingInput());
    };
    await check('home', async () => { await home(); await audit('home'); });
    await check('legacy redirect', async () => {
      await page.goto(`${baseUrl}/game.html`);
      await page.waitForURL(/(?:index\.html|\/)$/);
      await page.waitForFunction(() => globalThis.Neo?.gameState === 'menu' && !document.querySelector('#bootLoading'));
      assert.ok(!page.url().endsWith('/game.html'));
    });
    await check('all settings tabs', async () => {
      await home(); await page.locator('#settingsBtn').click();
      assert.equal(await page.locator('#settingsClose').evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Shift+Tab');
      assert.equal(await page.evaluate(() => document.querySelector('#settingsModal').contains(document.activeElement)), true);
      for (const tab of ['controls','gameplay','volume','language','theme','hud','access','data']) {
        await page.locator(`.stab[data-tab="${tab}"]`).click();
        await page.locator(`#stab-${tab}`).waitFor({ state: 'visible' });
        await audit(`settings-${tab}`);
      }
      await page.locator('#settingsClose').click();
      await page.locator('#settingsModal').waitFor({ state: 'hidden' });
      assert.equal(await page.locator('#settingsBtn').evaluate(el => el === document.activeElement), true);
    });
    await check('archive and codex tabs', async () => {
      await home(); await page.locator('#runHistoryBtn').click();
      for (const view of ['runs','achievements','profile','info','blog']) {
        await page.locator(`.rh-view-tab[data-view="${view}"]`).click();
        if (view === 'runs') {
          await page.locator('.rh-tab[data-tab="stats"]').focus();
          await page.keyboard.press('ArrowRight');
          assert.equal(await page.locator('.rh-tab[data-tab="items"]').getAttribute('aria-selected'), 'true');
        }
        await audit(`archive-${view}`);
        if (view === 'info') {
          for (const tab of await page.locator('.rh-info-tab').all()) {
            const name = await tab.getAttribute('data-info-tab');
            await tab.click(); await audit(`codex-${name}`);
          }
        }
      }
    });
    await check('alternate modes and multiplayer lobby', async () => {
      await home(); await page.locator('#altModesBtn').click();
      for (const tab of ['challenges','multiplayer','testing','online']) {
        await page.locator(`.altmodes-tab[data-tab="${tab}"]`).click();
        await audit(`modes-${tab}`);
      }
      await page.locator('#multiplayerBtn').click();
      await page.locator('#multiplayerPanel').waitFor({ state: 'visible' });
      await audit('multiplayer-lobby');
    });
    await check('credits gallery and jukebox', async () => {
      await home(); await page.locator('#creditsBtn').click(); await audit('credits');
      await page.locator('#creditsGalleryBtn').click();
      for (const id of ['galleryAllTab','galleryScenesTab','galleryTauntsTab','galleryRivalsTab']) {
        await page.locator(`#${id}`).click(); await audit(id);
      }
      await page.locator('#galleryClose').click();
      await page.locator('#creditsJukeboxBtn').click(); await audit('jukebox');
      await page.locator('#jukeboxClose').click(); await page.locator('#creditsClose').click();
    });
    await check('character selection', async () => {
      await home(); await page.locator('#newRunBtn').click(); await dismissOrientation();
      await page.locator('#charSelect').waitFor({ state: 'visible' }); await audit('character-select');
      await page.locator('#charBackBtn').click();
      await page.locator('#start').waitFor({ state: 'visible' });
    });
    await check('language switching', async () => {
      await home();
      const labels = await page.evaluate(async () => {
        const en = await fetch('assets/i18n/en.json').then(r => r.json());
        const es = await fetch('assets/i18n/es.json').then(r => r.json());
        return { en: en['menu.settings'], es: es['menu.settings'] };
      });
      await page.locator('#settingsBtn').click();
      await page.locator('.stab[data-tab="language"]').click();
      const select = page.locator('#stab-language select');
      await select.selectOption('es');
      await page.waitForFunction(text => document.querySelector('#settingsBtn').textContent === text, labels.es);
      await audit('settings-language-spanish');
      await select.selectOption('en');
      await page.waitForFunction(text => document.querySelector('#settingsBtn').textContent === text, labels.en);
      await page.locator('#settingsClose').click();
    });
    await check('unlocked sandbox configuration', async () => {
      await home();
      await page.locator('#altModesBtn').click();
      await page.locator('.altmodes-tab[data-tab="testing"]').click();
      await page.locator('#altModeSandboxConfigBtn').click();
      await page.locator('#sandboxPanel').waitFor({ state: 'visible' });
      for (const tab of ['rules','loadout','gear','pools']) {
        await page.locator(`[data-sbox-tab="${tab}"]`).click();
        await audit(`sandbox-${tab}`);
      }
      await page.locator('[data-sbox-tab="loadout"]').click();
      const option = page.locator('[data-sbox-move-option]:not([data-sbox-move-option=""])').first();
      const key = await option.getAttribute('data-sbox-move-option');
      const slot = await option.getAttribute('data-sbox-move-option-slot');
      await option.click();
      assert.equal(await page.evaluate(slot => Neo.sandboxSettings.moveLoadout[slot], slot), key);
      await page.locator('#sandboxSaveClose').click();
      await page.locator('#altModeSandboxConfigBtn').click();
      assert.equal(await option.getAttribute('aria-pressed'), 'true');
      await page.locator('#sandboxSaveClose').click();
      return { selectedMove: key, slot, reopened: true };
    });
    await check('unlocked custom character builder', async () => {
      await home();
      // Fixture unlocks the completed-game surface; all edits use real controls.
      await page.evaluate(() => { Neo.metaProgress.gameBeaten = true; Neo.refreshMenuState(); });
      await page.locator('#newRunBtn').click(); await dismissOrientation();
      await page.locator('[data-add-custom-character]').click();
      await page.locator('#customCharacterPanel').waitFor({ state: 'visible' });
      await audit('custom-identity');
      await page.locator('#customCharacterName').fill('Audit Hero');
      await page.locator('#customCharacterName').press('Tab');
      await page.locator('#customBuilderNext').click();
      await audit('custom-loadout');
      const weapon = page.locator('[data-custom-weapon-option]').first();
      const key = await weapon.getAttribute('data-custom-weapon-option');
      await weapon.click();
      assert.equal(await weapon.getAttribute('aria-pressed'), 'true');
      await page.locator('#customBuilderNext').click();
      await audit('custom-sprite');
      await page.locator('#customSpriteColor').fill('#00ff00');
      await page.locator('#customSpriteCanvas').click({ position: { x: 12, y: 12 } });
      await page.locator('#customSpriteUndo').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#customSpriteUndo').isEnabled(), true);
      await page.locator('#customSpriteUndo').click();
      await page.locator('#customCharacterSaveClose').click();
      await page.locator('#customCharacterPanel').waitFor({ state: 'hidden' });
      const saved = await page.evaluate(() => Neo.getCustomCharacterSettings(Neo.chosenCharacter));
      assert.equal(saved.name, 'Audit Hero');
      assert.equal(saved.weaponLoadout.weapon, key);
      return { fixture: 'gameBeaten', name: saved.name, weapon: key, spriteEditUndo: true };
    });
    await check('gameplay movement pause and inventory', async () => {
      await practice();
      const before = await page.evaluate(() => ({ x: Neo.player.x, y: Neo.player.y }));
      await page.keyboard.down('d');
      await page.waitForFunction(pos => Math.hypot(Neo.player.x-pos.x, Neo.player.y-pos.y) > 8, before);
      await page.keyboard.up('d');
      await audit('gameplay-hud');
      await page.keyboard.press('Escape');
      await page.locator('#pause').waitFor({ state: 'visible' });
      await audit('gameplay-pause');
      await page.locator('#pauseResume').click();
      await page.waitForFunction(() => Neo.gameState === 'play');
      await page.keyboard.press('i');
      await page.locator('#invPanel').waitFor({ state: 'visible' });
      for (const tab of ['stats','items','weapons','equipped','allies','rivals']) {
        await page.locator(`[data-inv-tab="${tab}"]`).click();
        await audit(`inventory-${tab}`);
      }
      await page.locator('#invClose').click();
      await page.waitForFunction(() => Neo.gameState === 'play');
      return { input: 'keyboard', movement: true, pauseResume: true, inventoryTabs: 6 };
    });
    await check('gameplay shop and forge services', async () => {
      await practice();
      // Reach services deterministically; opening, tabs and payment remain real.
      await page.evaluate(() => { Neo.currentRoom.type = 'shop'; Neo.player.coins = 10000; });
      await page.keyboard.press('e');
      await page.locator('#shopPanel').waitFor({ state: 'visible' });
      await audit('service-shop');
      await page.locator('#shopClose').click();
      await page.evaluate(() => { Neo.currentRoom.type = 'anvil'; });
      await page.keyboard.press('e');
      await page.locator('#anvilPanel').waitFor({ state: 'visible' });
      await audit('service-forge-weapons');
      await page.locator('[data-anvil-tab="moves"]').click();
      await audit('service-forge-moves');
      await page.locator('[data-anvil-tab="weapons"]').click();
      await page.locator('#anvilPanel .anvil-item-btn[data-item-type="weapon"]:visible').first().click();
      const before = await page.evaluate(() => ({ coins: Neo.player.coins, upgrades: Neo.player.forgeUpgradesApplied || 0 }));
      await page.locator('#anvilPanel [data-dir="1"]:enabled').first().click();
      await page.locator('#anvilConfirm').click();
      await page.waitForFunction(old => (Neo.player.forgeUpgradesApplied || 0) > old.upgrades && Neo.player.coins < old.coins, before);
      return { fixture: 'service room types and currency', paidUpgrade: true };
    });
    await check('gameplay results and replay', async () => {
      await practice();
      await page.evaluate(() => { Neo.player.hp = 0; Neo.die(); });
      await page.locator('#dead').waitFor({ state: 'visible' });
      await audit('results-defeat');
      await page.locator('[data-dead-action="retry-current"]').click();
      await page.waitForFunction(() => Neo.gameState === 'play');
      await page.evaluate(() => Neo.win());
      await page.locator('#win').waitFor({ state: 'visible' });
      await audit('results-victory');
      await page.locator('[data-win-action="menu"]').click();
      await page.locator('#start').waitFor({ state: 'visible' });
      return { fixture: 'defeat and victory triggers in practice', retry: true, mainMenu: true };
    });
    await check('extras HUD layout and controller mapper', async () => {
      await home(); await page.locator('#settingsBtn').click();
      await page.locator('.stab[data-tab="hud"]').click();
      await page.locator('#hudLayoutPreviewBtn').click();
      await page.locator('#hudPreviewOverlay').waitFor({ state:'visible' });
      assert.equal(await page.locator('#hudPreviewClose').evaluate(el=>el === document.activeElement), true);
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(()=>document.querySelector('#hudPreviewOverlay').contains(document.activeElement)), true);
      await audit('hud-layout-editor');
      const widget = page.locator('[data-preview="coins"]');
      const before = await widget.boundingBox();
      await page.mouse.move(before.x+before.width/2, before.y+before.height/2);
      await page.mouse.down();
      await page.mouse.move(before.x+before.width/2+20, before.y+before.height/2+20, { steps:5 });
      await page.mouse.up();
      const after = await widget.boundingBox();
      assert.ok(Math.hypot(after.x-before.x,after.y-before.y) > 5, 'HUD widget must move when dragged');
      if (await page.locator('#hudPreviewControls').isVisible()) {
        await page.locator('#hudPreviewElement').selectOption('coins');
        await page.locator('#hudPreviewVisibility').click();
        assert.equal(await page.locator('#hudPreviewVisibility').getAttribute('aria-pressed'), 'false');
        await page.locator('#hudPreviewVisibility').click();
        assert.equal(await page.locator('#hudPreviewVisibility').getAttribute('aria-pressed'), 'true');
      }
      await page.screenshot({ path:path.join(outputDir, `${device}-hud-preview.png`) });
      await page.locator('#hudPreviewClose').click();
      assert.equal(await page.locator('#hudLayoutPreviewBtn').evaluate(el=>el === document.activeElement), true);
      await page.locator('#hudLayoutResetBtn').click();
      await page.locator('.stab[data-tab="controls"]').click();
      await page.locator('#gamepadMapperBtn').click();
      await page.locator('#gamepadMapperOverlay').waitFor({ state:'visible' });
      await audit('controller-mapper');
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('#gamepadMapperClose').evaluate(el=>el === document.activeElement), true);
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#settingsModal').isVisible(), true);
      assert.equal(await page.locator('#gamepadMapperBtn').evaluate(el=>el === document.activeElement), true);
      return { hudDrag: true, controller: 'UI only; no physical controller attached' };
    });
    await check('extras save export and import', async () => {
      await home();
      await page.evaluate(async () => { Neo.metaProgress.loopCrystals = 37; await Neo.saveStore.put('meta', Neo.metaProgress); });
      await page.locator('#settingsBtn').click();
      await page.locator('.stab[data-tab="data"]').click();
      const pending = page.waitForEvent('download');
      await page.locator('#dataExport').click();
      const download = await pending;
      const filename = path.join(outputDir, `${device}-save.json`);
      await download.saveAs(filename);
      const exported = JSON.parse(await fs.readFile(filename, 'utf8'));
      assert.equal(exported.format, 'neonyke-client-data');
      assert.equal(exported.meta.loopCrystals, 37);
      await page.evaluate(async () => { Neo.metaProgress.loopCrystals = 0; await Neo.saveStore.put('meta', Neo.metaProgress); });
      const navigation = page.waitForEvent('domcontentloaded');
      await page.locator('#dataImportFile').setInputFiles(filename);
      await navigation;
      await page.waitForFunction(() => Neo.gameState === 'menu' && !document.querySelector('#bootLoading'));
      assert.equal(await page.evaluate(() => Neo.metaProgress.loopCrystals), 37);
      return { fixture: '37 loop crystals in isolated test storage', exportVersion: exported.version, restored:true };
    });
    await check('extras modifiers and architect editor', async () => {
      await home();
      await page.evaluate(() => { Neo.metaProgress.loopCrystals = 10000; Neo.refreshMenuState(); });
      await page.locator('#newRunBtn').click(); await dismissOrientation();
      await page.locator('#challengeToggle').click();
      for (const tab of ['challenges','chaos','legacy']) {
        await page.locator(`[data-mods-tab="${tab}"]`).click();
        await audit(`modifiers-${tab}`);
      }
      await page.locator('[data-mods-tab="chaos"]').click();
      await page.locator('[data-chaos="authored_first_floor"]').click();
      // A purchase and activation are distinct actions in this menu.
      if (!await page.locator('#architectEditor').isVisible()) await page.locator('[data-chaos="authored_first_floor"]').click();
      await page.locator('#architectEditor').waitFor({ state:'visible' });
      await audit('architect-editor');
      await page.locator('#challengeClose').click();
      return { fixture:'loop crystals', architectUnlocked:true };
    });
    await check('services special room panels', async () => {
      await practice();
      const types = await page.evaluate(() => Object.keys(Neo.SPECIAL_ROOM_DEFS));
      for (const type of types) {
        // Each fixture starts a fresh practice player and room, then uses the
        // production panel renderer. This covers all service presentations.
        await page.evaluate(type => {
          Neo.startPractice();
          Neo.currentRoom.type = type;
          Neo.player.coins = 10000;
          Neo.player.items = { neo_knife:2 };
          Neo.prepareSpecialRoom(Neo.currentRoom);
          Neo.setSpecialRoomPanelOpen(true);
        }, type);
        await page.locator('#specialRoomPanel').waitFor({ state:'visible' });
        await audit(`special-room-${type}`);
        await page.locator('#specialRoomClose').click();
      }
      return { fixture:'service types, resources and panel opening', types, interaction:'real close controls; choice outcomes covered separately' };
    });
    for (const [name, file] of Object.entries({ sprites:'editor', portraits:'portraitEditor', particles:'particleLab', cover:'coverEditor', artwork:'itchEditor' })) {
      await check(`${name} page`, async () => {
        const response = await page.goto(`${baseUrl}/tools/${file}.html`);
        assert.equal(response.status(), 200);
        if (name === 'sprites') {
          await page.frameLocator('iframe').locator('#spriteEditorPanel:not(.hidden)').waitFor({ state: 'visible' });
        } else if (name === 'portraits') await page.locator('#characters button').first().waitFor();
        else if (name === 'particles') await page.locator('#typeList button').first().waitFor();
        else await page.locator('#layers button, #layerList button, #layers .layer, #layerList .layer').first().waitFor();
        await audit(name);
        await page.screenshot({ path: path.join(outputDir, `${name}-${device}.png`), fullPage: true });
        if (name !== 'sprites') {
          const canvas = page.locator({ portraits:'#portrait', particles:'#stageCanvas', cover:'#cover', artwork:'#editorCanvas' }[name]);
          const box = await canvas.boundingBox();
          assert.ok(box && box.width >= 200 && box.height >= 150, `${name} preview must remain usable: ${JSON.stringify(box)}`);
          if (name === 'cover') {
            const viewport = page.viewportSize();
            await page.setViewportSize({ width: viewport.width - 10, height: viewport.height });
            await page.waitForFunction(() => {
              const canvas = document.querySelector('#cover');
              const data = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
              let opaque = 0;
              for (let i=3;i<data.length;i+=4) if (data[i]) opaque++;
              return opaque > canvas.width * canvas.height * .9;
            });
            await page.setViewportSize(viewport);
          }
          const clipped = await page.locator('header button, header a, aside button, aside input, aside select').evaluateAll(elements =>
            elements.filter(el => el.getClientRects().length).filter(el => {
              const r=el.getBoundingClientRect(); return r.left < -1 || r.right > innerWidth+1;
            }).map(el => el.id || el.textContent.trim().slice(0,50)));
          assert.deepEqual(clipped, [], 'Tool controls must fit the viewport');
        }
        const exportButton = { portraits:'#exportCurrent', cover:'#export', artwork:'#exportBtn' }[name];
        if (exportButton) {
          const pending = page.waitForEvent('download');
          await page.locator(exportButton).click();
          const download = await pending;
          const filename = path.join(outputDir, `${name}-${device}-export.png`);
          await download.saveAs(filename);
          const bytes = await fs.readFile(filename);
          assert.equal(bytes.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
          assert.ok(bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0);
        }
        if (name === 'particles') {
          await page.locator('#pauseBtn').click();
          await page.locator('#clearBtn').click();
          await page.locator('#burstBtn').click();
          await page.waitForFunction(() => Number(document.querySelector('#statCount').textContent) >= 25);
        }
      });
    }
    await context.close();
  }
} finally {
  await browser.close(); report.finishedAt = new Date().toISOString(); await save();
}
const functionalFailures = report.checks.filter(check => !check.passed);
console.log(JSON.stringify({ checks: report.checks.length, functionalFailures: functionalFailures.length,
  states: report.states.length, accessibilityFailures: report.states.reduce((sum,s) => sum+s.violations.length,0), errors: report.errors.length }));
if (functionalFailures.length || report.errors.length || report.states.some(state => state.violations.length)) process.exitCode = 1;
