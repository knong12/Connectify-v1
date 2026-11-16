import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, MoreHorizontal, ShieldBan, ShieldCheck } from 'lucide-react';
import { setUserBlocked } from '../lib/blocks';
import type { Conversation } from '../lib/messaging';

export default function ConversationOptions({ conversation, token, onChanged }: {
  conversation: Conversation; token: string; onChanged: () => Promise<void>;
}) {
  const dropdown = useRef<HTMLDetailsElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const unblock = conversation.blockedByYou;
  const name = conversation.otherUser.displayName;

  useEffect(() => {
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !dropdown.current?.contains(event.target)) dropdown.current?.removeAttribute('open');
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);

  function openConfirmation() {
    dropdown.current?.removeAttribute('open');
    trigger.current = dropdown.current?.querySelector('summary') ?? null;
    setError('');
    dialog.current?.showModal();
  }

  async function confirmBlock() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await setUserBlocked(token, conversation.otherUser.id, !unblock);
      await onChanged();
      dialog.current?.close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not update blocking. Please try again.');
    } finally { setBusy(false); }
  }

  return <>
    <details className="chat-options" ref={dropdown} onKeyDown={event => {
      if (event.key === 'Escape') { dropdown.current?.removeAttribute('open'); dropdown.current?.querySelector('summary')?.focus(); }
    }}>
      <summary className="chat-icon-button" title="Conversation options" aria-label="Conversation options"><MoreHorizontal size={20} /></summary>
      <div className="chat-options-menu">
        <Link to={`/profile/${conversation.otherUser.id}`} onClick={() => dropdown.current?.removeAttribute('open')}><ArrowUpRight size={16} aria-hidden="true" />Visit profile</Link>
        <button type="button" onClick={openConfirmation} className={unblock ? '' : 'chat-danger'}>
          {unblock ? <ShieldCheck size={16} aria-hidden="true" /> : <ShieldBan size={16} aria-hidden="true" />}{unblock ? 'Unblock user' : 'Block user'}
        </button>
      </div>
    </details>
    <dialog className="chat-block-dialog" ref={dialog} aria-labelledby="chat-block-title"
      onCancel={event => { if (busy) event.preventDefault(); }} onClose={() => trigger.current?.focus()}>
      <h3 id="chat-block-title">{unblock ? 'Unblock' : 'Block'} {name}?</h3>
      <p>{unblock
        ? 'Following will not be restored. A new message request must be accepted before this conversation can continue. Any block set by the other person will remain.'
        : 'Neither of you will be able to message or follow the other. Both follow connections will be removed. Your message history will stay available.'}</p>
      {error && <p role="alert">{error}</p>}
      <div className="chat-block-dialog-actions">
        <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="button" className="button" disabled={busy} onClick={() => void confirmBlock()}>{busy ? 'Saving...' : unblock ? 'Unblock' : 'Block'}</button>
      </div>
    </dialog>
  </>;
}
