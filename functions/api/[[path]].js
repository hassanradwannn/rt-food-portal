import { handleRequest } from '../../lib/cloud-api.mjs';

export function onRequest({ request, env }) {
  return handleRequest(request, env);
}
