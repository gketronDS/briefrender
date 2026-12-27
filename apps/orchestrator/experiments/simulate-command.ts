// Prints the tables of docs/comparison-simulation.md. Free: nothing is sent anywhere.
//   npm run simulate-comparison                  all three guesses, about 3 minutes
//   npm run simulate-comparison -- uneven        one of them
import { WORLDS, shareMadeWorse, simulate } from './simulate-comparison.ts';
import type { World } from './simulate-comparison.ts';

const SIZES = [
  { cases: 10, repeats: 3 },
  { cases: 10, repeats: 12 },
  { cases: 20, repeats: 3 },
  { cases: 40, repeats: 1 },
  { cases: 40, repeats: 3 },
];
const REAL_RISES = [0.1, 0.2, 0.3];
const SIMULATIONS = 1000;
const SEED = 7;
const SMALLEST_CHANGE_THAT_MATTERS = 0.05;

const percent = (share: number) => `${Math.round(share * 100)}%`;

function printWorld(world: World): void {
  const worse = REAL_RISES.map((rise) => percent(shareMadeWorse(world, rise)));
  console.log(`\n### ${world.name}\n`);
  console.log(`A change that adds 10, 20 or 30 points on average makes ${worse.join(', ')} of the cases worse.\n`);
  console.log('| Cases | Repeats | Attempts per version | Finds +10 | Finds +20 | Finds +30 | False verdict | False verdict if attempts are counted one by one |');
  console.log('|---|---|---|---|---|---|---|---|');
  for (const size of SIZES) {
    const run = (realRise: number) =>
      simulate({ world, realRise, ...size, smallestChangeThatMatters: SMALLEST_CHANGE_THAT_MATTERS, simulations: SIMULATIONS, seed: SEED });
    const found = REAL_RISES.map((rise) => percent(run(rise).by_case.better));
    const noChange = run(0);
    const falseVerdicts = [noChange.by_case, noChange.every_attempt_alone].map((shares) => percent(shares.better + shares.worse));
    console.log(`| ${[size.cases, size.repeats, size.cases * size.repeats, ...found, ...falseVerdicts].join(' | ')} |`);
  }
}

const wanted = process.argv.slice(2).join(' ');
const worlds = WORLDS.filter((world) => wanted === '' || world.name === wanted);
if (worlds.length === 0) {
  console.error(`There is no guess called "${wanted}". Choose from: ${WORLDS.map((world) => world.name).join(', ')}.`);
  process.exitCode = 2;
}
for (const world of worlds) {
  printWorld(world);
}
