export function onRequestGet() {
  return Response.json({ ok: true, app: 'RT Food Portal' }, { headers: { 'Cache-Control': 'no-store' } });
}
