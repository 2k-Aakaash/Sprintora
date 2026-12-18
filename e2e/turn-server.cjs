// Test-only TURN relay for e2e/relay.spec.ts (node-turn, long-term credentials).
// Production uses coturn or a managed TURN service; see docs/DEPLOYMENT.md.
const Turn = require('node-turn');
const server = new Turn({
  listeningPort: 3479,
  listeningIps: ['127.0.0.1'],
  relayIps: ['127.0.0.1'],
  authMech: 'long-term',
  realm: 'sprintora.test',
  credentials: { e2euser: 'e2epass' },
  debugLevel: 'OFF',
});
server.start();
console.log('TURN test relay listening on 127.0.0.1:3479');
