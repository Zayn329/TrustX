import { cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { loadBackendEnv, loadOracleConfig } from './config.ts';
import { ExecutionStore, FirestoreExecutionStore, type OracleExecutionPersistence } from './executionStore.ts';
import { createOracleServer } from './server.ts';

loadBackendEnv();
const config = loadOracleConfig();

let store: OracleExecutionPersistence;
const hasFirebaseAdminConfig = Boolean(
  config.firebaseServiceAccountJson || process.env.GOOGLE_APPLICATION_CREDENTIALS || config.firebaseProjectId
);

if (hasFirebaseAdminConfig) {
  try {
    const app =
      getApps().length > 0
        ? getApp()
        : config.firebaseServiceAccountJson
          ? initializeApp({
              credential: cert(JSON.parse(config.firebaseServiceAccountJson)),
              projectId: config.firebaseProjectId
            })
          : initializeApp(config.firebaseProjectId ? { projectId: config.firebaseProjectId } : undefined);

    store = new FirestoreExecutionStore(getFirestore(app), config.executionTimeoutMs + 10_000);
    console.log('[oracle-service] Using FirestoreExecutionStore for authoritative persistence');
  } catch (err) {
    if (config.isProduction) {
      throw err;
    }
    console.warn('[oracle-service] Falling back to in-memory ExecutionStore in local dev:', err);
    store = new ExecutionStore();
  }
} else {
  if (config.isProduction) {
    throw new Error('Production Oracle service requires Firestore persistence credentials');
  }
  store = new ExecutionStore();
}

const { server } = createOracleServer(config, { store });

server.listen(config.port, config.host, () => {
  console.log(
    `[oracle-service] Listening on http://${config.host}:${config.port} (env=${config.nodeEnv}, sandboxMode=${config.sandboxMode}, requireAuth=${config.requireAuth})`
  );
});
