import { useSession } from '../state/session.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Layout } from './components/Layout.tsx';
import { PwaPrompts } from './components/PwaPrompts.tsx';
import { StatusBanner } from './components/StatusBanner.tsx';
import { Toaster } from './components/Toaster.tsx';
import { AlertsPage } from './pages/AlertsPage.tsx';
import { BillPage } from './pages/BillPage.tsx';
import { BillsPage, BillViewPage } from './pages/BillsPage.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { InventoryPage } from './pages/InventoryPage.tsx';
import { KhataPage } from './pages/KhataPage.tsx';
import { NewProductPage, ProductPage } from './pages/ProductPage.tsx';
import { NewPurchasePage, PurchasesPage } from './pages/PurchasesPage.tsx';
import { QuickSalePage } from './pages/QuickSalePage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { SetupPage } from './pages/SetupPage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';
import { TeachPage } from './pages/TeachPage.tsx';
import { DebugPage } from './pages/DebugPage.tsx';
import { AuditPage, BatchRecallPage } from './pages/HistoryPages.tsx';
import { useRoute } from './router.ts';

function Routes() {
  const path = useRoute((s) => s.path);
  let m: RegExpExecArray | null;
  if ((m = /^\/inventory\/(\d+)$/.exec(path))) return <ProductPage key={m[1]} id={Number(m[1])} />;
  if ((m = /^\/bills\/(\d+)$/.exec(path))) return <BillViewPage key={m[1]} id={Number(m[1])} />;
  if ((m = /^\/batches\/(\d+)$/.exec(path))) return <BatchRecallPage key={m[1]} id={Number(m[1])} />;
  switch (path) {
    case '/':
      return <HomePage />;
    case '/bill':
      return <BillPage />;
    case '/bills':
      return <BillsPage />;
    case '/quick-sale':
      return <QuickSalePage />;
    case '/inventory':
      return <InventoryPage />;
    case '/inventory/new':
      return <NewProductPage />;
    case '/purchases':
      return <PurchasesPage />;
    case '/purchases/new':
      return <NewPurchasePage />;
    case '/khata':
      return <KhataPage />;
    case '/alerts':
      return <AlertsPage />;
    case '/reports':
      return <ReportsPage />;
    case '/settings':
      return <SettingsPage />;
    case '/teach':
      return <TeachPage />;
    case '/debug':
      return <DebugPage />;
    case '/audit':
      return <AuditPage />;
    default:
      return (
        <main className="mx-auto max-w-5xl p-4">
          <h1 className="text-xl font-semibold">Not available yet</h1>
          <p className="mt-1 text-sm text-slate-600">“{path}” arrives in a later milestone.</p>
        </main>
      );
  }
}

export function App() {
  const role = useSession((s) => s.status.role);
  const info = useSession((s) => s.info);
  const infoError = useSession((s) => s.infoError);
  const userId = useSession((s) => s.userId);
  const path = useRoute((s) => s.path);

  let content;
  if (role === 'failed') content = null; // the banner explains and offers Retry
  else if (!info) {
    content = (
      <main className="p-8 text-center text-slate-600" aria-busy="true">
        {infoError ? <p role="alert" className="text-red-700">{infoError}</p> : 'Loading…'}
      </main>
    );
  } else if (!info.isSetUp) content = <SetupPage />;
  else if (!userId) content = <SignInPage />;
  else {
    content = (
      <Layout>
        <ErrorBoundary key={path} label="This screen failed to load">
          <Routes />
        </ErrorBoundary>
      </Layout>
    );
  }

  return (
    <ErrorBoundary>
      <div className="flex min-h-full flex-col">
        <PwaPrompts />
        <StatusBanner />
        {content}
        <Toaster />
      </div>
    </ErrorBoundary>
  );
}
