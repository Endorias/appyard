// Runs before any generated code in every pod. Kubernetes applies network rules a moment after a pod
// starts, so this waits until a forbidden address is blocked and the allowed ones answer.
import net from 'node:net';

const list = (name) => (process.env[name] ?? '').split(',').filter(Boolean).map((a) => a.split(':'));
const reachable = ([host, port]) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 1000 });
  const done = (answer) => () => { socket.destroy(); resolve(answer); };
  socket.on('connect', done(true)).on('timeout', done(false)).on('error', done(false));
});

for (let attempt = 0; attempt < 120; attempt++) {
  const blocked = (await Promise.all(list('FORBIDDEN').map(reachable))).every((r) => !r);
  const open = (await Promise.all(list('ALLOWED').map(reachable))).every(Boolean);
  if (blocked && open) process.exit(0);
  await new Promise((resolve) => setTimeout(resolve, 250));
}
console.error('The network rules are not in force, so nothing was started. Does this cluster support network policies?');
process.exit(1);
