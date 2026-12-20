# Monitoring integration suite

Use a disposable checkout and a fresh Firebase Auth and Firestore Emulator
session for the synthetic project `demo-menro-phase2`. Bind the emulators to
loopback (Auth 9099 and Firestore 8080). Use the integration environment template
at the repository root as a reference and keep production configuration and
credentials out of the test process.

In PowerShell, set up the isolated process before running the commands below.
The Firebase CLI sets the emulator host variables for the child process.

```powershell
$env:NODE_ENV = 'test'
$env:MENRO_INTEGRATION_TEST = 'true'
$env:GCLOUD_PROJECT = 'demo-menro-phase2'
$env:FIREBASE_PROJECT_ID = 'demo-menro-phase2'
$env:EVIDENCE_STORAGE_PROVIDER = 'local'
$env:MENRO_UPLOAD_ROOT = Join-Path $env:TEMP ("menro-monitoring-" + [guid]::NewGuid())
npm.cmd run integration:fixtures
firebase.cmd emulators:exec --only auth,firestore --project demo-menro-phase2 --config 'path/to/local-emulators.json' "npm.cmd run integration:seed && npm.cmd run test:integration:emulator"
```

Replace the configuration path placeholder with the path to your local emulator
configuration. Run the seed command in every fresh session before the test
suite. The JPEG generator only creates image fixtures. The database seeder
creates the approved planting report, planting site, and monitoring records
required by the submission and analytics assertions.
