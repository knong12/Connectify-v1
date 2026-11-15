import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Headphones, ListMusic, MessageCircle, Music2, RotateCw, Users } from 'lucide-react';
import { getApiUrl } from '../lib/api';
import type { SessionStatus } from '../lib/useAppSession';

const features = [
  { id: 'matches', label: 'Music connections', title: 'Find your common ground.',
    description: 'Meet listeners through the artists and tracks you share. See what connects you before you say hello.',
    image: '/images/Matches.png', alt: 'Connectify matches showing shared artists and tracks between listeners', icon: Users },
  { id: 'profile', label: 'Your music profile', title: 'A little more you. A lot more music.',
    description: 'Bring your top artists and tracks together across listening windows, with personal notes that make your profile yours.',
    image: '/images/artists_tracks.png', alt: 'A Connectify profile with ranked Spotify artists and tracks', icon: Headphones },
  { id: 'messages', label: 'Conversations', title: 'Turn a shared favorite into a hello.',
    description: 'Start with a message request, accept a new connection, and keep the conversation going. You decide who gets a reply.',
    image: '/images/Messages.png', alt: 'Connectify messaging with separate Inbox and Requests tabs', icon: MessageCircle },
  { id: 'mix', label: 'Joint playlists', title: 'Two tastes. One tracklist.',
    description: 'Combine music from both listening profiles into a joint mix, then save it as a public playlist on your Spotify account.',
    image: '/images/jointplaylist.png', alt: 'A joint Spotify mix in Connectify with shared tracks and editable playlist name', icon: ListMusic }
];

const authMessages: Record<string, string> = {
  invalid_state: 'Your login attempt expired or could not be verified. Please start Spotify login again.',
  cancelled: 'Spotify login was cancelled. You can try again when you are ready.',
  missing_code: 'Spotify did not complete the login. Please try again.',
  reconnect: 'Your Spotify authorization expired. Please sign in again.',
  rate_limited: 'Spotify is receiving too many requests. Please wait a while before trying again.',
  access_denied: 'Spotify denied access. Check that your account is allowed to use this app.',
  unavailable: 'Could not reach Spotify. Please try again shortly.',
  login_failed: 'Could not complete login or music synchronization. Please try again.'
};

