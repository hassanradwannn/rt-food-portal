import { handleRequest } from '../../lib/cloud-api.js';

export function onRequest({ request, env }) {
  return handleRequest(request, env);
}
