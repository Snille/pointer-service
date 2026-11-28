import { DriverError } from './drivers.js';

// Reads every location id from Storage System Base (GET /api/manage/positions), empty slots included.
// The call only reads. The key is the Storage System management key, sent as x-api-key.
export class StorageSystemImporter {
  constructor({ url, key, fetch = globalThis.fetch, timeoutMs = 10000 }) {
    this.url = (url || '').replace(/\/+$/, '');
    this.key = key || '';
    this.fetch = fetch;
    this.timeoutMs = timeoutMs;
  }

  async locations() {
    let response;
    try {
      response = await this.fetch(`${this.url}/api/manage/positions?lang=en`, {
        headers: this.key ? { 'x-api-key': this.key } : {},
        signal: AbortSignal.timeout(this.timeoutMs)
      });
    } catch (error) {
      throw new DriverError(`Storage System did not answer: ${error.message}`);
    }
    if (!response.ok) throw new DriverError(`Storage System answered ${response.status}.`);
    const data = await response.json();
    if (!Array.isArray(data?.positions)) throw new DriverError('Storage System sent an unexpected answer.');
    return data.positions
      .filter(p => typeof p?.locationId === 'string' && p.locationId.trim())
      .map(p => ({ name: p.locationId.trim(), title: title(p.location) }));
  }
}

function title(location) {
  if (!location) return undefined;
  if (typeof location === 'string') return location;
  return Object.values(location).filter(v => typeof v === 'string' && v).join(', ') || undefined;
}
