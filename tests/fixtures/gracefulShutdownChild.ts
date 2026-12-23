import fs from 'node:fs';
import http from 'node:http';
import { RecursiveEarthStore } from '../../server/store.ts';
import { registerGracefulShutdown } from '../../server/gracefulShutdown.ts';
import { createNativeStoreTestDependencies } from '../helpers/nativeStoreTestDependencies.ts';

const root = process.env.RE_GRACEFUL_ROOT;
const readyPath = process.env.RE_GRACEFUL_READY;
const activePath = process.env.RE_GRACEFUL_ACTIVE;
const closedPath = process.env.RE_GRACEFUL_CLOSED;
if (!root || !readyPath || !activePath || !closedPath) {
  throw new Error('Graceful-shutdown process fixture requires root and marker paths.');
}
const store = new RecursiveEarthStore({
  dataFile: `${root}/recursive-earth-state.json`,
  backupRoot: root,
  nativePersistenceFactory: (paths) => createNativeStoreTestDependencies(paths),
});
const server = http.createServer((_request, response) => {
  fs.writeFileSync(activePath, 'request-started');
  setTimeout(() => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('request-drained');
  }, 250);
});
registerGracefulShutdown(
  server,
  { close: () => { store.close(); fs.writeFileSync(closedPath, 'store-closed'); } },
  process,
  { log: () => undefined, error: () => undefined },
  (code) => { process.exitCode = code; },
);
server.listen(0, '127.0.0.1', () => {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Graceful fixture failed to bind TCP port.');
  fs.writeFileSync(readyPath, JSON.stringify({ port: address.port }));
});
