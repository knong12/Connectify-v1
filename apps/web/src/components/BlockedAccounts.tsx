import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldBan, ShieldCheck, X } from 'lucide-react';
import { getBlockedUsers, setUserBlocked, type BlockedAccount } from '../lib/blocks';

export default function BlockedAccounts({ token, onChanged }: { token: string; onChanged: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [accounts, setAccounts] = useState<BlockedAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function openAccounts() {
    dialog.current?.showModal(); setLoading(true); setError(''); setAccounts([]);
    try { setAccounts(await getBlockedUsers(token)); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load blocked accounts.'); }
    finally { setLoading(false); }
  }

  async function unblock(id: string) {
    if (busy) return;
    setBusy(id); setError('');
    try {
      await setUserBlocked(token, id, false);
      setAccounts(previous => previous.filter(account => account.blocked.id !== id));
      await onChanged();
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not unblock this user.'); }
    finally { setBusy(''); }
  }

  return <>
    <button ref={trigger} className="chat-icon-button" type="button" title="Blocked accounts" aria-label="Blocked accounts" onClick={() => void openAccounts()}><ShieldBan size={17} /></button>
    <dialog className="chat-block-dialog" ref={dialog} aria-labelledby="blocked-accounts-title" onClose={() => trigger.current?.focus()}
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <div className="chat-blocked-heading"><h3 id="blocked-accounts-title">Blocked accounts</h3>
        <button className="chat-icon-button" type="button" disabled={!!busy} title="Close blocked accounts" aria-label="Close blocked accounts" onClick={() => dialog.current?.close()}><X size={18} /></button></div>
      <p>Unblocking does not restore follows. Existing conversations need a new accepted message request.</p>
      {loading && <p role="status">Loading blocked accounts...</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && !accounts.length && <p>No blocked accounts.</p>}
      <ul className="chat-blocked-list">{accounts.map(({ blocked }) => <li key={blocked.id}>
        <Link to={`/profile/${blocked.id}`} onClick={() => dialog.current?.close()}>{blocked.displayName}</Link>
        <button className="chat-icon-button" type="button" disabled={!!busy} title={`Unblock ${blocked.displayName}`} aria-label={`Unblock ${blocked.displayName}`} onClick={() => void unblock(blocked.id)}><ShieldCheck size={18} /></button>
      </li>)}</ul>
      {error && !busy && <button type="button" onClick={() => void openAccounts()}>Retry</button>}
    </dialog>
  </>;
}
