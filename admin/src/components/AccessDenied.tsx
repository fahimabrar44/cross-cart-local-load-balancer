import { ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';

export function AccessDenied() {
  return (
    <div className="access-denied">
      <div className="access-denied-icon">
        <ShieldAlert size={28} />
      </div>
      <span className="eyebrow">403 · Super Admin only</span>
      <h2>This area requires elevated access</h2>
      <p>
        Your Admin account can operate the gateway, but the audit trail and
        security-sensitive controls are restricted to Super Admin sessions.
      </p>
      <Link to="/" className="button primary">
        Return to overview
      </Link>
    </div>
  );
}
