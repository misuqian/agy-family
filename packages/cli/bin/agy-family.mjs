#!/usr/bin/env node
const entryUrl = new URL('./agy-family.mjs', import.meta.url);
const { runCliMain } = await import('../src/cli-main.mjs');
await runCliMain(entryUrl);
