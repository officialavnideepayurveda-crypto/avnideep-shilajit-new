const GRAPH = 'https://graph.facebook.com/v26.0';

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function graphGet(path, token) {
  const res = await fetch(`${GRAPH}/${path}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

export async function onRequestGet({ request, env }) {
  const expected = env.CAPI_DIAG_KEY || '';
  const key = request.headers.get('x-diag-key') || '';
  if (!expected || key !== expected) {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!env.META_ACCESS_TOKEN || !env.META_PIXEL_ID) {
    return json({ error: 'meta_credentials_missing' }, 503);
  }

  const pixelId = encodeURIComponent(env.META_PIXEL_ID);
  const pixel = await graphGet(
    `${pixelId}?fields=${encodeURIComponent('name,id,last_fired_time')}`,
    env.META_ACCESS_TOKEN
  );

  const requested = new URL(request.url).searchParams.get('fields');
  const qualityFields = requested || 'web{event_name,composite{score},freshness{score}}';
  const quality = await graphGet(
    `dataset_quality?dataset_id=${pixelId}&fields=${encodeURIComponent(qualityFields)}`,
    env.META_ACCESS_TOKEN
  );
  const qualityAll = await graphGet(
    `dataset_quality?dataset_id=${pixelId}&fields=web`,
    env.META_ACCESS_TOKEN
  );

  return json({
    pixel_id: env.META_PIXEL_ID,
    pixel,
    dataset_quality: quality,
    dataset_quality_all: qualityAll,
    checked_at: new Date().toISOString()
  });
}
