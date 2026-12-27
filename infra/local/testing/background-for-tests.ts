// For the tests: the real background loop. The settings, as JSON, stand before the request.
import { runInBackground } from '../background-loop.ts';

const [settings = '{}', request = ''] = process.argv.slice(2);
await runInBackground(request, JSON.parse(settings));
