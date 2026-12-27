// Drive one RAF chain, like a single Animated.timing in a chat. Count
// callbacks rather than wall-clock CPU, which varies with runner load.
import { AppRegistry } from 'react-native';

AppRegistry.registerComponent('Pepper', () => () => null);
let frames = 0;
const start = performance.now();
function tick() {
  frames++;
  const elapsed = performance.now() - start;
  if (elapsed < 1500) requestAnimationFrame(tick);
  else global.nativeLoggingHook('PepperFrameRate=' + Math.round(frames * 1000 / elapsed), 3);
}
requestAnimationFrame(tick);
