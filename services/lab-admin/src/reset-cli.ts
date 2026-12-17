// task lab-reset: the same reset as the playground's Reset lab button, from a terminal.
import { resetLab } from './actions.ts';
const r = await resetLab(process.env.USER ?? 'cli');
for (const s of r.steps) console.log(`${s.ok ? 'ok  ' : 'FAIL'} ${s.step}${s.detail ? `: ${s.detail}` : ''}`);
process.exit(r.ok ? 0 : 1);
