import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export const dynamic = 'force-dynamic';

type Check = { name: string; pass: boolean; observed: unknown };
type Summary = { experiment?: number; started?: string; checks?: Check[]; variant?: string };

async function load() {
  const dir = path.resolve(process.env.LAB_ROOT ?? path.resolve(process.cwd(), '../..'), 'docs/experiments');
  const out: { id: string; summary: Summary }[] = [];
  for (const d of (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter((x) => x.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    const raw = await readFile(path.join(dir, d.name, 'evidence', 'summary.json'), 'utf8').catch(() => null);
    if (raw) out.push({ id: d.name, summary: JSON.parse(raw) });
  }
  return out;
}

export default async function Experiments() {
  const list = await load();
  return (
    <>
      <h1>Experiments</h1>
      <p className="lede">Recorded results from the reference runs in <code>docs/experiments</code>. Read-only: this page cannot start experiments or inject faults. Some checks are observations that confirm a gap rather than a guarantee; each write-up explains which.</p>
      {list.map(({ id, summary }) => {
        const checks = summary.checks ?? [];
        const passed = checks.filter((c) => c.pass).length;
        return (
          <details key={id} className="card">
            <summary className="row" style={{ cursor: 'pointer' }}>
              <strong>{id}</strong>
              <span className={`badge ${passed === checks.length ? 'ok' : 'bad'}`}>{passed}/{checks.length} checks</span>
              {summary.variant && <span className="badge">{summary.variant}</span>}
              <span className="muted">{summary.started ? new Date(summary.started).toLocaleString('en-GB') : ''}</span>
            </summary>
            <table style={{ marginTop: 12 }}>
              <tbody>
                {checks.map((c, i) => (
                  <tr key={i}>
                    <td style={{ width: 70 }}><span className={`badge ${c.pass ? 'ok' : 'bad'}`}>{c.pass ? 'pass' : 'fail'}</span></td>
                    <td>{c.name}<div className="muted mono" style={{ fontSize: 12, wordBreak: 'break-word' }}>{typeof c.observed === 'string' ? c.observed : JSON.stringify(c.observed)?.slice(0, 300)}</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        );
      })}
    </>
  );
}
