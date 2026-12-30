process.umask(0o077);
import { run } from './publish-files';
(process.argv.length > 3 ? Promise.reject() : run()).catch(() => {
  console.error('Filing stopped. Check configuration, credentials, storage access and account binding.');
  process.exitCode = 1;
});
