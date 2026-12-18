import { useAuth } from 'react-oidc-context';
import { Header } from './components/Header';
import { PullToRefresh } from './components/PullToRefresh';
import { MeProvider } from './lib/me';
import { usePath, Link } from './lib/router';
import { ToastProvider } from './lib/toast';
import { Home } from './pages/Home';
import { NewEvent } from './pages/NewEvent';
import { EventPage } from './pages/EventPage';
import { Contacts } from './pages/Contacts';

function Routes() {
  const path = usePath();
  const auth = useAuth();

  if (path === '/callback') {
    return auth.error ? (
      <div className="page center-text">
        <p>Sign-in failed: {auth.error.message}</p>
        <Link href="/" className="btn">Back</Link>
      </div>
    ) : (
      <div className="splash"><div className="spinner" /></div>
    );
  }
  if (path === '/' || path === '') return <Home />;
  if (path === '/new') return <NewEvent />;
  if (path === '/contacts') return <Contacts />;
  const m = path.match(/^\/event\/([^/]+)\/?$/);
  if (m) return <EventPage key={m[1]} code={decodeURIComponent(m[1]).toLowerCase()} />;
  return (
    <div className="page center-text">
      <h1>Page not found</h1>
      <Link href="/" className="btn">Go home</Link>
    </div>
  );
}

export default function App() {
  return (
    <ToastProvider>
      <MeProvider>
        <PullToRefresh />
        <Header />
        <main className="main">
          <Routes />
        </main>
      </MeProvider>
    </ToastProvider>
  );
}
