const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../js/draw/environment.js'), 'utf8');

function fixture(atlas) {
  const ctx = { fillRect: jest.fn(), drawImage: jest.fn(), save: jest.fn(), restore: jest.fn() };
  const Neo = { ctx, ENV_TILE_ATLAS: atlas, ENV_TILE_SIZE: 16,
    environmentBackgroundCache: { key: '', canvas: null }, gameMode: 'normal' };
  const context = vm.createContext({ Neo });
  vm.runInContext(source, context);
  const build = jest.fn(() => {
    Neo.drawEnvironmentTile('floor', 0, 0);
    return { background: build.mock.calls.length };
  });
  Object.assign(context, { build });
  vm.runInContext("getRoomArtTheme = () => ({}); getEnvironmentBackgroundCacheKey = () => 'same-room'; buildEnvironmentBackground = build;", context);
  return { Neo, ctx, build };
}

const atlas = canvas => ({ canvas, frames: { floor: { x: 0, y: 0, w: 16, h: 16 } } });

describe('environment rendering while atlas resources load or recover', () => {
  test.each([null, {}, { frames: { floor: { x: 0, y: 0, w: 16, h: 16 } } }])('renders a fallback for unavailable atlas %j', value => {
    const { Neo, ctx } = fixture(value);
    expect(() => Neo.drawEnvironmentTile('floor', 4, 8)).not.toThrow();
    expect(ctx.fillRect).toHaveBeenCalledWith(4, 8, 16, 16);
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  test('replaces the fallback background when the atlas becomes available', () => {
    const { Neo, build, ctx } = fixture(null);
    Neo.drawFloor();
    const ready = { image: 'ready' };
    Neo.ENV_TILE_ATLAS = atlas(ready);
    Neo.drawFloor(); Neo.drawFloor();
    expect(build).toHaveBeenCalledTimes(2);
    expect(ctx.drawImage).toHaveBeenCalledWith(ready, 0, 0, 16, 16, 0, 0, 16, 16);
  });

  test('invalidates an existing room background when its atlas is replaced', () => {
    const { Neo, build, ctx } = fixture(atlas({ image: 'old' }));
    Neo.drawFloor();
    const replacement = { image: 'replacement' };
    Neo.ENV_TILE_ATLAS = atlas(replacement);
    Neo.drawFloor(); Neo.drawFloor();
    expect(build).toHaveBeenCalledTimes(2);
    expect(ctx.drawImage).toHaveBeenCalledWith(replacement, 0, 0, 16, 16, 0, 0, 16, 16);
  });
});
