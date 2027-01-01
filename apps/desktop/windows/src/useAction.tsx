import { useState } from 'react';
import { GroupAttachmentError, GroupCreationError } from '../../../mobile/model';

export function useAction() {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  async function perform(fn: () => Promise<string>, failure = 'Couldn’t complete this request. Check your connection and try again.') {
    if (working) return;
    setWorking(true);
    clearFeedback();
    try { setStatus(await fn()); }
    catch (cause) { setError(cause instanceof GroupAttachmentError || cause instanceof GroupCreationError ? cause.message : failure); }
    finally { setWorking(false); }
  }
  function clearFeedback() {
    setError('');
    setStatus('');
  }
  return { working, perform, clearFeedback, feedback: error ? <p role="alert">{error}</p> : status ? <p role="status">{status}</p> : null };
}
