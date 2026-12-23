import { build } from 'esbuild'
import manifest from '../package.json' with { type: 'json' }

await build({ entryPoints: ['src/host/index.ts'], bundle: true,
  platform: 'node', format: 'esm', external: ['@deepseek-ai/dsh-cua/protocol'], outfile: 'lib/index.js' })
await build({
  entryPoints: ['src/client/index.tsx'], bundle: true, platform: 'browser',
  format: 'cjs', jsx: 'automatic', external: ['react'], outfile: 'lib/client.js',
  banner: { js: 'window.__ModuleLoader__.load({id:' + JSON.stringify(manifest.name) +
    ',factory:require=>{var module={exports:{}};var exports=module.exports;' },
  footer: { js: 'return module.exports}});' }
})
