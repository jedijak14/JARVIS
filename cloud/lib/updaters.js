// Helpers intentionally kept out of public responses; exported for focused unit tests.
export function normalizePairCode(value) { return String(value ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase(); }
export function validDeviceId(value) { return /^[a-f0-9]{32}$/.test(String(value ?? '')); }
export function validDeviceToken(value) { return /^[A-Za-z0-9_-]{40,60}$/.test(String(value ?? '')); }
