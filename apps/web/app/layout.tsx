import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';
import { ThemeToggle, themeScript } from '@/components/ThemeToggle';
import { getSession } from '@/lib/session';

export const metadata: Metadata = { title: 'Durable Agent Lab', description: 'Durable execution and secure tool access: Vercel AI SDK, Temporal, MCP and Vault' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const s = await getSession();
  return (
    <html lang="en-GB" suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: themeScript }} /></head>
      <body>
        <header className="top">
          <Link href="/" className="brand">Durable Agent Lab</Link>
          <nav><Link href="/">Playground</Link><Link href="/experiments">Experiments</Link>{process.env.LAB_MODE === 'true' && <span className="badge warn">local lab mode</span>}</nav>
          {s ? (
            <form action="/api/auth/logout" method="post" className="row">
              <span className="muted">{s.username} · {s.roles.map((r) => r.replace('dbops-', '')).join(', ') || 'no roles'}</span>
              <button type="submit">Sign out</button>
            </form>
          ) : <a className="button" href="/api/auth/login">Sign in</a>}
          <ThemeToggle />
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
