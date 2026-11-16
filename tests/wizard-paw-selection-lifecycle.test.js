const fs = require('node:fs');
const path = require('node:path');
const acquisition = require('../js/simulation/SharedAcquisitionSystem');

const source = fs.readFileSync(path.join(__dirname, '../js/game/player.js'), 'utf8');
function declaration(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`Missing function ${name}`);
  const body = source.indexOf(') {', start) + 2;
  let depth = 0;
  for (let end = body; end < source.length; end++) {
    if (source[end] === '{') depth++;
    if (source[end] === '}' && --depth === 0) return source.slice(start, end + 1);
  }
  throw new Error(`Unclosed function ${name}`);
}

function harness(networked = false, pending = 1) {
  let modalOpen = true;
  const Neo = {
    player: { x: 100, y: 100, hp: 80, maxHp: 100, attackPower: 10, wizardPawPendingCount: pending },
    gameState: 'play',
    wizardPawSelection: { picks: ['maxHp', 'attackPower'] },
    multiplayerGameView: { active: networked },
    gameSession: { sendGameCommand: jest.fn() },
    isWizardPawOpen: () => modalOpen,
    setWizardPawModalOpen: jest.fn(open => { modalOpen = open; }),
    spawnParticle: jest.fn(),
    markInventoryPanelDirty: jest.fn(),
    renderInventoryPanel: jest.fn(),
    updateHud: jest.fn(),
    scheduleRunSave: jest.fn(),
  };
  const names = ['beginWizardPawModal', 'getPendingUiItemCount', 'requestPanelItemSelection', 'confirmWizardPawSelection'];
  const api = new Function('Neo', 'globalThis', 'renderWizardPawPanel',
    `${names.map(declaration).join('\n')}; return { requestPanelItemSelection, confirmWizardPawSelection };`,
  )(Neo, { NeoNyke: { simulation: acquisition } }, jest.fn());
  return { Neo, isModalOpen: () => modalOpen, ...api };
}

describe('browser Wizard Paw selection lifecycle', () => {
  test('multiplayer confirmation closes the choice while waiting for authoritative pending counts', () => {
    const h = harness(true);
    h.confirmWizardPawSelection();

    expect(h.Neo.gameSession.sendGameCommand).toHaveBeenCalledWith('WIZARD_PAW_SELECT', {
      picks: ['maxHp', 'attackPower'],
    });
    expect(h.Neo.player.wizardPawPendingCount).toBe(1);
    expect(h.Neo.player.attackPower).toBe(10);
    expect(h.Neo.wizardPawSelection).toBeNull();
    expect(h.isModalOpen()).toBe(false);

    h.Neo.player.wizardPawPendingCount = 0;
    expect(h.requestPanelItemSelection()).toBe(false);
    expect(h.isModalOpen()).toBe(false);
  });

  test('local confirmation applies the reward and presents the next owed paw', () => {
    const h = harness(false, 2);
    h.confirmWizardPawSelection();

    expect(h.Neo.player).toEqual(expect.objectContaining({
      hp: 120, maxHp: 150, attackPower: 15, wizardPawPendingCount: 1,
    }));
    expect(h.Neo.wizardPawSelection.picks).toEqual([]);
    expect(h.isModalOpen()).toBe(true);
  });
});
