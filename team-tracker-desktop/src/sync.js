// API client and offline queue. Plain Node, no Electron, so it can be tested alone.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function api(serverUrl, route, { token, json, form, method = 'POST' } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (json) headers['Content-Type'] = 'application/json';
  const res = await fetch(serverUrl.replace(/\/+$/, '') + route, {
    method, headers,
    body: json ? JSON.stringify(json) : form,
    signal: AbortSignal.timeout(30000),
  });
  // A website page instead of JSON means the API route does not exist.
  if (!(res.headers.get('content-type') || '').includes('application/json')) {
    throw new ApiError(res.ok ? 404 : res.status, 'The server API is not ready. Please tell your admin.');
  }
  const data = await res.json();
  if (!res.ok) throw new ApiError(res.status, data.error || `Server error ${res.status}`);
  return data;
}

// Every event is saved to disk first, then sent in order. Nothing is lost offline.
class Queue {
  constructor(dir) {
    this.dir = dir;
    this.seq = 0;
    this.busy = false;
    fs.mkdirSync(dir, { recursive: true });
  }
  add(userId, type, data, image) {
    const id = `${Date.now()}-${String(this.seq++).padStart(6, '0')}-${crypto.randomUUID()}`;
    if (image) fs.writeFileSync(path.join(this.dir, `${id}.jpg`), image);
    const file = path.join(this.dir, `${id}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ userId, type, data }));
    fs.renameSync(`${file}.tmp`, file);
  }
  pending(userId) {
    return fs.readdirSync(this.dir).filter(f => f.endsWith('.json')).sort()
      .filter(f => this.read(f)?.userId === userId);
  }
  read(file) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, file), 'utf8')); }
    catch { return null; }
  }
  async flush(serverUrl, token, userId) {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const file of this.pending(userId)) {
        const { type, data } = this.read(file);
        const image = path.join(this.dir, file.replace(/\.json$/, '.jpg'));
        try {
          if (type === 'screenshot') {
            const form = new FormData();
            for (const [k, v] of Object.entries(data)) form.append(k, String(v));
            form.append('file', new Blob([fs.readFileSync(image)], { type: 'image/jpeg' }), 'screen.jpg');
            await api(serverUrl, '/api/desktop/screenshots', { token, form });
          } else {
            await api(serverUrl, `/api/desktop/sessions/${type}`, { token, json: data });
          }
        } catch (e) {
          // Only a permanently bad item is set aside. Anything else is retried later.
          if (![400, 413, 415, 422].includes(e.status)) throw e;
          fs.renameSync(path.join(this.dir, file), path.join(this.dir, `${file}.rejected`));
          continue;
        }
        fs.rmSync(path.join(this.dir, file), { force: true });
        fs.rmSync(image, { force: true });
      }
    } finally { this.busy = false; }
  }
}

const randomDelay = (min, max, rand = Math.random) => Math.round(min + rand() * (max - min));

module.exports = { api, ApiError, Queue, randomDelay };
