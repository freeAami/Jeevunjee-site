import { useState, type FormEvent, type ReactNode } from 'react';
import { friendlyError, type EmailLinkType, type PortalApi } from './api';

/** The calm single-card layout used for everything to do with our emails. */
export function MailCard({ icon, title, children }: { icon: 'mail' | 'key' | 'warn'; title: string; children: ReactNode }) {
  return (
    <div className="plogin">
      <div className="plogin-card pmail">
        <a className="pmail-brand" href="#top">Jeevunjee</a>
        <span className={`pmail-icon ${icon}`} aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            {icon === 'mail' && <><rect x="3" y="5" width="18" height="14" rx="2.5" /><path d="m4 7.5 8 6 8-6" /></>}
            {icon === 'key' && <><circle cx="8.5" cy="12" r="4" /><path d="M12.5 12H21M18 12v3" /></>}
            {icon === 'warn' && <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5M12 16v.1" /></>}
          </svg>
        </span>
        <h1>{title}</h1>
        {children}
      </div>
    </div>
  );
}

/**
 * Where the buttons in our emails land (#/portal/confirm?token_hash=…&type=…). The link is only used up when the person
 * presses the button: mail scanners open links by themselves, which used to spend the link before its owner saw it.
 */
export function EmailLink({ api, tokenHash, type, onDone }: {
  api: PortalApi; tokenHash: string; type: EmailLinkType; onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(tokenHash ? '' : 'The link is incomplete. Please press the button in the email again.');
  const reset = type === 'recovery';

  if (problem) return <LinkProblem api={api} type={type} message={problem} onSignIn={onDone} />;

  return (
    <MailCard icon={reset ? 'key' : 'mail'} title={reset ? 'Reset your password' : 'Confirm your email'}>
      <p className="lede">
        {reset
          ? 'Press the button to continue, then choose a new password.'
          : 'One last step. Press the button to confirm your email address and open your portal.'}
      </p>
      <button type="button" className="pbtn primary block" disabled={busy} autoFocus onClick={async () => {
        setBusy(true);
        try {
          await api.useEmailLink(tokenHash, type);
          onDone();
        } catch (e) {
          setProblem(friendlyError(e));
          setBusy(false);
        }
      }}>{busy ? 'Just a moment…' : reset ? 'Choose a new password' : 'Confirm my email'}</button>
      <p className="pmail-note">{reset ? 'If you didn’t ask for this, close this page. Your password stays the same.' : 'If you didn’t create a login, you can close this page.'}</p>
    </MailCard>
  );
}

/** An email link that no longer works, with a way forward instead of a bare error. */
export function LinkProblem({ api, type, message, onSignIn }: { api: PortalApi; type?: EmailLinkType; message: string; onSignIn: () => void }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sentTo, setSentTo] = useState('');
  const reset = type === 'recovery';

  const resend = async (e: FormEvent) => {
    e.preventDefault();
    const to = email.trim();
    if (!to) return setError('Enter your email first.');
    setBusy(true);
    setError('');
    try {
      await (reset ? api.sendPasswordReset(to) : api.resendConfirmation(to));
      setSentTo(to);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <MailCard icon="mail" title="Check your email">
        <p className="lede">If <strong>{sentTo}</strong> is waiting for a link, a new one is on its way. Use the newest email, and check spam too.</p>
        <button type="button" className="pbtn ghost block" onClick={onSignIn}>Back to sign in</button>
      </MailCard>
    );
  }
  return (
    <MailCard icon="warn" title="This link no longer works">
      <p className="lede" role="alert">{message}</p>
      <button type="button" className="pbtn primary block" onClick={onSignIn}>Go to sign in</button>
      {type && (
        <form className="pmail-again" onSubmit={resend} noValidate>
          <label htmlFor="again-email">Or get a new link</label>
          <input id="again-email" type="email" autoComplete="email" placeholder="Your email" value={email} onChange={(e) => setEmail(e.target.value)} />
          {error && <p className="perror" role="alert">{error}</p>}
          <button type="submit" className="pbtn ghost block" disabled={busy}>{busy ? 'Sending…' : 'Send a new link'}</button>
        </form>
      )}
    </MailCard>
  );
}
