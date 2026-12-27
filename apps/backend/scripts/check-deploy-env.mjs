import { deployBindings } from './deploy-bindings.mjs';

try {
  deployBindings(process.env);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
