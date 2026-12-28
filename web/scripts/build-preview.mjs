// Bundle only the message reader and its existing jose dependency into the
// classic worker. No Angular runtime or session credentials in this bundle.
import { build } from 'esbuild';
await build({
  entryPoints: ['src/app/features/notifications/push-preview.ts'],
  outfile: 'public/push-preview.js',
  bundle: true,
  format: 'iife',
  globalName: 'GangGangPreview',
  target: 'es2022',
  minify: true,
});
