// Run with node scripts/build-icons.mjs after changing packages/brand/mark.mjs.
import { writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { artwork, cutout, gradients, ivory, wordmark } from '../packages/brand/mark.mjs';

const assets = new URL('../apps/mobile/assets/', import.meta.url);
const write = (name, data) => writeFileSync(new URL(name, assets), data);
const raster = (svg, size) => sharp(Buffer.from(svg)).resize(size, size).png();
const letter = (fill, scale = 1) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 200 200">
  <path transform="translate(100 100) scale(${scale}) translate(-100 -100)" fill="${fill}" fill-rule="evenodd" d="${cutout}"/>
</svg>`;

for (const app of ['web', 'setup']) {
  write('../../' + app + '/mark.svg', artwork());
  write('../../' + app + '/wordmark.svg', wordmark());
}

const cayenne = artwork({ appearance: 'cayenne' });
write('favicon.png', await raster(cayenne, 64).toBuffer());
write('splash-icon.png', await raster(cayenne, 384).toBuffer());
write('splash-icon-dark.png', await raster(artwork({ appearance: 'ember' }), 384).toBuffer());
const tile = (foreground, size = 1024) => raster(artwork({ appearance: 'cayenne', masked: true, foreground }), size).removeAlpha();
write('icon.png', await tile(true).toBuffer());
write('android-icon-background.png', await tile(false).toBuffer());
// Fit even the tip of the stem inside Android's 66/108 diameter safe circle.
write('android-icon-foreground.png', await raster(letter(ivory, 0.64), 1024).toBuffer());
write('android-icon-monochrome.png', await raster(letter('#FFFFFF', 0.64), 1024).toBuffer());

write('../modules/pepper-push/android/src/main/res/drawable/ic_stat_message.xml', `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="200" android:viewportHeight="200">
  <path android:fillColor="#FFFFFFFF" android:fillType="evenOdd" android:pathData="${cutout}" />
</vector>
`);

const srgb = hex => 'srgb:' + hex.slice(1).match(/../g).map(x => (parseInt(x, 16) / 255).toFixed(5)).join(',') + ',1.00000';
// Icon Composer supports exactly two gradient stops.
const gradient = colors => ({ 'linear-gradient': [srgb(colors[0]), srgb(colors.at(-1))] });
const icon = {
  'fill-specializations': [
    { value: gradient(gradients.red) },
    { appearance: 'dark', value: gradient(gradients.black) },
  ],
  groups: [{
    layers: [{
      name: 'Pepper', 'image-name': 'Pepper.svg', glass: false,
      'fill-specializations': [
        { value: { solid: srgb(ivory) } },
        { appearance: 'dark', value: gradient(gradients.fire) },
      ],
    }],
    specular: true, shadow: { kind: 'neutral', opacity: 0.32 },
    translucency: { enabled: false, value: 0.5 },
  }],
  'supported-platforms': { squares: 'shared' },
};
write('Conversation.icon/Assets/Pepper.svg', letter(ivory));
write('Conversation.icon/icon.json', JSON.stringify(icon, null, 2) + '\n');

// Each ICO directory entry points to an RGBA PNG for that display scale.
async function ico(sizes) {
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  const images = [];
  for (const [i, size] of sizes.entries()) {
    const png = await raster(cayenne, size).toBuffer();
    const entry = 6 + i * 16;
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(png.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    images.push(png);
    offset += png.length;
  }
  return Buffer.concat([header, ...images]);
}

write('../../desktop/windows/assets/pepper.ico', await ico([16, 20, 24, 32, 40, 48, 64, 128, 256]));
write('../../backend/site-media/favicon.ico', await ico([16, 32, 48]));
write('../../backend/site-media/apple-touch-icon.png', await tile(true, 180).toBuffer());
