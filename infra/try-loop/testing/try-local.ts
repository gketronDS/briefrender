// For tests and for trying the loop by hand without GitHub: the real command, following a
// repository on this computer. The settings are the first argument, as JSON.
//
//   node infra/try-loop/testing/try-local.ts '{"checkoutRoot":"…","address":"…","intervalMs":1000,"installCommand":{"program":"npm","args":["ci","--ignore-scripts"]}}' <folder>
import { runTryCommand } from '../try-command.ts';

const [settings = '{}', ...argv] = process.argv.slice(2);
await runTryCommand(argv, JSON.parse(settings));
