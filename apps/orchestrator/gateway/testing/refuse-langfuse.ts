// Loaded with `node --import` before a command that must not touch the tracing libraries, or the one for
// S3-style storage:
// any attempt to load one of them then fails the command.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@langfuse/') || specifier.startsWith('@aws-sdk/') || specifier.startsWith('@opentelemetry/exporter')) {
      throw new Error(`${specifier} must not be loaded by this run`);
    }
    return nextResolve(specifier, context);
  },
});
