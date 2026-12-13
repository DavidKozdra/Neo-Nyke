const fs = require('node:fs');
const rules = require('../js/simulation/SharedRoomInteriorSystem');
const { advanceCampaignPlayerMovement } = require('../js/simulation/CampaignMovementRules');

function navigator() {
  const source = fs.readFileSync(require.resolve('../scripts/soak-browser-multiplayer.js'), 'utf8');
  const steer = source.slice(source.indexOf('  function steer('), source.indexOf('  const step = () =>'));
  return new Function('rules', `
    let pathCache = null;
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const directions = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };
    ${steer}
    return steer;
  `)(rules);
}

test('a soak bot near the west wall can reach the south door using real collision rules', () => {
  const steer = navigator();
  // Observed in the natural floor-six Worker run. The coarse grid cell is
  // inside the bot's wall margin even though this player position is legal.
  const room = { id: 'room-4-5', doors: { n: true, s: true, e: true, w: false } };
  const floor = { width: 900, height: 700, wallThickness: 28, doorWidth: 140, layout: { rooms: [room] } };
  const player = { x: 42.187202077171406, y: 490.015547439384, vx: 91.2, vy: 0, radius: 14, roomId: room.id };
  const target = { x: 450, y: 700 };
  let exit;
  for (let tick = 0; tick < 200 && !exit; tick += 1) {
    // Commands originate from the quantized state received by real clients.
    const observed = { ...player, x: Math.floor(player.x * 8) / 8, y: Math.floor(player.y * 8) / 8 };
    const waypoint = steer(observed, target, room, floor, tick * 50);
    const length = Math.hypot(waypoint.x - observed.x, waypoint.y - observed.y) || 1;
    exit = advanceCampaignPlayerMovement(player, {
      moveX: (waypoint.x - observed.x) / length, moveY: (waypoint.y - observed.y) / length,
    }, 0.05, floor, tick).exitDirection;
  }
  expect(exit).toBe('s');
});

test.each([
  { x: 558.496208463411, y: 302.2203802141979 },
  { x: 557.0426478822321, y: 306.48354742902666 },
])('a soak bot at $x/$y can leave a grid cell overlapping a pillar', position => {
  const steer = navigator();
  const room = { id: 'room-5-2', doors: { s: true, w: true }, structures: [
    { kind: 'pillar', x: 376, y: 286, w: 32, h: 32 },
    { kind: 'pillar', x: 524, y: 286, w: 32, h: 32 },
  ] };
  const floor = { width: 900, height: 700, wallThickness: 28, doorWidth: 140, layout: { rooms: [room] } };
  const player = { ...position, vx: 0, vy: 0, radius: 14, roomId: room.id };
  const target = { x: 450, y: 350 };
  for (let tick = 0; tick < 200 && Math.hypot(player.x - target.x, player.y - target.y) > 10; tick += 1) {
    const observed = { ...player, x: Math.floor(player.x * 8) / 8, y: Math.floor(player.y * 8) / 8 };
    const waypoint = steer(observed, target, room, floor, tick * 50);
    const length = Math.hypot(waypoint.x - observed.x, waypoint.y - observed.y) || 1;
    advanceCampaignPlayerMovement(player, {
      moveX: (waypoint.x - observed.x) / length, moveY: (waypoint.y - observed.y) / length,
    }, 0.05, floor, tick);
  }
  expect(Math.hypot(player.x - target.x, player.y - target.y)).toBeLessThanOrEqual(10);
});
