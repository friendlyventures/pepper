import assert from 'node:assert/strict';
import test from 'node:test';
import pepper from '../../../packages/brand/pepper.json' with { type: 'json' };
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.endsWith('/avatarTint') ? specifier + '.ts' : specifier, context);
  },
});
const { avatarSwatch, pinTint } = await import('./avatar.ts');

test('the same person keeps their mobile notification swatch in desktop avatars and pins', () => {
  for (const [firstByte, role] of [['10', 'avatarBlue'], ['c5', 'avatarPeach'], ['7a', 'avatarViolet'], ['ff', 'avatarSky']]) {
    const id = firstByte + '42'.repeat(31);
    assert.equal(avatarSwatch(id), role);
    for (const colors of [pepper.cayenne, pepper.ember]) {
      assert.equal(pinTint({ id, name: 'Jo' }, colors), colors[role]);
      assert.equal(pinTint({ id, name: 'Jo Bennett' }, colors), colors[role]);
    }
  }
});
