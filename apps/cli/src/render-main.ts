// SPIKE for the first demo; the planned render step replaces it.
//
// `npm run render -- <folder>`: turns <folder>/deck.json + plan.json + slide
// pictures into <folder>/video.mp4 and <folder>/captions.vtt. Kept apart from
// cli.ts on purpose while that file is being changed elsewhere.
import { renderFolder } from '../../../packages/render/src/render-folder.ts';

const USAGE_LINE = 'Usage: npm run render -- <folder>   (the folder holds deck.json, plan.json and the slide pictures)';

async function main(argv: string[]): Promise<number> {
  const [folder, ...extra] = argv;
  if (folder === undefined || folder.trim() === '' || extra.length > 0) {
    process.stderr.write(`${USAGE_LINE}\n`);
    return 2;
  }
  process.stdout.write(`Rendering ${folder} ...\n`);
  const result = await renderFolder(folder);
  if (result.status === 'failed') {
    process.stderr.write(`${result.reason}\n`);
    return 1;
  }
  const lines = [
    `Scenes:      ${result.sceneCount}`,
    `Length:      ${result.seconds.toFixed(2)} s`,
    `Frames:      ${result.totalFrames} (30 fps)`,
    `Encode time: ${(result.encodeMilliseconds / 1000).toFixed(1)} s`,
    `Wrote:       ${result.videoPath}`,
    `             ${result.captionsPath}`,
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
