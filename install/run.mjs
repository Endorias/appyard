// The setup as a command. setup.sh starts it.
import { fileURLToPath } from 'node:url';
import { setup } from './setup.mjs';

try {
  const folder = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
  const { STUDIO_PASSWORD } = await setup({ folder, apiKey: process.env.ANTHROPIC_API_KEY, onStep: console.log });
  console.log(`\nOpen http://localhost:8080\nPassword: ${STUDIO_PASSWORD}`);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
