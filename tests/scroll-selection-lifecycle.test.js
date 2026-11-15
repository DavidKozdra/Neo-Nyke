const fs = require('node:fs');
const path = require('node:path');
const acquisition = require('../js/simulation/SharedAcquisitionSystem');
const { ITEM_DEFS } = require('../js/simulation/SharedItemDefinitions');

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

function harness(scrollKey = 'scroll_ego', networked = false) {
  const nextSelection = jest.fn();
  const Neo = {
    player: {
      x: 100, y: 100,
      items: { [scrollKey]: 2 },
      scrollPendingQueue: [scrollKey, 'scroll_abundance', scrollKey],
    },
    ITEM_DEFS,
    ITEM_KEYS: Object.keys(ITEM_DEFS),
    floor: 3,
    rng: () => 0.5,
    scrollControlSelection: { scrollKey, phase: 'main', picks: [], fromKeys: [], query: '' },
    multiplayerGameView: { active: networked },
    gameSession: { sendGameCommand: jest.fn() },
    spawnParticle: jest.fn(),
    setScrollControlModalOpen: jest.fn(),
  };
  const names = [
    'getScrollChoiceItems', 'createScrollPoolWeightChoiceKeys', 'getScrollPoolWeightChoices',
    'getScrollChoiceRarity', 'getScrollControlConfig', 'dequeueScrollSelection',
    'confirmScrollControlSelection', 'cancelScrollControlSelection',
  ];
  const api = new Function('Neo', 'globalThis', 'SCROLL_KEYS', 'requestPanelItemSelection', 'renderScrollControlPanel',
    `${names.map(declaration).join('\n')}; return { ${names.join(', ')} };`,
  )(Neo, { NeoNyke: { simulation: acquisition } }, acquisition.SCROLL_KEYS, nextSelection, jest.fn());
  return { Neo, nextSelection, ...api };
}

describe('browser scroll selection lifecycle', () => {
  test.each([...acquisition.SCROLL_KEYS])('dismissing %s consumes exactly one copy and one queued choice', scrollKey => {
    const h = harness(scrollKey);
    h.cancelScrollControlSelection();

    expect(h.Neo.player.items[scrollKey]).toBe(1);
    expect(h.Neo.player.scrollPendingQueue).toEqual(['scroll_abundance', scrollKey]);
    expect(h.Neo.player.scrollUseSerial).toBe(1);
    expect(h.Neo.player.scrollEgoFloor).toBeUndefined();
    expect(h.Neo.scrollControlSelection).toBeNull();
    expect(h.nextSelection).toHaveBeenCalledTimes(1);
  });

  test('confirming one scroll preserves the next copy in the queue', () => {
    const h = harness();
    h.confirmScrollControlSelection();

    expect(h.Neo.player.items.scroll_ego).toBe(1);
    expect(h.Neo.player.scrollPendingQueue).toEqual(['scroll_abundance', 'scroll_ego']);
    expect(h.Neo.player.scrollUseSerial).toBe(1);
    expect(h.Neo.player.scrollEgoFloor).toBe(3);
    expect(h.nextSelection).toHaveBeenCalledTimes(1);
  });

  test('scroll choices match the shared rules and exclude vouchers and restricted relics', () => {
    const h = harness();
    expect(h.getScrollChoiceItems().map(choice => choice.key).sort()).toEqual(acquisition.getScrollItemPool());
    h.Neo.player.items = { neo_knife: 1, voucher_white: 1, bug_card: 1 };
    expect(h.getScrollChoiceItems({ ownedOnly: true }).map(choice => choice.key)).toEqual(['neo_knife']);
    expect(h.getScrollChoiceItems({ ownedOnly: true, exclude: ['neo_knife'] })).toEqual([]);
  });

  test('multiplayer discard sends a command without consuming the authoritative inventory locally', () => {
    const h = harness('scroll_ego', true);
    h.cancelScrollControlSelection();

    expect(h.Neo.gameSession.sendGameCommand).toHaveBeenCalledWith('SCROLL_DISCARD', { scrollKey: 'scroll_ego' });
    expect(h.Neo.player.items.scroll_ego).toBe(2);
    expect(h.Neo.player.scrollUseSerial).toBeUndefined();
  });
});
