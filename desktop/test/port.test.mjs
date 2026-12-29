// The ways in which Docker says that a port is not free. Run with: node --test test/port.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { portProblem } from '../../install/setup.mjs';

const bind = 'Error response from daemon: ';
test('explains a port that is taken', () => {
  for (const [errors, port] of [
    [`${bind}failed to set up container networking: driver failed programming external connectivity on endpoint appyard-k3s (2e94): failed to bind host port 127.0.0.1:8081/tcp: address already in use`, 8081],
    [`${bind}driver failed programming external connectivity on endpoint appyard-k3s (2e94): Bind for 127.0.0.1:8080 failed: port is already allocated`, 8080],
    [`${bind}Ports are not available: exposing port TCP 127.0.0.1:8080 -> 127.0.0.1:0: listen tcp 127.0.0.1:8080: bind: address already in use`, 8080],
    [`${bind}Ports are not available: exposing port TCP 127.0.0.1:8081 -> 127.0.0.1:0: listen tcp 127.0.0.1:8081: bind: Only one usage of each socket address (protocol/network address/port) is normally permitted.`, 8081],
  ]) assert.match(portProblem(errors), new RegExp(`already uses port ${port}`));
});
test('explains a port that Windows keeps for itself', () => {
  assert.match(portProblem(`${bind}Ports are not available: exposing port TCP 127.0.0.1:8080 -> 127.0.0.1:0: listen tcp 127.0.0.1:8080: bind: An attempt was made to access a socket in a way forbidden by its access permissions.`), /Windows does not let/);
});
test('leaves other problems alone', () => {
  assert.equal(portProblem(`${bind}No such container: appyard-k3s`), null);
  assert.equal(portProblem('manifest for example:8080 not found'), null);
});
