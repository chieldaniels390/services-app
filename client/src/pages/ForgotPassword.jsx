import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { useSession } from '../session.jsx';

export default function ForgotPassword() {
  const { signIn, config } = useSession();
  const [step, setStep] = useState('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e) {
    e.preventDefault();
    run(async () => {
      if (step === 'email') {
        await api('/auth/password/forgot', { method: 'POST', body: { email } });
        setStep('code');
      } else {
        signIn(await api('/auth/password/reset', { method: 'POST', body: { email, code, password } }));
      }
    });
  }

  function startAgain() {
    setStep('email');
    setCode('');
    setError('');
  }

  const back = <p className="muted small center"><Link to="/login">Back to sign in</Link></p>;

  if (!config.sms.enabled) {
    return (
      <div className="auth">
        <div className="card">
          <h2>Reset your password</h2>
          <p className="muted">Resetting by SMS isn't available right now. Please contact support.</p>
          {back}
        </div>
      </div>
    );
  }

  return (
    <div className="auth">
      <form className="card" onSubmit={submit}>
        <h2>Reset your password</h2>
        {step === 'email' ? (
          <>
            <p className="muted">We'll text a 6-digit code to the mobile number on your account.</p>
            <label>Email<input key="email" required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          </>
        ) : (
          <>
            <p className="muted" role="status">
              If {email} has an account with a mobile number, a code is on its way. It works for 10 minutes.
            </p>
            <label>Code from the SMS
              <input key="code" required autoFocus inputMode="numeric" autoComplete="one-time-code" pattern="\s*(\d\s*){6}" title="The 6-digit code from the SMS"
                value={code} onChange={(e) => setCode(e.target.value)} />
            </label>
            <label>New password
              <input required type="password" minLength={8} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary lg block" disabled={busy}>{step === 'email' ? 'Send code' : 'Change password'}</button>
        {step === 'code' && (
          <p className="muted small center">No SMS after a minute? <button type="button" className="link" onClick={startAgain}>Try again</button>, or contact support if your number has changed.</p>
        )}
        {back}
      </form>
    </div>
  );
}