export default function HomePage({ sessionStatus, retrySession }: { sessionStatus: SessionStatus; retrySession: () => void }) {
  const [searchParams] = useSearchParams();
  const [activeFeature, setActiveFeature] = useState(0);
  const tabs = useRef<Array<HTMLButtonElement | null>>([]);
  const authError = searchParams.get('authError');
  const signedIn = sessionStatus === 'signedIn';

  return <div className="home-page">
    <section className="home-opening" aria-labelledby="home-title">
      <div className="home-introduction">
        <p className="home-kicker"><Music2 size={16} aria-hidden="true" /> PEOPLE. MUSIC. COMMON GROUND.</p>
        <h1 id="home-title">Connectify<span>.</span></h1>
        <p className="home-summary">Your next connection might already<br className="home-desktop-break" /> be in your favorite playlist.</p>
        <a className="home-explore" href="#features">Take a look around <ArrowRight size={17} aria-hidden="true" /></a>
      </div>
      <div className="home-signin" id="signin">
        <p className="home-kicker">{signedIn ? 'GOOD TO HAVE YOU BACK' : 'START WITH YOUR MUSIC'}</p>
        <h2>{signedIn ? 'Your people are out there.' : 'Find your kind of listener.'}</h2>
        <p>{signedIn ? 'Explore your music connections, catch up on a conversation, or make something worth listening to together.' : 'Connect Spotify to bring your listening taste to Connectify. Your profile, connections, and conversations start here.'}</p>
        {authError && <p className="home-notice" role="alert">{Object.prototype.hasOwnProperty.call(authMessages, authError) ? authMessages[authError] : authMessages.login_failed}</p>}
        {!signedIn && searchParams.get('signin') === 'required' && <p className="home-notice" role="status">Sign in to view profiles, matches, and messages.</p>}
        {sessionStatus === 'error' && <div className="home-notice" role="alert">
          <p>We couldn't check your saved login. Your session has not been removed.</p>
          <button type="button" onClick={retrySession}><RotateCw size={15} aria-hidden="true" />Try again</button>
        </div>}
        {signedIn ? <Link className="home-primary" to="/profile">Go to your profile <ArrowRight size={18} aria-hidden="true" /></Link>
          : sessionStatus === 'checking' ? <button className="home-primary" type="button" disabled>Checking your session...</button>
          : <a className="home-primary" href={`${getApiUrl()}/api/auth/spotify`}>Continue with Spotify <ArrowUpRight size={18} aria-hidden="true" /></a>}
        <small>{signedIn ? <Link to="/matches">Find a music connection <ArrowUpRight size={13} aria-hidden="true" /></Link> : 'Spotify handles your sign-in. We never see your Spotify password.'}</small>
      </div>
    </section>

    <section className="home-features" id="features" aria-labelledby="features-heading">
      <div className="home-section-heading"><div><p className="home-kicker">A LOOK INSIDE</p><h2 id="features-heading">More than a shared song.</h2></div><span>Made for the people behind the playlists.</span></div>
      <div className="home-feature-tabs" role="tablist" aria-label="Explore Connectify features">
        {features.map((item, index) => <button key={item.id} ref={element => { tabs.current[index] = element; }}
          id={`feature-tab-${item.id}`} role="tab" aria-selected={activeFeature === index} aria-controls={`feature-panel-${item.id}`}
          tabIndex={activeFeature === index ? 0 : -1} type="button" onClick={() => setActiveFeature(index)}
          onKeyDown={event => {
            const next = event.key === 'ArrowRight' ? (index + 1) % features.length : event.key === 'ArrowLeft' ? (index + features.length - 1) % features.length : event.key === 'Home' ? 0 : event.key === 'End' ? features.length - 1 : null;
            if (next === null) return;
            event.preventDefault(); setActiveFeature(next); tabs.current[next]?.focus();
          }}><item.icon size={18} aria-hidden="true" /><span>{item.label}</span></button>)}
      </div>
      {features.map((feature, index) => <div key={feature.id} hidden={activeFeature !== index}
        id={`feature-panel-${feature.id}`} role="tabpanel" aria-labelledby={`feature-tab-${feature.id}`} tabIndex={0} className="home-feature-panel">
        <div className="home-feature-caption"><h3>{feature.title}</h3><p>{feature.description}</p></div>
        <a className="home-screenshot" href={feature.image} target="_blank" rel="noreferrer" title="Open full-size screenshot">
          <img src={feature.image} alt={feature.alt} width="1270" height="825" decoding="async" />
          <span className="home-image-open"><ArrowUpRight size={18} aria-hidden="true" /><span className="home-sr-only">Open full-size screenshot in a new tab</span></span>
        </a>
      </div>)}
    </section>

    <section className="home-how" aria-labelledby="how-heading">
      <p className="home-kicker">FROM LISTENING TO CONNECTING</p><h2 id="how-heading">Let the music break the ice.</h2>
      <ol><li><span>01</span><h3>Bring your taste.</h3><p>Sign in with Spotify and sync your top artists and tracks.</p></li>
        <li><span>02</span><h3>Find a connection.</h3><p>Explore listeners and the music you have in common.</p></li>
        <li><span>03</span><h3>Make it a conversation.</h3><p>Say hello, follow along, or put a joint mix together.</p></li></ol>
      <a className="home-explore" href={signedIn ? '/matches' : '#signin'}>{signedIn ? 'Explore your connections' : 'Ready to meet your people?'}<ArrowRight size={17} aria-hidden="true" /></a>
    </section>
    <footer className="home-footer"><span>Connectify. Built around a shared love of music.</span><span>Independent project. Not affiliated with Spotify.</span></footer>
  </div>;
}
