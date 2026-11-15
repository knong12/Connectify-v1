import { useEffect, useState } from 'react';

//Import routing tools for navigation and rendering
import { Link, Navigate, NavLink, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { ArrowRight, RotateCw } from 'lucide-react';
import { useAppSession, type SessionStatus } from './lib/useAppSession';
import { getApiUrl } from './lib/api'; //access to spotify sign in method


//Import application pages
import HomePage from './pages/HomePage';
import MatchesPage from './pages/MatchesPage';
import MixPage from './pages/MixPage';
import ProfilePage from './pages/ProfilePage';
import EditProfilePage from './pages/EditProfilePage';
import MessagesPage from './pages/MessagesPage';


//Import shared messaging and messaging navigation link
import { MessagingProvider, MessagesNavLink } from './components/MessagingProvider';

//key saved for users theme (light or dark)
const themeStorageKey = 'connectify_theme';

function ProtectedPages({ status, retry }: { status: SessionStatus; retry: () => void }) {
  if (status === 'checking') return <section className="session-state" role="status"><h2>Checking your session...</h2></section>;
  if (status === 'error') return <section className="session-state" role="alert">
    <h2>We couldn't check your session.</h2><p>Check your connection and try again. Your login has not been removed.</p>
    <button className="button" type="button" onClick={retry}><RotateCw size={16} aria-hidden="true" />Try again</button>
    <Link to="/">Back to Home</Link>
  </section>;
  return status === 'signedIn' ? <Outlet /> : <Navigate to="/?signin=required#signin" replace />;
}

//Reads saved theme, Returns light, dark or null if invalid
function readThemePreference(): 'light' | 'dark' | null {
  try {
    const value = localStorage.getItem(themeStorageKey); //getItem to retrieve theme
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}

// Main component for app layout, navigation, theme and routes
export default function App() {
  //Read current URL (location) and function for navigating pages
  const session = useAppSession();
  const isHome = useLocation().pathname === '/';
  const isSignedIn = session.status === 'signedIn';

  //Load theme preference
  const [themePreference, setThemePreference] = useState(readThemePreference);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  //use saved preference, otherwise follow system theme as default
  const theme = themePreference ?? (systemDark ? 'dark' : 'light');

  //HTML element's data theme so CSS can also copy theme
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  //listen of system theme changes, if so change all other pages 
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemDark(media.matches);
    const onStorage = (event: StorageEvent) => {
      if (event.key === themeStorageKey || event.key === null) setThemePreference(readThemePreference());
    };
    media.addEventListener('change', onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      media.removeEventListener('change', onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  //toggles between light and dark
  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setThemePreference(next);
    try {
      localStorage.setItem(themeStorageKey, next); //save theme on local database
    }catch{
      
    }
  }


//Display current UI 
  return (
    <MessagingProvider key={isSignedIn ? session.token : 'signed-out'} token={isSignedIn ? session.token : null}>
    <div className={isHome ? 'app-shell home-shell' : 'app-shell'}>
      <header className="topbar">
        <div>
          <Link className="brand-link" to="/" aria-label="Connectify home">Connectify<span aria-hidden="true">.</span></Link>
        </div>
        <nav className="nav" aria-label="Main navigation">
          <NavLink to="/" end>Home</NavLink>
          {isSignedIn && <NavLink to="/profile">Profile</NavLink>}
          {isSignedIn && <NavLink to="/matches">Matches</NavLink>}
          {isSignedIn && <MessagesNavLink />}
          {!isSignedIn && <a href="/#features">Explore</a>}
          <button
            className="theme-toggle"
            type="button"
            role="switch"
            aria-checked={theme === 'dark'}
            onClick={toggleTheme}
            title="Toggle dark mode"
          >
            <span className="theme-switch-track" aria-hidden="true"><span /></span>
            Dark mode
          </button>
          {isSignedIn ? (
            <button className="logout-button" onClick={session.logout} type="button">
              Log out
            </button>
          ) : session.status !== 'checking' ? (
            <a className="nav-signin" href={`${getApiUrl()}/api/auth/spotify`}>
              Sign in <ArrowRight size={15} aria-hidden="true" />
            </a>
          ) : null}
        </nav>
      </header>
      <main className="page">
        <Routes>
          <Route path="/" element={<HomePage sessionStatus={session.status} retrySession={session.retry} />} />
          <Route element={<ProtectedPages status={session.status} retry={session.retry} />}>
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/profile/edit" element={<EditProfilePage />} />
          <Route path="/profile/:userId" element={<ProfilePage />} />
          <Route path="/matches" element={<MatchesPage />} />
          <Route path="/mix/:userId" element={<MixPage />} />
          <Route path="/messages" element={<MessagesPage />} />
          <Route path="/messages/:conversationId" element={<MessagesPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </div>
    </MessagingProvider>
  );
}
