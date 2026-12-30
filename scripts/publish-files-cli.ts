process.umask(0o077);
import { run } from './publish-files';
(process.argv.length > 3 ? Promise.reject() : run()).catch((error) => {
  const known = [
    'Authorization failed',
    'Unexpected grant',
    'Wrong account',
    'Already connected',
    'Account check failed',
    'No refresh token',
    'Expired authorization',
    'Invalid code',
    'Dropbox rejected the code',
    'Dropbox app not authorized',
  ];
  if (error instanceof Error && known.includes(error.message)) {
    console.error('Filing stopped.', error.message);
    process.exitCode = 1;
    return;
  }
  console.error('Filing stopped. Check configuration, credentials, storage access and account binding.');
  process.exitCode = 1;
});
