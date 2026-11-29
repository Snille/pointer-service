// Input checks shared by the REST API, MCP and the import.
export class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function object(value, name = 'body') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InputError(`${name} must be an object.`);
  return value;
}

export function text(value, name, { optional = false, max = 200 } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined;
    throw new InputError(`${name} is required.`);
  }
  if (typeof value !== 'string') throw new InputError(`${name} must be a string.`);
  const trimmed = value.trim();
  if (!trimmed && !optional) throw new InputError(`${name} is required.`);
  if (trimmed.length > max) throw new InputError(`${name} must be at most ${max} characters.`);
  return trimmed || undefined;
}

// Pointer ids and HA names: letters, digits, dash and underscore.
export function identifier(value, name) {
  const id = text(value, name, { max: 64 });
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new InputError(`${name} may contain only letters, digits, - and _.`);
  return id;
}

// Servo angles: degrees 0-180 in steps of 0.1, as the firmware accepts them.
export function angle(value, name) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) throw new InputError(`${name} must be a number.`);
  if (number < 0 || number > 180) throw new InputError(`${name} must be from 0 to 180 degrees.`);
  return Math.round(number * 10) / 10;
}

export function bool(value, name, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new InputError(`${name} must be true or false.`);
  return value;
}

export function integer(value, name, fallback) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0 || value > 1000) throw new InputError(`${name} must be an integer from 0 to 1000.`);
  return value;
}
