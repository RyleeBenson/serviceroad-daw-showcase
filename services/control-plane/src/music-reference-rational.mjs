function abs(value) { return value < 0n ? -value : value; }

function gcd(left, right) {
  let a = abs(left);
  let b = abs(right);
  while (b) [a, b] = [b, a % b];
  return a || 1n;
}

export function rational(numerator, denominator = 1n) {
  let top = BigInt(numerator);
  let bottom = BigInt(denominator);
  if (bottom === 0n) throw new RangeError('A rational denominator cannot be zero.');
  if (bottom < 0n) { top = -top; bottom = -bottom; }
  const divisor = gcd(top, bottom);
  return { numerator: String(top / divisor), denominator: String(bottom / divisor) };
}

export function rationalFrom(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('A rational value must contain numerator and denominator.');
  return rational(value.numerator, value.denominator);
}

export function addRational(left, right) {
  const a = rationalFrom(left);
  const b = rationalFrom(right);
  return rational(BigInt(a.numerator) * BigInt(b.denominator) + BigInt(b.numerator) * BigInt(a.denominator), BigInt(a.denominator) * BigInt(b.denominator));
}

export function subtractRational(left, right) {
  const a = rationalFrom(left);
  const b = rationalFrom(right);
  return rational(BigInt(a.numerator) * BigInt(b.denominator) - BigInt(b.numerator) * BigInt(a.denominator), BigInt(a.denominator) * BigInt(b.denominator));
}

export function multiplyRational(left, right) {
  const a = rationalFrom(left);
  const b = rationalFrom(right);
  return rational(BigInt(a.numerator) * BigInt(b.numerator), BigInt(a.denominator) * BigInt(b.denominator));
}

export function divideRational(left, right) {
  const a = rationalFrom(left);
  const b = rationalFrom(right);
  if (BigInt(b.numerator) === 0n) throw new RangeError('Cannot divide a rational by zero.');
  return rational(BigInt(a.numerator) * BigInt(b.denominator), BigInt(a.denominator) * BigInt(b.numerator));
}

export function compareRational(left, right) {
  const a = rationalFrom(left);
  const b = rationalFrom(right);
  const delta = BigInt(a.numerator) * BigInt(b.denominator) - BigInt(b.numerator) * BigInt(a.denominator);
  return delta < 0n ? -1 : delta > 0n ? 1 : 0;
}

export function rationalToNumber(value) {
  const normalized = rationalFrom(value);
  return Number(normalized.numerator) / Number(normalized.denominator);
}

export function parseRationalText(text, path = 'rational') {
  const match = String(text).match(/^(\d+)(?:\/(\d+))?$/);
  if (!match) throw new TypeError(`${path} must be an integer or positive fraction.`);
  const denominator = BigInt(match[2] || '1');
  if (denominator === 0n) throw new TypeError(`${path} denominator must be positive.`);
  return rational(BigInt(match[1]), denominator);
}
