import { start } from './index.ts';
start(document, { post: (u, body) => fetch(u, { method: 'POST', body, credentials: 'same-origin' }), get: (u) => fetch(u, { credentials: 'same-origin' }), go: (u) => location.assign(u) });
