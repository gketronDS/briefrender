// npm run compare-runs -- <folder of the baseline run> <folder of the candidate run>
import { compareCommand } from './compare-command.ts';

const { exitCode, lines } = await compareCommand(process.argv.slice(2));
console.log(lines.join('\n'));
process.exitCode = exitCode;
