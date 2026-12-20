import { useEffect, type ReactNode } from 'react';
import { promptInstall, useInstall } from '../../lib/install.ts';
import { useSession } from '../../state/session.ts';
import { useShopMode, useWakePhrase } from '../../speech/shop-mode.ts';
import { useSpeechSettings } from '../../state/speech-settings.ts';
import { CommandBar } from '../commands/CommandBar.tsx';
import { navigate, useRoute } from '../router.ts';
import { Link } from './Link.tsx';
import { BackupReminder } from './BackupSection.tsx';
import { StorageWarning } from './StorageWarning.tsx';

const NAV: { href: string; label: string; key: string; match: (p: string) => boolean }[] = [
  { href: '/', label: 'Home', key: 'h', match: (p) => p === '/' },
  { href: '/bill', label: 'Bill', key: 'b', match: (p) => p === '/bill' || p.startsWith('/bills') },
  { href: '/quick-sale', label: 'Quick sale', key: 'q', match: (p) => p === '/quick-sale' },
  { href: '/inventory', label: 'Inventory', key: 'i', match: (p) => p.startsWith('/inventory') },
  { href: '/purchases', label: 'Purchases', key: 'p', match: (p) => p.startsWith('/purchases') },
  { href: '/khata', label: 'Khata', key: 'k', match: (p) => p.startsWith('/khata') },
  { href: '/alerts', label: 'Alerts', key: 'a', match: (p) => p === '/alerts' },
  { href: '/reports', label: 'Reports', key: 'r', match: (p) => p === '/reports' },
  { href: '/audit', label: 'Audit log', key: 'l', match: (p) => p === '/audit' },
  { href: '/teach', label: 'Teach names', key: 't', match: (p) => p === '/teach' },
  { href: '/debug', label: 'Debug', key: 'd', match: (p) => p === '/debug' },
  { href: '/settings', label: 'Settings', key: 's', match: (p) => p === '/settings' },
];

export function Layout({ children }: { children: ReactNode }) {
  const path = useRoute((s) => s.path);
  const info = useSession((s) => s.info);
  const userId = useSession((s) => s.userId);
  const signOut = useSession((s) => s.signOut);
  const canInstall = useInstall((s) => !!s.promptEvent && !s.installed);
  const user = info?.users.find((u) => u.id === userId);
  const shopMode = useSpeechSettings((s) => s.shopMode);
  const wakeOn = useSpeechSettings((s) => s.wakeEnabled);
  useShopMode();
  useWakePhrase();

  // Alt+Shift+letter jumps between screens (Alt alone is used inside the bill screen).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
      const n = NAV.find((x) => x.key === e.key.toLowerCase());
      if (n) {
        e.preventDefault();
        navigate(n.href);
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  return (
    <>
      <header className="no-print border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2">
          <Link href="/" className="font-semibold text-brand-800">
            {info?.shop?.name ?? 'ChemistVoice'}
          </Link>
          <nav aria-label="Main" className="flex flex-wrap gap-1">
            {NAV.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                title={`Alt+Shift+${n.key.toUpperCase()}`}
                aria-current={n.match(path) ? 'page' : undefined}
                className={`rounded px-2 py-1 text-sm ${n.match(path) ? 'bg-brand-50 font-medium text-brand-800' : 'text-slate-700 hover:bg-slate-100'}`}
              >
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2 text-sm">
            {canInstall && (
              <button type="button" className="btn btn-primary" onClick={() => void promptInstall()}>
                Install app
              </button>
            )}
            {shopMode && (
              <span className="rounded bg-brand-50 px-2 py-0.5 text-xs text-brand-800" title="Screen stays on while this tab is open">
                Shop mode{wakeOn ? ' · wake phrase' : ''}
              </span>
            )}
            {user && (
              <span data-testid="current-user">
                {user.name} <span className="text-slate-500">({user.role})</span>
              </span>
            )}
            <button type="button" className="btn" onClick={signOut}>
              Switch user
            </button>
          </div>
        </div>
      </header>
      <StorageWarning />
      <BackupReminder />
      <CommandBar />
      {children}
    </>
  );
}
