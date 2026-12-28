// A small trace file: two spans in the shape OpenTelemetry's JSON has, with the given start time.
export function traceFileBytes(startTimeUnixNano = '1767323045678000000'): Uint8Array {
  const endTimeUnixNano = String(BigInt(startTimeUnixNano) + 1_500_000_000n);
  const spanIds = ['00000000000000a1', '00000000000000a2'];
  const spans = spanIds.map((spanId) => ({ traceId: '0000000000000000000000000000000a', spanId, name: 'briefrender.annotate', startTimeUnixNano, endTimeUnixNano }));
  return new TextEncoder().encode(JSON.stringify({ resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: { name: 'test' }, spans }] }] }));
}
