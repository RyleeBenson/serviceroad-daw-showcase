/** In-memory conditional Blob boundary. Never constructs Azure clients. */
export function memoryGpuSlotStore() {
  const values = new Map(); let sequence = 0;
  return {
    values,
    async readVersioned(name) { const value = values.get(name); return value ? { bytes: Buffer.from(value.bytes), etag: value.etag } : null; },
    async compareAndSwap(name, expected, bytes) {
      if ((values.get(name)?.etag ?? null) !== expected) return { swapped: false };
      const etag = String(++sequence); values.set(name, { bytes: Buffer.from(bytes), etag }); return { swapped: true, etag };
    },
    async create(name, bytes) {
      const value = values.get(name);
      if (value && !value.bytes.equals(bytes)) throw new Error('Immutable fixture release conflict');
      if (!value) values.set(name, { bytes: Buffer.from(bytes), etag: String(++sequence) });
    }
  };
}
