// /files/connected: where Dropbox sends an owner or admin back after they allow BuildTrack (by way
// of api/dropbox/callback.js, which has no sign-in). This page has it: it posts Dropbox's code and
// state to /api/files with the person's token, then goes back to Settings → Files, or stays to show
// the reply's warning when the connection it replaced couldn't be removed at Dropbox.
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/Layout';
import { askFiles, hasFilesService } from './client';

const SETTINGS = '/settings?section=files';
// a code works once: never post the same one twice (React runs effects twice in development)
const sent = new Set<string>();

export function Connected() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const code = params.get('code') ?? '';
  const state = params.get('state') ?? '';
  const refused = params.get('error');
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (!hasFilesService || refused || !code || !state || sent.has(state)) return;
    sent.add(state);
    askFiles({ op: 'finish', code, state })
      .then((r) => (r.warning ? setProblem(r.warning) : navigate(SETTINGS, { replace: true })))
      .catch((e: Error) => setProblem(e.message));
  }, [code, state, refused, navigate]);

  const message = !hasFilesService
    ? 'Connect Dropbox on the live app.'
    : refused === 'access_denied'
      ? 'Dropbox wasn\'t connected: you chose not to allow BuildTrack.'
      : refused
        ? `Dropbox wasn't connected (${refused}).`
        : !code || !state
          ? 'This page finishes connecting Dropbox, and Dropbox didn\'t send what it needs. Start again from Settings → Files.'
          : problem;

  return (
    <div className="page scroll">
      <PageHeader title="Connecting Dropbox" />
      <div className="max-w-xl space-y-4 p-4">
        {message ? (
          <>
            <p role="alert" className="text-sm">{message}</p>
            <Link className="btn" to={SETTINGS}>Back to Settings → Files</Link>
          </>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">Connecting Dropbox…</p>
        )}
      </div>
    </div>
  );
}
